// 设计工作台：跨模态目标定位（纯函数，零 DOM 依赖）。
// 给定合并后的模型与目标 {kind, id}，返回二维包围盒 [minx, miny, maxx, maxy] 与三维聚焦中心点 [x, y, z]。
import {boundsOf, polylineBounds} from '../../../domain/geometry.mjs';
import {resolveLevels} from '../../../domain/levels.mjs';

const isPoint2 = (p) => Array.isArray(p) && p.length >= 2 && Number.isFinite(p[0]) && Number.isFinite(p[1]);
const isPoint3 = (p) => Array.isArray(p) && p.length === 3 && p.every(Number.isFinite);
const isBounds4 = (b) => Array.isArray(b) && b.length === 4 && b.every(Number.isFinite);

function sameId(item, id) {
  const target = String(id ?? '');
  if (!target) return false;
  return String(item?.handle ?? '') === target || String(item?.id ?? '') === target;
}

function floorsOf(model) {
  if (!model || typeof model !== 'object') return [];
  if (Array.isArray(model.floors) && model.floors.length) return model.floors.filter(Boolean);
  if (model.floor && typeof model.floor === 'object') return [model.floor];
  if (Array.isArray(model.walls) || Array.isArray(model.rooms) || Array.isArray(model.doors)) return [model];
  return [];
}

function levelElevationMap(model) {
  const map = new Map();
  if (model && Array.isArray(model.floors) && model.defaults) {
    try {
      const resolved = resolveLevels(model);
      for (const lvl of resolved.levels) map.set(lvl.id, lvl);
      return map;
    } catch {
      // 缺省字段时安全退化为逐层 elevation 读取
    }
  }
  for (const floor of floorsOf(model)) {
    const elevation = Number.isFinite(floor?.elevation) ? floor.elevation : 0;
    const wallHeight = Number.isFinite(floor?.wallHeight)
      ? floor.wallHeight
      : (Number.isFinite(floor?.clearHeight) ? floor.clearHeight : 2800);
    map.set(floor?.id ?? null, {id: floor?.id ?? null, elevation, wallHeight, clearHeight: wallHeight});
  }
  return map;
}

function polygonBounds(poly) {
  if (!poly) return null;
  if (Array.isArray(poly)) {
    if (poly.length && isPoint2(poly[0])) return polylineBounds(poly);
    const polys = poly.filter(item => item && Array.isArray(item.outer));
    return polys.length ? boundsOf(polys) : null;
  }
  if (Array.isArray(poly.outer)) return polylineBounds(poly.outer);
  return null;
}

function segmentBounds(a, b, thicknessMm = 120) {
  if (!isPoint2(a) || !isPoint2(b)) return null;
  const half = Math.max(0, Number.isFinite(thicknessMm) ? thicknessMm / 2 : 60);
  return [
    Math.min(a[0], b[0]) - half,
    Math.min(a[1], b[1]) - half,
    Math.max(a[0], b[0]) + half,
    Math.max(a[1], b[1]) + half
  ];
}

function wallOrColumnBounds(item) {
  return polygonBounds(item?.polygon)
    || polygonBounds(item?.outer)
    || segmentBounds(item?.a, item?.b, item?.thicknessMm);
}

function doorBounds(item) {
  const pts = [item?.hinge, item?.closedEnd, item?.openEnd].filter(isPoint2);
  if (pts.length) return polylineBounds(pts);
  return polygonBounds(item?.footprint) || polygonBounds(item?.polygon);
}

function windowBounds(item) {
  return polygonBounds(item?.footprint)
    || polygonBounds(item?.polygon)
    || segmentBounds(item?.a, item?.b, item?.thicknessMm ?? 200);
}

function roomBounds(item) {
  return polygonBounds(item?.polygon) || polygonBounds(item?.ring);
}

function furnitureBounds(item) {
  if (isBounds4(item?.bounds)) return [...item.bounds];
  return polygonBounds(item?.footprint) || polygonBounds(item?.polygon);
}

function centerFrom(bounds2d, z) {
  return [
    (bounds2d[0] + bounds2d[2]) / 2,
    (bounds2d[1] + bounds2d[3]) / 2,
    z
  ];
}

function findCamera(model, id) {
  const pools = [];
  if (Array.isArray(model?.cameras)) pools.push(...model.cameras);
  for (const floor of floorsOf(model)) {
    if (Array.isArray(floor?.cameras)) pools.push(...floor.cameras);
  }
  return pools.find(cam => sameId(cam, id)) || null;
}

