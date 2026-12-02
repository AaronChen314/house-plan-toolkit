// L4 宿主（工作台服务端）读模型层：谱系 / 版本合模 / 模型 / 构件差异四个只读聚合端点。
// 严格只读：只读盘与内存合模，绝不写任何项目文件。
import fs from 'node:fs';
import path from 'node:path';
import {canTransition, datasetFile, designFile, designVersionFile} from '../../contracts/graph.mjs';
import {currentVersion} from '../../contracts/datasets.mjs';
import {diffRecords, confirmationKey} from '../../domain/datasets.mjs';
import {classifyPayloadRisk, diffDesign, mergeDesign, payloadHashData} from '../../domain/design.mjs';
import {prepareModel, validateModel} from '../../domain/model.mjs';
import {checkCirculation, checkDemolition, checkOpenings, summarizeChecks} from '../../domain/checks.mjs';
import {sha256} from '../../store/atomic.mjs';
import {readEvents, registryFile} from '../../store/events.mjs';
import {
  HttpError,
  listSubdirs,
  modelRelFor,
  openValidProject,
  parsePositiveInt,
  readJsonInside,
  readJsonOptional,
  safeRel,
  scanOutputs,
  sendJson,
  summarizePayloadLightweight,
  floorSummariesOf
} from './shared.mjs';

// 谱系摘要缓存：以 (events 最新 seq, files.json mtime:size) 为失效键，未发生新写入时零磁盘重算。
const DESIGNS_CACHE_LIMIT = 4;
const designsCache = new Map();

function registryStampOf(dir) {
  try {
    const st = fs.statSync(registryFile(dir));
    return `${st.mtimeMs}:${st.size}`;
  } catch {
    return 'none';
  }
}

function buildDesigns(store) {
  const modelCache = new Map();
  const loadModelCached = (datasetId, dataset) => {
    if (modelCache.has(datasetId)) return modelCache.get(datasetId);
    const model = readJsonOptional(store, modelRelFor(datasetId, dataset));
    modelCache.set(datasetId, model);
    return model;
  };

  const datasets = [];
  const datasetMap = new Map();
  for (const id of listSubdirs(path.join(store.dir, 'data', 'datasets'))) {
    const ds = readJsonOptional(store, `data/datasets/${id}/dataset.json`);
    if (!ds) continue;
    datasetMap.set(id, ds);
    const model = loadModelCached(id, ds);
    const confirmedKeys = new Set((ds.confirmations || []).map(confirmationKey));
    const assumptions = Array.isArray(ds.assumptions) ? ds.assumptions : [];
    const marksDoc = readJsonOptional(store, `data/datasets/${id}/marks.json`);
    datasets.push({
      id: ds.id || id,
      status: ds.status || 'draft',
      createdAt: ds.createdAt || null,
      model: modelRelFor(id, ds),
      sourcesCount: Array.isArray(ds.sources) ? ds.sources.length : 0,
      assumptionsCount: assumptions.length,
      confirmationsCount: Array.isArray(ds.confirmations) ? ds.confirmations.length : 0,
      pendingConfirmations: assumptions.filter(a => !confirmedKeys.has(confirmationKey(a))).length,
      unrecognizedCount: (marksDoc?.marks || []).filter(m => m?.status === 'open').length,
      floors: floorSummariesOf(model)
    });
  }

  const schemes = [];
  for (const schemeId of listSubdirs(path.join(store.dir, 'data', 'designs'))) {
    const design = readJsonOptional(store, `data/designs/${schemeId}/design.json`);
    if (!design) continue;

    const catalogBySeq = new Map((design.versions || []).map(v => [v.seq, v]));
    const seqSet = new Set(catalogBySeq.keys());
    const versionsDir = path.join(store.dir, 'data', 'designs', schemeId, 'versions');
    if (fs.existsSync(versionsDir)) {
      for (const entry of fs.readdirSync(versionsDir)) {
        const m = /^(\d+)\.json$/.exec(entry);
        if (m) seqSet.add(Number(m[1]));
      }
    }
    const seqs = [...seqSet].filter(n => Number.isInteger(n) && n >= 1).sort((a, b) => a - b);

    const versions = [];
    for (const seq of seqs) {
      const cat = catalogBySeq.get(seq) || {};
      const ver = readJsonOptional(store, `data/designs/${schemeId}/versions/${String(seq).padStart(3, '0')}.json`);
      const datasetId = ver?.dataset || design.dataset || null;
      const ds = datasetId ? datasetMap.get(datasetId) || null : null;
      const baseModel = datasetId ? loadModelCached(datasetId, ds) : null;
      const payload = ver?.payload ?? null;
      let summary = '未做拆改';
      if (payload) {
        summary = baseModel
          ? mergeDesign(baseModel, payload, {confirmations: ds?.confirmations || []}).summary
          : summarizePayloadLightweight(payload);
      }
      const uses = Array.isArray(ver?.uses) ? ver.uses : [];
      versions.push({
        seq,
        parent: ver?.parent ?? null,
        forkedFrom: ver?.forkedFrom ?? cat.forkedFrom ?? null,
        status: ver?.status || cat.status || 'draft',
        actor: ver?.payload?.actor ?? ver?.actor ?? null,
        at: ver?.statusChangedAt || ver?.createdAt || cat.at || null,
        note: ver?.note ?? cat.note ?? '',
        uses,
        usesCount: uses.length,
        risk: classifyPayloadRisk(payload),
        summary
      });
    }

    schemes.push({
      scheme: design.scheme || schemeId,
      dataset: design.dataset || null,
      createdAt: design.createdAt || null,
      forkedFrom: versions[0]?.forkedFrom ?? null,
      versions
    });
  }

  return {
    project: {id: store.project?.id ?? null, name: store.project?.name ?? null},
    datasets,
    schemes,
    outputs: scanOutputs(store)
  };
}

