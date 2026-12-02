// 2D 精密制图平面：图面样式、毫米刻度、房间标签避让与草稿增量（纯逻辑，零 DOM、零网络）。
// 这里的东西都能在 Node 里直接跑：样式映射与坐标计算是纯函数，绘制函数只吃调用方传进来的
// canvas 上下文。相机换算统一走 canvas/camera.js，本文件不复制第二套坐标约定。
import {
  boxesOverlap,
  pointInPoly,
  pointToSegment,
  polylineBounds,
  ringArea
} from '../../../../domain/geometry.mjs';
import {underlayAffine, underlayPlacement} from '../../../../domain/underlay.mjs';
import {worldVectorsOf} from '../../../../domain/vectors.mjs';
import {structureLabel} from '../../core/copy.js';
import {emptyDesignPayload, normalizeDesignPayload} from '../../../../contracts/design-payload.mjs';
import {toScreen} from '../../canvas/camera.js';

// ---------- 图面色板：色相表达「是什么」，线型表达「确不确定」 ----------

export const PLAN_COLORS = {
  paper: '#f6f4ee',
  gridMinor: '#e9e4d8',
  gridMajor: '#dcd5c5',
  roomDry: '#efe7d5',
  roomWet: '#e2edef',
  roomBalcony: '#e6efe0',
  roomOther: '#ece8dd',
  roomStroke: '#d3ccbc',
  wallBearing: '#1b2430',
  wallExterior: '#2b3745',
  wallPartition: '#5f6d7c',
  wallUnknown: '#7d8a95',
  wallDemolish: '#c0392e',
  wallNew: '#1d6fa5',
  columnFill: '#25313d',
  furniture: '#8a96a3',
  furnitureVector: '#4a5866',
  furnitureFill: 'rgba(251,250,247,0.86)',
  furnitureVectorFill: 'rgba(251,250,247,0.45)',
  furnitureMovedStroke: '#0f766e',
  furnitureMovedFill: 'rgba(15,118,110,0.08)',
  furnitureNewStroke: '#1d6fa5',
  furnitureNewFill: 'rgba(29,111,165,0.12)',
  glass: '#7fb3c4',
  labelInk: '#22303e',
  labelMuted: '#5b6b7b',
  labelHalo: 'rgba(246,244,238,0.92)',
  cadLine: 'rgba(122,136,129,0.55)',
  cadLineLod: 'rgba(122,136,129,0.32)'
};

export const PLAN_FONT = '"PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", system-ui, sans-serif';
export const PLAN_MONO = 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';

// 湿区与阳台各自一色，干区统一暖米；未知用途退回中性纸色。
const WET_USES = new Set(['kitchen', 'bath', 'bathroom', 'toilet', 'wc', 'laundry', 'utility', 'shower']);
const BALCONY_USES = new Set(['balcony', 'terrace', 'loggia']);

export function roomFill(use) {
  const key = String(use || '').toLowerCase();
  if (WET_USES.has(key)) return PLAN_COLORS.roomWet;
  if (BALCONY_USES.has(key)) return PLAN_COLORS.roomBalcony;
  if (!key) return PLAN_COLORS.roomOther;
  return PLAN_COLORS.roomDry;
}

// ---------- 几何取值：polygon / ring / footprint / bounds 四种写法都要认 ----------

export const isPoint2 = (p) => Array.isArray(p) && p.length >= 2 && Number.isFinite(p[0]) && Number.isFinite(p[1]);
export const isBounds4 = (b) => Array.isArray(b) && b.length === 4 && b.every(Number.isFinite);

export function ringOf(value) {
  if (!Array.isArray(value)) return null;
  const points = value.filter(isPoint2).map(([x, y]) => [Number(x), Number(y)]);
  return points.length >= 3 ? points : null;
}

export function polygonOf(value) {
  if (!value) return null;
  if (Array.isArray(value)) {
    const outer = ringOf(value);
    return outer ? {outer, holes: []} : null;
  }
  const outer = ringOf(value.outer);
  if (outer) {
    const holes = (Array.isArray(value.holes) ? value.holes : []).map(ringOf).filter(Boolean);
    return {outer, holes};
  }
  // 直接传房间 / 家具对象时，顺着常见字段再找一层：调用方不必先决定用哪个字段名。
  for (const key of ['polygon', 'ring', 'footprint', 'outline']) {
    const nested = value[key];
    if (!nested || nested === value) continue;
    const poly = polygonOf(nested);
    if (poly) return poly;
  }
  return null;
}

export function polygonListOf(value) {
  if (!value) return [];
  if (Array.isArray(value) && value.length && isPoint2(value[0])) {
    const poly = polygonOf(value);
    return poly ? [poly] : [];
  }
  if (Array.isArray(value)) return value.map(polygonOf).filter(Boolean);
  const poly = polygonOf(value);
  return poly ? [poly] : [];
}

export function rectPolygon(bounds) {
  if (!isBounds4(bounds)) return null;
  const [x1, y1, x2, y2] = bounds;
  return {outer: [[x1, y1], [x2, y1], [x2, y2], [x1, y2], [x1, y1]], holes: []};
}

// 线段墙（新砌墙在合并前只有 a/b）补成矩形轮廓，绘制与避让都按面处理。
export function segmentRing(a, b, thicknessMm = 120) {
  if (!isPoint2(a) || !isPoint2(b)) return null;
  const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
  if (!(length > 0)) return null;
  const half = Math.max(Number.isFinite(thicknessMm) ? thicknessMm : 120, 20) / 2;
  const nx = -(b[1] - a[1]) / length * half;
  const ny = (b[0] - a[0]) / length * half;
  return [
    [a[0] + nx, a[1] + ny],
    [b[0] + nx, b[1] + ny],
    [b[0] - nx, b[1] - ny],
    [a[0] - nx, a[1] - ny],
    [a[0] + nx, a[1] + ny]
  ];
}

export function wallRing(wall) {
  const poly = polygonOf(wall?.polygon) || polygonOf(wall);
  if (poly) return poly.outer;
  return segmentRing(wall?.a, wall?.b, wall?.thicknessMm);
}

export function itemRing(item) {
  const poly = polygonOf(item?.polygon);
  if (poly) return poly.outer;
  const ring = ringOf(item?.ring);
  if (ring) return ring;
  const footprint = polygonOf(item?.footprint);
  if (footprint) return footprint.outer;
  return null;
}

