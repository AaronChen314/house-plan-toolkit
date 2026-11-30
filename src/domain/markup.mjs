// L1 领域：未识别清单的聚合与聚类。纯函数，只读输入，不读写文件。
// 三条来源：未标注图元、低置信构件、人工标记。计数永远是"算出来的"，不落库。
import {pointInRing} from './geometry.mjs';
import {LOW_CONFIDENCE} from '../contracts/tracing.mjs';

const CLUSTER = {gapMm: 600, cellMm: 800, maxClusters: 60};

const round = (v) => Math.round(v * 10) / 10;
const entityKey = (e) => e.id || e.handle || null;
const boxOfPoints = (points = []) => {
  let minx = Infinity, miny = Infinity, maxx = -Infinity, maxy = -Infinity;
  for (const p of points) {
    if (!Array.isArray(p) || p.length < 2) continue;
    const [x, y] = p;
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
    if (x < minx) minx = x;
    if (y < miny) miny = y;
    if (x > maxx) maxx = x;
    if (y > maxy) maxy = y;
  }
  return Number.isFinite(minx) ? [round(minx), round(miny), round(maxx), round(maxy)] : null;
};

export function markBox(mark) {
  return boxOfPoints(mark?.shape?.ring || []);
}

export function markAtPoint(marks = [], [x, y] = []) {
  for (const mark of marks) {
    const ring = mark?.shape?.ring || [];
    if (mark.status !== 'open' || ring.length < 3) continue;
    if (pointInRing(x, y, ring)) return mark;
  }
  return null;
}

// 未标注图元聚成区域：按网格分桶，相邻（含 bbox 膨胀）即合并。
// 输出顺序确定：先按面积从大到小，再按 bbox，便于清单稳定。
export function clusterUnassigned({entities = [], assigned = {}, gapMm = CLUSTER.gapMm, cellMm = CLUSTER.cellMm, limit = CLUSTER.maxClusters} = {}) {
  const loose = [];
  for (const e of entities) {
    const key = entityKey(e);
    if (!key || assigned[key]) continue;
    const box = e.minx != null && e.maxx != null
      ? [e.minx, e.miny, e.maxx, e.maxy]
      : boxOfPoints(e.points || []);
    if (!box) continue;
    loose.push({key, box, entity: e, layer: e.layer || null});
  }
  if (!loose.length) return [];

  const buckets = new Map();
  const cellOf = (v) => Math.floor(v / cellMm);
  loose.forEach((item, index) => { item.index = index; });
  for (const item of loose) {
    const cx = cellOf((item.box[0] + item.box[2]) / 2);
    const cy = cellOf((item.box[1] + item.box[3]) / 2);
    const key = `${cx}:${cy}`;
    if (!buckets.has(key)) buckets.set(key, []);
    buckets.get(key).push(item);
  }

  const parent = new Map(loose.map((it, i) => [i, i]));
  const find = (i) => {
    while (parent.get(i) !== i) {
      parent.set(i, parent.get(parent.get(i)));
      i = parent.get(i);
    }
    return i;
  };
  const union = (a, b) => {
    const ra = find(a), rb = find(b);
    if (ra !== rb) parent.set(Math.max(ra, rb), Math.min(ra, rb));
  };
  const overlaps = (a, b) => a[0] - gapMm <= b[2] && a[2] + gapMm >= b[0] && a[1] - gapMm <= b[3] && a[3] + gapMm >= b[1];

  for (const item of loose) {
    const cx = cellOf((item.box[0] + item.box[2]) / 2);
    const cy = cellOf((item.box[1] + item.box[3]) / 2);
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        const list = buckets.get(`${cx + dx}:${cy + dy}`);
        if (!list) continue;
        for (const other of list) {
          if (other.index === item.index) continue;
          if (overlaps(item.box, other.box)) union(item.index, other.index);
        }
      }
    }
  }

  const groups = new Map();
  for (let i = 0; i < loose.length; i++) {
    const root = find(i);
    if (!groups.has(root)) groups.set(root, []);
    groups.get(root).push(loose[i]);
  }

  const clusters = [...groups.values()].map(parts => {
    const boxes = parts.map(p => p.box);
    const bbox = boxes.reduce((b, x) => [
      Math.min(b[0], x[0]), Math.min(b[1], x[1]), Math.max(b[2], x[2]), Math.max(b[3], x[3])
    ], [Infinity, Infinity, -Infinity, -Infinity]);
    const layers = [...new Set(parts.map(p => p.layer).filter(Boolean))].sort();
    return {
      bbox: bbox.map(round),
      handles: parts.map(p => p.key).sort(),
      layers,
      count: parts.length
    };
  });
  clusters.sort((a, b) => {
    const area = (c) => (c.bbox[2] - c.bbox[0]) * (c.bbox[3] - c.bbox[1]);
    if (area(a) !== area(b)) return area(b) - area(a);
    if (a.bbox[1] !== b.bbox[1]) return a.bbox[1] - b.bbox[1];
    return a.bbox[0] - b.bbox[0];
  });
  return clusters.slice(0, limit).map((c, i) => ({...c, id: `UNASSIGNED-${i + 1}`}));
}