export function resolveTargetBounds(mergedModel, target) {
  if (!mergedModel || !target || !target.kind || !target.id) return null;

  const {kind, id} = target;
  const floorFilter = target.floor ?? null;

  if (kind === 'camera') {
    const cam = target.camera || findCamera(mergedModel, id);
    if (!cam) return null;
    if (isPoint2(cam.position)) {
      const [px, py] = cam.position;
      const z = Number.isFinite(cam.position[2]) ? cam.position[2] : (isPoint3(cam.target) ? cam.target[2] : 1600);
      const bounds2d = [px - 400, py - 400, px + 400, py + 400];
      return {kind: 'camera', id: cam.id ?? id, floor: cam.floor ?? floorFilter, bounds2d, center3d: [px, py, z]};
    }
    if (isPoint3(cam.target)) {
      const [tx, ty, tz] = cam.target;
      const bounds2d = [tx - 500, ty - 500, tx + 500, ty + 500];
      return {kind: 'camera', id: cam.id ?? id, floor: cam.floor ?? floorFilter, bounds2d, center3d: [tx, ty, tz]};
    }
    return null;
  }

  const levels = levelElevationMap(mergedModel);
  const floors = floorsOf(mergedModel).filter(floor => !floorFilter || floor.id === floorFilter);

  for (const floor of floors) {
    const lvl = levels.get(floor.id) || {elevation: 0, wallHeight: 2800};
    const elevation = lvl.elevation;

    if (kind === 'wall' || kind === 'column') {
      const list = kind === 'wall' ? floor.walls : floor.columns;
      const item = (Array.isArray(list) ? list : []).find(entry => sameId(entry, id));
      if (!item) continue;
      const bounds2d = wallOrColumnBounds(item);
      if (!bounds2d) return null;
      const height = Number.isFinite(item.heightMm) ? item.heightMm : lvl.wallHeight;
      return {kind, id: item.handle ?? item.id, floor: floor.id ?? null, bounds2d, center3d: centerFrom(bounds2d, elevation + height / 2)};
    }

    if (kind === 'door') {
      const item = (Array.isArray(floor.doors) ? floor.doors : []).find(entry => sameId(entry, id));
      if (!item) continue;
      const bounds2d = doorBounds(item);
      if (!bounds2d) return null;
      const base = Number.isFinite(item.baseMm) ? item.baseMm : 0;
      const height = Number.isFinite(item.heightMm) ? item.heightMm : 2100;
      return {kind: 'door', id: item.handle ?? item.id, floor: floor.id ?? null, bounds2d, center3d: centerFrom(bounds2d, elevation + base + height / 2)};
    }

    if (kind === 'window') {
      const list = Array.isArray(floor.windowOpenings) ? floor.windowOpenings : (Array.isArray(floor.windows) ? floor.windows : []);
      const item = list.find(entry => sameId(entry, id));
      if (!item) continue;
      const bounds2d = windowBounds(item);
      if (!bounds2d) return null;
      const sill = Number.isFinite(item.sillMm) ? item.sillMm : 900;
      const head = Number.isFinite(item.headMm) ? item.headMm : 2100;
      return {kind: 'window', id: item.handle ?? item.id, floor: floor.id ?? null, bounds2d, center3d: centerFrom(bounds2d, elevation + (sill + head) / 2)};
    }

    if (kind === 'room') {
      const item = (Array.isArray(floor.rooms) ? floor.rooms : []).find(entry => sameId(entry, id));
      if (!item) continue;
      const bounds2d = roomBounds(item);
      if (!bounds2d) return null;
      return {kind: 'room', id: item.id, floor: floor.id ?? null, bounds2d, center3d: centerFrom(bounds2d, elevation + 1200)};
    }

    if (kind === 'furniture') {
      const item = (Array.isArray(floor.furniture) ? floor.furniture : []).find(entry => sameId(entry, id));
      if (!item) continue;
      const bounds2d = furnitureBounds(item);
      if (!bounds2d) return null;
      const base = Number.isFinite(item.baseMm) ? item.baseMm : 0;
      const height = Number.isFinite(item.heightMm) ? item.heightMm : 800;
      return {kind: 'furniture', id: item.id ?? item.handle, floor: floor.id ?? null, bounds2d, center3d: centerFrom(bounds2d, elevation + base + height / 2)};
    }
  }

  return null;
}
