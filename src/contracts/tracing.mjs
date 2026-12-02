// L0 契约：底图描图 / 标注画布（人在图上把没识别出来的构件画出来）。
// 原则：任何识别结果都可以被人工修正；人工画的构件必须带来源与操作者，能追溯。

export const TRACE_SCHEMA = 'space-trace/v1';

// 构件来源：识别脚本、AI 提议、人工描图、导入的模型。
// AI 与识别脚本都是「提议」——未经人工核对前，置信度就是它的可核查程度。
export const PROVENANCE = ['cadvec', 'ai', 'dxf', 'manual', 'import'];
export const DEFAULT_PROVENANCE = 'manual';

// 低置信度阈值：低于它的构件在 studio 里高亮，视为待核对。
export const LOW_CONFIDENCE = 0.8;

// 允许的标注项。房间不进模型（space-model 还没有房间数组），先用标记表达。
export const TRACE_ITEM_KINDS = ['wall', 'column', 'door', 'window', 'invalid', 'remove'];

// 门/窗的默认值：来自惯例而不是图纸，写入时进数据集假设，等人工确认。
export const DOOR_DEFAULT_HEIGHT = 2100;
export const WINDOW_DEFAULTS = {sillMm: 900, headMm: 2100};

// 尺寸边界：超出范围的几何一律拒收，避免画错一个数量级还静默写盘。
export const LIMITS = {
  minThicknessMm: 1,
  maxThicknessMm: 1000,
  minWallMm: 1,
  minOpeningMm: 300,
  maxOpeningMm: 6000,
  minDoorHeightMm: 600,
  maxDoorHeightMm: 4000,
  maxWindowHeightMm: 6000,
  minColumnAreaMm2: 100
};

// 底图：图片路径 + 比例 + 原点（图片左上角对应的模型毫米坐标）。
// 比例与原点允许人工改，因为自动识别经常差一点；画布也可以两点校准。
export function underlay({file, mmPerPx, origin = [0, 0], rotationDeg = 0} = {}) {
  return {file: file ?? null, mmPerPx: Number(mmPerPx), origin: [Number(origin[0]), Number(origin[1])], rotationDeg: Number(rotationDeg) || 0};
}

export function validateUnderlay(value) {
  const problems = [];
  if (!value || typeof value !== 'object') return ['底图必须是对象'];
  if (!value.file) problems.push('底图缺少图片路径');
  if (!Number.isFinite(value.mmPerPx) || value.mmPerPx <= 0) problems.push('底图比例 mmPerPx 必须是正数');
  if (!Array.isArray(value.origin) || value.origin.length !== 2 || value.origin.some(v => !Number.isFinite(v))) problems.push('底图原点需要两个数字');
  if (![0, 90, 180, 270].includes(Number(value.rotationDeg) || 0)) problems.push('底图旋转只支持 0/90/180/270');
  return problems;
}

const num = (v) => (v === null || v === undefined || v === '' ? null : Number(v));
const pair = (p) => (Array.isArray(p) && p.length >= 2 ? [Number(p[0]), Number(p[1])] : [NaN, NaN]);

