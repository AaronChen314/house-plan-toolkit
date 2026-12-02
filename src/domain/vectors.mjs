// L1 领域：构件原生 CAD 矢量（vectors）的局部坐标变换与外包多边形提取。纯函数，无 IO。
import {ringArea} from './geometry.mjs';

const isPoint = (p) => Array.isArray(p) && p.length >= 2 && Number.isFinite(p[0]) && Number.isFinite(p[1]);
const round2 = (v) => {
  const r = Math.round(v * 100) / 100;
  return r === 0 ? 0 : r;
};

export function normalizeTransform(transform) {
  if (!transform || typeof transform !== 'object') return {x: 0, y: 0, rotationDeg: 0};
  return {
    x: Number.isFinite(transform.x) ? Number(transform.x) : 0,
    y: Number.isFinite(transform.y) ? Number(transform.y) : 0,
    rotationDeg: Number.isFinite(transform.rotationDeg) ? Number(transform.rotationDeg) : 0
  };
}

// 单点刚体变换：先绕局部原点旋转，再平移到世界锚点。
export function applyTransformPoint(point, transform) {
  if (!isPoint(point)) return null;
  const {x, y, rotationDeg} = normalizeTransform(transform);
  if (rotationDeg === 0) return [round2(point[0] + x), round2(point[1] + y)];
  const rad = rotationDeg * Math.PI / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  return [
    round2(point[0] * cos - point[1] * sin + x),
    round2(point[0] * sin + point[1] * cos + y)
  ];
}

// 绕给定锚点旋转并平移多边形环（用于家具 move 时 footprint 随刚体同步移动）。
export function transformRing(ring, {dx = 0, dy = 0, rotationDeg = 0, anchor = null} = {}) {
  if (!Array.isArray(ring) || ring.length < 3) return null;
  const pts = ring.filter(isPoint);
  if (pts.length < 3) return null;
  if (rotationDeg === 0) {
    return pts.map(([px, py]) => [round2(px + dx), round2(py + dy)]);
  }
  let cx = 0;
  let cy = 0;
  if (isPoint(anchor)) {
    [cx, cy] = anchor;
  } else {
    for (const [px, py] of pts) { cx += px; cy += py; }
    cx /= pts.length;
    cy /= pts.length;
  }
  const rad = rotationDeg * Math.PI / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  return pts.map(([px, py]) => {
    const rx = px - cx;
    const ry = py - cy;
    return [
      round2(cx + rx * cos - ry * sin + dx),
      round2(cy + rx * sin + ry * cos + dy)
    ];
  });
}

export function transformPolygon(poly, delta) {
  if (!poly || !Array.isArray(poly.outer)) return null;
  const outer = transformRing(poly.outer, delta);
  if (!outer) return null;
  const holes = (Array.isArray(poly.holes) ? poly.holes : [])
    .map(h => transformRing(h, delta))
    .filter(Boolean);
  return {outer, holes};
}

// 将构件上的局部 vectors（对象数组或裸点数组）转换到世界坐标折线数组。
export function worldVectorsOf(item) {
  const vectors = Array.isArray(item?.vectors) ? item.vectors : [];
  if (!vectors.length) return [];
  const tf = normalizeTransform(item.transform ?? (
    Number.isFinite(item?.rotationDeg) ? {x: 0, y: 0, rotationDeg: item.rotationDeg} : null
  ));
  const hasTf = tf.x !== 0 || tf.y !== 0 || tf.rotationDeg !== 0;
  const out = [];
  for (const vec of vectors) {
    const rawPts = Array.isArray(vec) ? vec : vec?.points;
    if (!Array.isArray(rawPts) || rawPts.length < 2) continue;
    const points = [];
    for (const p of rawPts) {
      if (!isPoint(p)) continue;
      points.push(hasTf ? applyTransformPoint(p, tf) : [Number(p[0]), Number(p[1])]);
    }
    if (points.length < 2) continue;
    const closed = Array.isArray(vec)
      ? pointsClosed(points)
      : (vec.closed === true || pointsClosed(points));
    out.push({
      points,
      closed,
      type: Array.isArray(vec) ? null : (vec.type ?? null),
      role: Array.isArray(vec) ? null : (vec.role ?? null)
    });
  }
  return out;
}