export function itemBounds(item) {
  if (isBounds4(item?.bounds)) return item.bounds.slice();
  const ring = wallRing(item) || itemRing(item);
  if (ring) return polylineBounds(ring);
  // 门窗只有铰链 / 洞口端点，机位只有锚点：也要有确定的包围盒，问题红环与选中框才画得出来。
  const points = [item?.hinge, item?.closedEnd, item?.openEnd].filter(isPoint2);
  if (points.length) return polylineBounds(points);
  const anchor = isPoint2(item?.anchor) ? item.anchor : (isPoint2(item?.position) ? item.position : null);
  return anchor ? [anchor[0] - 300, anchor[1] - 300, anchor[0] + 300, anchor[1] + 300] : null;
}

const floorOfModel = (model, floorId) => {
  if (!model) return null;
  if (Array.isArray(model.floors) && model.floors.length) {
    return model.floors.find(floor => floor && floor.id === floorId) || model.floors[0];
  }
  if (model.floor && typeof model.floor === 'object') return model.floor;
  return model;
};

export function resolveFloorModel(model, floorId) {
  return floorOfModel(model, floorId);
}

// 楼层包围盒：楼板、墙体、柱、门窗、家具、房间与机位锚点全部纳入，
// 这样「自适应全图」不会把露在外面的门扇或机位图标裁掉。
export function floorBoundsOf(floor) {
  let box = null;
  const add = (p) => {
    if (!isPoint2(p)) return;
    box = box
      ? [Math.min(box[0], p[0]), Math.min(box[1], p[1]), Math.max(box[2], p[0]), Math.max(box[3], p[1])]
      : [p[0], p[1], p[0], p[1]];
  };
  const addRing = (ring) => { for (const p of ring || []) add(p); };
  if (!floor) return null;

  for (const key of ['slab', 'outdoor', 'roofSlab']) {
    for (const poly of floor[key] || []) addRing(polygonOf(poly)?.outer);
  }
  for (const wall of floor.walls || []) addRing(wallRing(wall));
  for (const column of floor.columns || []) addRing(wallRing(column));
  for (const room of floor.rooms || []) addRing(polygonOf(room?.polygon)?.outer || ringOf(room?.ring));
  for (const item of floor.furniture || []) {
    const polys = polygonListOf(item?.footprint);
    if (polys.length) for (const poly of polys) addRing(poly.outer);
    else addRing(rectPolygon(item?.bounds)?.outer);
  }
  for (const door of floor.doors || []) {
    add(door?.hinge);
    add(door?.closedEnd);
    add(door?.openEnd);
  }
  for (const win of floor.windowOpenings || floor.windows || []) {
    addRing(polygonOf(win?.footprint)?.outer || polygonOf(win?.polygon)?.outer);
    add(win?.a);
    add(win?.b);
  }
  // 机位锚点：只在没有主体几何，或机位落在主体包围盒合理边距内时纳入，
  // 避免旧格式或越界机位坐标撑爆 2D 自适应缩放。
  const geomBox = box ? box.slice() : null;
  const geomMargin = geomBox
    ? Math.max(geomBox[2] - geomBox[0], geomBox[3] - geomBox[1], 2000) * 0.5
    : Infinity;
  const withinGeom = (p) => {
    if (!isPoint2(p)) return false;
    if (!geomBox) return true;
    return p[0] >= geomBox[0] - geomMargin && p[0] <= geomBox[2] + geomMargin
      && p[1] >= geomBox[1] - geomMargin && p[1] <= geomBox[3] + geomMargin;
  };
  for (const cam of floor.cameras || []) {
    const pt = isPoint2(cam?.anchor) ? cam.anchor
      : (isPoint2(cam?.position) ? [cam.position[0], cam.position[1]]
        : (isPoint2(cam?.target) ? [cam.target[0], cam.target[1]] : null));
    if (pt && withinGeom(pt)) add(pt);
  }
  return box;
}

// ---------- 墙体图面样式：四类结构 + 拆改动作 ----------

export function wallStructureOf(wall) {
  // 显式布尔优先：数据里若既有 structure 又标了承重，按最保守的结论处理，绝不误放拆改。
  if (wall?.loadBearing === true || wall?.bearing === true) return 'load-bearing';
  const raw = typeof wall?.structure === 'string' ? wall.structure.trim() : '';
  if (raw === 'load-bearing' || raw === 'exterior' || raw === 'partition') return raw;
  if (wall?.exterior === true) return 'exterior';
  return 'unknown';
}

export function isNewWall(wall) {
  return wall?.action === 'new' || wall?.new === true || wall?.newWall === true || wall?.provenance === 'design';
}

export function wallActionOf(wall) {
  if (wall?.demolition === true || wall?.demolish === true || wall?.action === 'demolish') return 'demolish';
  if (isNewWall(wall)) return 'new';
  return 'keep';
}

const LOCK_REASON = {
  'load-bearing': '承重墙不可拆除，需要结构复核后才能改动',
  exterior: '外墙不可拆除，涉及围护与保温',
  unknown: '承重属性还没核实，核实前不能拆'
};

