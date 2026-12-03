// 2D 精密制图平面：图面色板、墙体线型样式、空间构件主图层与毫米标尺刻度（纯逻辑，零 DOM、零网络）。
// 房间面积/标签避让、payload 草稿增量、CAD 图元与栅格底图分别拆在 canvas2d/ 共享层；
// 这里只做主图层绘制与标尺，并重导出拆出去的符号，调用方（Plan2DView / overlay / rulers / 单测）零改动。
import {pointInPoly, polylineBounds} from '../../../../domain/geometry.mjs';
import {worldVectorsOf} from '../../../../domain/vectors.mjs';
import {structureLabel} from '../../core/copy.js';
import {rectOfCanvas, toScreen} from '../../canvas2d/camera.js';
import {CAD_LINE, CAD_LINE_LOD, drawCadRows, fillHatch, polygonPath, ringPath} from '../../canvas2d/layers/cad-entities.js';
import {
  LABEL_HALO, LABEL_INK, LABEL_MUTED, PLAN_FONT, PLAN_MONO, drawRoomLabels, isBounds4, isPoint2, itemBounds, itemRing,
  polygonListOf, polygonOf, rectPolygon, ringOf, segmentRing, wallRing
} from '../../canvas2d/layers/room-labels.js';
import {
  DEFAULT_ADDITION_BASIS, DEFAULT_DEMOLISH_BASIS, furnitureOriginOf, isNewFurniture, wallActionOf, wallStructureOf
} from '../../canvas2d/payload-ops.js';
import {drawUnderlayLayer} from '../../canvas2d/layers/underlay.js';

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
  labelInk: LABEL_INK,
  labelMuted: LABEL_MUTED,
  labelHalo: LABEL_HALO,
  cadLine: CAD_LINE,
  cadLineLod: CAD_LINE_LOD
};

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

// ---------- 墙体图面样式：四类结构 + 拆改动作 ----------

const LOCK_REASON = {
  'load-bearing': '承重墙不可拆除，需要结构复核后才能改动',
  exterior: '外墙不可拆除，涉及围护与保温',
  unknown: '承重属性还没核实，核实前不能拆'
};

// 只保留（未拆未砌）墙体的四档图面样式；结构待核实用冷灰虚线 + 琥珀角标（角标在 SVG 叠加层）。
const STRUCTURE_STYLE = {
  'load-bearing': {fill: PLAN_COLORS.wallBearing, stroke: PLAN_COLORS.wallBearing, dash: null, hatch: false, hatchColor: null, locked: true, removable: false, lockReason: LOCK_REASON['load-bearing']},
  exterior: {fill: PLAN_COLORS.wallExterior, stroke: PLAN_COLORS.wallExterior, dash: null, hatch: false, hatchColor: null, locked: true, removable: false, lockReason: LOCK_REASON.exterior},
  partition: {fill: PLAN_COLORS.wallPartition, stroke: PLAN_COLORS.wallPartition, dash: null, hatch: false, hatchColor: null, locked: false, removable: true},
  unknown: {fill: 'rgba(125,138,149,0.35)', stroke: PLAN_COLORS.wallUnknown, dash: [5, 3], hatch: false, hatchColor: null, locked: true, removable: false, lockReason: LOCK_REASON.unknown}
};

// 纯函数：给定墙体，返回这套图面样式。四类结构各自一档，
// 拆改动作叠加在最上面的两档（朱砂红虚线 = 拆除，群青蓝实填 = 新砌）。
export function wallVisualStyle(wall = {}) {
  const structure = wallStructureOf(wall);
  const action = wallActionOf(wall);
  const lineWidthMm = Math.max(Number.isFinite(wall?.thicknessMm) ? wall.thicknessMm : 120, 60);

  if (action === 'demolish') {
    return {
      key: 'demolish', structure, action, fill: 'rgba(192,57,46,0.16)', stroke: PLAN_COLORS.wallDemolish, dash: [7, 4], hatch: true,
      hatchColor: 'rgba(192,57,46,0.42)', lineWidthMm, locked: structure === 'load-bearing' || structure === 'exterior',
      removable: structure === 'partition' || structure === 'unknown', title: `拆除 · ${structureLabel(structure)}`
    };
  }

  if (action === 'new') {
    return {
      key: 'new', structure: 'new', action, fill: PLAN_COLORS.wallNew, stroke: PLAN_COLORS.wallNew, dash: null, hatch: false,
      hatchColor: null, lineWidthMm, locked: false, removable: false, title: structureLabel('new')
    };
  }

  return {key: structure, structure, action, lineWidthMm, ...STRUCTURE_STYLE[structure], title: structureLabel(structure)};
}

