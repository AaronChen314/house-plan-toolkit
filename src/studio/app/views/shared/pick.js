// 设计工作台：共用 2D 平面拾取内核（纯函数，零 DOM 依赖）。
// 规则：
//   1. 屏幕像素容差：Math.max(150, 10 / Math.max(scalePxPerMm, 1e-4))；
//   2. 优先级：camera > door/window 扇实体线（开启扇弧不参与门拾取）> wall/column > furniture > room；
//   3. 重叠处 3000ms 内连续点击循环切换候选；
//   4. 框选：左→右（x2 >= x1）全包含，右→左（x2 < x1）包围盒/线段相交。
import {
  pointInPoly,
  pointToSegment,
  segmentIntersection,
  boxesOverlap,
  polylineBounds
} from '../../../../domain/geometry.mjs';

export const CYCLE_WINDOW_MS = 3000;

const PRIORITY = {
  camera: 0,
  door: 1,
  window: 1,
  wall: 2,
  column: 2,
  furniture: 3,
  room: 4
};

const isPoint2 = (p) => Array.isArray(p) && p.length >= 2 && Number.isFinite(p[0]) && Number.isFinite(p[1]);
const isBounds4 = (b) => Array.isArray(b) && b.length === 4 && b.every(Number.isFinite);

export function toleranceForScale(scalePxPerMm) {
  const safeScale = Number.isFinite(scalePxPerMm) ? Math.max(scalePxPerMm, 1e-4) : 1e-4;
  return Math.max(150, 10 / safeScale);
}

function toHiddenSet(hiddenLayers) {
  if (hiddenLayers instanceof Set) return hiddenLayers;
  if (Array.isArray(hiddenLayers)) return new Set(hiddenLayers);
  return new Set();
}

function isLayerHidden(hidden, names) {
  for (const name of names) {
    if (hidden.has(name)) return true;
  }
  return false;
}

function normalizePolygon(source) {
  if (!source) return null;
  if (Array.isArray(source)) {
    if (source.length >= 3 && isPoint2(source[0])) return {outer: source, holes: []};
    return null;
  }
  if (Array.isArray(source.outer) && source.outer.length >= 3) {
    return {outer: source.outer, holes: Array.isArray(source.holes) ? source.holes : []};
  }
  return null;
}

function normalizePolygonList(source) {
  if (!source) return [];
  if (Array.isArray(source)) {
    if (source.length >= 3 && isPoint2(source[0])) return [{outer: source, holes: []}];
    return source.map(normalizePolygon).filter(Boolean);
  }
  const single = normalizePolygon(source);
  return single ? [single] : [];
}

function rectPolyOf(bounds) {
  const [x1, y1, x2, y2] = bounds;
  return {outer: [[x1, y1], [x2, y1], [x2, y2], [x1, y2]], holes: []};
}

function minDistanceToRingEdges(pointMm, ring) {
  let best = Infinity;
  const n = ring.length;
  for (let i = 0; i < n; i += 1) {
    const a = ring[i];
    const b = ring[(i + 1) % n];
    if (a[0] === b[0] && a[1] === b[1]) continue;
    const d = pointToSegment(pointMm, a, b).distance;
    if (d < best) best = d;
  }
  return best;
}

function distanceToPolygon(pointMm, poly, toleranceMm) {
  const box = polylineBounds(poly.outer);
  if (!box) return Infinity;
  const [px, py] = pointMm;
  if (
    px < box[0] - toleranceMm || px > box[2] + toleranceMm
    || py < box[1] - toleranceMm || py > box[3] + toleranceMm
  ) {
    return Infinity;
  }
  if (pointInPoly(px, py, poly)) return 0;
  return minDistanceToRingEdges(pointMm, poly.outer);
}

function cameraAnchor(cam) {
  if (!cam || typeof cam !== 'object') return null;
  if (isPoint2(cam.anchor)) return [cam.anchor[0], cam.anchor[1]];
  if (isPoint2(cam.position)) return [cam.position[0], cam.position[1]];
  if (isPoint2(cam.target)) return [cam.target[0], cam.target[1]];
  return null;
}