// 1) GET /api/designs?project=
export function handleDesigns(store) {
  const seq = readEvents(store.dir, {limit: 1})[0]?.seq ?? 0;
  const registryStamp = registryStampOf(store.dir);
  const hit = designsCache.get(store.dir);
  if (hit && hit.seq === seq && hit.registryStamp === registryStamp) return hit.data;

  const data = buildDesigns(store);
  designsCache.set(store.dir, {seq, registryStamp, data});
  while (designsCache.size > DESIGNS_CACHE_LIMIT) designsCache.delete(designsCache.keys().next().value);
  return data;
}

function loadDesignVersionBundle(store, scheme, seqParam) {
  if (!scheme) throw new HttpError(400, '缺少 scheme');
  const designRel = safeRel(store, () => designFile(scheme), 'scheme');
  const design = readJsonInside(store, designRel, '设计方案');
  const seq = seqParam !== null ? seqParam : currentVersion(design)?.seq;
  if (!Number.isInteger(seq) || seq < 1) throw new HttpError(404, `方案 ${scheme} 尚无可用版本`);
  const versionRel = safeRel(store, () => designVersionFile(scheme, seq), '版本号');
  const version = readJsonInside(store, versionRel, '设计版本');
  const datasetId = version.dataset || design.dataset;
  if (!datasetId) throw new HttpError(400, `设计版本 ${scheme}#${seq} 未引用数据集`);
  const dsRel = safeRel(store, () => datasetFile(datasetId), 'dataset');
  const dataset = readJsonInside(store, dsRel, '数据集');
  const modelRel = modelRelFor(datasetId, dataset);
  const rawModel = readJsonInside(store, modelRel, '空间模型');
  return {design, designRel, version, versionRel, seq, dataset, dsRel, datasetId, rawModel, modelRel};
}