// 模型里置信度低的构件：墙/柱按 handle，门/窗按 id。
export function lowConfidenceItems(model, floorId = null, threshold = LOW_CONFIDENCE) {
  const out = [];
  const floors = (model?.floors || []).filter(f => !floorId || f.id === floorId);
  for (const f of floors) {
    for (const w of f.walls || []) {
      if (!(Number.isFinite(w.confidence) && w.confidence < threshold)) continue;
      out.push({
        id: `LOW-${w.handle}`,
        source: 'lowConfidence',
        floor: f.id,
        bbox: boxOfPoints(w.polygon?.outer || []),
        handles: [w.handle].filter(Boolean),
        layers: [],
        count: 1,
        confidence: w.confidence,
        kind: 'wall',
        reason: `墙体置信度 ${w.confidence}，低于 ${threshold}`
      });
    }
    for (const c of f.columns || []) {
      if (!(Number.isFinite(c.confidence) && c.confidence < threshold)) continue;
      const handle = c.handle || c.id;
      out.push({
        id: `LOW-${handle}`, source: 'lowConfidence', floor: f.id,
        bbox: boxOfPoints(c.polygon?.outer || []), handles: [handle].filter(Boolean), layers: [],
        count: 1, confidence: c.confidence, kind: 'column', reason: `柱置信度 ${c.confidence}，低于 ${threshold}`
      });
    }
    for (const d of f.doors || []) {
      if (!(Number.isFinite(d.confidence) && d.confidence < threshold)) continue;
      out.push({
        id: `LOW-${d.id}`, source: 'lowConfidence', floor: f.id,
        bbox: boxOfPoints([d.hinge, d.closedEnd, d.openEnd].filter(Boolean)), handles: [d.id], layers: [],
        count: 1, confidence: d.confidence, kind: 'door', reason: `门置信度 ${d.confidence}，低于 ${threshold}`
      });
    }
    for (const w of f.windowOpenings || []) {
      if (!(Number.isFinite(w.confidence) && w.confidence < threshold)) continue;
      out.push({
        id: `LOW-${w.id}`, source: 'lowConfidence', floor: f.id,
        bbox: boxOfPoints(w.footprint?.outer || []), handles: [w.id], layers: [],
        count: 1, confidence: w.confidence, kind: 'window', reason: `窗置信度 ${w.confidence}，低于 ${threshold}`
      });
    }
  }
  return out;
}

// 合并三源，产出清单条目。floor 为空表示全部楼层。
export function queueItems({model = null, assignments = {}, marks = [], entities = [], floor = null, threshold = LOW_CONFIDENCE, limit = 200} = {}) {
  const items = [];
  const byId = new Map(entities.map(e => [entityKey(e), e]));
  const unassigned = clusterUnassigned({entities, assigned: assignments});
  for (const c of unassigned) {
    items.push({
      id: c.id,
      source: 'unassigned',
      floor: floor || null,
      bbox: c.bbox,
      handles: c.handles,
      layers: c.layers,
      count: c.count,
      confidence: null,
      reason: '图元未指派构件类别'
    });
  }
  // 图纸层的 AI 提议：已指派类别但置信度低，同样要人看一眼；它还没进模型，不能只查构件。
  for (const [id, a] of Object.entries(assignments || {})) {
    if (!(Number.isFinite(a?.confidence) && a.confidence < threshold)) continue;
    const entity = byId.get(id);
    if (!entity) continue;
    items.push({
      id: `LOW-${id}`,
      source: 'lowConfidence',
      floor: floor || null,
      bbox: boxOfPoints(entity.points || []),
      handles: [id],
      layers: entity.layer ? [entity.layer] : [],
      count: 1,
      confidence: a.confidence,
      kind: a.kind || null,
      reason: `图元 ${id} 的构件类别置信度 ${a.confidence}，低于 ${threshold}`
    });
  }
  if (model) items.push(...lowConfidenceItems(model, floor, threshold));
  for (const m of marks) {
    if (m.status !== 'open') continue;
    if (floor && m.floor && m.floor !== floor) continue;
    items.push({
      id: m.id,
      source: 'mark',
      floor: m.floor || null,
      bbox: markBox(m),
      handles: m.sourceHandles || [],
      layers: [],
      count: 1,
      confidence: null,
      markId: m.id,
      note: m.note,
      reason: m.note || '人工标记：待确认'
    });
  }
  const order = {unassigned: 0, lowConfidence: 1, mark: 2};
  items.sort((a, b) => {
    if (order[a.source] !== order[b.source]) return order[a.source] - order[b.source];
    const ay = a.bbox?.[1] ?? 0, by = b.bbox?.[1] ?? 0;
    if (ay !== by) return ay - by;
    const ax = a.bbox?.[0] ?? 0, bx = b.bbox?.[0] ?? 0;
    return ax - bx;
  });
  return items.slice(0, limit);
}

export function countBySource(items = []) {
  const counts = {unassigned: 0, lowConfidence: 0, marks: 0, total: items.length};
  for (const it of items) {
    if (it.source === 'unassigned') counts.unassigned += 1;
    else if (it.source === 'lowConfidence') counts.lowConfidence += 1;
    else if (it.source === 'mark') counts.marks += 1;
  }
  return counts;
}
