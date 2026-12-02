// L4 宿主：工作台只读聚合端点与原生 SSE 实时流。
// 严格只读：绝不写任何项目文件，写操作一律走 POST /api/run 调已注册能力。
import fs from 'node:fs';
import path from 'node:path';
import {resolveInside} from '../capabilities/context.mjs';
import {canTransition, datasetFile, designFile, designVersionFile} from '../contracts/graph.mjs';
import {currentVersion} from '../contracts/datasets.mjs';
import {diffRecords, confirmationKey} from '../domain/datasets.mjs';
import {classifyPayloadRisk, diffDesign, mergeDesign, payloadHashData} from '../domain/design.mjs';
import {prepareModel, validateModel} from '../domain/model.mjs';
import {resolveLevels} from '../domain/levels.mjs';
import {checkCirculation, checkDemolition, checkOpenings, summarizeChecks} from '../domain/checks.mjs';
import {withStaleness} from '../domain/documents.mjs';
import {sha256} from '../store/atomic.mjs';
import {readManifest} from '../store/documents.mjs';
import {eventFile, jobStreamFile, lockState, readEvents, readEventsAfter} from '../store/events.mjs';
import {openStore} from '../store/index.mjs';

class HttpError extends Error {
  constructor(status, message, detail) {
    super(message);
    this.status = status;
    this.detail = detail;
  }
}

function sendJson(res, status, data) {
  res.writeHead(status, {'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store'});
  res.end(JSON.stringify(data));
}

function openValidProject(projectParam) {
  if (typeof projectParam !== 'string' || !projectParam.trim()) {
    throw new HttpError(400, '缺少 project');
  }
  const abs = path.resolve(projectParam);
  if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) {
    throw new HttpError(404, `项目文件不存在：${projectParam}`);
  }
  try {
    return openStore(abs);
  } catch (e) {
    const status = e?.code === 'E_STORE_PROJECT' ? 404 : 400;
    throw new HttpError(status, e.message || '项目文件不合法', {code: e?.code || 'E_EXEC_PARAM'});
  }
}

function safeRel(store, fn, label) {
  let rel;
  try {
    rel = fn();
  } catch (e) {
    throw new HttpError(400, e.message || `非法的${label}`);
  }
  try {
    resolveInside(store.dir, rel);
  } catch (e) {
    throw new HttpError(400, e.message || `路径越界：${rel}`);
  }
  return rel;
}

function readJsonInside(store, rel, label) {
  let abs;
  try {
    abs = resolveInside(store.dir, rel);
  } catch (e) {
    throw new HttpError(400, e.message || `路径越界：${rel}`);
  }
  if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) {
    throw new HttpError(404, `${label}不存在：${rel}`);
  }
  try {
    return JSON.parse(fs.readFileSync(abs, 'utf8'));
  } catch (e) {
    throw new HttpError(400, `${label}无法解析：${e.message}`);
  }
}

function readJsonOptional(store, rel) {
  try {
    const abs = resolveInside(store.dir, rel);
    if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) return null;
    return JSON.parse(fs.readFileSync(abs, 'utf8'));
  } catch {
    return null;
  }
}

function parsePositiveInt(raw, label) {
  if (raw === null || raw === undefined || raw === '') return null;
  const text = String(raw).trim();
  if (!/^\d+$/.test(text)) throw new HttpError(400, `${label}需为正整数：${raw}`);
  const n = Number(text);
  if (!Number.isSafeInteger(n) || n < 1) throw new HttpError(400, `${label}需为正整数：${raw}`);
  return n;
}

function listSubdirs(dir) {
  if (!fs.existsSync(dir)) return [];
  try {
    return fs.readdirSync(dir, {withFileTypes: true})
      .filter(e => e.isDirectory())
      .map(e => e.name)
      .sort();
  } catch {
    return [];
  }
}

