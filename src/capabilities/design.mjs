// L3 能力：设计版本。方案与版本是权威数据（data/designs/），只经 ctx.store 写。
//
// 三条记录方式必须分开（见 src/contracts/graph.mjs）：
//   版本链   同一方案的第 N 次修改，用版本文件里的 parent 指向上一个 seq；
//   复制     design.fork 在新方案 001 里记 forkedFrom，之后两边互不影响；
//   派生边   设计之间不允许派生，也不写边——图的投影由图内核 lane 负责。
// 状态权威在版本文件里：design.json 的版本清单只是目录，两处一起更新，避免读到过期状态。
import crypto from 'node:crypto';
import {canTransition, datasetFile, designFile, designVersionFile} from '../contracts/graph.mjs';
import {
  DATASET_SCHEMA,
  currentVersion,
  designVersion,
  emptyDesign,
  nextSeq,
  validateDataset,
  validateDesign,
  validateDesignVersion
} from '../contracts/datasets.mjs';
import {
  deriveUsesFromPayload,
  normalizeDesignPayload,
  validateDesignPayload
} from '../contracts/design-payload.mjs';
import {withStatus} from '../domain/datasets.mjs';
import {mergeDesign, payloadHashData} from '../domain/design.mjs';
import {checkDemolition} from '../domain/checks.mjs';
import {prepareModel} from '../domain/model.mjs';
import {fail} from '../contracts/errors.mjs';
import {applyConfirmedStructure, evaluateDesignVersion} from './program.mjs';

const sha256Text = (text) => crypto.createHash('sha256').update(String(text), 'utf8').digest('hex');

// 构件清单：允许逗号或空格分隔，去重排序由契约的 normalizeUses 兜住。
function parseUses(value) {
  if (value === undefined || value === null || value === '') return [];
  if (Array.isArray(value)) return value;
  return String(value).split(/[,\s]+/).filter(Boolean);
}

// 方案 / 数据集 id 的合法性由契约定；契约抛的是普通 Error，这里统一转成参数错误。
function relOf(fn) {
  try {
    return fn();
  } catch (e) {
    throw fail('E_EXEC_PARAM', e.message);
  }
}

// 校验失败按 schema 与内容分两种码：schema 对不上是契约问题，其余是数据问题。
function rejectProblems(problems, label) {
  if (!problems.length) return;
  const schemaIssue = problems.some(p => p.includes('schema 应为'));
  throw fail(schemaIssue ? 'E_DATA_SCHEMA' : 'E_DATA_INVALID', `${label}：${problems.join('；')}`, {problems});
}

// design.json 里的目录项：不重复存 dataVersion 的 payload，只留定位与状态。
function catalogEntry(version) {
  return {
    seq: version.seq,
    status: version.status,
    at: version.createdAt,
    ...(version.note ? {note: version.note} : {}),
    ...(version.forkedFrom ? {forkedFrom: version.forkedFrom} : {})
  };
}

function requireVersion(ctx, scheme, seq) {
  const rel = relOf(() => designVersionFile(scheme, seq));
  const baseHash = ctx.store.hashOf(rel);
  if (!baseHash) throw fail('E_DATA_REFERENCE', `版本不存在：${scheme}#${seq}（${rel}）`);
  const version = ctx.store.readJson(rel);
  rejectProblems(validateDesignVersion(version), rel);
  return {rel, baseHash, version};
}

function readDatasetAndModel(ctx, datasetId) {
  if (typeof datasetId !== 'string' || !datasetId.trim()) {
    throw fail('E_EXEC_PARAM', '缺少数据集 id');
  }
  const dsRel = relOf(() => datasetFile(datasetId));
  const dsHash = ctx.store.hashOf(dsRel);
  if (!dsHash) throw fail('E_DATA_REFERENCE', `数据集不存在：${datasetId}（${dsRel}）`);
  const dataset = ctx.store.readJson(dsRel);
  if (dataset?.schema !== DATASET_SCHEMA) throw fail('E_DATA_SCHEMA', `${dsRel} 不是 ${DATASET_SCHEMA}`);
  rejectProblems(validateDataset(dataset), dsRel);

  const modelRel = dataset.model || dsRel.replace(/\/dataset\.json$/, '/model.json');
  if (!ctx.store.exists(modelRel)) {
    throw fail('E_DATA_REFERENCE', `数据集模型不存在：${modelRel}`);
  }
  const rawModel = ctx.store.readJson(modelRel);
  if (rawModel?.schema !== 'space-model/v1') {
    throw fail('E_DATA_SCHEMA', `${modelRel} 不是 space-model/v1`);
  }
  return {dsRel, dsHash, dataset, modelRel, baseModel: prepareModel(rawModel)};
}