// 归一化：只保留白名单字段。provenance 故意不补默认值——
// 编辑已有构件时，来源应当沿用原构件的（领域层负责），而不是被这里改成 manual。
export function traceItem(item) {
  const common = {
    ...(typeof item?.basis === 'string' && item.basis.trim() ? {basis: item.basis.trim()} : {}),
    ...(Array.isArray(item?.sourceHandles) && item.sourceHandles.length ? {sourceHandles: item.sourceHandles.map(String)} : {}),
    ...(item?.provenance ? {provenance: item.provenance} : {}),
    ...(Number.isFinite(Number(item?.confidence)) ? {confidence: Number(item.confidence)} : {}),
    ...(typeof item?.replaceHandle === 'string' && item.replaceHandle.trim() ? {replaceHandle: item.replaceHandle.trim()} : {})
  };
  switch (item?.kind) {
    case 'invalid':
      return {kind: 'invalid', handle: item.handle == null ? null : String(item.handle), reason: item.reason == null ? null : String(item.reason)};
    case 'remove':
      return {kind: 'remove', handle: item.handle == null ? null : String(item.handle), reason: item.reason ?? null, ...common};
    case 'wall':
      return {kind: 'wall', from: pair(item.from), to: pair(item.to), thicknessMm: num(item.thicknessMm), ...common};
    case 'column':
      return {kind: 'column', polygon: Array.isArray(item.polygon) ? item.polygon.map(pair) : [], ...common};
    case 'door': {
      // 门型：平开（默认）/ 推拉 / 双扇。推拉不产生 90° 开启端，否则宽门会甩出一条几米长的扇线。
      const doorType = ['swing', 'sliding', 'double'].includes(item.doorType) ? item.doorType : 'swing';
      return {
        kind: 'door', doorType, from: pair(item.from), to: pair(item.to),
        ...(doorType === 'sliding' ? {} : {
          hinge: item.hinge === 'right' ? 'right' : 'left',
          openDirection: item.openDirection === 'out' ? 'out' : 'in'
        }),
        thicknessMm: num(item.thicknessMm), heightMm: num(item.heightMm), ...common
      };
    }
    case 'window':
      return {
        kind: 'window', from: pair(item.from), to: pair(item.to),
        thicknessMm: num(item.thicknessMm), sillMm: num(item.sillMm), headMm: num(item.headMm), ...common
      };
    default:
      return item;
  }
}

export function validateTraceItem(item) {
  const problems = [];
  if (!item || typeof item !== 'object') return ['标注项必须是对象'];
  if (!TRACE_ITEM_KINDS.includes(item.kind)) return [`未知标注项类型：${item.kind}`];

  if (item.kind === 'invalid') {
    if (!item.handle) problems.push('判无效需要 handle');
    return problems;
  }
  if (item.kind === 'remove') {
    if (!item.handle) problems.push('删除需要 handle');
    if (!item.reason) problems.push('删除要写原因');
    return problems;
  }

  const okPair = (p) => Array.isArray(p) && p.length === 2 && p.every(v => Number.isFinite(v));
  const span = (a, b) => Math.hypot(b[0] - a[0], b[1] - a[1]);
  if (item.kind === 'column') {
    if (!Array.isArray(item.polygon) || item.polygon.length < 3) problems.push('柱需要至少 3 个点的多边形');
    else if (item.polygon.some(p => !okPair(p))) problems.push('柱的多边形有非法坐标');
    else problems.push(...validateColumnRing(item.polygon));
    return problems;
  }

  if (!okPair(item.from) || !okPair(item.to)) { problems.push('需要 from / to 两个点'); return problems; }
  const width = span(item.from, item.to);
  if (item.kind === 'wall') {
    if (width < LIMITS.minWallMm) problems.push('墙的两点重合');
    if (!Number.isFinite(item.thicknessMm) || item.thicknessMm <= 0) problems.push('墙厚需为正数');
    else if (item.thicknessMm < LIMITS.minThicknessMm || item.thicknessMm > LIMITS.maxThicknessMm) problems.push('墙厚需在 1–1000mm 之间');
  }
  if (item.kind === 'door') {
    if (width < LIMITS.minOpeningMm || width > LIMITS.maxOpeningMm) problems.push(`门洞宽度需在 ${LIMITS.minOpeningMm}–${LIMITS.maxOpeningMm}mm 之间`);
    if (!Number.isFinite(item.thicknessMm) || item.thicknessMm <= 0 || item.thicknessMm > LIMITS.maxThicknessMm) problems.push('门所在墙的厚度需在 1–1000mm 之间');
    if (!Number.isFinite(item.heightMm) || item.heightMm < LIMITS.minDoorHeightMm || item.heightMm > LIMITS.maxDoorHeightMm) {
      problems.push(`门高需在 ${LIMITS.minDoorHeightMm}–${LIMITS.maxDoorHeightMm}mm 之间`);
    }
    if (!['swing', 'sliding', 'double'].includes(item.doorType || 'swing')) problems.push('门型只能是 swing / sliding / double');
    // 推拉门没有铰链与开启方向；平开与双扇才需要。
    if ((item.doorType || 'swing') !== 'sliding') {
      if (!['left', 'right'].includes(item.hinge)) problems.push('铰链侧只能是 left / right');
      if (!['in', 'out'].includes(item.openDirection)) problems.push('开启方向只能是 in / out');
    }
  }
  if (item.kind === 'window') {
    if (width < LIMITS.minOpeningMm || width > LIMITS.maxOpeningMm) problems.push(`窗宽需在 ${LIMITS.minOpeningMm}–${LIMITS.maxOpeningMm}mm 之间`);
    if (!Number.isFinite(item.thicknessMm) || item.thicknessMm <= 0 || item.thicknessMm > LIMITS.maxThicknessMm) problems.push('窗所在墙的厚度需在 1–1000mm 之间');
    if (!Number.isFinite(item.sillMm) || item.sillMm < 0 || item.sillMm > LIMITS.maxWindowHeightMm) problems.push('窗台高需在 0–6000mm 之间');
    if (!Number.isFinite(item.headMm) || item.headMm > LIMITS.maxWindowHeightMm) problems.push('窗顶高需在 0–6000mm 之间');
    else if (!(item.headMm > item.sillMm)) problems.push('窗顶必须高于窗台');
  }

  if (item.provenance !== undefined && !PROVENANCE.includes(item.provenance)) problems.push(`未知来源：${item.provenance}`);
  if (item.confidence !== undefined && (!Number.isFinite(item.confidence) || item.confidence < 0 || item.confidence > 1)) {
    problems.push('置信度需在 0–1 之间');
  }
  if (item.replaceHandle !== undefined && (typeof item.replaceHandle !== 'string' || !item.replaceHandle.trim())) {
    problems.push('replaceHandle 必须是非空字符串');
  }
  return problems;
}