function walkRelFiles(baseDir, rootDir = baseDir, out = []) {
  if (!fs.existsSync(baseDir)) return out;
  let entries;
  try {
    entries = fs.readdirSync(baseDir, {withFileTypes: true});
  } catch {
    return out;
  }
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    const abs = path.join(baseDir, entry.name);
    if (entry.isDirectory()) walkRelFiles(abs, rootDir, out);
    else if (entry.isFile()) out.push(path.relative(rootDir, abs).split(path.sep).join('/'));
  }
  return out;
}

function modelRelFor(datasetId, dataset) {
  return dataset?.model || `data/datasets/${datasetId}/model.json`;
}

function floorSummariesOf(model) {
  if (!model || !Array.isArray(model.floors)) return [];
  let resolved = null;
  try {
    const prepared = prepareModel(model);
    resolved = resolveLevels(prepared);
  } catch {}
  return model.floors.map(f => ({
    id: f.id,
    name: f.name || f.id,
    levels: resolved?.byId?.[f.id] || {
      elevation: f.elevation ?? null,
      clearHeight: f.clearHeight ?? null,
      wallHeight: f.wallHeight ?? null,
      slab: f.slabThickness ?? model?.defaults?.slab ?? null
    },
    counts: {
      walls: Array.isArray(f.walls) ? f.walls.length : 0,
      columns: Array.isArray(f.columns) ? f.columns.length : 0,
      doors: Array.isArray(f.doors) ? f.doors.length : 0,
      windows: Array.isArray(f.windowOpenings) ? f.windowOpenings.length : 0,
      furniture: Array.isArray(f.furniture) ? f.furniture.length : 0,
      rooms: Array.isArray(f.rooms) ? f.rooms.length : 0
    }
  }));
}

function liveDocStatus(store, record) {
  const reasons = [];
  const actual = store.exists(record.file) ? store.hashOf(record.file) : null;
  if (actual === null) reasons.push('产物文件缺失');
  else if (actual !== record.sha256) reasons.push('产物哈希与记录不一致');

  const live = {};
  if (record.inputs?.design?.scheme && Number.isInteger(record.inputs?.design?.seq)) {
    try {
      const vRel = designVersionFile(record.inputs.design.scheme, record.inputs.design.seq);
      if (store.exists(vRel)) {
        const ver = store.readJson(vRel);
        live.design = {sha256: store.hashOf(vRel), status: ver?.status};
      } else {
        reasons.push('设计版本文件缺失');
      }
    } catch {
      reasons.push('设计版本路径不合法');
    }
  }
  if (record.inputs?.dataset?.id) {
    try {
      const dsRel = datasetFile(record.inputs.dataset.id);
      if (store.exists(dsRel)) {
        const ds = store.readJson(dsRel);
        live.dataset = {sha256: store.hashOf(dsRel)};
        live.confirmations = ds?.confirmations || [];
      } else {
        reasons.push('数据集文件缺失');
      }
    } catch {
      reasons.push('数据集路径不合法');
    }
  }
  if (record.inputs?.model?.file && store.exists(record.inputs.model.file)) {
    live.model = {sha256: store.hashOf(record.inputs.model.file)};
  }

  const checked = withStaleness(record, live);
  const all = [...reasons, ...(checked.staleReason ? [checked.staleReason] : [])];
  return all.length
    ? {status: 'stale', staleReason: all.join('；')}
    : {status: 'generated', staleReason: null};
}