// 纯函数：给定墙体，返回这套图面样式。四类结构各自一档，
// 拆改动作叠加在最上面的两档（朱砂红虚线 = 拆除，群青蓝实填 = 新砌）。
export function wallVisualStyle(wall = {}) {
  const structure = wallStructureOf(wall);
  const action = wallActionOf(wall);
  const thicknessMm = Number.isFinite(wall?.thicknessMm) ? wall.thicknessMm : 120;

  if (action === 'demolish') {
    return {
      key: 'demolish',
      structure,
      action,
      fill: 'rgba(192,57,46,0.16)',
      stroke: PLAN_COLORS.wallDemolish,
      dash: [7, 4],
      hatch: true,
      hatchColor: 'rgba(192,57,46,0.42)',
      lineWidthMm: Math.max(thicknessMm, 60),
      locked: structure === 'load-bearing' || structure === 'exterior',
      removable: structure === 'partition' || structure === 'unknown',
      title: `拆除 · ${structureLabel(structure)}`
    };
  }

  if (action === 'new') {
    return {
      key: 'new',
      structure: 'new',
      action,
      fill: PLAN_COLORS.wallNew,
      stroke: PLAN_COLORS.wallNew,
      dash: null,
      hatch: false,
      hatchColor: null,
      lineWidthMm: Math.max(thicknessMm, 60),
      locked: false,
      removable: false,
      title: structureLabel('new')
    };
  }

  if (structure === 'load-bearing' || structure === 'exterior') {
    return {
      key: structure,
      structure,
      action,
      fill: structure === 'exterior' ? PLAN_COLORS.wallExterior : PLAN_COLORS.wallBearing,
      stroke: structure === 'exterior' ? PLAN_COLORS.wallExterior : PLAN_COLORS.wallBearing,
      dash: null,
      hatch: false,
      hatchColor: null,
      lineWidthMm: Math.max(thicknessMm, 60),
      locked: true,
      removable: false,
      lockReason: LOCK_REASON[structure],
      title: structureLabel(structure)
    };
  }

  if (structure === 'partition') {
    return {
      key: 'partition',
      structure,
      action,
      fill: PLAN_COLORS.wallPartition,
      stroke: PLAN_COLORS.wallPartition,
      dash: null,
      hatch: false,
      hatchColor: null,
      lineWidthMm: Math.max(thicknessMm, 60),
      locked: false,
      removable: true,
      title: structureLabel(structure)
    };
  }

  // 结构待核实：冷灰虚线 + 琥珀角标（角标在 SVG 叠加层），一眼看出「还不能拆」。
  return {
    key: 'unknown',
    structure: 'unknown',
    action,
    fill: 'rgba(125,138,149,0.35)',
    stroke: PLAN_COLORS.wallUnknown,
    dash: [5, 3],
    hatch: false,
    hatchColor: null,
    lineWidthMm: Math.max(thicknessMm, 60),
    locked: true,
    removable: false,
    lockReason: LOCK_REASON.unknown,
    title: structureLabel('unknown')
  };
}

export function furnitureOriginOf(item) {
  if (item?.action === 'move') return 'moved';
  const hasSource = Array.isArray(item?.sourceHandles) && item.sourceHandles.length > 0;
  if (item?.provenance === 'import' || item?.provenance === 'ai') return 'original';
  if (hasSource && item?.action !== 'add') return 'original';
  if (hasSource && item?.action === 'add' && item?.provenance !== 'design') return 'original';
  const id = String(item?.id ?? '');
  if (item?.action === 'add' || (!hasSource && (id.startsWith('D-') || item?.provenance === 'design'))) {
    return 'new';
  }
  return 'original';
}

export function isNewFurniture(item) {
  return furnitureOriginOf(item) === 'new';
}

// ---------- 毫米网格与标尺刻度 ----------

const STEP_LADDER = [100, 200, 500, 1000, 2000, 5000, 10000, 20000, 50000, 100000];

// 随缩放自动在 200 / 1000 / 5000 之间切换：屏幕上一格至少 minPx 像素。
export function gridStepFor(mmPerPx, minPx = 20) {
  const target = Math.max(Number(mmPerPx) || 0, 1e-6) * minPx;
  return STEP_LADDER.find(step => step >= target) || STEP_LADDER[STEP_LADDER.length - 1];
}

export function formatRulerLabel(mm) {
  const value = Math.round(Number(mm) || 0);
  const abs = Math.abs(value);
  if (abs === 0) return '0';
  if (abs >= 1000) {
    const meters = value / 1000;
    return `${Number.isInteger(meters) ? meters : meters.toFixed(1)} m`;
  }
  return `${value}`;
}

// 标尺刻度：返回屏幕像素位置与文字，标尺组件只负责画，不再自己算步长。
export function rulerTicks({view, rect, axis = 'x', minPx = 68} = {}) {
  if (!view || !rect || !(rect.width > 0) || !(rect.height > 0)) return {step: 1000, ticks: []};
  const span = axis === 'x' ? view.w : view.h;
  const pixels = axis === 'x' ? rect.width : rect.height;
  const origin = axis === 'x' ? view.x : view.y;
  const mmPerPx = span / pixels;
  const step = gridStepFor(mmPerPx, minPx);
  const ticks = [];
  const start = Math.ceil(origin / step) * step;
  const end = origin + span;
  for (let mm = start; mm <= end + 1e-6; mm += step) {
    const pos = (mm - origin) / span * pixels;
    ticks.push({mm, pos: Math.round(pos * 100) / 100, label: formatRulerLabel(mm)});
  }
  return {step, ticks};
}

// ---------- 房间净面积（一律走 domain 的 ringArea，不用矩形估算） ----------

export function roomAreaM2(room) {
  const poly = polygonOf(room?.polygon) || polygonOf(room?.ring) || polygonOf(room);
  if (!poly) return 0;
  const outer = Math.abs(ringArea(poly.outer));
  const holes = poly.holes.reduce((sum, ring) => sum + Math.abs(ringArea(ring)), 0);
  return Math.max(0, outer - holes) / 1e6;
}

// ---------- 房间标签防压字 ----------

function obstacleBoundsOf(obstacle) {
  if (!obstacle) return null;
  if (isBounds4(obstacle)) return obstacle.slice();
  if (Array.isArray(obstacle)) {
    const ring = ringOf(obstacle);
    return ring ? polylineBounds(ring) : null;
  }
  if (isBounds4(obstacle.bounds)) return obstacle.bounds.slice();
  const polys = polygonListOf(obstacle.footprint);
  if (polys.length) {
    let box = null;
    for (const poly of polys) {
      const b = polylineBounds(poly.outer);
      if (!b) continue;
      box = box
        ? [Math.min(box[0], b[0]), Math.min(box[1], b[1]), Math.max(box[2], b[2]), Math.max(box[3], b[3])]
        : b;
    }
    return box;
  }
  const poly = polygonOf(obstacle.polygon) || polygonOf(obstacle.ring);
  if (poly) return polylineBounds(poly.outer);
  const wall = wallRing(obstacle);
  return wall ? polylineBounds(wall) : null;
}

export function obstacleBoxes(obstacles = []) {
  const out = [];
  for (const obstacle of Array.isArray(obstacles) ? obstacles : []) {
    const box = obstacleBoundsOf(obstacle);
    if (box) out.push(box);
  }
  return out;
}

function expandBox(box, pad) {
  return [box[0] - pad, box[1] - pad, box[2] + pad, box[3] + pad];
}

function boxGap(x, y, box) {
  const dx = x < box[0] ? box[0] - x : x > box[2] ? x - box[2] : 0;
  const dy = y < box[1] ? box[1] - y : y > box[3] ? y - box[3] : 0;
  if (dx === 0 && dy === 0) return 0;
  return Math.hypot(dx, dy);
}