// 2) GET /api/design?project=&scheme=&seq=
export function handleDesign(store, url) {
  const scheme = url.searchParams.get('scheme');
  const seqParam = parsePositiveInt(url.searchParams.get('seq'), 'seq');
  const {design, version, seq, dataset, dsRel, rawModel, modelRel} =
    loadDesignVersionBundle(store, scheme, seqParam);

  const datasetHash = store.hashOf(dsRel);
  const modelHash = store.hashOf(modelRel);
  const payloadHash = version.payload ? sha256(payloadHashData(version.payload)) : null;

  const merged = mergeDesign(rawModel, version.payload, {confirmations: dataset.confirmations || []});
  const prepared = prepareModel(merged.model);
  const rejectedIssues = merged.rejected.map(item => ({
    severity: 'error',
    code: 'design-rejected',
    object: item.target || 'design',
    message: item.reason
  }));
  const checkMap = {
    model: validateModel(prepared),
    demolition: checkDemolition(prepared),
    openings: checkOpenings(prepared, {confirmations: dataset.confirmations || []}),
    circulation: checkCirculation(prepared),
    ...(rejectedIssues.length ? {design: {passed: false, issues: rejectedIssues}} : {})
  };
  const checks = summarizeChecks(checkMap);

  const confirmBlockers = [];
  const deliverBlockers = [];
  for (const err of checks.passed ? [] : checks.issues.filter(i => i.severity === 'error')) {
    confirmBlockers.push({
      gate: 'confirm',
      code: err.code || 'E_DATA_RULE',
      reason: err.code === 'design-rejected' ? 'design-rejected' : 'check-error',
      ...(err.rule ? {rule: err.rule} : {}),
      object: err.object || null,
      message: err.message
    });
  }

  // 结构属性未核实（unknown/缺失）的墙体不得直接定版拆改。
  const confirmedStructure = new Map();
  for (const c of dataset.confirmations || []) {
    if (c?.field === 'structure' && c.invalid !== true && c.value !== undefined) {
      confirmedStructure.set(String(c.object), c.value);
    }
  }
  const wallsById = new Map();
  for (const floor of rawModel.floors || []) {
    for (const w of floor.walls || []) {
      const id = String(w?.handle ?? w?.id ?? '');
      if (id) wallsById.set(id, w);
    }
  }
  for (const action of version.payload?.walls || []) {
    if (action?.action !== 'demolish') continue;
    const handle = String(action.handle ?? '');
    const wall = wallsById.get(handle);
    if (!wall) continue;
    if ((confirmedStructure.get(handle) ?? wall.structure ?? 'unknown') === 'unknown') {
      confirmBlockers.push({
        gate: 'confirm',
        code: 'E_DATA_CONFIRM_REQUIRED',
        reason: 'unconfirmed-structure',
        object: handle,
        message: `墙体 ${handle} 承重属性尚未核实确认（当前为 unknown）`
      });
    }
  }

  if (version.status !== 'confirmed' && !canTransition(version.status, 'confirmed')) {
    confirmBlockers.push({
      gate: 'confirm',
      code: 'E_DATA_RULE',
      reason: 'invalid-transition',
      object: `${scheme}#${seq}`,
      message: `当前状态 ${version.status} 不允许转为 confirmed`
    });
  }

  const allOutputs = scanOutputs(store);
  const inScope = (item) => item.scheme === scheme && item.seq === seq;
  const scopedOutputs = [
    ...allOutputs.docs.filter(inScope).map(d => ({category: 'doc', ...d})),
    ...allOutputs.renders.filter(inScope).map(r => ({category: 'render', ...r})),
    ...allOutputs.bundles.filter(inScope).map(b => ({category: 'bundle', ...b})),
    ...allOutputs.snapshots.filter(inScope).map(s => ({category: 'snapshot', ...s}))
  ];

  if (version.status !== 'confirmed') {
    deliverBlockers.push({
      gate: 'deliver',
      code: 'E_DATA_RULE',
      reason: 'version-not-confirmed',
      object: `${scheme}#${seq}`,
      message: `设计版本 ${scheme}#${String(seq).padStart(3, '0')} 尚未定版（当前状态：${version.status}）`
    });
  }
  for (const out of scopedOutputs) {
    if (out.category === 'doc' && out.status === 'stale') {
      deliverBlockers.push({
        gate: 'deliver',
        code: 'E_DATA_RULE',
        reason: 'doc-stale',
        docKind: out.kind,
        object: out.file,
        message: `交付图 ${out.kind} 已过期：${out.staleReason || '需重新生成'}`
      });
    }
  }

  const confirmable = confirmBlockers.length === 0;
  return {
    design,
    version,
    baseHash: {datasetHash, modelHash, payloadHash},
    merge: {applied: merged.applied, rejected: merged.rejected, summary: merged.summary, risk: merged.risk},
    checks,
    gate: {confirmable, deliverable: confirmable && deliverBlockers.length === 0, blockers: [...confirmBlockers, ...deliverBlockers]},
    outputs: scopedOutputs
  };
}

