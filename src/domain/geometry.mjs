// L1 领域：几何纯函数。毫米、平面 X 向右 Y 向下、高度向上为正。
// 本层禁止读文件、发请求、碰 DOM（由 tests/domain.test.mjs 的静态检查兜底）。

export function pointInRing(x, y, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i], [xj, yj] = ring[j];
    if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

export function pointInPoly(x, y, p) {
  return pointInRing(x, y, p.outer) && !(p.holes || []).some(h => pointInRing(x, y, h));
}

export function boundsOf(polys) {
  const ps = polys.flatMap(p => p.outer);
  if (!ps.length) return [0, 0, 0, 0];
  return ps.reduce((b, p) => [
    Math.min(b[0], p[0]), Math.min(b[1], p[1]),
    Math.max(b[2], p[0]), Math.max(b[3], p[1])
  ], [Infinity, Infinity, -Infinity, -Infinity]);
}

// 环的有符号面积（mm²）：正为逆时针。用作柱截面、标记面积的判据。
export function ringArea(ring = []) {
  let area2 = 0;
  for (let i = 0; i < ring.length; i++) {
    const [x1, y1] = ring[i];
    const [x2, y2] = ring[(i + 1) % ring.length];
    area2 += x1 * y2 - x2 * y1;
  }
  return area2 / 2;
}

// 点到线段：返回距离、投影参数 t 与垂足。吸附与命中测试共用。
export function pointToSegment(point, a, b) {
  const [px, py] = point, [ax, ay] = a, [bx, by] = b;
  const dx = bx - ax, dy = by - ay;
  const len2 = dx * dx + dy * dy;
  if (!len2) return {distance: Math.hypot(px - ax, py - ay), t: 0, foot: [ax, ay]};
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len2));
  const foot = [ax + t * dx, ay + t * dy];
  return {distance: Math.hypot(px - foot[0], py - foot[1]), t, foot};
}

// 两线段交点；平行或不相交返回 null。交点吸附用。
export function segmentIntersection(a1, a2, b1, b2) {
  const [x1, y1] = a1, [x2, y2] = a2, [x3, y3] = b1, [x4, y4] = b2;
  const den = (x1 - x2) * (y3 - y4) - (y1 - y2) * (x3 - x4);
  if (!den) return null;
  const t = ((x1 - x3) * (y3 - y4) - (y1 - y3) * (x3 - x4)) / den;
  const u = ((x1 - x3) * (y1 - y2) - (y1 - y3) * (x1 - x2)) / den;
  if (t < 0 || t > 1 || u < 0 || u > 1) return null;
  return [x1 + t * (x2 - x1), y1 + t * (y2 - y1)];
}

// 折线包围盒（[minx, miny, maxx, maxy]），空折线返回 null。
export function polylineBounds(points = []) {
  if (!points.length) return null;
  let minx = Infinity, miny = Infinity, maxx = -Infinity, maxy = -Infinity;
  for (const [x, y] of points) {
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
    if (x < minx) minx = x;
    if (y < miny) miny = y;
    if (x > maxx) maxx = x;
    if (y > maxy) maxy = y;
  }
  return Number.isFinite(minx) ? [minx, miny, maxx, maxy] : null;
}

export function boxesOverlap(a, b, pad = 0) {
  return a[0] - pad <= b[2] && a[2] + pad >= b[0] && a[1] - pad <= b[3] && a[3] + pad >= b[1];
}

export function polygonsIntersect(a, b) {
  if (a.outer.some(p => pointInPoly(...p, b)) || b.outer.some(p => pointInPoly(...p, a))) return true;
  const cross = (p, q, r) => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
  for (let i = 0; i < a.outer.length; i++) {
    for (let j = 0; j < b.outer.length; j++) {
      const p = a.outer[i], q = a.outer[(i + 1) % a.outer.length];
      const r = b.outer[j], s = b.outer[(j + 1) % b.outer.length];
      if (cross(p, q, r) * cross(p, q, s) < 0 && cross(r, s, p) * cross(r, s, q) < 0) return true;
    }
  }
  return false;
}