// 多边形自检：面积与重复点。自相交不在契约层拦（画布会提示，人可接受）。
export function validateColumnRing(ring) {
  const problems = [];
  let area2 = 0;
  for (let i = 0; i < ring.length; i++) {
    const [x1, y1] = ring[i];
    const [x2, y2] = ring[(i + 1) % ring.length];
    area2 += x1 * y2 - x2 * y1;
    if (x1 === x2 && y1 === y2) problems.push('多边形有重复的相邻点');
  }
  if (Math.abs(area2 / 2) < LIMITS.minColumnAreaMm2) problems.push('柱的截面太小（面积小于 100mm²）');
  return problems;
}

// 一次标注提交：数据集 + 楼层 + 底图 + 构件 + 操作者。
export function traceSpec({dataset, floor = null, items = [], underlay: ul = null, actor = null, note = ''} = {}) {
  return {schema: TRACE_SCHEMA, dataset, floor, underlay: ul, items, actor, note};
}

export function validateTraceSpec(spec) {
  const problems = [];
  if (!spec || typeof spec !== 'object') return ['标注提交必须是对象'];
  if (spec.schema !== TRACE_SCHEMA) problems.push(`schema 应为 ${TRACE_SCHEMA}`);
  if (!spec.dataset) problems.push('缺少数据集 id');
  if (!spec.actor) problems.push('缺少操作者（人工改动要能追溯）');
  if (!Array.isArray(spec.items) || !spec.items.length) problems.push('至少提交一个标注项');
  else spec.items.forEach((item, i) => validateTraceItem(item).forEach(p => problems.push(`items[${i}]: ${p}`)));
  if (spec.underlay) problems.push(...validateUnderlay(spec.underlay).map(p => `底图：${p}`));
  return problems;
}

// 人工改动的记录：写进数据集，既给追溯看，也作为重建数据集时的重放源。
export function traceRecord({at, actor, floor, items = [], underlay: ul = null, note = ''} = {}) {
  const count = (kind) => items.filter(i => i.kind === kind).length;
  const byProvenance = {};
  for (const item of items) {
    const key = item.provenance || DEFAULT_PROVENANCE;
    byProvenance[key] = (byProvenance[key] || 0) + 1;
  }
  const lowConfidence = items.filter(i => Number.isFinite(i.confidence) && i.confidence < LOW_CONFIDENCE).length;
  return {
    at, actor, floor: floor ?? null,
    walls: count('wall'), columns: count('column'), doors: count('door'), windows: count('window'),
    invalid: count('invalid'), removed: count('remove'),
    lowConfidence, byProvenance, underlay: ul ?? null, note,
    items
  };
}
