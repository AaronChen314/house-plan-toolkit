// 共享房间层：多边形/环归一化（房间面积与标签避让的共同前提）、净面积、防压字锚点与标签绘制。
// 纯函数：只吃 floor / room 数据与 2D 上下文，不创建 DOM、不发网络请求。
import {boxesOverlap, pointInPoly, pointToSegment, polylineBounds, ringArea} from '../../../../domain/geometry.mjs';
import {isBounds4, isPoint2} from '../camera.js';
import {isNewWall} from '../payload-ops.js';

// ---------- 几何取值：polygon / ring / footprint / bounds 四种写法都要认 ----------

export {isBounds4, isPoint2};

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
  // 直接传房间 / 家具对象时，顺着契约字段再找一层。
  for (const key of ['polygon', 'ring', 'footprint']) {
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

const expandBox = (box, pad) => [box[0] - pad, box[1] - pad, box[2] + pad, box[3] + pad];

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

// ---------- 标签绘制 ----------

export const PLAN_FONT = '"PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", system-ui, sans-serif';
export const PLAN_MONO = 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';

export const LABEL_INK = '#22303e';
export const LABEL_MUTED = '#5b6b7b';
export const LABEL_HALO = 'rgba(246,244,238,0.92)';

// 房间名 + 净面积：房间太窄先降字号、再只留名称、最后外引线，永远保证 pointInPoly 的锚点在房内。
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
      ctx.strokeStyle = LABEL_HALO;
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
        ctx.fillStyle = stroke ? LABEL_HALO : LABEL_INK;
        if (stroke) ctx.strokeText(label.name, anchorX, nameY);
        else ctx.fillText(label.name, anchorX, nameY);
      });
      const areaY = anchorY + sizes.area * 0.95;
      halo((stroke) => {
        ctx.font = areaFont;
        ctx.fillStyle = stroke ? LABEL_HALO : LABEL_MUTED;
        if (stroke) ctx.strokeText(areaText, anchorX, areaY);
        else ctx.fillText(areaText, anchorX, areaY);
      });
    } else if (mode === 'name') {
      halo((stroke) => {
        ctx.font = nameFont;
        ctx.fillStyle = stroke ? LABEL_HALO : LABEL_INK;
        if (stroke) ctx.strokeText(label.name, anchorX, anchorY);
        else ctx.fillText(label.name, anchorX, anchorY);
      });
    } else {
      halo((stroke) => {
        ctx.font = `600 ${sizes.name}px ${PLAN_FONT}`;
        ctx.fillStyle = stroke ? LABEL_HALO : LABEL_INK;
        if (stroke) ctx.strokeText(label.name, anchorX, anchorY);
        else ctx.fillText(label.name, anchorX, anchorY);
      });
    }
  }
}