function edgeDistance(x, y, ring) {
  let best = Infinity;
  const n = ring.length;
  for (let i = 0; i < n; i += 1) {
    const a = ring[i];
    const b = ring[(i + 1) % n];
    if (a[0] === b[0] && a[1] === b[1]) continue;
    const d = pointToSegment([x, y], a, b).distance;
    if (d < best) best = d;
  }
  return best;
}

function ringCentroid(ring) {
  let x = 0;
  let y = 0;
  for (const p of ring) {
    x += p[0];
    y += p[1];
  }
  return [x / ring.length, y / ring.length];
}

// 房间标签锚点：几何中心被家具或新砌墙占住时，在房间内部采样网格里挑
// 「离障碍物与墙体都最远」的自由点。返回值一律满足 pointInPoly 为真。
export function computeRoomLabelPosition(room, obstacles = []) {
  const poly = polygonOf(room?.polygon) || polygonOf(room?.ring) || polygonOf(room);
  if (!poly) return [0, 0];
  const ring = poly.outer;
  const box = polylineBounds(ring);
  if (!box) return [0, 0];

  const centroid = ringCentroid(ring);
  const widthMm = box[2] - box[0];
  const heightMm = box[3] - box[1];
  const boxes = obstacleBoxes(obstacles);
  const pad = Math.min(260, Math.max(60, Math.min(widthMm, heightMm) * 0.05));

  // 固定采样网格：同一房间 + 同一批障碍物永远得到同一个点（可重放、可单测）。
  const steps = 16;
  const candidates = [];
  const inside = (x, y) => pointInPoly(x, y, poly);
  for (let i = 0; i <= steps; i += 1) {
    for (let j = 0; j <= steps; j += 1) {
      const x = box[0] + widthMm * (i / steps);
      const y = box[1] + heightMm * (j / steps);
      if (inside(x, y)) candidates.push([x, y]);
    }
  }
  if (!candidates.length) {
    return inside(centroid[0], centroid[1]) ? centroid : [(box[0] + box[2]) / 2, (box[1] + box[3]) / 2];
  }

  // 第一轮：障碍物外扩一圈再排除，保证文字不会贴着床沿或新墙。
  const padded = boxes.map(b => expandBox(b, pad));
  let best = null;
  for (const [x, y] of candidates) {
    let gap = edgeDistance(x, y, ring);
    if (!(gap > 0)) continue;
    let blocked = false;
    for (const b of padded) {
      if (x > b[0] && x < b[2] && y > b[1] && y < b[3]) { blocked = true; break; }
      const g = boxGap(x, y, b);
      if (g < gap) gap = g;
    }
    if (blocked) continue;
    const offCentre = Math.hypot(x - centroid[0], y - centroid[1]);
    const score = gap - offCentre * 0.015;
    if (!best || score > best.score + 1e-9) best = {x, y, score};
  }

  // 第二轮：家具几乎占满房间时只保证落在房间内、离墙够远。
  if (!best) {
    for (const [x, y] of candidates) {
      const gap = edgeDistance(x, y, ring);
      if (gap < Math.max(80, pad * 0.4)) continue;
      const offCentre = Math.hypot(x - centroid[0], y - centroid[1]);
      const score = gap - offCentre * 0.35;
      if (!best || score > best.score + 1e-9) best = {x, y, score};
    }
  }

  if (!best) return inside(centroid[0], centroid[1]) ? centroid : candidates[Math.floor(candidates.length / 2)];
  return [Math.round(best.x * 10) / 10, Math.round(best.y * 10) / 10];
}

// 房间内需要避开的家具与新砌墙。判定用包围盒相交 + 中心落在房间内，
// 这样跨墙的大件家具不会把隔壁房间的标签挤走。
export function roomObstacles(floor, room) {
  const poly = polygonOf(room?.polygon) || polygonOf(room?.ring);
  if (!poly) return [];
  const roomBox = polylineBounds(poly.outer);
  if (!roomBox) return [];
  const out = [];
  const consider = (item) => {
    const box = itemBounds(item);
    if (!box) return;
    if (!boxesOverlap(box, roomBox)) return;
    const cx = (box[0] + box[2]) / 2;
    const cy = (box[1] + box[3]) / 2;
    if (!pointInPoly(cx, cy, poly)) return;
    out.push(box);
  };
  for (const item of floor?.furniture || []) consider(item);
  for (const wall of floor?.walls || []) {
    if (isNewWall(wall)) consider(wall);
  }
  for (const column of floor?.columns || []) {
    if (isNewWall(column)) consider(column);
  }
  return out;
}

// 标签排版数据：坐标、面积、房间屏幕尺寸一起给出，绘制时只做字号与描边决定。
export function layoutRoomLabels(floor) {
  const rooms = Array.isArray(floor?.rooms) ? floor.rooms : [];
  const labels = [];
  for (const room of rooms) {
    const poly = polygonOf(room?.polygon) || polygonOf(room?.ring);
    if (!poly) continue;
    const box = polylineBounds(poly.outer);
    if (!box) continue;
    const obstacles = roomObstacles(floor, room);
    labels.push({
      id: String(room.id ?? room.name ?? ''),
      name: String(room.name ?? room.label ?? room.id ?? '房间'),
      use: room.use ?? null,
      point: computeRoomLabelPosition(room, obstacles),
      areaM2: Math.round(roomAreaM2(room) * 10) / 10,
      widthMm: box[2] - box[0],
      heightMm: box[3] - box[1],
      obstacleCount: obstacles.length
    });
  }
  return labels;
}

// 紧凑房间的降级顺序：缩字号 → 只留名称 → 外引线。
export function labelFontSizes(widthPx, heightPx) {
  const shortSide = Math.min(widthPx, heightPx);
  if (shortSide >= 150) return {name: 14, area: 11, mode: 'stack'};
  if (shortSide >= 104) return {name: 12.5, area: 10, mode: 'stack'};
  if (shortSide >= 74) return {name: 11.5, area: 9.5, mode: 'stack'};
  if (shortSide >= 46) return {name: 10.5, area: 0, mode: 'name'};
  return {name: 10, area: 0, mode: 'leader'};
}

// ---------- Canvas 绘制（只吃上下文，不摸 DOM 全局） ----------