function readRawPayload(ctx, {payload, file}) {
  const hasPayload = payload !== undefined && payload !== null && payload !== '';
  const hasFile = typeof file === 'string' && file.trim().length > 0;
  if (hasPayload && hasFile) throw fail('E_EXEC_PARAM', 'payload 与 file 只能二选一');
  if (!hasPayload && !hasFile) throw fail('E_EXEC_PARAM', '需要提供 payload 或 file');

  if (hasPayload) {
    if (typeof payload === 'string') {
      try {
        return JSON.parse(payload);
      } catch (e) {
        throw fail('E_EXEC_PARAM', `payload 不是合法 JSON：${e.message}`);
      }
    }
    return payload;
  }

  if (!ctx.store.exists(file)) {
    throw fail('E_DATA_REFERENCE', `payload 文件不存在：${file}`);
  }
  try {
    return ctx.store.readJson(file);
  } catch (e) {
    throw fail('E_DATA_INVALID', `payload 文件无法解析：${file}（${e.message}）`);
  }
}

// 写入拦截：任何拆除已确认为 load-bearing 或 exterior 墙体/柱体的操作直接拒绝。
function assertNoProtectedDemolition(mergedModel, dataset) {
  applyConfirmedStructure(mergedModel, dataset);
  const demolition = checkDemolition(mergedModel);
  const errors = demolition.issues.filter(i => i.severity === 'error');
  for (const floor of Array.isArray(mergedModel?.floors) ? mergedModel.floors : []) {
    for (const key of ['walls', 'columns']) {
      for (const [i, item] of (floor[key] || []).entries()) {
        if (item?.demolition !== true) continue;
        if (item.structure === 'exterior') {
          const id = item.handle || item.id || `${key}:${i}`;
          errors.push({
            severity: 'error',
            code: 'demolition-exterior-wall',
            object: `${floor.id}:${id}`,
            message: `${item.label || id} 属外墙，不允许拆除。`
          });
        }
      }
    }
  }
  if (errors.length) {
    throw fail('E_DATA_RULE', `禁止拆除承重墙或外墙：${errors.map(i => i.message).join('；')}`, {issues: errors});
  }
}

// 跨底图变基清理：按 mergeDesign 的 rejected 清单精准剔除失效条目，保留其余有效改动。
function pruneRejectedPayload(payload, rejected) {
  if (payload === null || payload === undefined) return null;
  const source = normalizeDesignPayload(payload);
  if (!rejected.length) return source;
  const byKind = (kind) => new Set(rejected.filter(r => r.kind === kind).map(r => String(r.target)));
  const badWalls = byKind('wall');
  const badOpenings = byKind('opening');
  const badAdditions = byKind('addition');
  const badRooms = byKind('room');
  const badFurniture = byKind('furniture');
  return normalizeDesignPayload({
    ...source,
    walls: source.walls.filter(item => !badWalls.has(String(item.handle))),
    openings: source.openings.filter(item => !badOpenings.has(String(item.handle))),
    additions: source.additions.filter(item => !badAdditions.has(String(item.id))),
    rooms: source.rooms.filter(item => !badRooms.has(String(item.id))),
    furniture: source.furniture.filter(item => {
      const key = item.op === 'add' ? String(item.id) : String(item.targetId);
      return !badFurniture.has(key);
    })
  });
}

// 状态迁移：权威在版本文件，先写它，再同步 design.json 的目录项。
async function transition(ctx, {scheme, seq, to}) {
  const {rel, baseHash, version} = requireVersion(ctx, scheme, Number(seq));
  if (!canTransition(version.status, to)) {
    throw fail('E_DATA_RULE', `状态机拒绝 ${version.status} → ${to}：${scheme}#${version.seq}`);
  }
  const next = withStatus(version, to);
  ctx.store.writeData(rel, next, {baseHash, confirm: true});

  const designRel = relOf(() => designFile(scheme));
  const designHash = ctx.store.hashOf(designRel);
  if (designHash) {
    const design = ctx.store.readJson(designRel);
    const index = (design.versions || []).findIndex(v => v.seq === version.seq);
    if (index >= 0) {
      const versions = design.versions.map((v, i) => (i === index ? {...v, status: to, at: next.statusChangedAt} : v));
      const updated = {...design, versions};
      rejectProblems(validateDesign(updated), designRel);
      ctx.store.writeData(designRel, updated, {baseHash: designHash, confirm: true});
    }
  }
  return {rel, version: next};
}

