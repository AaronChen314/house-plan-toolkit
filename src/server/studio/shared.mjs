// L4 宿主（工作台服务端）公共边界层：HTTP 应答、请求体解析、项目路径守卫与只读 JSON 读取。
// 严格只读：本模块与所有 studio/ 模块都不写任何项目文件，写操作一律走 POST /api/run 调已注册能力。
import fs from 'node:fs';
import path from 'node:path';
import {resolveInside} from '../../capabilities/context.mjs';
import {datasetFile, designVersionFile} from '../../contracts/graph.mjs';
import {prepareModel} from '../../domain/model.mjs';
import {resolveLevels} from '../../domain/levels.mjs';
import {withStaleness} from '../../domain/documents.mjs';
import {readManifest} from '../../store/documents.mjs';
import {openStore} from '../../store/index.mjs';

export class HttpError extends Error {
  constructor(status, message, detail) {
    super(message);
    this.status = status;
    this.detail = detail;
  }
}

export function send(res, status, body, type = 'application/json; charset=utf-8') {
  res.writeHead(status, {'content-type': type, 'cache-control': 'no-store'});
  res.end(body);
}

export function sendJson(res, status, data) {
  send(res, status, JSON.stringify(data));
}

export async function readJsonBody(req) {
  let body = '';
  for await (const chunk of req) {
    body += chunk;
    if (body.length > 2 * 1024 * 1024) throw new Error('请求体过大');
  }
  return body ? JSON.parse(body) : {};
}

export function openValidProject(projectParam) {
  if (typeof projectParam !== 'string' || !projectParam.trim()) throw new HttpError(400, '缺少 project');
  const abs = path.resolve(projectParam);
  if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) throw new HttpError(404, `项目文件不存在：${projectParam}`);
  try {
    return openStore(abs);
  } catch (e) {
    const status = e?.code === 'E_STORE_PROJECT' ? 404 : 400;
    throw new HttpError(status, e.message || '项目文件不合法', {code: e?.code || 'E_EXEC_PARAM'});
  }
}

export function safeRel(store, fn, label) {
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

export function readJsonInside(store, rel, label) {
  let abs;
  try {
    abs = resolveInside(store.dir, rel);
  } catch (e) {
    throw new HttpError(400, e.message || `路径越界：${rel}`);
  }
  if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) throw new HttpError(404, `${label}不存在：${rel}`);
  try {
    return JSON.parse(fs.readFileSync(abs, 'utf8'));
  } catch (e) {
    throw new HttpError(400, `${label}无法解析：${e.message}`);
  }
}

export function readJsonOptional(store, rel) {
  try {
    const abs = resolveInside(store.dir, rel);
    if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) return null;
    return JSON.parse(fs.readFileSync(abs, 'utf8'));
  } catch {
    return null;
  }
}

export function parsePositiveInt(raw, label) {
  if (raw === null || raw === undefined || raw === '') return null;
  const text = String(raw).trim();
  if (!/^\d+$/.test(text)) throw new HttpError(400, `${label}需为正整数：${raw}`);
  const n = Number(text);
  if (!Number.isSafeInteger(n) || n < 1) throw new HttpError(400, `${label}需为正整数：${raw}`);
  return n;
}

export function listSubdirs(dir) {
  if (!fs.existsSync(dir)) return [];
  try {
    return fs.readdirSync(dir, {withFileTypes: true}).filter(e => e.isDirectory()).map(e => e.name).sort();
  } catch {
    return [];
  }
}

export function walkRelFiles(baseDir, rootDir = baseDir, out = []) {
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

// ---------- 谱系面板与交付门禁共用的只读扫描器 ----------

export function modelRelFor(datasetId, dataset) {
  return dataset?.model || `data/datasets/${datasetId}/model.json`;
}

export function floorSummariesOf(model) {
  if (!model || !Array.isArray(model.floors)) return [];
  let resolved = null;
  try {
    resolved = resolveLevels(prepareModel(model));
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

export function liveDocStatus(store, record) {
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
  return all.length ? {status: 'stale', staleReason: all.join('；')} : {status: 'generated', staleReason: null};
}

export function scanOutputs(store) {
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
  const renderRels = walkRelFiles(path.join(store.dir, 'output', 'render'), store.dir);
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
  for (const name of listSubdirs(path.join(store.dir, 'output', 'bundle'))) {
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
  for (const rel of walkRelFiles(path.join(store.dir, 'output', 'snapshot'), store.dir)) {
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

  return {docs, renders, bundles, snapshots};
}

export function summarizePayloadLightweight(payload) {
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