// 聚合置信度映射（components.json + dataset.traces），并从返回模型本体剥离 confidence 字段。
function collectConfidenceAndStripModel(store, dataset, model) {
  const confidence = {};
  const components = readJsonOptional(store, 'data/cad/components.json');
  if (components && typeof components === 'object') {
    const assignments = components.assignments || {};
    for (const [handle, entry] of Object.entries(assignments)) {
      if (!entry || typeof entry !== 'object') continue;
      confidence[handle] = {
        confidence: Number.isFinite(entry.confidence) ? entry.confidence : null,
        provenance: entry.provenance || null,
        sourceCount: 1
      };
    }
    for (const [iid, inst] of Object.entries(components.instances || {})) {
      if (!inst || typeof inst !== 'object') continue;
      const members = Array.isArray(inst.members) ? inst.members : [];
      const scores = members.map(m => assignments[m]?.confidence).filter(Number.isFinite);
      confidence[iid] = {
        confidence: scores.length ? Math.min(...scores) : null,
        provenance: members.map(m => assignments[m]?.provenance).find(Boolean) || null,
        sourceCount: members.length
      };
    }
  }

  for (const trace of Array.isArray(dataset?.traces) ? dataset.traces : []) {
    for (const item of Array.isArray(trace?.items) ? trace.items : []) {
      const handle = item?.replaceHandle || item?.handle || null;
      if (!handle) continue;
      const sourceCount = Array.isArray(item.sourceHandles) ? item.sourceHandles.length : 0;
      confidence[handle] = {
        confidence: Number.isFinite(item.confidence) ? item.confidence : (confidence[handle]?.confidence ?? null),
        provenance: item.provenance || confidence[handle]?.provenance || 'manual',
        sourceCount: sourceCount || (confidence[handle]?.sourceCount ?? 0)
      };
    }
  }

  for (const floor of Array.isArray(model?.floors) ? model.floors : []) {
    for (const key of ['walls', 'columns', 'doors', 'windowOpenings', 'furniture', 'rooms', 'trace']) {
      for (const item of Array.isArray(floor?.[key]) ? floor[key] : []) {
        if (!item || typeof item !== 'object') continue;
        const handle = item.handle ?? item.id ?? null;
        if (handle && (item.confidence !== undefined || (Array.isArray(item.sourceHandles) && item.sourceHandles.length))) {
          const prev = confidence[handle];
          confidence[handle] = {
            confidence: Number.isFinite(item.confidence) ? item.confidence : (prev?.confidence ?? null),
            provenance: item.provenance || prev?.provenance || null,
            sourceCount: Array.isArray(item.sourceHandles) && item.sourceHandles.length
              ? item.sourceHandles.length
              : (prev?.sourceCount ?? 0)
          };
        }
        if ('confidence' in item) delete item.confidence;
      }
    }
  }

  return confidence;
}

function modelHeader(workingModel, datasetId, mergedFrom) {
  return {
    schema: workingModel.schema,
    projectId: workingModel.projectId ?? null,
    name: workingModel.name ?? null,
    units: workingModel.units ?? 'mm',
    defaults: workingModel.defaults ?? {},
    view: workingModel.view ?? {},
    datasetId,
    mergedFrom
  };
}

