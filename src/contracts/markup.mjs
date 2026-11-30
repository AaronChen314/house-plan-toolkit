// L0 契约：未识别内容的标记（「这块我看不懂」）与未识别清单。
// 标记不是构件：它不参与建模、不进三维与施工图，只是一条有待办状态的记录。
// 每条标记必须有依据与操作者；解决时必须写明去向。

export const MARKS_SCHEMA = 'space-marks/v1';
export const MARK_STATUS = ['open', 'resolved', 'dismissed'];
export const MARK_ACTIONS = ['assign', 'trace', 'invalid', 'dismiss'];
export const MARK_SHAPES = ['rect', 'polygon'];
export const MARK_LIMITS = {minAreaMm2: 100, maxRingPoints: 200};

export function emptyMarks(dataset) {
  return {schema: MARKS_SCHEMA, dataset, marks: []};
}

// 数据集内递增、人可读：MK-1、MK-2……
export function nextMarkId(marks = []) {
  let max = 0;
  for (const m of marks) {
    const hit = /^MK-(\d+)$/.exec(String(m?.id || ''));
    if (hit) max = Math.max(max, Number(hit[1]));
  }
  return `MK-${max + 1}`;
}

const isPoint = (p) => Array.isArray(p) && p.length === 2 && p.every(Number.isFinite);

function ringArea(ring = []) {
  let area2 = 0;
  for (let i = 0; i < ring.length; i++) {
    const [x1, y1] = ring[i];
    const [x2, y2] = ring[(i + 1) % ring.length];
    area2 += x1 * y2 - x2 * y1;
  }
  return area2 / 2;
}

export function markShape({kind = 'rect', ring = []} = {}) {
  return {kind, ring: (ring || []).map(p => (isPoint(p) ? [Number(p[0]), Number(p[1])] : [NaN, NaN]))};
}

export function markItem({id, floor, shape, note, basis, guess = null, sourceHandles = [], createdBy, createdAt} = {}) {
  return {
    id,
    status: 'open',
    floor: floor ?? null,
    shape: markShape(shape),
    guess: guess ? {kind: String(guess.kind || ''), label: String(guess.label || '')} : null,
    note: String(note || ''),
    basis: String(basis || ''),
    sourceHandles: (sourceHandles || []).map(String),
    createdBy: createdBy ?? null,
    createdAt: createdAt ?? null,
    resolution: null,
    history: []
  };
}

export function validateMark(mark, {floors = null, handles = null} = {}) {
  const problems = [];
  if (!mark || typeof mark !== 'object') return ['标记必须是对象'];
  if (typeof mark.id !== 'string' || !/^MK-\d+$/.test(mark.id)) problems.push(`标记 id 需形如 MK-1：${mark.id}`);
  if (!MARK_STATUS.includes(mark.status)) problems.push(`标记状态不合法：${mark.status}`);
  if (floors && mark.floor && !floors.includes(mark.floor)) problems.push(`标记 ${mark.id} 的楼层不存在：${mark.floor}`);
  if (!mark.shape || !MARK_SHAPES.includes(mark.shape.kind)) problems.push(`标记 ${mark.id} 的形状只能是 rect / polygon`);
  else {
    const ring = mark.shape.ring || [];
    if (ring.length < 3) problems.push(`标记 ${mark.id} 至少需要 3 个点`);
    else if (ring.some(p => !isPoint(p))) problems.push(`标记 ${mark.id} 有非法坐标`);
    else if (Math.abs(ringArea(ring)) < MARK_LIMITS.minAreaMm2) problems.push(`标记 ${mark.id} 的范围太小（面积小于 100mm²）`);
    if (ring.length > MARK_LIMITS.maxRingPoints) problems.push(`标记 ${mark.id} 的点数超过 ${MARK_LIMITS.maxRingPoints}`);
  }
  if (!String(mark.note || '').trim()) problems.push(`标记 ${mark.id} 需要一句说明`);
  if (!String(mark.basis || '').trim()) problems.push(`标记 ${mark.id} 缺少依据`);
  if (!mark.createdBy) problems.push(`标记 ${mark.id} 缺少创建人`);
  if (!mark.createdAt) problems.push(`标记 ${mark.id} 缺少创建时间`);
  if (handles && mark.sourceHandles?.length) {
    for (const h of mark.sourceHandles) if (!handles.has(h)) problems.push(`标记 ${mark.id} 引用了不存在的图元：${h}`);
  }
  if (mark.status === 'open' && mark.resolution) problems.push(`标记 ${mark.id} 是待处理状态，不应带解决记录`);
  if (mark.status !== 'open') {
    const r = mark.resolution || {};
    if (!MARK_ACTIONS.includes(r.action)) problems.push(`标记 ${mark.id} 的解决动作不合法：${r.action}`);
    if (!String(r.basis || '').trim()) problems.push(`标记 ${mark.id} 解决时必须写依据`);
    if (!r.at || !r.by) problems.push(`标记 ${mark.id} 的解决记录缺少操作者或时间`);
    if (r.action === 'dismiss' && mark.status !== 'dismissed') problems.push(`标记 ${mark.id} 的忽略动作应把状态改为 dismissed`);
  }
  return problems;
}

