// L2 索引：矢量几何读源。索引表只存包围盒，画布要折线点，所以这里读 cad-source
// 并做进程内缓存；能力层的未识别清单也用它，保证只有一份几何。
// 生成物不能当输入的红线只针对渲染层；cad-source 是解析产物，本来就是数据集与索引的输入。
import fs from 'node:fs';
import {loadSource} from './build.mjs';

const CACHE_LIMIT = 2;
const cache = new Map(); // absPath → {mtimeMs, size, entities, bounds}

const round = (v) => (Number.isFinite(v) ? Math.round(v * 10) / 10 : null);

// 只留画布要用的字段：五万图元时，整包原样留在内存里不值得。
export function trimEntity(entity) {
  const points = Array.isArray(entity.points)
    ? entity.points.map(p => (Array.isArray(p) && p.length >= 2 ? [round(Number(p[0])), round(Number(p[1]))] : null)).filter(Boolean)
    : [];
  const at = Array.isArray(entity.at) && entity.at.length >= 2 ? [round(Number(entity.at[0])), round(Number(entity.at[1]))] : null;
  let bbox = ['minx', 'miny', 'maxx', 'maxy'].every(k => Number.isFinite(entity[k]))
    ? [entity.minx, entity.miny, entity.maxx, entity.maxy]
    : null;
  // cad-source 里经常只有 points，没有包围盒；缩略（LOD）与视口裁剪都要用，先算出来。
  if (!bbox && points.length) {
    bbox = points.reduce((b, p) => [
      Math.min(b[0], p[0]), Math.min(b[1], p[1]), Math.max(b[2], p[0]), Math.max(b[3], p[1])
    ], [Infinity, Infinity, -Infinity, -Infinity]);
  }
  return {
    id: entity.id ?? entity.handle ?? null,
    handle: entity.handle ?? null,
    type: entity.type ?? null,
    layer: entity.layer ?? null,
    points,
    ...(entity.text ? {text: String(entity.text)} : {}),
    ...(at ? {at} : {}),
    ...(Number.isFinite(entity.height) ? {height: entity.height} : {}),
    ...(Number.isFinite(entity.rotation) ? {rotation: entity.rotation} : {}),
    ...(bbox ? {minx: bbox[0], miny: bbox[1], maxx: bbox[2], maxy: bbox[3]} : {})
  };
}

export function entityBounds(entity) {
  if (['minx', 'miny', 'maxx', 'maxy'].every(k => Number.isFinite(entity[k]))) return [entity.minx, entity.miny, entity.maxx, entity.maxy];
  const pts = entity.points || [];
  if (!pts.length) return null;
  let minx = Infinity, miny = Infinity, maxx = -Infinity, maxy = -Infinity;
  for (const [x, y] of pts) {
    if (x < minx) minx = x;
    if (y < miny) miny = y;
    if (x > maxx) maxx = x;
    if (y > maxy) maxy = y;
  }
  return [minx, miny, maxx, maxy];
}

function boundsOfAll(entities) {
  let box = null;
  for (const e of entities) {
    const b = entityBounds(e);
    if (!b) continue;
    box = box ? [Math.min(box[0], b[0]), Math.min(box[1], b[1]), Math.max(box[2], b[2]), Math.max(box[3], b[3])] : [...b];
  }
  return box;
}

export async function geometryFor(store, rel = 'output/cad/source.json') {
  if (!store.exists(rel)) return {available: false, reason: '还没有图元索引：先跑 cad.inspect', entities: [], bounds: null, total: 0};
  const abs = store.resolve(rel);
  let stat;
  try { stat = fs.statSync(abs); } catch { return {available: false, reason: `读不到 ${rel}`, entities: [], bounds: null, total: 0}; }
  const hit = cache.get(abs);
  if (hit && hit.mtimeMs === stat.mtimeMs && hit.size === stat.size) return {...hit, available: true};
  const loaded = await loadSource(store, rel, {});
  const entities = (loaded.data.entities || []).map(trimEntity).filter(e => e.id);
  const entry = {mtimeMs: stat.mtimeMs, size: stat.size, entities, bounds: boundsOfAll(entities), total: entities.length};
  cache.set(abs, entry);
  while (cache.size > CACHE_LIMIT) cache.delete(cache.keys().next().value);
  return {available: true, ...entry};
}

export function inBox(entities, box, limit) {
  if (!box) return {rows: [], total: 0, truncated: false};
  const [minx, miny, maxx, maxy] = box;
  const rows = [];
  let total = 0;
  for (const e of entities) {
    const b = entityBounds(e);
    if (!b) continue;
    if (b[2] < minx || b[0] > maxx || b[3] < miny || b[1] > maxy) continue;
    total += 1;
    if (rows.length < limit) rows.push(e);
  }
  return {rows, total, truncated: total > rows.length};
}