const canvasRectOf = (canvas) => ({
  width: Math.max(canvas?.clientWidth || canvas?.width || 1, 1),
  height: Math.max(canvas?.clientHeight || canvas?.height || 1, 1)
});

function ringPath(ctx, ring, project) {
  if (!ring || ring.length < 3) return false;
  ctx.beginPath();
  ring.forEach((p, index) => {
    const [sx, sy] = project(p);
    if (index === 0) ctx.moveTo(sx, sy);
    else ctx.lineTo(sx, sy);
  });
  ctx.closePath();
  return true;
}

function polygonPath(ctx, poly, project) {
  if (!ringPath(ctx, poly.outer, project)) return false;
  for (const hole of poly.holes || []) {
    hole.forEach((p, index) => {
      const [sx, sy] = project(p);
      if (index === 0) ctx.moveTo(sx, sy);
      else ctx.lineTo(sx, sy);
    });
    ctx.closePath();
  }
  return true;
}

function fillHatch(ctx, poly, project, color, spacing = 9) {
  if (!polygonPath(ctx, poly, project)) return;
  ctx.save();
  ctx.clip();
  const box = polylineBounds(poly.outer);
  if (box) {
    const [x0, y0] = project([box[0], box[1]]);
    const [x1, y1] = project([box[2], box[3]]);
    ctx.strokeStyle = color;
    ctx.lineWidth = 1;
    ctx.setLineDash([]);
    ctx.beginPath();
    for (let x = x0 - (y1 - y0); x < x1; x += spacing) {
      ctx.moveTo(x, y0);
      ctx.lineTo(x + (y1 - y0), y1);
    }
    ctx.stroke();
  }
  ctx.restore();
}

function drawGrid(ctx, {view, rect, project, mmPerPx}) {
  const step = gridStepFor(mmPerPx);
  const startX = Math.ceil(view.x / step) * step;
  const startY = Math.ceil(view.y / step) * step;
  const endX = view.x + view.w;
  const endY = view.y + view.h;
  let index = Math.round(startX / step);
  for (let x = startX; x <= endX; x += step, index += 1) {
    const [sx] = project([x, view.y]);
    ctx.fillStyle = index % 5 === 0 ? PLAN_COLORS.gridMajor : PLAN_COLORS.gridMinor;
    ctx.fillRect(Math.round(sx), 0, 1, rect.height);
  }
  index = Math.round(startY / step);
  for (let y = startY; y <= endY; y += step, index += 1) {
    const [, sy] = project([view.x, y]);
    ctx.fillStyle = index % 5 === 0 ? PLAN_COLORS.gridMajor : PLAN_COLORS.gridMinor;
    ctx.fillRect(0, Math.round(sy), rect.width, 1);
  }
}

// CAD 图元是可选的背景参考：只在图层打开时按可见包围盒取回来，节点太多就退成细框。
export function drawCadRows(ctx, {rows, project}) {
  if (!Array.isArray(rows) || !rows.length) return {lod: false, nodes: 0};
  let nodes = 0;
  for (const row of rows) nodes += Array.isArray(row?.points) ? row.points.length : 0;

  if (nodes > 6000) {
    ctx.strokeStyle = PLAN_COLORS.cadLineLod;
    ctx.lineWidth = 1;
    ctx.setLineDash([]);
    ctx.beginPath();
    for (const row of rows) {
      if (!Number.isFinite(row?.minx)) continue;
      const [x0, y0] = project([row.minx, row.miny]);
      const [x1, y1] = project([row.maxx, row.maxy]);
      ctx.rect(Math.min(x0, x1), Math.min(y0, y1), Math.abs(x1 - x0), Math.abs(y1 - y0));
    }
    ctx.stroke();
    return {lod: true, nodes};
  }

  ctx.strokeStyle = PLAN_COLORS.cadLine;
  ctx.lineWidth = 1;
  ctx.setLineDash([]);
  ctx.beginPath();
  for (const row of rows) {
    const points = Array.isArray(row?.points) ? row.points : [];
    if (!points.length) continue;
    points.forEach((p, index) => {
      const [sx, sy] = project(p);
      if (index === 0) ctx.moveTo(sx, sy);
      else ctx.lineTo(sx, sy);
    });
  }
  ctx.stroke();
  return {lod: false, nodes};
}

function drawRooms(ctx, {floor, project}) {
  for (const room of floor?.rooms || []) {
    const poly = polygonOf(room?.polygon) || polygonOf(room?.ring);
    if (!poly || !polygonPath(ctx, poly, project)) continue;
    ctx.fillStyle = roomFill(room?.use);
    ctx.globalAlpha = 0.82;
    ctx.fill('evenodd');
    ctx.globalAlpha = 1;
    ctx.strokeStyle = PLAN_COLORS.roomStroke;
    ctx.lineWidth = 0.8;
    ctx.setLineDash([]);
    ctx.stroke();
  }
}

function drawFurniture(ctx, {floor, project}) {
  for (const item of floor?.furniture || []) {
    const polys = polygonListOf(item?.footprint);
    const sources = polys.length ? polys : [rectPolygon(item?.bounds)].filter(Boolean);
    const origin = furnitureOriginOf(item);
    const vecs = worldVectorsOf(item);
    ctx.setLineDash([]);

    if (vecs.length) {
      // 有 CAD 原生矢量：footprint 只做极淡底色与热区背景，不画生硬外框。
      for (const poly of sources) {
        if (!polygonPath(ctx, poly, project)) continue;
        ctx.fillStyle = origin === 'new'
          ? PLAN_COLORS.furnitureNewFill
          : origin === 'moved' ? PLAN_COLORS.furnitureMovedFill : PLAN_COLORS.furnitureVectorFill;
        ctx.fill();
        if (origin === 'moved') {
          ctx.strokeStyle = PLAN_COLORS.furnitureMovedStroke;
          ctx.lineWidth = 0.9;
          ctx.setLineDash([4, 3]);
          ctx.stroke();
          ctx.setLineDash([]);
        } else if (origin === 'new') {
          ctx.strokeStyle = 'rgba(29,111,165,0.45)';
          ctx.lineWidth = 0.9;
          ctx.stroke();
        }
      }
      ctx.strokeStyle = origin === 'new'
        ? PLAN_COLORS.furnitureNewStroke
        : origin === 'moved' ? PLAN_COLORS.furnitureMovedStroke : PLAN_COLORS.furnitureVector;
      ctx.lineWidth = origin === 'original' ? 1.05 : 1.25;
      ctx.setLineDash([]);
      ctx.beginPath();
      for (const vec of vecs) {
        const pts = vec.points;
        if (pts.length < 2) continue;
        for (let i = 0; i < pts.length; i += 1) {
          const [sx, sy] = project(pts[i]);
          if (i === 0) ctx.moveTo(sx, sy);
          else ctx.lineTo(sx, sy);
        }
        if (vec.closed) ctx.closePath();
      }
      ctx.stroke();
      continue;
    }

    for (const poly of sources) {
      if (!polygonPath(ctx, poly, project)) continue;
      ctx.fillStyle = origin === 'new'
        ? PLAN_COLORS.furnitureNewFill
        : origin === 'moved' ? PLAN_COLORS.furnitureMovedFill : PLAN_COLORS.furnitureFill;
      ctx.fill();
      ctx.strokeStyle = origin === 'new'
        ? PLAN_COLORS.furnitureNewStroke
        : origin === 'moved' ? PLAN_COLORS.furnitureMovedStroke : PLAN_COLORS.furniture;
      ctx.lineWidth = origin === 'original' ? 1 : 1.4;
      if (origin === 'moved') ctx.setLineDash([4, 3]);
      ctx.stroke();
      ctx.setLineDash([]);
    }
  }
}