export function validateMarks(doc, {dataset, floors = null, handles = null} = {}) {
  const problems = [];
  if (!doc || doc.schema !== MARKS_SCHEMA) { problems.push(`不是 ${MARKS_SCHEMA}：${doc?.schema}`); return problems; }
  if (dataset && doc.dataset !== dataset) problems.push(`标记文件的数据集是 ${doc.dataset}，与 ${dataset} 不一致`);
  if (!Array.isArray(doc.marks)) { problems.push('marks 必须是数组'); return problems; }
  const seen = new Set();
  for (const m of doc.marks) {
    problems.push(...validateMark(m, {floors, handles}));
    if (seen.has(m?.id)) problems.push(`重复的标记 id：${m.id}`);
    seen.add(m?.id);
  }
  return problems;
}

// 解决一条标记：返回新的标记对象（不改输入）。
export function resolveMark(mark, {action, targets = [], basis, by, at, note = ''} = {}) {
  if (mark.status !== 'open') throw new Error(`标记 ${mark.id} 已经处理过了`);
  if (!MARK_ACTIONS.includes(action)) throw new Error(`未知的解决动作：${action}`);
  if (!String(basis || '').trim()) throw new Error('解决标记必须写依据');
  if (!by || !at) throw new Error('解决标记必须记录操作者与时间');
  if (action === 'dismiss' && !String(note || '').trim()) throw new Error('忽略标记要写一句原因');
  return {
    ...mark,
    status: action === 'dismiss' ? 'dismissed' : 'resolved',
    resolution: {action, targets: (targets || []).map(String), basis: String(basis).trim(), note: String(note || ''), by, at}
  };
}

// 撤回：误点「忽略」或后续发现还是构件时使用。保留历史。
export function reopenMark(mark, {by, at, reason = ''} = {}) {
  if (mark.status === 'open') throw new Error(`标记 ${mark.id} 本来就是待处理`);
  if (!by || !at) throw new Error('撤回标记必须记录操作者与时间');
  return {
    ...mark,
    status: 'open',
    resolution: null,
    history: [...(mark.history || []), {action: 'reopen', previous: mark.resolution, by, at, reason: String(reason || '')}]
  };
}

export function markSummary(marks = []) {
  const counts = {open: 0, resolved: 0, dismissed: 0};
  const byFloor = {};
  for (const m of marks) {
    counts[m.status] = (counts[m.status] || 0) + 1;
    const key = m.floor || '-';
    byFloor[key] = byFloor[key] || {open: 0, resolved: 0, dismissed: 0};
    byFloor[key][m.status] = (byFloor[key][m.status] || 0) + 1;
  }
  return {...counts, total: marks.length, byFloor};
}
