// L1 领域：绘制吸附与尺寸约束。纯函数，画布和能力层共用同一份。
// 输入输出都是毫米；屏幕像素到毫米的换算在宿主（画布）里做。
import {pointToSegment, segmentIntersection} from './geometry.mjs';

// 优先级：数值越小越"硬"。同一个位置有多个候选时，先比优先级，再比距离。
export const SNAP_PRIORITY = {
  endpoint: 0,
  intersection: 1,
  midpoint: 2,
  perpendicular: 3,
  online: 4,
  axis: 5,
  grid: 9
};
export const SNAP_TYPES = Object.keys(SNAP_PRIORITY);

const round = (v) => Math.round(v * 10) / 10;
const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);

// 折线 → 线段列表；单点折线没有线段，只参与端点吸附。
function segmentsOf(entities = []) {
  const out = [];
  for (const e of entities) {
    const pts = (e.points || []).filter(p => Array.isArray(p) && p.length >= 2 && p.every(Number.isFinite));
    for (let i = 1; i < pts.length; i++) out.push({entity: e, a: pts[i - 1], b: pts[i]});
  }
  return out;
}

// 近距离候选先筛一遍：五万图元的项目里，不能对整张图两两求交。
// 用包围盒而不是端点：一条穿过光标的 3000mm 长墙，两端可能在半径之外。
function nearbyEntities(entities, point, radiusMm) {
  const r = radiusMm * 3;
  const [x, y] = point;
  return entities.filter(e => {
    let box = null;
    if (['minx', 'miny', 'maxx', 'maxy'].every(k => Number.isFinite(e[k]))) box = [e.minx, e.miny, e.maxx, e.maxy];
    else {
      for (const p of e.points || []) {
        if (!Array.isArray(p) || p.length < 2 || !Number.isFinite(p[0]) || !Number.isFinite(p[1])) continue;
        box = box ? [Math.min(box[0], p[0]), Math.min(box[1], p[1]), Math.max(box[2], p[0]), Math.max(box[3], p[1])] : [p[0], p[1], p[0], p[1]];
      }
    }
    return !!box && box[0] - r <= x && box[2] + r >= x && box[1] - r <= y && box[3] + r >= y;
  }).slice(0, 400);
}

export function snapCandidates({entities = [], point, radiusMm, lastPoint = null, gridMm = 0, modes = SNAP_TYPES}) {
  const candidates = [];
  const allow = new Set(modes);
  const near = nearbyEntities(entities, point, radiusMm);
  const push = (p, type, target) => {
    if (!allow.has(type)) return;
    if (!Array.isArray(p) || !p.every(Number.isFinite)) return;
    const d = dist(p, point);
    if (d > radiusMm + 1e-9) return;
    candidates.push({point: [round(p[0]), round(p[1])], type, distanceMm: round(d), target: target || null});
  };

  // 端点与中点
  for (const e of near) {
    const pts = e.points || [];
    for (const p of pts) push(p, 'endpoint', {id: e.id, handle: e.handle, kind: e.kind});
    for (let i = 1; i < pts.length; i++) {
      push([(pts[i - 1][0] + pts[i][0]) / 2, (pts[i - 1][1] + pts[i][1]) / 2], 'midpoint', {id: e.id, handle: e.handle, kind: e.kind});
    }
  }

  // 交点：只对靠近光标的线段两两求交（上限 80 条 → 3160 对，只在需要时发生）
  const segments = segmentsOf(near).filter(s => pointToSegment(point, s.a, s.b).distance <= radiusMm);
  for (let i = 0; i < segments.length && i < 80; i++) {
    for (let j = i + 1; j < segments.length && j < 80; j++) {
      const hit = segmentIntersection(segments[i].a, segments[i].b, segments[j].a, segments[j].b);
      if (hit) push(hit, 'intersection', {handle: segments[i].entity.handle, other: segments[j].entity.handle});
    }
  }

  // 垂足：从上一个点向已有线段作垂线；再退一步是"线上任意最近点"
  for (const s of segments) {
    const fromLast = lastPoint ? pointToSegment(lastPoint, s.a, s.b) : null;
    if (fromLast && fromLast.t > 0 && fromLast.t < 1) {
      push(fromLast.foot, 'perpendicular', {handle: s.entity.handle, kind: s.entity.kind});
    }
    const cursor = pointToSegment(point, s.a, s.b);
    if (cursor.t > 0 && cursor.t < 1) push(cursor.foot, 'online', {handle: s.entity.handle, kind: s.entity.kind});
  }

  // 轴向：从起点出发的 0/90/45 射线，取光标在射线上的投影（正交约束的手感）。
  if (lastPoint) {
    const dx = point[0] - lastPoint[0];
    const dy = point[1] - lastPoint[1];
    if (Math.hypot(dx, dy) > 0) {
      const step = Math.PI / 4;
      const angle = Math.round(Math.atan2(dy, dx) / step) * step;
      const ux = Math.cos(angle), uy = Math.sin(angle);
      const proj = dx * ux + dy * uy;
      if (proj > 0) push([lastPoint[0] + ux * proj, lastPoint[1] + uy * proj], 'axis', null);
    }
  }

  // 网格：最后兜底，默认关闭
  if (gridMm > 0) push([Math.round(point[0] / gridMm) * gridMm, Math.round(point[1] / gridMm) * gridMm], 'grid', null);

  return candidates;
}