export const capabilities = [
  {
    id: 'design.create',
    version: '1.0.0',
    stage: 'design',
    title: '新建设计方案',
    description: '引用一份已校验的数据集，建立方案与 001 草稿版本。',
    params: [
      {key: 'scheme', label: '方案 id', type: 'text', required: true},
      {key: 'dataset', label: '数据集 id', type: 'text', required: true},
      {key: 'uses', label: '用到的构件（handle，逗号分隔；留空表示依赖整个数据集）', type: 'text'}
    ],
    inputs: {dataset: 'space-dataset/v1'},
    outputs: {design: 'space-design/v1', version: 'space-design-version/v1'},
    sideEffects: ['write:data'],
    requires: [],
    idempotent: false,
    errors: [
      'E_EXEC_PARAM', 'E_DATA_SCHEMA', 'E_DATA_INVALID', 'E_DATA_REFERENCE',
      'E_STORE_CONFLICT', 'E_STORE_LOCK_REQUIRED', 'E_DATA_CONFIRM_REQUIRED', 'E_STORE_PATH', 'E_STORE_IO'
    ],
    async run(ctx, {scheme, dataset, uses}) {
      const designRel = relOf(() => designFile(scheme));
      const versionRel = relOf(() => designVersionFile(scheme, 1));
      if (typeof dataset !== 'string' || !dataset.trim()) throw fail('E_EXEC_PARAM', '缺少数据集 id');
      const dsRel = relOf(() => datasetFile(dataset));

      if (!ctx.store.exists(dsRel)) throw fail('E_DATA_REFERENCE', `数据集不存在：${dataset}（${dsRel}）`);
      const ds = ctx.store.readJson(dsRel);
      if (ds?.schema !== DATASET_SCHEMA) throw fail('E_DATA_SCHEMA', `${dsRel} 不是 ${DATASET_SCHEMA}`);
      rejectProblems(validateDataset(ds), dsRel);

      const design = emptyDesign({scheme, dataset});
      const version = designVersion({scheme, seq: 1, dataset, status: 'draft', uses: parseUses(uses)});
      rejectProblems(validateDesignVersion(version), versionRel);
      design.versions.push(catalogEntry(version));
      rejectProblems(validateDesign(design), designRel);

      // 先写清单再写版本文件：方案已存在时第一步就以 E_STORE_CONFLICT 拒绝，不留孤儿版本。
      ctx.store.writeData(designRel, design, {baseHash: null, confirm: true});
      ctx.store.writeData(versionRel, version, {baseHash: null, confirm: true});

      return {
        summary: `${scheme}#001（数据集 ${dataset}）`,
        outputs: [
          {path: designRel, kind: 'design'},
          {path: versionRel, kind: 'design-version'}
        ],
        data: {scheme, dataset, seq: 1, status: 'draft', uses: version.uses, designFile: designRel, versionFile: versionRel}
      };
    }
  },
  {
    id: 'design.version',
    version: '1.0.0',
    stage: 'design',
    title: '新增设计版本',
    description: '沿同一方案的版本链递增序号，parent 指向上一个版本，状态为草稿。',
    params: [
      {key: 'scheme', label: '方案 id', type: 'text', required: true},
      {key: 'note', label: '版本说明', type: 'text'},
      {key: 'uses', label: '用到的构件（留空则继承上一版本）', type: 'text'}
    ],
    inputs: {design: 'space-design/v1'},
    outputs: {design: 'space-design/v1', version: 'space-design-version/v1'},
    sideEffects: ['write:data'],
    requires: [],
    idempotent: false,
    errors: [
      'E_EXEC_PARAM', 'E_DATA_SCHEMA', 'E_DATA_INVALID', 'E_DATA_REFERENCE',
      'E_STORE_CONFLICT', 'E_STORE_LOCK_REQUIRED', 'E_DATA_CONFIRM_REQUIRED', 'E_STORE_PATH', 'E_STORE_IO'
    ],
    async run(ctx, {scheme, note = '', uses}) {
      const designRel = relOf(() => designFile(scheme));
      // 读取时记录基准哈希，写入时带回去：并发改动由存储层报 E_STORE_CONFLICT，不静默覆盖。
      const baseHash = ctx.store.hashOf(designRel);
      if (!baseHash) throw fail('E_DATA_REFERENCE', `方案不存在：${scheme}（${designRel}）`);
      const design = ctx.store.readJson(designRel);
      rejectProblems(validateDesign(design), designRel);

      const seq = nextSeq(design);
      const previous = currentVersion(design);
      const parent = previous?.seq ?? null;
      const versionRel = relOf(() => designVersionFile(scheme, seq));
      // 没有显式给 uses 时继承上一版本（读版本文件，catalog 里不带 uses）。
      const previousRel = parent == null ? null : relOf(() => designVersionFile(scheme, parent));
      const inherited = previousRel && ctx.store.exists(previousRel) ? (ctx.store.readJson(previousRel).uses ?? []) : [];
      const version = designVersion({
        scheme, seq, dataset: design.dataset, parent, status: 'draft', note,
        uses: uses === undefined ? inherited : parseUses(uses)
      });
      rejectProblems(validateDesignVersion(version), versionRel);

      const updated = {...design, versions: [...design.versions, catalogEntry(version)]};
      rejectProblems(validateDesign(updated), designRel);
      ctx.store.writeData(designRel, updated, {baseHash, confirm: true});
      // 版本文件是新建文件，基准哈希必须是 null：同名序号已存在时要报冲突，不能覆盖历史。
      ctx.store.writeData(versionRel, version, {baseHash: null, confirm: true});

      return {
        summary: `${scheme}#${String(seq).padStart(3, '0')}${parent ? `（承接 #${String(parent).padStart(3, '0')}）` : ''}`,
        outputs: [
          {path: designRel, kind: 'design'},
          {path: versionRel, kind: 'design-version'}
        ],
        data: {scheme, seq, parent, status: 'draft', dataset: design.dataset, uses: version.uses, versionFile: versionRel}
      };
    }
  },
  {
    id: 'design.patch',
    version: '1.0.0',
    stage: 'design',
    title: '提交设计方案改动',
    description: '校验并规范化设计 payload，拦截承重或外墙拆除，幂等判重后递增版本并自动派生 uses。',
    params: [
      {key: 'scheme', label: '方案 id', type: 'text', required: true},
      {key: 'payload', label: '设计 payload（JSON 对象或字符串）', type: 'text'},
      {key: 'file', label: 'payload JSON 文件路径（与 payload 二选一）', type: 'path'},
      {key: 'parentSeq', label: '父版本号（留空取当前最新版）', type: 'number'},
      {key: 'baseDatasetHash', label: '草稿基准数据集哈希（乐观锁）', type: 'text'},
      {key: 'basePayloadHash', label: '父版本规范化 payload 哈希（乐观锁）', type: 'text'},
      {key: 'note', label: '版本备注（留空自动用合并摘要填充）', type: 'text'}
    ],
    inputs: {design: 'space-design/v1', dataset: 'space-dataset/v1'},
    outputs: {design: 'space-design/v1', version: 'space-design-version/v1'},
    sideEffects: ['write:data'],
    requires: [],
    idempotent: false,
    errors: [
      'E_EXEC_PARAM', 'E_DATA_SCHEMA', 'E_DATA_INVALID', 'E_DATA_REFERENCE', 'E_DATA_RULE',
      'E_STORE_CONFLICT', 'E_STORE_LOCK_REQUIRED', 'E_DATA_CONFIRM_REQUIRED', 'E_STORE_PATH', 'E_STORE_IO'
    ],
    async run(ctx, {scheme, payload, file, parentSeq, baseDatasetHash, basePayloadHash, note} = {}) {
      const designRel = relOf(() => designFile(scheme));
      const designHash = ctx.store.hashOf(designRel);
      if (!designHash) throw fail('E_DATA_REFERENCE', `方案不存在：${scheme}（${designRel}）`);
      const design = ctx.store.readJson(designRel);
      rejectProblems(validateDesign(design), designRel);

      let parentVersion;
      if (parentSeq !== undefined && parentSeq !== null && parentSeq !== '') {
        const targetParent = Number(parentSeq);
        if (!Number.isInteger(targetParent) || targetParent < 1) {
          throw fail('E_EXEC_PARAM', `parentSeq 需为正整数：${parentSeq}`);
        }
        parentVersion = requireVersion(ctx, scheme, targetParent).version;
      } else {
        const cur = currentVersion(design);
        if (!cur) throw fail('E_DATA_REFERENCE', `方案没有可用版本：${scheme}`);
        parentVersion = requireVersion(ctx, scheme, cur.seq).version;
      }

      const datasetId = parentVersion.dataset || design.dataset;
      const {dsHash, dataset, baseModel} = readDatasetAndModel(ctx, datasetId);

      if (baseDatasetHash !== undefined && baseDatasetHash !== null && String(baseDatasetHash).trim() !== '') {
        if (String(baseDatasetHash).trim() !== dsHash) {
          throw fail('E_STORE_CONFLICT', `数据集 ${datasetId} 已被修改：基准 ${baseDatasetHash}，当前 ${dsHash}`, {
            dataset: datasetId,
            baseDatasetHash,
            currentDatasetHash: dsHash
          });
        }
      }

      const parentPayloadHash = sha256Text(payloadHashData(parentVersion.payload));
      if (basePayloadHash !== undefined && basePayloadHash !== null && String(basePayloadHash).trim() !== '') {
        if (String(basePayloadHash).trim() !== parentPayloadHash) {
          throw fail('E_STORE_CONFLICT', `父版本 ${scheme}#${parentVersion.seq} 内容已变化：基准 ${basePayloadHash}，当前 ${parentPayloadHash}`, {
            scheme,
            parentSeq: parentVersion.seq,
            basePayloadHash,
            currentPayloadHash: parentPayloadHash
          });
        }
      }

      const rawPayload = readRawPayload(ctx, {payload, file});
      rejectProblems(validateDesignPayload(rawPayload), 'design.payload');

      let normalized = normalizeDesignPayload(rawPayload);
      if (!normalized.actor && ctx.store?.actor) {
        normalized = normalizeDesignPayload({...normalized, actor: ctx.store.actor});
      }

      const nextPayloadData = payloadHashData(normalized);
      if (nextPayloadData === payloadHashData(parentVersion.payload)) {
        return {
          summary: '内容未变化，未生成新稿',
          outputs: [],
          data: {scheme, seq: parentVersion.seq, unchanged: true}
        };
      }

      const merged = mergeDesign(baseModel, normalized);
      assertNoProtectedDemolition(merged.model, dataset);

      const uses = deriveUsesFromPayload(normalized);
      const seq = nextSeq(design);
      const versionRel = relOf(() => designVersionFile(scheme, seq));
      const finalNote = typeof note === 'string' && note.trim() ? note.trim() : merged.summary;
      const version = designVersion({
        scheme,
        seq,
        dataset: datasetId,
        parent: parentVersion.seq,
        status: 'draft',
        payload: normalized,
        uses,
        note: finalNote
      });
      rejectProblems(validateDesignVersion(version), versionRel);

      const updated = {...design, versions: [...design.versions, catalogEntry(version)]};
      rejectProblems(validateDesign(updated), designRel);

      ctx.store.writeData(designRel, updated, {baseHash: designHash, confirm: true});
      ctx.store.writeData(versionRel, version, {baseHash: null, confirm: true});

      return {
        summary: `${scheme}#${String(seq).padStart(3, '0')}（${finalNote}）`,
        outputs: [
          {path: designRel, kind: 'design'},
          {path: versionRel, kind: 'design-version'}
        ],
        data: {
          scheme,
          seq,
          parent: parentVersion.seq,
          dataset: datasetId,
          status: 'draft',
          uses: version.uses,
          unchanged: false,
          risk: merged.risk,
          applied: merged.applied,
          rejected: merged.rejected,
          payloadHash: sha256Text(nextPayloadData),
          designFile: designRel,
          versionFile: versionRel
        }
      };
    }
  },
  {
    id: 'design.rebase',
    version: '1.0.0',
    stage: 'design',
    title: '跨底图套用设计方案',
    description: '将方案指定版本的设计内容套用到新数据集，支持预演与清理失效句柄，保留历史版本追溯。',
    params: [
      {key: 'scheme', label: '方案 id', type: 'text', required: true},
      {key: 'toDataset', label: '目标数据集 id', type: 'text', required: true},
      {key: 'fromSeq', label: '源版本号（留空取当前最新版）', type: 'number'},
      {key: 'dropRejected', label: '自动剔除新底图中已失效的句柄条目', type: 'boolean', default: false},
      {key: 'dryRun', label: '仅预演不写盘', type: 'boolean', default: false}
    ],
    inputs: {design: 'space-design/v1', dataset: 'space-dataset/v1'},
    outputs: {design: 'space-design/v1', version: 'space-design-version/v1'},
    sideEffects: ['write:data'],
    requires: [],
    idempotent: false,
    errors: [
      'E_EXEC_PARAM', 'E_DATA_SCHEMA', 'E_DATA_INVALID', 'E_DATA_REFERENCE', 'E_DATA_RULE',
      'E_STORE_CONFLICT', 'E_STORE_LOCK_REQUIRED', 'E_DATA_CONFIRM_REQUIRED', 'E_STORE_PATH', 'E_STORE_IO'
    ],
    async run(ctx, {scheme, toDataset, fromSeq, dropRejected = false, dryRun = false} = {}) {
      const designRel = relOf(() => designFile(scheme));
      const designHash = ctx.store.hashOf(designRel);
      if (!designHash) throw fail('E_DATA_REFERENCE', `方案不存在：${scheme}（${designRel}）`);
      const design = ctx.store.readJson(designRel);
      rejectProblems(validateDesign(design), designRel);

      if (typeof toDataset !== 'string' || !toDataset.trim()) {
        throw fail('E_EXEC_PARAM', '缺少目标数据集 id（toDataset）');
      }

      let sourceVersion;
      if (fromSeq !== undefined && fromSeq !== null && fromSeq !== '') {
        const targetSeq = Number(fromSeq);
        if (!Number.isInteger(targetSeq) || targetSeq < 1) {
          throw fail('E_EXEC_PARAM', `fromSeq 需为正整数：${fromSeq}`);
        }
        sourceVersion = requireVersion(ctx, scheme, targetSeq).version;
      } else {
        const cur = currentVersion(design);
        if (!cur) throw fail('E_DATA_REFERENCE', `方案没有可用版本：${scheme}`);
        sourceVersion = requireVersion(ctx, scheme, cur.seq).version;
      }

      const fromDataset = sourceVersion.dataset || design.dataset;
      const {dataset: targetDataset, baseModel: targetModel} = readDatasetAndModel(ctx, toDataset);
      const merged = mergeDesign(targetModel, sourceVersion.payload);

      if (dryRun === true) {
        return {
          summary: `预演 ${scheme}#${String(sourceVersion.seq).padStart(3, '0')}（${fromDataset} → ${toDataset}）：可应用 ${merged.applied.length} 项，不兼容 ${merged.rejected.length} 项`,
          outputs: [],
          data: {
            dryRun: true,
            scheme,
            fromSeq: sourceVersion.seq,
            fromDataset,
            toDataset,
            applied: merged.applied,
            rejected: merged.rejected,
            canAutoApply: merged.rejected.length === 0
          }
        };
      }

      if (merged.rejected.length > 0 && dropRejected !== true) {
        throw fail(
          'E_DATA_RULE',
          `套用到数据集 ${toDataset} 存在 ${merged.rejected.length} 项不兼容构件（${merged.rejected.map(r => `${r.target}：${r.reason}`).join('；')}）；确认清理后请传 dropRejected: true`,
          {fromDataset, toDataset, applied: merged.applied, rejected: merged.rejected}
        );
      }

      const nextPayload = pruneRejectedPayload(sourceVersion.payload, merged.rejected);
      const finalMerged = mergeDesign(targetModel, nextPayload);
      assertNoProtectedDemolition(finalMerged.model, targetDataset);

      const uses = nextPayload === null ? [] : deriveUsesFromPayload(nextPayload);
      const seq = nextSeq(design);
      const versionRel = relOf(() => designVersionFile(scheme, seq));
      const note = merged.rejected.length
        ? `从 ${fromDataset} 套用到 ${toDataset}（清理 ${merged.rejected.length} 项失效条目）`
        : `从 ${fromDataset} 套用到 ${toDataset}`;
      const version = designVersion({
        scheme,
        seq,
        dataset: toDataset,
        parent: sourceVersion.seq,
        status: 'draft',
        payload: nextPayload,
        uses,
        note
      });
      rejectProblems(validateDesignVersion(version), versionRel);

      // 顶层更新当前绑定 dataset，目录项不含 dataset，历史版本文件仍保留各自原 dataset。
      const updated = {...design, dataset: toDataset, versions: [...design.versions, catalogEntry(version)]};
      rejectProblems(validateDesign(updated), designRel);

      ctx.store.writeData(designRel, updated, {baseHash: designHash, confirm: true});
      ctx.store.writeData(versionRel, version, {baseHash: null, confirm: true});

      return {
        summary: `${scheme}#${String(seq).padStart(3, '0')} 已套用到数据集 ${toDataset}${merged.rejected.length ? `（已清理 ${merged.rejected.length} 项失效条目）` : ''}`,
        outputs: [
          {path: designRel, kind: 'design'},
          {path: versionRel, kind: 'design-version'}
        ],
        data: {
          dryRun: false,
          scheme,
          seq,
          parent: sourceVersion.seq,
          fromDataset,
          toDataset,
          status: 'draft',
          uses: version.uses,
          applied: finalMerged.applied,
          dropped: merged.rejected,
          rejected: finalMerged.rejected,
          designFile: designRel,
          versionFile: versionRel
        }
      };
    }
  },
  {
    id: 'design.fork',
    version: '1.0.0',
    stage: 'design',
    title: '复制设计方案',
    description: '从某个方案的某一版抄一份，新方案从 001 重新开始，只记录来源。',
    params: [
      {key: 'from', label: '来源（方案#版本）', type: 'text', required: true},
      {key: 'scheme', label: '新方案 id', type: 'text', required: true}
    ],
    inputs: {version: 'space-design-version/v1'},
    outputs: {design: 'space-design/v1', version: 'space-design-version/v1'},
    sideEffects: ['write:data'],
    requires: [],
    idempotent: false,
    errors: [
      'E_EXEC_PARAM', 'E_DATA_SCHEMA', 'E_DATA_INVALID', 'E_DATA_REFERENCE',
      'E_STORE_CONFLICT', 'E_STORE_LOCK_REQUIRED', 'E_DATA_CONFIRM_REQUIRED', 'E_STORE_PATH', 'E_STORE_IO'
    ],
    async run(ctx, {from, scheme}) {
      const source = parseForkFrom(from);
      const sourceRel = relOf(() => designVersionFile(source.scheme, source.seq));
      if (!ctx.store.exists(sourceRel)) {
        throw fail('E_DATA_REFERENCE', `来源版本不存在：${source.scheme}#${source.seq}（${sourceRel}）`);
      }
      const sourceVersion = ctx.store.readJson(sourceRel);
      rejectProblems(validateDesignVersion(sourceVersion), sourceRel);

      // 版本文件可能没写 dataset（历史数据），退回来源方案的 design.json。
      const sourceDesignRel = relOf(() => designFile(source.scheme));
      const sourceDesign = ctx.store.exists(sourceDesignRel) ? ctx.store.readJson(sourceDesignRel) : null;
      const dataset = sourceVersion.dataset || sourceDesign?.dataset || null;
      if (!dataset) throw fail('E_DATA_REFERENCE', `来源版本未记录数据集：${source.scheme}#${source.seq}`);
      const dsRel = relOf(() => datasetFile(dataset));
      if (!ctx.store.exists(dsRel)) throw fail('E_DATA_REFERENCE', `数据集不存在：${dataset}（${dsRel}）`);

      const designRel = relOf(() => designFile(scheme));
      const versionRel = relOf(() => designVersionFile(scheme, 1));
      const design = emptyDesign({scheme, dataset});
      // 复制只记录来源：forkedFrom 指向抄自哪一版，parent 为 null——副本自己从 001 起链。
      // 这里不写任何 edge（role='fork' 的图投影由图内核 lane 负责），复制不传播失效。
      const version = designVersion({
        scheme,
        seq: 1,
        dataset,
        parent: null,
        forkedFrom: {scheme: source.scheme, seq: source.seq},
        status: 'draft',
        uses: sourceVersion.uses ?? [],
        payload: sourceVersion.payload ? structuredClone(sourceVersion.payload) : null,
        note: `复制自 ${source.scheme}#${String(source.seq).padStart(3, '0')}`
      });
      rejectProblems(validateDesignVersion(version), versionRel);
      design.versions.push(catalogEntry(version));
      rejectProblems(validateDesign(design), designRel);

      ctx.store.writeData(designRel, design, {baseHash: null, confirm: true});
      ctx.store.writeData(versionRel, version, {baseHash: null, confirm: true});

      return {
        summary: `${scheme}#001 复制自 ${source.scheme}#${String(source.seq).padStart(3, '0')}`,
        outputs: [
          {path: designRel, kind: 'design'},
          {path: versionRel, kind: 'design-version'}
        ],
        data: {scheme, seq: 1, dataset, forkedFrom: {scheme: source.scheme, seq: source.seq}, status: 'draft', uses: version.uses, versionFile: versionRel}
      };
    }
  },
  {
    id: 'design.confirm',
    version: '1.0.0',
    stage: 'design',
    title: '确认设计版本',
    description: '按状态机把草稿或已失效的版本改为已确认；含设计内容时执行定稿门禁检查。',
    params: [
      {key: 'scheme', label: '方案 id', type: 'text', required: true},
      {key: 'seq', label: '版本号', type: 'number', required: true}
    ],
    inputs: {version: 'space-design-version/v1'},
    outputs: {version: 'space-design-version/v1', design: 'space-design/v1'},
    sideEffects: ['write:data'],
    requires: [],
    idempotent: false,
    errors: [
      'E_EXEC_PARAM', 'E_DATA_SCHEMA', 'E_DATA_INVALID', 'E_DATA_REFERENCE', 'E_DATA_RULE',
      'E_STORE_CONFLICT', 'E_STORE_LOCK_REQUIRED', 'E_DATA_CONFIRM_REQUIRED', 'E_STORE_PATH', 'E_STORE_IO'
    ],
    async run(ctx, {scheme, seq}) {
      const targetSeq = Number(seq);
      const {version: current} = requireVersion(ctx, scheme, targetSeq);
      if (!canTransition(current.status, 'confirmed')) {
        throw fail('E_DATA_RULE', `状态机拒绝 ${current.status} → confirmed：${scheme}#${current.seq}`);
      }
      if (current.payload !== null) {
        const check = evaluateDesignVersion(ctx, {scheme, seq: current.seq});
        if (!check.passed) {
          const errors = check.issues.filter(i => i.severity === 'error');
          const first = errors[0];
          throw fail(
            'E_DATA_RULE',
            `定稿门禁未通过（${scheme}#${String(current.seq).padStart(3, '0')}）：${first?.message || '存在阻断错误'}`,
            {scheme, seq: current.seq, issues: check.issues, rejected: check.rejected, byRule: check.byRule}
          );
        }
      }
      const {rel, version} = await transition(ctx, {scheme, seq: targetSeq, to: 'confirmed'});
      return {
        summary: `${scheme}#${String(version.seq).padStart(3, '0')} 已确认`,
        outputs: [{path: rel, kind: 'design-version'}],
        data: {scheme, seq: version.seq, status: version.status}
      };
    }
  },
  {
    id: 'design.stale',
    version: '1.0.0',
    stage: 'design',
    title: '标记设计待复核',
    description: '上游变化后把已确认的版本标为待复核：只改状态，不删除、不自动重算。',
    params: [
      {key: 'scheme', label: '方案 id', type: 'text', required: true},
      {key: 'seq', label: '版本号', type: 'number', required: true}
    ],
    inputs: {version: 'space-design-version/v1'},
    outputs: {version: 'space-design-version/v1', design: 'space-design/v1'},
    sideEffects: ['write:data'],
    requires: [],
    idempotent: false,
    errors: [
      'E_EXEC_PARAM', 'E_DATA_SCHEMA', 'E_DATA_INVALID', 'E_DATA_REFERENCE', 'E_DATA_RULE',
      'E_STORE_CONFLICT', 'E_STORE_LOCK_REQUIRED', 'E_DATA_CONFIRM_REQUIRED', 'E_STORE_PATH', 'E_STORE_IO'
    ],
    async run(ctx, {scheme, seq}) {
      const {rel, version} = await transition(ctx, {scheme, seq, to: 'stale'});
      return {
        summary: `${scheme}#${String(version.seq).padStart(3, '0')} 待复核`,
        outputs: [{path: rel, kind: 'design-version'}],
        data: {scheme, seq: version.seq, status: version.status}
      };
    }
  }
];

// 'scheme#seq' 字符串与 {scheme, seq} 两种写法都接受；其它一律参数错误。
export function parseForkFrom(from) {
  if (from && typeof from === 'object' && !Array.isArray(from)) {
    const seq = Number(from.seq);
    if (typeof from.scheme !== 'string' || !from.scheme.trim()) throw fail('E_EXEC_PARAM', 'from 缺少 scheme');
    if (!Number.isInteger(seq) || seq < 1) throw fail('E_EXEC_PARAM', `from.seq 需为正整数：${from.seq}`);
    return {scheme: from.scheme.trim(), seq};
  }
  const m = /^([^#\s]+)#(\d+)$/.exec(String(from ?? '').trim());
  if (!m) throw fail('E_EXEC_PARAM', `from 需为「方案#版本」或 {scheme, seq}：${from}`);
  const seq = Number(m[2]);
  if (seq < 1) throw fail('E_EXEC_PARAM', `版本号需为正整数：${m[2]}`);
  return {scheme: m[1], seq};
}
