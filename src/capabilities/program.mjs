// L3 能力：拆改可行性、净空与动线检查。只读模型出结论，不写任何文件。
import {loadProject} from '../cli/project.mjs';
import {datasetFile, designFile, designVersionFile} from '../contracts/graph.mjs';
import {
  DATASET_SCHEMA,
  currentVersion,
  validateDataset,
  validateDesign,
  validateDesignVersion
} from '../contracts/datasets.mjs';
import {fail} from '../contracts/errors.mjs';
import {checkCirculation, checkDemolition, checkOpenings, summarizeChecks} from '../domain/checks.mjs';
import {MODEL_STRUCTURES, prepareModel, validateModel} from '../domain/model.mjs';
import {mergeDesign} from '../domain/design.mjs';
import {openStore} from '../store/index.mjs';

const RULE_LABELS = {model: '数据校验', design: '设计叠加', demolition: '拆改', openings: '净空', circulation: '动线'};

const countOf = (issues, severity) => issues.filter(i => i.severity === severity).length;

function relOf(fn) {
  try {
    return fn();
  } catch (e) {
    throw fail('E_EXEC_PARAM', e.message);
  }
}

function rejectProblems(problems, label) {
  if (!problems.length) return;
  const schemaIssue = problems.some(p => p.includes('schema 应为'));
  throw fail(schemaIssue ? 'E_DATA_SCHEMA' : 'E_DATA_INVALID', `${label}：${problems.join('；')}`, {problems});
}

function matchesWallObject(object, floorId, wall) {
  if (!object) return false;
  const target = String(object).trim();
  if (!target) return false;
  for (const key of [wall?.handle, wall?.id]) {
    if (typeof key !== 'string' || !key.trim()) continue;
    const id = key.trim();
    if (target === id || target === `${floorId}:${id}`) return true;
  }
  return false;
}

function findStructureConfirmation(dataset, floorId, wall) {
  return (dataset?.confirmations || []).find(
    c => c?.field === 'structure' && c?.invalid !== true && matchesWallObject(c?.object, floorId, wall)
  ) || null;
}

function findStructureAssumption(dataset, floorId, wall) {
  return (dataset?.assumptions || []).find(
    a => a?.field === 'structure' && matchesWallObject(a?.object, floorId, wall)
  ) || null;
}

// 把数据集中已确认的 structure 同步到合并后的临时模型副本，便于拆改规则统一判断。
export function applyConfirmedStructure(model, dataset) {
  for (const floor of Array.isArray(model?.floors) ? model.floors : []) {
    for (const key of ['walls', 'columns']) {
      for (const item of floor[key] || []) {
        const conf = findStructureConfirmation(dataset, floor.id, item);
        if (conf && MODEL_STRUCTURES.includes(String(conf.value))) {
          item.structure = String(conf.value);
        }
      }
    }
  }
  return model;
}

// 检查被标为拆除的墙体：外墙不可拆，结构属性未知或存在未确认结构假设的墙体禁止定稿。
export function checkVersionWallStructure(model, dataset) {
  const issues = [];
  for (const floor of Array.isArray(model?.floors) ? model.floors : []) {
    for (const [i, wall] of (floor.walls || []).entries()) {
      if (wall?.demolition !== true) continue;
      const wallId = wall.handle || wall.id || `walls:${i}`;
      const object = `${floor.id}:${wallId}`;
      const label = wall.label || wallId;
      const conf = findStructureConfirmation(dataset, floor.id, wall);
      const assumption = findStructureAssumption(dataset, floor.id, wall);
      const effectiveStructure = conf?.value !== undefined ? String(conf.value) : wall.structure;

      if (effectiveStructure === 'exterior') {
        issues.push({
          severity: 'error',
          code: 'demolition-exterior-wall',
          object,
          message: `${label} 属外墙，不允许拆除。`
        });
        continue;
      }

      if (effectiveStructure === 'unknown' || (assumption && !conf)) {
        issues.push({
          severity: 'error',
          code: 'unconfirmed-wall-structure',
          object,
          message: `${label} 的结构属性尚未确认（${effectiveStructure || 'unconfirmed'}），未核实承重前禁止定稿；请先通过 annotation.confirm 确认 structure。`
        });
      }
    }
  }
  return issues;
}