// 楼层取值：模型有 floors 就按 id 命中，否则退回单层或裸对象写法。
export function resolveFloorModel(model, floorId) {
  if (!model) return null;
  if (Array.isArray(model.floors) && model.floors.length) {
    return model.floors.find(floor => floor && floor.id === floorId) || model.floors[0];
  }
  if (model.floor && typeof model.floor === 'object') return model.floor;
  return model;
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

  for (const key of ['slab', 'outdoor', 'roofSlab']) for (const poly of floor[key] || []) addRing(polygonOf(poly)?.outer);
  for (const wall of floor.walls || []) addRing(wallRing(wall));
  for (const column of floor.columns || []) addRing(wallRing(column));
  for (const room of floor.rooms || []) addRing(polygonOf(room?.polygon)?.outer || ringOf(room?.ring));
  for (const item of floor.furniture || []) {
    const polys = polygonListOf(item?.footprint);
    if (polys.length) for (const poly of polys) addRing(poly.outer);
    else addRing(rectPolygon(item?.bounds)?.outer);
  }
  for (const door of floor.doors || []) { add(door?.hinge); add(door?.closedEnd); add(door?.openEnd); }
  for (const win of floor.windowOpenings || floor.windows || []) {
    addRing(polygonOf(win?.footprint)?.outer || polygonOf(win?.polygon)?.outer);
    add(win?.a);
    add(win?.b);
  }
  // 机位锚点：没有主体几何时全部纳入；有主体几何时只收落在合理边距内的，避免越界机位撑爆自适应缩放。
  const geomBox = box ? box.slice() : null;
  const geomMargin = geomBox ? Math.max(geomBox[2] - geomBox[0], geomBox[3] - geomBox[1], 2000) * 0.5 : Infinity;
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

// ---------- Canvas 绘制（只吃上下文，不摸 DOM 全局） ----------

function drawGrid(ctx, {view, rect, project, mmPerPx}) {
  const step = gridStepFor(mmPerPx);
  const startX = Math.ceil(view.x / step) * step;
  const startY = Math.ceil(view.y / step) * step;
  let index = Math.round(startX / step);
  for (let x = startX; x <= view.x + view.w; x += step, index += 1) {
    const [sx] = project([x, view.y]);
    ctx.fillStyle = index % 5 === 0 ? PLAN_COLORS.gridMajor : PLAN_COLORS.gridMinor;
    ctx.fillRect(Math.round(sx), 0, 1, rect.height);
  }
  index = Math.round(startY / step);
  for (let y = startY; y <= view.y + view.h; y += step, index += 1) {
    const [, sy] = project([view.x, y]);
    ctx.fillStyle = index % 5 === 0 ? PLAN_COLORS.gridMajor : PLAN_COLORS.gridMinor;
    ctx.fillRect(0, Math.round(sy), rect.width, 1);
  }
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

    // 有 CAD 原生矢量：footprint 只做极淡底色与热区背景，不画生硬外框。
    if (vecs.length) {
      const faint = origin === 'new'
        ? PLAN_COLORS.furnitureNewFill
        : origin === 'moved' ? PLAN_COLORS.furnitureMovedFill : PLAN_COLORS.furnitureVectorFill;
      for (const poly of sources) {
        if (!polygonPath(ctx, poly, project)) continue;
        ctx.fillStyle = faint;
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

    const fill = origin === 'new'
      ? PLAN_COLORS.furnitureNewFill
      : origin === 'moved' ? PLAN_COLORS.furnitureMovedFill : PLAN_COLORS.furnitureFill;
    const stroke = origin === 'new'
      ? PLAN_COLORS.furnitureNewStroke
      : origin === 'moved' ? PLAN_COLORS.furnitureMovedStroke : PLAN_COLORS.furniture;
    for (const poly of sources) {
      if (!polygonPath(ctx, poly, project)) continue;
      ctx.fillStyle = fill;
      ctx.fill();
      ctx.strokeStyle = stroke;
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

  // 窗洞：洞口挖白后，在洞口中线上画两道玻璃线（横窗横画、竖窗竖画）。
  for (const win of floor?.windowOpenings || floor?.windows || []) {
    const poly = polygonOf(win?.footprint) || polygonOf(win?.polygon);
    if (!poly) continue;
    if (polygonPath(ctx, poly, project)) { ctx.fillStyle = PLAN_COLORS.paper; ctx.fill(); }
    const box = polylineBounds(poly.outer);
    if (!box) continue;
    const horizontal = (box[2] - box[0]) >= (box[3] - box[1]);
    const offset = Math.max((horizontal ? box[3] - box[1] : box[2] - box[0]) * 0.22, 30);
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
    const ring = segmentRing(hinge, closed, doorHostThickness(walls, door) + 40);
    if (ring && ringPath(ctx, ring, project)) { ctx.fillStyle = PLAN_COLORS.paper; ctx.fill(); }

    const len = Math.hypot(closed[0] - hinge[0], closed[1] - hinge[1]);

    // 推拉门：两段错位扇沿墙滑移；没有开启端，也不画弧。
    if (!isPoint2(open)) {
      if (!(len > 0)) continue;
      const ux = (closed[0] - hinge[0]) / len, uy = (closed[1] - hinge[1]) / len;
      const nx = -uy, ny = ux, t = Math.max(len * 0.05, 40), half = len * 0.56;
      const at = (d, off) => [hinge[0] + ux * d + nx * off, hinge[1] + uy * d + ny * off];
      ctx.strokeStyle = '#475569';
      ctx.lineWidth = 1.4;
      ctx.setLineDash([]);
      for (const [a, b] of [[at(0, t / 2), at(half, t / 2)], [at(len - half, -t / 2), at(len, -t / 2)]]) {
        const [ax, ay] = project(a);
        const [bx, by] = project(b);
        ctx.beginPath();
        ctx.moveTo(ax, ay);
        ctx.lineTo(bx, by);
        ctx.stroke();
      }
      continue;
    }

    // 门扇实体线
    const [hx, hy] = project(hinge);
    const [ox, oy] = project(open);
    ctx.strokeStyle = '#475569';
    ctx.lineWidth = 1.6;
    ctx.setLineDash([]);
    ctx.beginPath();
    ctx.moveTo(hx, hy);
    ctx.lineTo(ox, oy);
    ctx.stroke();

    // 虚线开启扇弧：模型坐标采样再投影，缩放变形时也不会画歪
    const radius = len;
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
  const rect = rectOfCanvas(canvas);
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

// ---------- 重导出：拆分到 canvas2d/ 共享层的原 draw.js 符号，调用方零改动 ----------

// 本文件已导入并直接使用的符号
export {PLAN_FONT, PLAN_MONO, drawCadRows, drawRoomLabels, drawUnderlayLayer};
export {isBounds4, isPoint2, itemBounds, itemRing, polygonListOf, polygonOf, rectPolygon, ringOf, segmentRing, wallRing};
export {DEFAULT_ADDITION_BASIS, DEFAULT_DEMOLISH_BASIS, furnitureOriginOf, isNewFurniture, wallActionOf, wallStructureOf};

// 只在调用方使用的符号：直接从共享层转出，避免 draw.js 变成二传手
export {computeRoomLabelPosition, labelFontSizes, layoutRoomLabels, obstacleBoxes, roomAreaM2, roomObstacles} from '../../canvas2d/layers/room-labels.js';
export {
  isNewWall, nextDesignId, withFurnitureAddition, withFurnitureBounds,
  withWallAction, withWallAddition, withWallDemolitions
} from '../../canvas2d/payload-ops.js';