// 3) GET /api/model?project=&dataset=&floor=&scheme=&seq=
export function handleModel(store, url) {
  let datasetId = url.searchParams.get('dataset');
  const scheme = url.searchParams.get('scheme');
  const seqParam = parsePositiveInt(url.searchParams.get('seq'), 'seq');
  const floorId = url.searchParams.get('floor');
  if (!datasetId && !scheme) throw new HttpError(400, '缺少 dataset 或 scheme');

  let version = null;
  let resolvedSeq = null;
  if (scheme) {
    const designRel = safeRel(store, () => designFile(scheme), 'scheme');
    const design = readJsonInside(store, designRel, '设计方案');
    resolvedSeq = seqParam !== null ? seqParam : currentVersion(design)?.seq;
    if (!Number.isInteger(resolvedSeq) || resolvedSeq < 1) throw new HttpError(404, `方案 ${scheme} 尚无可用版本`);
    const versionRel = safeRel(store, () => designVersionFile(scheme, resolvedSeq), '版本号');
    version = readJsonInside(store, versionRel, '设计版本');
    if (!datasetId) datasetId = version.dataset || design.dataset;
  }

  const dsRel = safeRel(store, () => datasetFile(datasetId), 'dataset');
  const dataset = readJsonInside(store, dsRel, '数据集');
  const rawModel = readJsonInside(store, modelRelFor(datasetId, dataset), '空间模型');

  let workingModel;
  let mergedFrom = null;
  let cameras = [];
  if (version) {
    const merged = mergeDesign(rawModel, version.payload, {confirmations: dataset.confirmations || []});
    workingModel = merged.model;
    mergedFrom = {
      scheme,
      seq: resolvedSeq,
      status: version.status,
      summary: merged.summary,
      risk: merged.risk,
      applied: merged.applied.length,
      rejected: merged.rejected.length
    };
    cameras = Array.isArray(version.payload?.cameras) ? version.payload.cameras : [];
  } else {
    workingModel = structuredClone(rawModel);
  }

  const confidence = collectConfidenceAndStripModel(store, dataset, workingModel);
  const floors = floorSummariesOf(workingModel);
  const header = modelHeader(workingModel, datasetId, mergedFrom);

  if (floorId) {
    const targetFloor = (workingModel.floors || []).find(f => f && f.id === floorId);
    if (!targetFloor) throw new HttpError(404, `楼层不存在：${floorId}`);
    return {...header, floors, floor: targetFloor, confidence, cameras};
  }
  return {...header, floors, model: workingModel, confidence, cameras};
}