const actionRank = (item) => {
  const action = wallActionOf(item);
  return action === 'demolish' ? 0 : action === 'new' ? 2 : 1;
};

function drawWalls(ctx, {floor, project}) {
  const items = [...(floor?.walls || []), ...(floor?.columns || [])]
    .map(item => ({item, ring: wallRing(item)}))
    .filter(entry => entry.ring && entry.ring.length >= 3)
    .sort((a, b) => actionRank(a.item) - actionRank(b.item));

  for (const {item, ring} of items) {
    const style = wallVisualStyle(item);
    const poly = {outer: ring, holes: []};
    if (!polygonPath(ctx, poly, project)) continue;
    ctx.fillStyle = style.fill;
    ctx.fill();
    ctx.strokeStyle = style.stroke;
    ctx.lineWidth = 1;
    ctx.setLineDash(style.dash ? style.dash.slice() : []);
    ctx.stroke();
    if (style.hatch) fillHatch(ctx, poly, project, style.hatchColor);
    ctx.setLineDash([]);
  }
}

function doorHostThickness(walls, door) {
  const hinge = door?.hinge;
  const closed = door?.closedEnd;
  if (!isPoint2(hinge) || !isPoint2(closed)) return 200;
  const mid = [(hinge[0] + closed[0]) / 2, (hinge[1] + closed[1]) / 2];
  for (const wall of walls || []) {
    const poly = polygonOf(wall?.polygon);
    if (poly && pointInPoly(mid[0], mid[1], poly)) {
      return Number.isFinite(wall?.thicknessMm) ? wall.thicknessMm : 200;
    }
  }
  return 200;
}

// 门窗洞口挖白：墙体先在洞口处断开，再画窗双线与门扇线。
// 门扇开启弧与洞口线只做图面表达，交互层整层穿透，门洞所在墙段照样点得中。
function drawOpenings(ctx, {floor, project}) {
  const walls = floor?.walls || [];

  for (const win of floor?.windowOpenings || floor?.windows || []) {
    const poly = polygonOf(win?.footprint) || polygonOf(win?.polygon);
    if (!poly) continue;
    if (polygonPath(ctx, poly, project)) {
      ctx.fillStyle = PLAN_COLORS.paper;
      ctx.fill();
    }
    const box = polylineBounds(poly.outer);
    if (!box) continue;
    const horizontal = (box[2] - box[0]) >= (box[3] - box[1]);
    const thickness = horizontal ? box[3] - box[1] : box[2] - box[0];
    const offset = Math.max(thickness * 0.22, 30);
    ctx.strokeStyle = PLAN_COLORS.glass;
    ctx.lineWidth = 1.2;
    ctx.setLineDash([]);
    for (const sign of [-1, 1]) {
      ctx.beginPath();
      if (horizontal) {
        const y = (box[1] + box[3]) / 2 + sign * offset;
        const [x0, sy] = project([box[0], y]);
        const [x1] = project([box[2], y]);
        ctx.moveTo(x0, sy);
        ctx.lineTo(x1, sy);
      } else {
        const x = (box[0] + box[2]) / 2 + sign * offset;
        const [sx, y0] = project([x, box[1]]);
        const [, y1] = project([x, box[3]]);
        ctx.moveTo(sx, y0);
        ctx.lineTo(sx, y1);
      }
      ctx.stroke();
    }
  }

  for (const door of floor?.doors || []) {
    const hinge = door?.hinge;
    const closed = door?.closedEnd;
    const open = door?.openEnd;
    if (!isPoint2(hinge) || !isPoint2(closed)) continue;

    // 洞口挖白：沿洞口方向按宿主墙厚切一刀
    const thickness = doorHostThickness(walls, door);
    const ring = segmentRing(hinge, closed, thickness + 40);
    if (ring && ringPath(ctx, ring, project)) {
      ctx.fillStyle = PLAN_COLORS.paper;
      ctx.fill();
    }

    // 推拉门：两段错位扇，沿墙滑移；没有开启端，也不画弧
    if (!isPoint2(open)) {
      const len = Math.hypot(closed[0] - hinge[0], closed[1] - hinge[1]);
      if (len > 0) {
        const ux = (closed[0] - hinge[0]) / len, uy = (closed[1] - hinge[1]) / len;
        const nx = -uy, ny = ux;
        const t = Math.max(len * 0.05, 40);
        const half = len * 0.56;
        const at = (sx, off) => [hinge[0] + ux * sx + nx * off, hinge[1] + uy * sx + ny * off];
        const panels = [[at(0, t / 2), at(half, t / 2)], [at(len - half, -t / 2), at(len, -t / 2)]];
        ctx.strokeStyle = '#475569';
        ctx.lineWidth = 1.4;
        ctx.setLineDash([]);
        for (const [a, b] of panels) {
          const [ax, ay] = project(a);
          const [bx, by] = project(b);
          ctx.beginPath();
          ctx.moveTo(ax, ay);
          ctx.lineTo(bx, by);
          ctx.stroke();
        }
      }
      continue;
    }

    // 门扇实体线
    if (isPoint2(open)) {
      const [hx, hy] = project(hinge);
      const [ox, oy] = project(open);
      ctx.strokeStyle = '#475569';
      ctx.lineWidth = 1.6;
      ctx.setLineDash([]);
      ctx.beginPath();
      ctx.moveTo(hx, hy);
      ctx.lineTo(ox, oy);
      ctx.stroke();

      // 虚线开启扇弧：模型坐标采样投影，缩放变形时也不会画歪
      const radius = Math.hypot(closed[0] - hinge[0], closed[1] - hinge[1]);
      const startAngle = Math.atan2(closed[1] - hinge[1], closed[0] - hinge[0]);
      const endAngle = Math.atan2(open[1] - hinge[1], open[0] - hinge[0]);
      let delta = endAngle - startAngle;
      while (delta > Math.PI) delta -= Math.PI * 2;
      while (delta < -Math.PI) delta += Math.PI * 2;
      const steps = 18;
      ctx.strokeStyle = '#94a3b8';
      ctx.lineWidth = 1;
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      for (let i = 0; i <= steps; i += 1) {
        const angle = startAngle + delta * (i / steps);
        const [sx, sy] = project([hinge[0] + Math.cos(angle) * radius, hinge[1] + Math.sin(angle) * radius]);
        if (i === 0) ctx.moveTo(sx, sy);
        else ctx.lineTo(sx, sy);
      }
      ctx.stroke();
      ctx.setLineDash([]);
    }
  }
}