// 选一个：先优先级，再距离。同优先级同距离时保留先出现的（端点按实体顺序，稳定）。
export function pickSnap(candidates = []) {
  let best = null;
  for (const c of candidates) {
    if (!best) { best = c; continue; }
    const pa = SNAP_PRIORITY[c.type] ?? 99;
    const pb = SNAP_PRIORITY[best.type] ?? 99;
    if (pa < pb || (pa === pb && c.distanceMm < best.distanceMm)) best = c;
  }
  return best;
}

export function snapPoint(input) {
  return pickSnap(snapCandidates(input));
}

// Shift：锁到最近的 45° 方向。取光标在该方向上的投影，位置跟着光标走，
// 而不是保留斜距——否则手感和"看到哪儿就画到哪儿"不一致。
export function constrainOrtho(from, to, stepDeg = 45) {
  const dx = to[0] - from[0];
  const dy = to[1] - from[1];
  if (!Math.hypot(dx, dy)) return [from[0], from[1]];
  const step = (stepDeg * Math.PI) / 180;
  const angle = Math.round(Math.atan2(dy, dx) / step) * step;
  const ux = Math.cos(angle), uy = Math.sin(angle);
  const proj = dx * ux + dy * uy;
  return [round(from[0] + ux * proj), round(from[1] + uy * proj)];
}

// 键入长度：方向不变，只改长度。
export function applyLength(from, to, lengthMm) {
  const dx = to[0] - from[0];
  const dy = to[1] - from[1];
  const len = Math.hypot(dx, dy);
  if (!len || !Number.isFinite(lengthMm) || lengthMm <= 0) return [to[0], to[1]];
  return [round(from[0] + (dx / len) * lengthMm), round(from[1] + (dy / len) * lengthMm)];
}

// 键盘输入：允许 "3600"、"-2000"、"3.6m"、"360cm"，统一换成毫米。
export function parseLengthMm(text) {
  const s = String(text ?? '').trim().toLowerCase();
  if (!s) return null;
  const m = /^(-?\d+(?:\.\d+)?)\s*(mm|cm|m)?$/.exec(s);
  if (!m) return null;
  const value = Number(m[1]);
  const unit = m[2] || 'mm';
  const mm = unit === 'm' ? value * 1000 : unit === 'cm' ? value * 10 : value;
  return Number.isFinite(mm) && mm !== 0 ? round(mm) : null;
}

// 墙体矩形环 → 中心线：两条短边（墙端）的中点之间就是中心线。
export function wallCenterline(ring = []) {
  if (!Array.isArray(ring) || ring.length < 3) return null;
  const edges = [];
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i], b = ring[(i + 1) % ring.length];
    const len = dist(a, b);
    if (len > 0) edges.push({a, b, len});
  }
  if (edges.length < 4) return null;
  edges.sort((x, y) => x.len - y.len);
  const [e1, e2] = edges;
  const mid = (e) => [round((e.a[0] + e.b[0]) / 2), round((e.a[1] + e.b[1]) / 2)];
  let from = mid(e1);
  let to = mid(e2);
  if (dist(from, to) < 1) return null;
  // 方向不影响吸附，但固定一个顺序，界面与测试结果才稳定。
  if (from[0] > to[0] || (from[0] === to[0] && from[1] > to[1])) [from, to] = [to, from];
  return {from, to, thicknessMm: round((e1.len + e2.len) / 2)};
}

// 离光标最近的一段墙体中心线：放门/窗时用它决定宿主与默认墙厚。
export function nearestWall(modelFloor, point, radiusMm) {
  let best = null;
  for (const wall of modelFloor?.walls || []) {
    const center = wallCenterline(wall.polygon?.outer || []);
    if (!center) continue;
    const hit = pointToSegment(point, center.from, center.to);
    if (hit.distance > radiusMm) continue;
    if (!best || hit.distance < best.distance) {
      best = {
        wall,
        from: center.from,
        to: center.to,
        thicknessMm: Number(wall.thicknessMm) || center.thicknessMm,
        distance: round(hit.distance),
        foot: hit.foot.map(round),
        t: hit.t
      };
    }
  }
  return best;
}