function scanOutputs(store) {
  const manifest = readManifest(store);
  const docs = Object.entries(manifest.docs || {}).map(([key, record]) => {
    const live = liveDocStatus(store, record);
    return {
      key,
      kind: record.kind,
      title: record.title || record.kind,
      file: record.file,
      sha256: record.sha256,
      bytes: record.bytes,
      status: live.status,
      staleReason: live.staleReason,
      scheme: record.inputs?.design?.scheme ?? null,
      seq: record.inputs?.design?.seq ?? null,
      dataset: record.inputs?.dataset?.id ?? null,
      generatedAt: record.generatedAt ?? null
    };
  });

  const renders = [];
  const referencedRenderFiles = new Set();
  const renderRoot = path.join(store.dir, 'output', 'render');
  const renderRels = walkRelFiles(renderRoot, store.dir);
  for (const rel of renderRels) {
    if (!rel.endsWith('.json')) continue;
    const rec = readJsonOptional(store, rel);
    if (!rec || rec.schema !== 'space-render/v1') continue;
    if (rec.file) referencedRenderFiles.add(rec.file);
    renders.push({
      kind: rec.kind || 'render',
      file: rec.file || null,
      recordFile: rel,
      sha256: rec.sha256 || null,
      bytes: rec.bytes ?? null,
      scheme: rec.inputs?.design?.scheme ?? null,
      seq: rec.inputs?.design?.seq ?? null,
      dataset: rec.inputs?.dataset?.id ?? null,
      camera: rec.camera || null,
      style: rec.style || null,
      deterministic: rec.deterministic === true
    });
  }
  for (const rel of renderRels) {
    if (rel.endsWith('.json') || referencedRenderFiles.has(rel)) continue;
    if (!/\.(svg|png|jpe?g|webp)$/i.test(rel)) continue;
    const parts = rel.split('/');
    renders.push({
      kind: parts[2] || 'render',
      file: rel,
      recordFile: null,
      sha256: null,
      bytes: null,
      scheme: null,
      seq: null,
      dataset: null,
      camera: null,
      style: null,
      deterministic: false
    });
  }

  const bundles = [];
  const bundleRoot = path.join(store.dir, 'output', 'bundle');
  for (const name of listSubdirs(bundleRoot)) {
    const manifestRel = `output/bundle/${name}/manifest.json`;
    const rec = readJsonOptional(store, manifestRel);
    if (!rec) continue;
    bundles.push({
      name: rec.name || name,
      dir: `output/bundle/${name}`,
      manifest: manifestRel,
      index: `output/bundle/${name}/index.html`,
      scheme: rec.design?.scheme ?? null,
      seq: rec.design?.seq ?? null,
      files: Array.isArray(rec.entries) ? rec.entries.length : 0,
      createdAt: rec.createdAt ?? null
    });
  }

  const snapshots = [];
  const snapRoot = path.join(store.dir, 'output', 'snapshot');
  if (fs.existsSync(snapRoot)) {
    for (const rel of walkRelFiles(snapRoot, store.dir)) {
      if (!rel.endsWith('.json')) continue;
      const rec = readJsonOptional(store, rel);
      if (!rec) continue;
      snapshots.push({
        name: rec.name || path.basename(rel, '.json'),
        file: rec.file || rel.replace(/\.json$/, '.html'),
        record: rel,
        bytes: rec.bytes ?? null,
        scheme: rec.design?.scheme ?? null,
        seq: rec.design?.seq ?? null,
        createdAt: rec.createdAt ?? null
      });
    }
  }

  return {docs, renders, bundles, snapshots};
}

function summarizePayloadLightweight(payload) {
  if (!payload || typeof payload !== 'object') return '未做拆改';
  const parts = [];
  const demolish = (payload.walls || []).filter(w => w?.action === 'demolish').length;
  const openings = (payload.openings || []).length;
  const additions = (payload.additions || []).length;
  const rooms = (payload.rooms || []).length;
  const furniture = (payload.furniture || []).length;
  if (demolish) parts.push(`拆除 ${demolish} 面墙`);
  if (openings) parts.push(`调整 ${openings} 处门窗洞口`);
  if (additions) parts.push(`新增 ${additions} 项构件`);
  if (rooms) parts.push(`调整 ${rooms} 个房间`);
  if (furniture) parts.push(`家具变动 ${furniture} 项`);
  return parts.length ? parts.join(' · ') : '未做拆改';
}