export function drawRoomLabels(ctx, labels, {project, mmPerPx}) {
  for (const label of labels || []) {
    const [sx, sy] = project(label.point);
    const sizes = labelFontSizes(label.widthMm / mmPerPx, label.heightMm / mmPerPx);
    const areaText = `${label.areaM2.toFixed(1)} m²`;

    ctx.font = `600 ${sizes.name}px ${PLAN_FONT}`;
    const nameWidth = ctx.measureText(label.name).width;
    const available = label.widthMm / mmPerPx - 8;
    let mode = sizes.mode;
    if (mode !== 'leader' && nameWidth > available) mode = 'leader';

    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    let anchorX = sx;
    let anchorY = sy;

    if (mode === 'leader') {
      // 外引线：文字移到房间外侧上方，一根细线指回房间内部锚点
      const lift = 26;
      ctx.strokeStyle = 'rgba(91,107,123,0.85)';
      ctx.lineWidth = 0.9;
      ctx.setLineDash([]);
      ctx.beginPath();
      ctx.moveTo(sx, sy);
      ctx.lineTo(sx, sy - lift + 6);
      ctx.stroke();
      anchorY = sy - lift;
    }

    const halo = (draw) => {
      ctx.lineJoin = 'round';
      ctx.strokeStyle = PLAN_COLORS.labelHalo;
      ctx.lineWidth = Math.max(3, sizes.name * 0.42);
      draw(true);
      draw(false);
    };

    const nameFont = `600 ${sizes.name}px ${PLAN_FONT}`;
    const areaFont = `500 ${sizes.area}px ${PLAN_MONO}`;

    if (mode === 'stack') {
      const nameY = anchorY - sizes.name * 0.42;
      halo((stroke) => {
        ctx.font = nameFont;
        ctx.fillStyle = stroke ? PLAN_COLORS.labelHalo : PLAN_COLORS.labelInk;
        if (stroke) ctx.strokeText(label.name, anchorX, nameY);
        else ctx.fillText(label.name, anchorX, nameY);
      });
      const areaY = anchorY + sizes.area * 0.95;
      halo((stroke) => {
        ctx.font = areaFont;
        ctx.fillStyle = stroke ? PLAN_COLORS.labelHalo : PLAN_COLORS.labelMuted;
        if (stroke) ctx.strokeText(areaText, anchorX, areaY);
        else ctx.fillText(areaText, anchorX, areaY);
      });
    } else if (mode === 'name') {
      halo((stroke) => {
        ctx.font = nameFont;
        ctx.fillStyle = stroke ? PLAN_COLORS.labelHalo : PLAN_COLORS.labelInk;
        if (stroke) ctx.strokeText(label.name, anchorX, anchorY);
        else ctx.fillText(label.name, anchorX, anchorY);
      });
    } else {
      halo((stroke) => {
        ctx.font = `600 ${sizes.name}px ${PLAN_FONT}`;
        ctx.fillStyle = stroke ? PLAN_COLORS.labelHalo : PLAN_COLORS.labelInk;
        if (stroke) ctx.strokeText(label.name, anchorX, anchorY);
        else ctx.fillText(label.name, anchorX, anchorY);
      });
    }
  }
}

// L0：栅格底图。按 underlayPlacement 给出的四角做仿射，透明度由图层控制。
export function drawUnderlayLayer(canvas, {view, dpr = 1, image = null, meta = null, opacity = 0.35} = {}) {
  const ctx = canvas?.getContext ? canvas.getContext('2d') : null;
  if (!ctx) return false;
  const rect = canvasRectOf(canvas);
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  if (!view || !image || !meta) return false;

  const width = image.naturalWidth || image.width || 0;
  const height = image.naturalHeight || image.height || 0;
  const placement = underlayPlacement(meta, {width, height});
  if (!placement) return false;

  const m = underlayAffine(placement, {width, height, view, rect});
  if (!m) return false;

  ctx.save();
  ctx.globalAlpha = Number.isFinite(opacity) ? opacity : 0.35;
  ctx.setTransform(dpr * m.a, dpr * m.b, dpr * m.c, dpr * m.d, dpr * m.e, dpr * m.f);
  ctx.drawImage(image, 0, 0);
  ctx.restore();
  return true;
}