function parseDiffRef(raw, label) {
  if (typeof raw !== 'string' || !raw.trim()) throw new HttpError(400, `缺少 ${label}`);
  const text = raw.trim();
  if (text.startsWith('dataset:')) {
    const id = text.slice('dataset:'.length);
    if (!id) throw new HttpError(400, `${label} 缺少数据集 id`);
    return {kind: 'dataset', id};
  }
  const m = /^([^:#\s]+)[:#](\d+)$/.exec(text);
  if (!m) throw new HttpError(400, `${label} 格式非法（期望 scheme:seq 或 dataset:id）：${raw}`);
  const seq = Number(m[2]);
  if (!Number.isSafeInteger(seq) || seq < 1) throw new HttpError(400, `${label} 版本号需为正整数：${raw}`);
  return {kind: 'design', scheme: m[1], seq};
}

function modelComponentMap(model) {
  const map = new Map();
  for (const floor of Array.isArray(model?.floors) ? model.floors : []) {
    for (const key of ['walls', 'columns', 'doors', 'windowOpenings', 'furniture', 'rooms', 'trace']) {
      for (const item of Array.isArray(floor?.[key]) ? floor[key] : []) {
        const id = item?.handle ?? item?.id ?? null;
        if (id) map.set(`${floor.id}:${key}:${id}`, {floor: floor.id, kind: key, id: String(id), item});
      }
    }
  }
  return map;
}

function compareModelComponents(leftModel, rightModel) {
  const left = modelComponentMap(leftModel);
  const right = modelComponentMap(rightModel);
  return {
    added: [...right.keys()].filter(k => !left.has(k)).sort(),
    removed: [...left.keys()].filter(k => !right.has(k)).sort(),
    changed: [...left.keys()]
      .filter(k => right.has(k) && JSON.stringify(left.get(k).item) !== JSON.stringify(right.get(k).item))
      .sort()
  };
}

// 4) GET /api/diff?project=&left=&right=
export function handleDiff(store, url) {
  const leftRef = parseDiffRef(url.searchParams.get('left'), 'left');
  const rightRef = parseDiffRef(url.searchParams.get('right'), 'right');
  if (leftRef.kind !== rightRef.kind) throw new HttpError(400, 'left 与 right 必须同为方案版本或同为数据集');

  if (leftRef.kind === 'dataset') {
    const leftDsRel = safeRel(store, () => datasetFile(leftRef.id), 'left dataset');
    const rightDsRel = safeRel(store, () => datasetFile(rightRef.id), 'right dataset');
    const leftDs = readJsonInside(store, leftDsRel, '左侧数据集');
    const rightDs = readJsonInside(store, rightDsRel, '右侧数据集');
    const leftModel = readJsonOptional(store, modelRelFor(leftRef.id, leftDs));
    const rightModel = readJsonOptional(store, modelRelFor(rightRef.id, rightDs));
    const both = leftModel && rightModel;
    return {
      kind: 'dataset',
      left: {dataset: leftRef.id, file: leftDsRel},
      right: {dataset: rightRef.id, file: rightDsRel},
      records: diffRecords(leftDs, rightDs),
      components: both ? compareModelComponents(leftModel, rightModel) : {added: [], removed: [], changed: []},
      metricsDiff: both ? diffDesign(leftModel, rightModel, null, null).metricsDiff : null
    };
  }

  const leftBundle = loadDesignVersionBundle(store, leftRef.scheme, leftRef.seq);
  const rightBundle = loadDesignVersionBundle(store, rightRef.scheme, rightRef.seq);
  const leftMerged = mergeDesign(leftBundle.rawModel, leftBundle.version.payload, {confirmations: leftBundle.dataset.confirmations || []});
  const rightMerged = mergeDesign(rightBundle.rawModel, rightBundle.version.payload, {confirmations: rightBundle.dataset.confirmations || []});
  const diff = diffDesign(leftMerged.model, rightMerged.model, leftBundle.version.payload, rightBundle.version.payload);

  return {
    kind: 'design',
    left: {
      scheme: leftRef.scheme,
      seq: leftRef.seq,
      dataset: leftBundle.datasetId,
      status: leftBundle.version.status,
      risk: leftMerged.risk,
      summary: leftMerged.summary
    },
    right: {
      scheme: rightRef.scheme,
      seq: rightRef.seq,
      dataset: rightBundle.datasetId,
      status: rightBundle.version.status,
      risk: rightMerged.risk,
      summary: rightMerged.summary
    },
    payloadDiff: diff.payloadDiff,
    metricsDiff: diff.metricsDiff
  };
}

const MODEL_ROUTES = new Map([
  ['/api/designs', (store) => handleDesigns(store)],
  ['/api/design', (store, url) => handleDesign(store, url)],
  ['/api/model', (store, url) => handleModel(store, url)],
  ['/api/diff', (store, url) => handleDiff(store, url)]
]);

// 统一路由入口：命中返回 true，未命中返回 false 交由 index.mjs 继续分发。
export function handleReadModel(req, res, url) {
  const route = MODEL_ROUTES.get(url.pathname);
  if (!route) return false;
  if (req.method !== 'GET') return false;
  try {
    sendJson(res, 200, route(openValidProject(url.searchParams.get('project')), url));
  } catch (e) {
    if (e instanceof HttpError) sendJson(res, e.status, {error: e.message, ...(e.detail || {})});
    else sendJson(res, 500, {error: e?.message || '内部错误'});
  }
  return true;
}