export function pointsClosed(points, tol = 2) {
  if (!Array.isArray(points) || points.length < 3) return false;
  const first = points[0];
  const last = points[points.length - 1];
  return Math.hypot(last[0] - first[0], last[1] - first[1]) <= tol;
}

export function boundsOfPoints(points) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const p of points) {
    if (!isPoint(p)) continue;
    if (p[0] < minX) minX = p[0];
    if (p[1] < minY) minY = p[1];
    if (p[0] > maxX) maxX = p[0];
    if (p[1] > maxY) maxY = p[1];
  }
  return Number.isFinite(minX) ? [round2(minX), round2(minY), round2(maxX), round2(maxY)] : null;
}

export function boundsOfWorldVectors(worldVectors) {
  const pts = [];
  for (const v of worldVectors || []) {
    for (const p of v.points || []) pts.push(p);
  }
  return boundsOfPoints(pts);
}

// 二维凸包（Andrew Monotone Chain）：确定性、零依赖、用于无封闭外环时抽取简化占位多边形。
export function convexHull(points) {
  const unique = [];
  const seen = new Set();
  for (const p of points || []) {
    if (!isPoint(p)) continue;
    const x = round2(p[0]);
    const y = round2(p[1]);
    const key = `${x},${y}`;
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push([x, y]);
  }
  if (unique.length < 3) return unique;
  unique.sort((a, b) => a[0] - b[0] || a[1] - b[1]);

  const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower = [];
  for (const p of unique) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) {
      lower.pop();
    }
    lower.push(p);
  }
  const upper = [];
  for (let i = unique.length - 1; i >= 0; i -= 1) {
    const p = unique[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) {
      upper.pop();
    }
    upper.push(p);
  }
  lower.pop();
  upper.pop();
  return lower.concat(upper);
}

// 从世界坐标矢量组抽取简化占位多边形（footprint）：
// 1) 优先面积占比足够的封闭外环（LWPOLYLINE / HATCH / CIRCLE / ELLIPSE 等）；
// 2) 其次二维凸包（比 AABB 更贴合斜向或 L 形家具）；
// 3) 最次退回 AABB 矩形（保证空间计算永不缺失 footprint）。
export function extractFootprintFromVectors(worldVectors) {
  const allPts = [];
  for (const v of worldVectors || []) {
    for (const p of v.points || []) allPts.push(p);
  }
  const box = boundsOfPoints(allPts);
  if (!box) return {footprint: [], bounds: null};

  const aabbW = Math.max(box[2] - box[0], 10);
  const aabbH = Math.max(box[3] - box[1], 10);
  const aabbArea = aabbW * aabbH;
  const fallbackRect = {
    outer: [
      [box[0], box[1]],
      [box[0] + aabbW, box[1]],
      [box[0] + aabbW, box[1] + aabbH],
      [box[0], box[1] + aabbH],
      [box[0], box[1]]
    ],
    holes: []
  };

  // 1) 查找面积最大的封闭外环
  let bestClosed = null;
  let bestArea = 0;
  for (const v of worldVectors || []) {
    if (!v.closed || !Array.isArray(v.points) || v.points.length < 3) continue;
    const ring = v.points;
    const area = Math.abs(ringArea(ring));
    if (area > bestArea) {
      bestArea = area;
      bestClosed = ring;
    }
  }
  if (bestClosed && bestArea >= aabbArea * 0.4 && bestArea >= 100) {
    const clean = bestClosed.map(([x, y]) => [round2(x), round2(y)]);
    if (!pointsClosed(clean, 0.1)) clean.push([...clean[0]]);
    return {footprint: [{outer: clean, holes: []}], bounds: box};
  }

  // 2) 凸包
  const hull = convexHull(allPts);
  if (hull.length >= 3 && Math.abs(ringArea(hull)) >= 100) {
    const closedHull = [...hull, [...hull[0]]];
    return {footprint: [{outer: closedHull, holes: []}], bounds: box};
  }

  // 3) AABB 兜底
  return {footprint: [fallbackRect], bounds: box};
}