// 按指定方案与版本在内存执行 mergeDesign 并运行全套规则（供 program.check 与 design.confirm 共用）。
export function evaluateDesignVersion(ctx, {scheme, seq} = {}) {
  const store = ctx.store || openStore(ctx.file);
  const designRel = relOf(() => designFile(scheme));
  if (!store.exists(designRel)) throw fail('E_DATA_REFERENCE', `方案不存在：${scheme}（${designRel}）`);
  const design = store.readJson(designRel);
  rejectProblems(validateDesign(design), designRel);

  let targetSeq;
  if (seq === undefined || seq === null || seq === '') {
    const cur = currentVersion(design);
    if (!cur) throw fail('E_DATA_REFERENCE', `方案没有可用版本：${scheme}`);
    targetSeq = cur.seq;
  } else {
    targetSeq = Number(seq);
    if (!Number.isInteger(targetSeq) || targetSeq < 1) {
      throw fail('E_EXEC_PARAM', `版本号需为正整数：${seq}`);
    }
  }

  const versionRel = relOf(() => designVersionFile(scheme, targetSeq));
  if (!store.exists(versionRel)) throw fail('E_DATA_REFERENCE', `版本不存在：${scheme}#${targetSeq}（${versionRel}）`);
  const version = store.readJson(versionRel);
  rejectProblems(validateDesignVersion(version), versionRel);

  const datasetId = version.dataset || design.dataset;
  if (!datasetId) throw fail('E_DATA_REFERENCE', `版本未绑定数据集：${scheme}#${targetSeq}`);
  const dsRel = relOf(() => datasetFile(datasetId));
  if (!store.exists(dsRel)) throw fail('E_DATA_REFERENCE', `数据集不存在：${datasetId}（${dsRel}）`);
  const dataset = store.readJson(dsRel);
  if (dataset?.schema !== DATASET_SCHEMA) throw fail('E_DATA_SCHEMA', `${dsRel} 不是 ${DATASET_SCHEMA}`);
  rejectProblems(validateDataset(dataset), dsRel);

  const modelRel = dataset.model || dsRel.replace(/\/dataset\.json$/, '/model.json');
  if (!store.exists(modelRel)) throw fail('E_DATA_REFERENCE', `数据集模型不存在：${modelRel}`);
  const rawModel = store.readJson(modelRel);
  if (rawModel?.schema !== 'space-model/v1') throw fail('E_DATA_SCHEMA', `${modelRel} 不是 space-model/v1`);

  const baseModel = prepareModel(rawModel);
  const merged = mergeDesign(baseModel, version.payload);
  const mergedModel = applyConfirmedStructure(prepareModel(merged.model), dataset);

  const rejectedIssues = merged.rejected.map(item => ({
    severity: 'error',
    code: 'design-target-rejected',
    object: item.target || item.kind,
    message: item.reason || `设计目标 ${item.target} 无法应用到当前底图`
  }));

  const modelCheck = validateModel(mergedModel);
  const demolitionBase = checkDemolition(mergedModel);
  const structureIssues = checkVersionWallStructure(mergedModel, dataset);
  const demolitionIssues = [...demolitionBase.issues, ...structureIssues];
  const demolitionCheck = {
    passed: !demolitionIssues.some(i => i.severity === 'error'),
    issues: demolitionIssues
  };

  const checks = {
    model: modelCheck,
    ...(rejectedIssues.length ? {design: {passed: false, issues: rejectedIssues}} : {}),
    demolition: demolitionCheck,
    openings: checkOpenings(mergedModel, {confirmations: dataset?.confirmations || []}),
    circulation: checkCirculation(mergedModel)
  };
  const result = summarizeChecks(checks);

  return {
    scheme,
    seq: targetSeq,
    dataset: dataset.id,
    version,
    merged,
    checks,
    passed: result.passed,
    rejected: merged.rejected,
    issues: result.issues,
    byRule: result.byRule
  };
}

// 读不到模型也算结论：给出可读原因，不抛异常也不留空结果。
function unreadable(message) {
  const text = `无法读取空间数据：${message}`;
  return {
    summary: text,
    outputs: [],
    data: {
      passed: false,
      issues: [{severity: 'error', code: 'model-unreadable', object: 'document', message: text}],
      byRule: {model: {errors: 1, warnings: 0}}
    }
  };
}

function formatSummary(checks, result, modelPassed, prefix = '') {
  const errors = countOf(result.issues, 'error');
  const warnings = countOf(result.issues, 'warning');
  const rules = Object.keys(checks)
    .filter(rule => checks[rule].issues?.length)
    .map(rule => `${RULE_LABELS[rule] || rule} ${checks[rule].issues.length}`)
    .join('、');
  const head = modelPassed ? '' : '空间数据未通过校验；';
  return result.passed
    ? `${prefix}通过${warnings ? `，${warnings} 条提示（${rules}）` : ''}`
    : `${prefix}${head}${errors} 个错误${warnings ? `、${warnings} 条提示` : ''}（${rules}）`;
}

export const capabilities = [
  {
    id: 'program.check',
    version: '1.0.0',
    stage: 'data',
    title: '拆改与动线检查',
    description: '检查承重墙拆改、门窗洞净宽、门扇开启遮挡与入口通道净距，只读不写；支持按方案版本叠加检查。',
    params: [
      {key: 'scheme', label: '方案 id（留空检查项目默认模型）', type: 'text'},
      {key: 'seq', label: '版本号（留空取方案最新版）', type: 'number'}
    ],
    inputs: {model: 'space-model/v1'},
    outputs: {},
    sideEffects: ['none'],
    requires: [],
    idempotent: true,
    errors: ['E_EXEC_PARAM', 'E_DATA_REFERENCE', 'E_DATA_INVALID', 'E_DATA_SCHEMA', 'E_DATA_RULE'],
    async run(ctx, {scheme, seq} = {}) {
      if (scheme !== undefined && scheme !== null && String(scheme).trim() !== '') {
        const evaluated = evaluateDesignVersion(ctx, {scheme: String(scheme).trim(), seq});
        const tag = `${evaluated.scheme}#${String(evaluated.seq).padStart(3, '0')}：`;
        return {
          summary: formatSummary(evaluated.checks, evaluated, evaluated.checks.model.passed, tag),
          outputs: [],
          data: {
            passed: evaluated.passed,
            scope: 'version',
            scheme: evaluated.scheme,
            seq: evaluated.seq,
            dataset: evaluated.dataset,
            rejected: evaluated.rejected,
            issues: evaluated.issues,
            byRule: evaluated.byRule
          }
        };
      }

      let loaded;
      try {
        loaded = loadProject(ctx.file);
      } catch (e) {
        return unreadable(e?.message || String(e));
      }

      // 模型本身的校验结论一起并入：数据不成立时，后三组规则的结果没有参考价值。
      const checks = {
        model: loaded.report,
        demolition: checkDemolition(loaded.data),
        openings: checkOpenings(loaded.data),
        circulation: checkCirculation(loaded.data)
      };
      const result = summarizeChecks(checks);

      return {
        summary: formatSummary(checks, result, loaded.report.passed),
        outputs: [],
        data: {passed: result.passed, issues: result.issues, byRule: result.byRule}
      };
    }
  }
];