// L1：空间构件。图元折线与构件分层画，房间标签最后画，保证不被家具盖住。
export function drawPlanLayer(canvas, {
  view,
  dpr = 1,
  floor = null,
  layers = {},
  cadRows = null,
  labels = [],
  hover = null
} = {}) {
  const ctx = canvas?.getContext ? canvas.getContext('2d') : null;
  if (!ctx || !view) return null;
  const rect = canvasRectOf(canvas);
  const project = (p) => toScreen(p, view, rect);
  const mmPerPx = view.w / rect.width;

  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, rect.width, rect.height);
  ctx.fillStyle = PLAN_COLORS.paper;
  ctx.fillRect(0, 0, rect.width, rect.height);

  if (layers?.grid !== false) drawGrid(ctx, {view, rect, project, mmPerPx});
  const cad = layers?.cadRaw ? drawCadRows(ctx, {rows: cadRows, project}) : {lod: false, nodes: 0};

  if (layers?.rooms !== false) drawRooms(ctx, {floor, project});
  if (layers?.furniture !== false) drawFurniture(ctx, {floor, project});
  if (layers?.walls !== false) drawWalls(ctx, {floor, project});
  if (layers?.openings !== false) drawOpenings(ctx, {floor, project});
  if (layers?.labels !== false) drawRoomLabels(ctx, labels, {project, mmPerPx});

  // 悬停时把构件再压一层浅光，SVG 叠加层负责真正的光带与浮标。
  if (hover?.kind === 'room' && layers?.labels !== false) {
    const room = (floor?.rooms || []).find(r => String(r?.id) === String(hover.id));
    const poly = polygonOf(room?.polygon) || polygonOf(room?.ring);
    if (poly && polygonPath(ctx, poly, project)) {
      ctx.fillStyle = 'rgba(29,111,165,0.06)';
      ctx.fill('evenodd');
    }
  }

  return {mmPerPx, cadLod: cad.lod, cadNodes: cad.nodes};
}

// ---------- 草稿增量：视口只改本地草稿，不发请求 ----------

export const DEFAULT_DEMOLISH_BASIS = '图上标记拆除，改造说明待补充';
export const DEFAULT_ADDITION_BASIS = '图上新增构件，用途说明待补充';

const sameId = (item, id) => String(item?.handle ?? item?.id ?? '') === String(id ?? '');

// 包围盒必须真的占面积：起止相同的退化盒子写进 payload 会被契约拦下。
const isUsableBox = (box) => isBounds4(box) && box[2] > box[0] && box[3] > box[1];

function baseOf(payload) {
  return normalizeDesignPayload(payload || emptyDesignPayload());
}

export function nextDesignId(payload, prefix = 'D-W') {
  const used = new Set();
  for (const item of [...(payload?.additions || []), ...(payload?.furniture || [])]) {
    used.add(String(item?.id ?? ''));
  }
  for (let index = 1; index <= 999; index += 1) {
    const id = `${prefix}${String(index).padStart(2, '0')}`;
    if (!used.has(id)) return id;
  }
  return `${prefix}${used.size + 1}`;
}

// 单面墙在「拆除 / 保留」之间切换。保留 = 从增量里撤掉这条覆盖，回到原始房况。
export function withWallAction(payload, handle, action, basis) {
  const next = baseOf(payload);
  const walls = next.walls.filter(item => !sameId(item, handle));
  if (action === 'demolish') {
    walls.push({
      handle: String(handle),
      action: 'demolish',
      structureChecked: true,
      basis: String(basis || '').trim() || DEFAULT_DEMOLISH_BASIS
    });
  }
  next.walls = walls;
  return normalizeDesignPayload(next);
}

// 框选批量标拆除：一次写多条，说明文字统一填一次。
export function withWallDemolitions(payload, handles = [], basis) {
  let next = baseOf(payload);
  for (const handle of handles) {
    if (!handle) continue;
    next = withWallAction(next, handle, 'demolish', basis);
  }
  return normalizeDesignPayload(next);
}

export function withWallAddition(payload, {
  floor, a, b, thicknessMm = 120, heightMm = 2800, label, basis
} = {}) {
  if (!isPoint2(a) || !isPoint2(b) || !floor) return normalizeDesignPayload(payload || emptyDesignPayload());
  const next = baseOf(payload);
  const id = nextDesignId(next, 'D-W');
  next.additions = [...next.additions, {
    id,
    kind: 'wall',
    floor: String(floor),
    label: String(label || `新砌隔墙 ${id}`),
    a: [Math.round(a[0]), Math.round(a[1])],
    b: [Math.round(b[0]), Math.round(b[1])],
    thicknessMm,
    heightMm,
    basis: String(basis || '').trim() || DEFAULT_ADDITION_BASIS
  }];
  return normalizeDesignPayload(next);
}

const FURNITURE_DEFAULT_HEIGHT = {island: 900, bed: 500, sofa: 800, table: 750, wardrobe: 2400, desk: 750, cabinet: 900, chair: 450};

export function withFurnitureAddition(payload, {
  floor, kind = 'island', bounds, heightMm, label, basis
} = {}) {
  if (!isUsableBox(bounds) || !floor) return normalizeDesignPayload(payload || emptyDesignPayload());
  const next = baseOf(payload);
  const id = nextDesignId(next, 'D-F');
  const resolvedKind = String(kind || 'island');
  const [x1, y1, x2, y2] = bounds;
  next.furniture = [...next.furniture, {
    id,
    op: 'add',
    targetId: null,
    floor: String(floor),
    kind: resolvedKind,
    label: String(label || `新增${resolvedKind === 'island' ? '岛台' : '家具'} ${id}`),
    bounds: [Math.round(x1), Math.round(y1), Math.round(x2), Math.round(y2)],
    heightMm: Number.isFinite(heightMm) ? heightMm : (FURNITURE_DEFAULT_HEIGHT[resolvedKind] || 800),
    rotationDeg: 0,
    basis: String(basis || '').trim() || DEFAULT_ADDITION_BASIS
  }];
  return normalizeDesignPayload(next);
}

// 拖拽微调：已有家具与新增家具都走 move，几何与包围盒一起更新。
export function withFurnitureBounds(payload, id, bounds) {
  if (!isUsableBox(bounds) || !id) return normalizeDesignPayload(payload || emptyDesignPayload());
  const next = baseOf(payload);
  const [x1, y1, x2, y2] = bounds;
  const rounded = [Math.round(x1), Math.round(y1), Math.round(x2), Math.round(y2)];
  const target = next.furniture.find(item => String(item?.id ?? item?.targetId) === String(id));
  if (target) {
    // 本稿新增的家具继续走 add（只换位置）；原图家具才写成 move 覆盖。
    const isAddition = target.op === 'add';
    const merged = {
      ...target,
      op: isAddition ? 'add' : 'move',
      targetId: isAddition ? (target.targetId ?? null) : (target.targetId || target.id),
      bounds: rounded
    };
    next.furniture = next.furniture.map(item => (item === target ? merged : item));
    return normalizeDesignPayload(next);
  }
  next.furniture = [...next.furniture, {id: String(id), op: 'move', targetId: String(id), bounds: rounded}];
  return normalizeDesignPayload(next);
}