// 1) GET /api/designs?project=
function handleDesigns(store) {
  const modelCache = new Map();
  const loadModelCached = (datasetId, dataset) => {
    if (modelCache.has(datasetId)) return modelCache.get(datasetId);
    const rel = modelRelFor(datasetId, dataset);
    const model = readJsonOptional(store, rel);
    modelCache.set(datasetId, model);
    return model;
  };

  const datasets = [];
  const datasetMap = new Map();
  const dsRoot = path.join(store.dir, 'data', 'datasets');
  for (const id of listSubdirs(dsRoot)) {
    const dsRel = `data/datasets/${id}/dataset.json`;
    const ds = readJsonOptional(store, dsRel);
    if (!ds) continue;
    datasetMap.set(id, ds);
    const model = loadModelCached(id, ds);
    const confirmedKeys = new Set((ds.confirmations || []).map(confirmationKey));
    const assumptions = Array.isArray(ds.assumptions) ? ds.assumptions : [];
    const pendingConfirmations = assumptions.filter(a => !confirmedKeys.has(confirmationKey(a))).length;
    const marksDoc = readJsonOptional(store, `data/datasets/${id}/marks.json`);
    const unrecognizedCount = (marksDoc?.marks || []).filter(m => m?.status === 'open').length;

    datasets.push({
      id: ds.id || id,
      status: ds.status || 'draft',
      createdAt: ds.createdAt || null,
      model: modelRelFor(id, ds),
      sourcesCount: Array.isArray(ds.sources) ? ds.sources.length : 0,
      assumptionsCount: assumptions.length,
      confirmationsCount: Array.isArray(ds.confirmations) ? ds.confirmations.length : 0,
      pendingConfirmations,
      unrecognizedCount,
      floors: floorSummariesOf(model)
    });
  }

  const schemes = [];
  const designRoot = path.join(store.dir, 'data', 'designs');
  for (const schemeId of listSubdirs(designRoot)) {
    const designRel = `data/designs/${schemeId}/design.json`;
    const design = readJsonOptional(store, designRel);
    if (!design) continue;

    const versionsDir = path.join(store.dir, 'data', 'designs', schemeId, 'versions');
    const catalogBySeq = new Map((design.versions || []).map(v => [v.seq, v]));
    const seqSet = new Set(catalogBySeq.keys());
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
      const verRel = `data/designs/${schemeId}/versions/${String(seq).padStart(3, '0')}.json`;
      const ver = readJsonOptional(store, verRel);
      const datasetId = ver?.dataset || design.dataset || null;
      const ds = datasetId ? datasetMap.get(datasetId) || null : null;
      const baseModel = datasetId ? loadModelCached(datasetId, ds) : null;
      const payload = ver?.payload ?? null;
      const risk = classifyPayloadRisk(payload);
      let summary = '未做拆改';
      if (payload) {
        if (baseModel) {
          summary = mergeDesign(baseModel, payload, {confirmations: ds?.confirmations || []}).summary;
        } else {
          summary = summarizePayloadLightweight(payload);
        }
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
        risk,
        summary
      });
    }

    const firstFork = versions[0]?.forkedFrom ?? null;
    schemes.push({
      scheme: design.scheme || schemeId,
      dataset: design.dataset || null,
      createdAt: design.createdAt || null,
      forkedFrom: firstFork,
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

function loadDesignVersionBundle(store, scheme, seqParam) {
  if (!scheme) throw new HttpError(400, '缺少 scheme');
  const designRel = safeRel(store, () => designFile(scheme), 'scheme');
  const design = readJsonInside(store, designRel, '设计方案');
  const seq = seqParam !== null ? seqParam : currentVersion(design)?.seq;
  if (!Number.isInteger(seq) || seq < 1) {
    throw new HttpError(404, `方案 ${scheme} 尚无可用版本`);
  }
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
function handleDesign(store, url) {
  const scheme = url.searchParams.get('scheme');
  const seqParam = parsePositiveInt(url.searchParams.get('seq'), 'seq');
  const {design, version, seq, dataset, dsRel, rawModel, modelRel} = loadDesignVersionBundle(store, scheme, seqParam);

  const datasetHash = store.hashOf(dsRel);
  const modelHash = store.hashOf(modelRel);
  const payloadHash = version.payload ? sha256(payloadHashData(version.payload)) : null;

  const merged = mergeDesign(rawModel, version.payload, {confirmations: dataset.confirmations || []});
  const prepared = prepareModel(merged.model);
  const modelReport = validateModel(prepared);
  const demolitionReport = checkDemolition(prepared);
  const openingsReport = checkOpenings(prepared, {confirmations: dataset.confirmations || []});
  const circulationReport = checkCirculation(prepared);
  const rejectedIssues = merged.rejected.map(item => ({
    severity: 'error',
    code: 'design-rejected',
    object: item.target || 'design',
    message: item.reason
  }));
  const checkMap = {
    model: modelReport,
    demolition: demolitionReport,
    openings: openingsReport,
    circulation: circulationReport,
    ...(rejectedIssues.length ? {design: {passed: false, issues: rejectedIssues}} : {})
  };
  const checks = summarizeChecks(checkMap);

  const confirmBlockers = [];
  const deliverBlockers = [];

  if (!checks.passed) {
    const errors = checks.issues.filter(i => i.severity === 'error');
    for (const err of errors) {
      confirmBlockers.push({
        gate: 'confirm',
        code: err.code || 'E_DATA_RULE',
        reason: err.code === 'design-rejected' ? 'design-rejected' : 'check-error',
        ...(err.rule ? {rule: err.rule} : {}),
        object: err.object || null,
        message: err.message
      });
    }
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
    const effectiveStructure = confirmedStructure.get(handle) ?? wall.structure ?? 'unknown';
    if (effectiveStructure === 'unknown') {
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
  const scopedOutputs = [
    ...allOutputs.docs.filter(d => d.scheme === scheme && d.seq === seq).map(d => ({category: 'doc', ...d})),
    ...allOutputs.renders.filter(r => r.scheme === scheme && r.seq === seq).map(r => ({category: 'render', ...r})),
    ...allOutputs.bundles.filter(b => b.scheme === scheme && b.seq === seq).map(b => ({category: 'bundle', ...b})),
    ...allOutputs.snapshots.filter(s => s.scheme === scheme && s.seq === seq).map(s => ({category: 'snapshot', ...s}))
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
  const deliverable = confirmable && deliverBlockers.length === 0;

  return {
    design,
    version,
    baseHash: {datasetHash, modelHash, payloadHash},
    merge: {
      applied: merged.applied,
      rejected: merged.rejected,
      summary: merged.summary,
      risk: merged.risk
    },
    checks,
    gate: {
      confirmable,
      deliverable,
      blockers: [...confirmBlockers, ...deliverBlockers]
    },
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
    const instances = components.instances || {};
    for (const [iid, inst] of Object.entries(instances)) {
      if (!inst || typeof inst !== 'object') continue;
      const members = Array.isArray(inst.members) ? inst.members : [];
      const scores = members.map(m => assignments[m]?.confidence).filter(Number.isFinite);
      const prov = members.map(m => assignments[m]?.provenance).find(Boolean) || null;
      confidence[iid] = {
        confidence: scores.length ? Math.min(...scores) : null,
        provenance: prov,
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

// 3) GET /api/model?project=&dataset=&floor=&scheme=&seq=
function handleModel(store, url) {
  let datasetId = url.searchParams.get('dataset');
  const scheme = url.searchParams.get('scheme');
  const seqParam = parsePositiveInt(url.searchParams.get('seq'), 'seq');
  const floorId = url.searchParams.get('floor');

  if (!datasetId && !scheme) {
    throw new HttpError(400, '缺少 dataset 或 scheme');
  }

  let version = null;
  let resolvedSeq = null;
  if (scheme) {
    const designRel = safeRel(store, () => designFile(scheme), 'scheme');
    const design = readJsonInside(store, designRel, '设计方案');
    resolvedSeq = seqParam !== null ? seqParam : currentVersion(design)?.seq;
    if (!Number.isInteger(resolvedSeq) || resolvedSeq < 1) {
      throw new HttpError(404, `方案 ${scheme} 尚无可用版本`);
    }
    const versionRel = safeRel(store, () => designVersionFile(scheme, resolvedSeq), '版本号');
    version = readJsonInside(store, versionRel, '设计版本');
    if (!datasetId) datasetId = version.dataset || design.dataset;
  }

  const dsRel = safeRel(store, () => datasetFile(datasetId), 'dataset');
  const dataset = readJsonInside(store, dsRel, '数据集');
  const modelRel = modelRelFor(datasetId, dataset);
  const rawModel = readJsonInside(store, modelRel, '空间模型');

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

  if (floorId) {
    const targetFloor = (workingModel.floors || []).find(f => f && f.id === floorId);
    if (!targetFloor) throw new HttpError(404, `楼层不存在：${floorId}`);
    return {
      schema: workingModel.schema,
      projectId: workingModel.projectId ?? null,
      name: workingModel.name ?? null,
      units: workingModel.units ?? 'mm',
      defaults: workingModel.defaults ?? {},
      view: workingModel.view ?? {},
      datasetId,
      mergedFrom,
      floors,
      floor: targetFloor,
      confidence,
      cameras
    };
  }

  return {
    schema: workingModel.schema,
    projectId: workingModel.projectId ?? null,
    name: workingModel.name ?? null,
    units: workingModel.units ?? 'mm',
    defaults: workingModel.defaults ?? {},
    view: workingModel.view ?? {},
    datasetId,
    mergedFrom,
    floors,
    model: workingModel,
    confidence,
    cameras
  };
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
        if (!id) continue;
        map.set(`${floor.id}:${key}:${id}`, {floor: floor.id, kind: key, id: String(id), item});
      }
    }
  }
  return map;
}

function compareModelComponents(leftModel, rightModel) {
  const left = modelComponentMap(leftModel);
  const right = modelComponentMap(rightModel);
  const added = [...right.keys()].filter(k => !left.has(k)).sort();
  const removed = [...left.keys()].filter(k => !right.has(k)).sort();
  const changed = [...left.keys()]
    .filter(k => right.has(k) && JSON.stringify(left.get(k).item) !== JSON.stringify(right.get(k).item))
    .sort();
  return {added, removed, changed};
}

// 4) GET /api/diff?project=&left=&right=
function handleDiff(store, url) {
  const leftRef = parseDiffRef(url.searchParams.get('left'), 'left');
  const rightRef = parseDiffRef(url.searchParams.get('right'), 'right');
  if (leftRef.kind !== rightRef.kind) {
    throw new HttpError(400, 'left 与 right 必须同为方案版本或同为数据集');
  }

  if (leftRef.kind === 'dataset') {
    const leftDsRel = safeRel(store, () => datasetFile(leftRef.id), 'left dataset');
    const rightDsRel = safeRel(store, () => datasetFile(rightRef.id), 'right dataset');
    const leftDs = readJsonInside(store, leftDsRel, '左侧数据集');
    const rightDs = readJsonInside(store, rightDsRel, '右侧数据集');
    const records = diffRecords(leftDs, rightDs);
    const leftModel = readJsonOptional(store, modelRelFor(leftRef.id, leftDs));
    const rightModel = readJsonOptional(store, modelRelFor(rightRef.id, rightDs));
    const components = leftModel && rightModel
      ? compareModelComponents(leftModel, rightModel)
      : {added: [], removed: [], changed: []};
    const metricsDiff = leftModel && rightModel
      ? diffDesign(leftModel, rightModel, null, null).metricsDiff
      : null;

    return {
      kind: 'dataset',
      left: {dataset: leftRef.id, file: leftDsRel},
      right: {dataset: rightRef.id, file: rightDsRel},
      records,
      components,
      metricsDiff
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

// 尾部按字节偏移增量读取完整 JSON 行；文件被截断时自动归零重读。
function readNewLines(file, offset) {
  let size;
  try {
    size = fs.statSync(file).size;
  } catch {
    return {nextOffset: 0, records: []};
  }
  const start = size < offset ? 0 : offset;
  if (size <= start) return {nextOffset: start, records: []};
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const buf = Buffer.alloc(size - start);
    const bytesRead = fs.readSync(fd, buf, 0, buf.length, start);
    fs.closeSync(fd);
    fd = undefined;
    if (bytesRead <= 0) return {nextOffset: start, records: []};

    const chunk = buf.subarray(0, bytesRead);
    const lastNl = chunk.lastIndexOf(0x0a);
    if (lastNl < 0) return {nextOffset: start, records: []};

    const complete = chunk.subarray(0, lastNl).toString('utf8');
    const records = [];
    for (const line of complete.split('\n')) {
      if (!line.trim()) continue;
      try { records.push(JSON.parse(line)); } catch {}
    }
    return {nextOffset: start + lastNl + 1, records};
  } catch {
    return {nextOffset: start, records: []};
  } finally {
    if (fd !== undefined) { try { fs.closeSync(fd); } catch {} }
  }
}

// 5) 原生 SSE 实时流管理器：统一跟踪与回收所有 watcher、定时器与活跃连接。
export function createStreamManager() {
  const active = new Set();

  function handleStream(req, res, url) {
    let store;
    try {
      store = openValidProject(url.searchParams.get('project'));
    } catch (e) {
      return sendJson(res, e.status || 400, {error: e.message, ...(e.detail || {})});
    }

    const dir = store.dir;
    const spaceDir = path.join(dir, '.space');
    const jobsDir = path.join(spaceDir, 'jobs');
    const evPath = eventFile(dir);
    const jobPath = jobStreamFile(dir);

    res.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      'connection': 'keep-alive',
      'x-accel-buffering': 'no'
    });
    if (typeof res.flushHeaders === 'function') res.flushHeaders();

    let closed = false;
    const watchers = new Map();
    let debounceTimer = null;

    const cleanup = () => {
      if (closed) return;
      closed = true;
      active.delete(cleanup);
      clearInterval(pingTimer);
      clearInterval(pollTimer);
      if (debounceTimer) { clearTimeout(debounceTimer); debounceTimer = null; }
      for (const w of watchers.values()) {
        try { w.close(); } catch {}
      }
      watchers.clear();
      try { if (!res.writableEnded && !res.destroyed) res.end(); } catch {}
    };

    active.add(cleanup);
    req.on('close', cleanup);
    res.on('close', cleanup);
    res.on('error', cleanup);

    const writeFrame = (event, data, id) => {
      if (closed || res.writableEnded || res.destroyed) return;
      let text = `event: ${event}\n`;
      if (id !== undefined && id !== null) text += `id: ${id}\n`;
      text += `data: ${JSON.stringify(data)}\n\n`;
      try {
        res.write(text);
      } catch {
        cleanup();
      }
    };

    const initialLatest = readEvents(dir, {limit: 1});
    const latestEventSeq = Number.isFinite(initialLatest[0]?.seq) ? initialLatest[0].seq : 0;
    const initialLock = lockState(dir);
    let lastSentSeq = latestEventSeq;
    let lastLockKey = JSON.stringify(initialLock);

    let eventOffset = 0;
    try { eventOffset = fs.statSync(evPath).size; } catch { eventOffset = 0; }
    let jobOffset = 0;
    try { jobOffset = fs.statSync(jobPath).size; } catch { jobOffset = 0; }

    writeFrame('hello', {latestEventSeq, lock: initialLock});

    const rawLastId = req.headers['last-event-id'] ?? url.searchParams.get('lastEventId');
    if (rawLastId !== undefined && rawLastId !== null && String(rawLastId).trim() !== '') {
      const afterSeq = Number(rawLastId);
      if (Number.isFinite(afterSeq) && afterSeq >= 0) {
        const missed = readEventsAfter(dir, afterSeq);
        for (const ev of missed) {
          writeFrame('store', ev, ev.seq);
          if (ev.seq > lastSentSeq) lastSentSeq = ev.seq;
        }
        try { eventOffset = fs.statSync(evPath).size; } catch {}
      }
    }

    const flush = () => {
      if (closed) return;

      const evRead = readNewLines(evPath, eventOffset);
      eventOffset = evRead.nextOffset;
      for (const ev of evRead.records) {
        if (Number.isFinite(ev?.seq) && ev.seq > lastSentSeq) {
          lastSentSeq = ev.seq;
          writeFrame('store', ev, ev.seq);
        }
      }

      const jobRead = readNewLines(jobPath, jobOffset);
      jobOffset = jobRead.nextOffset;
      for (const frame of jobRead.records) {
        writeFrame('job', frame);
      }

      const currentLock = lockState(dir);
      const nextLockKey = JSON.stringify(currentLock);
      if (nextLockKey !== lastLockKey) {
        lastLockKey = nextLockKey;
        writeFrame('lock', currentLock);
      }
    };

    const scheduleFlush = () => {
      if (closed || debounceTimer) return;
      debounceTimer = setTimeout(() => {
        debounceTimer = null;
        ensureWatchers();
        flush();
      }, 20);
      debounceTimer.unref();
    };

    const watchDir = (key, target) => {
      if (closed || watchers.has(key)) return;
      if (!fs.existsSync(target)) return;
      try {
        const w = fs.watch(target, () => scheduleFlush());
        w.on('error', () => {
          try { w.close(); } catch {}
          watchers.delete(key);
        });
        watchers.set(key, w);
      } catch {}
    };

    const ensureWatchers = () => {
      if (closed) return;
      watchDir('space', spaceDir);
      watchDir('jobs', jobsDir);
    };

    ensureWatchers();

    const pollTimer = setInterval(() => {
      ensureWatchers();
      flush();
    }, 120);
    pollTimer.unref();

    const pingTimer = setInterval(() => {
      if (closed || res.writableEnded || res.destroyed) return;
      try { res.write(': ping\n\n'); } catch { cleanup(); }
    }, 15_000);
    pingTimer.unref();
  }

  function closeAll() {
    for (const cleanup of [...active]) cleanup();
    active.clear();
  }

  return {handleStream, closeAll};
}

// 统一路由入口：命中返回 true，未命中返回 false 交由 studio.mjs 继续分发。
export function handleStudioApi(req, res, url, streams) {
  if (req.method !== 'GET') return false;
  const p = url.pathname;
  if (p === '/api/stream') {
    streams.handleStream(req, res, url);
    return true;
  }
  if (!['/api/designs', '/api/design', '/api/model', '/api/diff'].includes(p)) {
    return false;
  }
  try {
    const store = openValidProject(url.searchParams.get('project'));
    if (p === '/api/designs') {
      sendJson(res, 200, handleDesigns(store));
      return true;
    }
    if (p === '/api/design') {
      sendJson(res, 200, handleDesign(store, url));
      return true;
    }
    if (p === '/api/model') {
      sendJson(res, 200, handleModel(store, url));
      return true;
    }
    if (p === '/api/diff') {
      sendJson(res, 200, handleDiff(store, url));
      return true;
    }
    return false;
  } catch (e) {
    if (e instanceof HttpError) {
      sendJson(res, e.status, {error: e.message, ...(e.detail || {})});
      return true;
    }
    sendJson(res, 500, {error: e?.message || '内部错误'});
    return true;
  }
}