function doorLeafSegment(door) {
  // 门扇实体线：hinge → openEnd。开启扇弧与门洞线不参与门拾取，保证门洞所在墙体可被点中。
  if (isPoint2(door?.hinge) && isPoint2(door?.openEnd)) {
    return [door.hinge, door.openEnd];
  }
  if (isPoint2(door?.hinge) && isPoint2(door?.closedEnd)) {
    return [door.hinge, door.closedEnd];
  }
  return null;
}

function compareCandidates(a, b) {
  if (a.priority !== b.priority) return a.priority - b.priority;
  if (Math.abs(a.distanceMm - b.distanceMm) > 1e-6) return a.distanceMm - b.distanceMm;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

export function hitTestPlan({
  pointMm,
  scalePxPerMm = 0.05,
  floorModel = null,
  cameras = [],
  hiddenLayers = new Set()
} = {}) {
  if (!isPoint2(pointMm)) return [];

  const toleranceMm = toleranceForScale(scalePxPerMm);
  const hidden = toHiddenSet(hiddenLayers);
  const hits = [];
  const pushHit = (kind, id, label, distanceMm) => {
    hits.push({
      kind,
      id: String(id),
      label: String(label || id),
      distanceMm: Math.round(distanceMm * 1000) / 1000,
      priority: PRIORITY[kind] ?? 9
    });
  };

  // 1) 固定机位视锥锚点
  if (!isLayerHidden(hidden, ['camera', 'cameras'])) {
    const seenCams = new Set();
    const camPool = [
      ...(Array.isArray(cameras) ? cameras : []),
      ...(Array.isArray(floorModel?.cameras) ? floorModel.cameras : [])
    ];
    for (const cam of camPool) {
      const id = cam?.id;
      if (!id || seenCams.has(id)) continue;
      seenCams.add(id);
      const anchor = cameraAnchor(cam);
      if (!anchor) continue;
      const dist = Math.hypot(pointMm[0] - anchor[0], pointMm[1] - anchor[1]);
      if (dist <= toleranceMm) {
        pushHit('camera', id, cam.label || id, dist);
      }
    }
  }

  if (!floorModel || typeof floorModel !== 'object') {
    return hits.sort(compareCandidates).map(({kind, id, label, distanceMm}) => ({kind, id, label, distanceMm}));
  }

  // 2) 门扇实体线（开启扇弧不参与拾取）
  if (!isLayerHidden(hidden, ['door', 'doors', 'openings'])) {
    for (const door of Array.isArray(floorModel.doors) ? floorModel.doors : []) {
      const id = door?.handle ?? door?.id;
      if (!id) continue;
      const seg = doorLeafSegment(door);
      if (!seg) continue;
      const dist = pointToSegment(pointMm, seg[0], seg[1]).distance;
      if (dist <= toleranceMm) {
        pushHit('door', id, door.label || id, dist);
      }
    }
  }

  // 3) 窗洞实体线 / 轮廓
  if (!isLayerHidden(hidden, ['window', 'windows', 'windowOpenings', 'openings'])) {
    const windows = Array.isArray(floorModel.windowOpenings)
      ? floorModel.windowOpenings
      : (Array.isArray(floorModel.windows) ? floorModel.windows : []);
    for (const win of windows) {
      const id = win?.handle ?? win?.id;
      if (!id) continue;
      const poly = normalizePolygon(win.footprint) || normalizePolygon(win.polygon);
      let dist = Infinity;
      if (poly) {
        dist = distanceToPolygon(pointMm, poly, toleranceMm);
      } else if (isPoint2(win.a) && isPoint2(win.b)) {
        dist = pointToSegment(pointMm, win.a, win.b).distance;
      }
      if (dist <= toleranceMm) {
        pushHit('window', id, win.label || id, dist);
      }
    }
  }

  // 4) 墙体与柱体
  if (!isLayerHidden(hidden, ['wall', 'walls'])) {
    for (const wall of Array.isArray(floorModel.walls) ? floorModel.walls : []) {
      const id = wall?.handle ?? wall?.id;
      if (!id) continue;
      const poly = normalizePolygon(wall.polygon) || normalizePolygon(wall);
      let dist = Infinity;
      if (poly) {
        dist = distanceToPolygon(pointMm, poly, toleranceMm);
      } else if (isPoint2(wall.a) && isPoint2(wall.b)) {
        const half = (Number.isFinite(wall.thicknessMm) ? wall.thicknessMm : 120) / 2;
        dist = Math.max(0, pointToSegment(pointMm, wall.a, wall.b).distance - half);
      }
      if (dist <= toleranceMm) {
        pushHit('wall', id, wall.label || id, dist);
      }
    }
  }

  if (!isLayerHidden(hidden, ['column', 'columns'])) {
    for (const col of Array.isArray(floorModel.columns) ? floorModel.columns : []) {
      const id = col?.handle ?? col?.id;
      if (!id) continue;
      const poly = normalizePolygon(col.polygon) || normalizePolygon(col);
      if (!poly) continue;
      const dist = distanceToPolygon(pointMm, poly, toleranceMm);
      if (dist <= toleranceMm) {
        pushHit('column', id, col.label || id, dist);
      }
    }
  }

  // 5) 家具轮廓
  if (!isLayerHidden(hidden, ['furniture'])) {
    for (const item of Array.isArray(floorModel.furniture) ? floorModel.furniture : []) {
      const id = item?.id ?? item?.handle;
      if (!id) continue;
      const polys = normalizePolygonList(item.footprint);
      if (!polys.length && isBounds4(item.bounds)) polys.push(rectPolyOf(item.bounds));
      let dist = Infinity;
      for (const poly of polys) {
        const d = distanceToPolygon(pointMm, poly, toleranceMm);
        if (d < dist) dist = d;
      }
      if (dist <= toleranceMm) {
        pushHit('furniture', id, item.label || id, dist);
      }
    }
  }

  // 6) 房间多边形面
  if (!isLayerHidden(hidden, ['room', 'rooms'])) {
    for (const room of Array.isArray(floorModel.rooms) ? floorModel.rooms : []) {
      const id = room?.id;
      if (!id) continue;
      const poly = normalizePolygon(room.polygon) || normalizePolygon(room.ring);
      if (!poly) continue;
      const box = polylineBounds(poly.outer);
      if (!box) continue;
      const [px, py] = pointMm;
      if (px < box[0] - 1 || px > box[2] + 1 || py < box[1] - 1 || py > box[3] + 1) continue;
      if (pointInPoly(px, py, poly) || minDistanceToRingEdges(pointMm, poly.outer) <= 1) {
        pushHit('room', id, room.name || room.label || id, 0);
      }
    }
  }

  return hits
    .sort(compareCandidates)
    .map(({kind, id, label, distanceMm}) => ({kind, id, label, distanceMm}));
}

function candidateKeys(candidates) {
  return candidates.map(c => `${c.kind}:${c.id}`);
}

function sameKeyList(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

export function cycleCandidate(prevPick, candidates, nowMs = Date.now(), options = {}) {
  if (!Array.isArray(candidates) || candidates.length === 0) {
    return {selected: null, index: -1, total: 0, atMs: nowMs, keys: []};
  }

  const keys = candidateKeys(candidates);
  const prevAt = prevPick?.atMs ?? prevPick?.nowMs ?? prevPick?.timestamp;
  const withinWindow = Number.isFinite(prevAt)
    && nowMs >= prevAt
    && (nowMs - prevAt) <= CYCLE_WINDOW_MS;

  let sameSpot = true;
  if (isPoint2(prevPick?.pointMm) && isPoint2(options?.pointMm)) {
    const maxMoveMm = Number.isFinite(options.maxMoveMm) ? options.maxMoveMm : 250;
    sameSpot = Math.hypot(
      options.pointMm[0] - prevPick.pointMm[0],
      options.pointMm[1] - prevPick.pointMm[1]
    ) <= maxMoveMm;
  }

  let nextIndex = 0;
  if (withinWindow && sameSpot && prevPick) {
    if (Array.isArray(prevPick.keys)) {
      if (sameKeyList(prevPick.keys, keys) && Number.isInteger(prevPick.index)) {
        nextIndex = (prevPick.index + 1) % candidates.length;
      }
    } else if (prevPick.selected) {
      const prevKey = `${prevPick.selected.kind}:${prevPick.selected.id}`;
      const matchIdx = keys.indexOf(prevKey);
      if (matchIdx >= 0) {
        nextIndex = (matchIdx + 1) % candidates.length;
      }
    }
  }

  return {
    selected: candidates[nextIndex],
    index: nextIndex,
    total: candidates.length,
    atMs: nowMs,
    keys,
    ...(isPoint2(options?.pointMm) ? {pointMm: [...options.pointMm]} : {})
  };
}

// ---------- 框选求交（左→右包含、右→左相交） ----------

function pointInRect(p, rect) {
  return p[0] >= rect[0] && p[0] <= rect[2] && p[1] >= rect[1] && p[1] <= rect[3];
}

function boxContainedIn(inner, outer) {
  return inner[0] >= outer[0] && inner[2] <= outer[2]
    && inner[1] >= outer[1] && inner[3] <= outer[3];
}

function rectEdges(rect) {
  const [x1, y1, x2, y2] = rect;
  return [
    [[x1, y1], [x2, y1]],
    [[x2, y1], [x2, y2]],
    [[x2, y2], [x1, y2]],
    [[x1, y2], [x1, y1]]
  ];
}

function segmentIntersectsRect(a, b, rect, edges) {
  if (pointInRect(a, rect) || pointInRect(b, rect)) return true;
  const segBox = [
    Math.min(a[0], b[0]),
    Math.min(a[1], b[1]),
    Math.max(a[0], b[0]),
    Math.max(a[1], b[1])
  ];
  if (!boxesOverlap(segBox, rect)) return false;
  for (const [e1, e2] of edges) {
    if (segmentIntersection(a, b, e1, e2)) return true;
  }
  return false;
}

function polygonIntersectsRect(poly, polyBox, rect, edges, corners) {
  if (!boxesOverlap(polyBox, rect)) return false;
  if (boxContainedIn(polyBox, rect)) return true;
  const ring = poly.outer;
  for (let i = 0; i < ring.length; i += 1) {
    if (pointInRect(ring[i], rect)) return true;
  }
  for (const corner of corners) {
    if (pointInPoly(corner[0], corner[1], poly)) return true;
  }
  const n = ring.length;
  for (let i = 0; i < n; i += 1) {
    const a = ring[i];
    const b = ring[(i + 1) % n];
    if (a[0] === b[0] && a[1] === b[1]) continue;
    if (segmentIntersectsRect(a, b, rect, edges)) return true;
  }
  return false;
}

function matchPolygons(polys, mode, rect, edges, corners) {
  if (!polys.length) return false;
  if (mode === 'contain') {
    for (const poly of polys) {
      const box = polylineBounds(poly.outer);
      if (!box || !boxContainedIn(box, rect)) return false;
    }
    return true;
  }
  for (const poly of polys) {
    const box = polylineBounds(poly.outer);
    if (box && polygonIntersectsRect(poly, box, rect, edges, corners)) return true;
  }
  return false;
}

function matchSegment(a, b, mode, rect, edges) {
  if (mode === 'contain') {
    return pointInRect(a, rect) && pointInRect(b, rect);
  }
  return segmentIntersectsRect(a, b, rect, edges);
}

export function boxSelectPlan({
  boxMm,
  floorModel = null,
  hiddenLayers = new Set(),
  includeRooms = false
} = {}) {
  if (!isBounds4(boxMm) || !floorModel || typeof floorModel !== 'object') {
    return {mode: 'contain', rect: [0, 0, 0, 0], items: []};
  }

  const [x1, y1, x2, y2] = boxMm;
  const mode = x2 >= x1 ? 'contain' : 'intersect';
  const rect = [Math.min(x1, x2), Math.min(y1, y2), Math.max(x1, x2), Math.max(y1, y2)];
  const edges = rectEdges(rect);
  const corners = [
    [rect[0], rect[1]],
    [rect[2], rect[1]],
    [rect[2], rect[3]],
    [rect[0], rect[3]]
  ];
  const hidden = toHiddenSet(hiddenLayers);
  const items = [];

  if (!isLayerHidden(hidden, ['wall', 'walls'])) {
    for (const wall of Array.isArray(floorModel.walls) ? floorModel.walls : []) {
      const id = wall?.handle ?? wall?.id;
      if (!id) continue;
      const poly = normalizePolygon(wall.polygon) || normalizePolygon(wall);
      const matched = poly
        ? matchPolygons([poly], mode, rect, edges, corners)
        : (isPoint2(wall.a) && isPoint2(wall.b) ? matchSegment(wall.a, wall.b, mode, rect, edges) : false);
      if (matched) items.push({kind: 'wall', id: String(id), label: String(wall.label || id)});
    }
  }

  if (!isLayerHidden(hidden, ['column', 'columns'])) {
    for (const col of Array.isArray(floorModel.columns) ? floorModel.columns : []) {
      const id = col?.handle ?? col?.id;
      if (!id) continue;
      const poly = normalizePolygon(col.polygon) || normalizePolygon(col);
      if (poly && matchPolygons([poly], mode, rect, edges, corners)) {
        items.push({kind: 'column', id: String(id), label: String(col.label || id)});
      }
    }
  }

  if (!isLayerHidden(hidden, ['door', 'doors', 'openings'])) {
    for (const door of Array.isArray(floorModel.doors) ? floorModel.doors : []) {
      const id = door?.handle ?? door?.id;
      if (!id) continue;
      const seg = doorLeafSegment(door);
      if (seg && matchSegment(seg[0], seg[1], mode, rect, edges)) {
        items.push({kind: 'door', id: String(id), label: String(door.label || id)});
      }
    }
  }

  if (!isLayerHidden(hidden, ['window', 'windows', 'windowOpenings', 'openings'])) {
    const windows = Array.isArray(floorModel.windowOpenings)
      ? floorModel.windowOpenings
      : (Array.isArray(floorModel.windows) ? floorModel.windows : []);
    for (const win of windows) {
      const id = win?.handle ?? win?.id;
      if (!id) continue;
      const poly = normalizePolygon(win.footprint) || normalizePolygon(win.polygon);
      const matched = poly
        ? matchPolygons([poly], mode, rect, edges, corners)
        : (isPoint2(win.a) && isPoint2(win.b) ? matchSegment(win.a, win.b, mode, rect, edges) : false);
      if (matched) items.push({kind: 'window', id: String(id), label: String(win.label || id)});
    }
  }

  if (!isLayerHidden(hidden, ['furniture'])) {
    for (const item of Array.isArray(floorModel.furniture) ? floorModel.furniture : []) {
      const id = item?.id ?? item?.handle;
      if (!id) continue;
      const polys = normalizePolygonList(item.footprint);
      if (!polys.length && isBounds4(item.bounds)) polys.push(rectPolyOf(item.bounds));
      if (polys.length && matchPolygons(polys, mode, rect, edges, corners)) {
        items.push({kind: 'furniture', id: String(id), label: String(item.label || id)});
      }
    }
  }

  if (includeRooms && !isLayerHidden(hidden, ['room', 'rooms'])) {
    for (const room of Array.isArray(floorModel.rooms) ? floorModel.rooms : []) {
      const id = room?.id;
      if (!id) continue;
      const poly = normalizePolygon(room.polygon) || normalizePolygon(room.ring);
      if (poly && matchPolygons([poly], mode, rect, edges, corners)) {
        items.push({kind: 'room', id: String(id), label: String(room.name || room.label || id)});
      }
    }
  }

  return {mode, rect, items};
}
