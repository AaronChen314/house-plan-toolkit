// L1 领域：标注几何与描图合并。纯函数，不读写文件。
// 画布、CLI、AI 提议走同一条合并路径：前端只提交原始输入（from/to、多边形），
// 墙环、门窗轮廓都由这里重算，界面与落盘不可能不一致。
import {DEFAULT_PROVENANCE, LOW_CONFIDENCE} from '../contracts/tracing.mjs';
import {ringArea} from './geometry.mjs';
import {pixelToModel} from './underlay.mjs';

const round = (v) => Math.round(v * 10) / 10;

// 几何摘要键：同一几何永远得到同一个键，可幂等覆盖。
function keyOf(numbers = []) {
  return numbers
    .map(v => String(round(v)).replace(/\./g, 'p').replace(/-/g, 'm'))
    .join('_');
}

// 图片像素 → 模型毫米。rotationDeg 只做 90° 的整数倍，先旋转再平移。
// 模型与图片都是 y 向下，不翻 y；heightPx 仅为兼容旧调用签名保留。
export function imageToModel(underlay, point, heightPx = null) {
  return pixelToModel(underlay, point, heightPx);
}

// 中心线 + 墙厚 → 墙体多边形。方向无关，结果稳定（同一墙永远得到同一环）。
export function wallPolygon(from, to, thicknessMm) {
  const [x1, y1] = from;
  const [x2, y2] = to;
  const len = Math.hypot(x2 - x1, y2 - y1);
  if (!Number.isFinite(len) || len < 1) throw new Error('墙的两点重合');
  const half = thicknessMm / 2;
  const nx = -(y2 - y1) / len * half;
  const ny = (x2 - x1) / len * half;
  return [[x1 + nx, y1 + ny], [x2 + nx, y2 + ny], [x2 - nx, y2 - ny], [x1 - nx, y1 - ny]].map(([x, y]) => [round(x), round(y)]);
}

// 人工墙的 handle 由几何决定：同一面墙重复提交得到同一个 handle，可幂等覆盖。
// 这个格式已有数据在用，不能改。
export function traceHandle(from, to, thicknessMm) {
  return `TR-${keyOf([...from, ...to, thicknessMm])}`;
}

// 其他构件的 id：TR-<类别>-<几何摘要>[+额外标识]，同样由几何决定。
const ID_PREFIX = {column: 'C', door: 'D', window: 'K'};
export function traceId(kind, points = [], extra = '') {
  const prefix = ID_PREFIX[kind] || 'X';
  const key = keyOf(points.flat().filter(v => Number.isFinite(v)));
  const tail = extra ? `-${String(extra).replace(/[^a-z0-9]+/gi, '')}` : '';
  return `TR-${prefix}-${key}${tail}`;
}

// 门：从洞口两端推出铰链点、闭合端与开启端。宽度 = 洞口宽。
export function doorFromWall({from, to, thicknessMm = 200, hinge = 'left', openDirection = 'in', doorType = 'swing'}) {
  const [x1, y1] = from;
  const [x2, y2] = to;
  const len = Math.hypot(x2 - x1, y2 - y1);
  if (!(len >= 1)) throw new Error('门洞的两点重合');
  const ux = (x2 - x1) / len;
  const uy = (y2 - y1) / len;
  const sign = openDirection === 'out' ? -1 : 1;
  const hingePoint = hinge === 'right' ? [x2, y2] : [x1, y1];
  const closedEnd = hinge === 'right' ? [x1, y1] : [x2, y2];
  const base = {
    hinge: hingePoint.map(round),
    closedEnd: closedEnd.map(round),
    thicknessMm: Number(thicknessMm),
    widthMm: round(len),
    doorType
  };
  // 推拉门：只沿墙错动半扇，没有 90° 开启端；宽推拉门正是之前甩出 4.8m 长线的那类。
  if (doorType === 'sliding') {
    return {...base, openEnd: null, slideMm: [round(ux * len / 2), round(uy * len / 2)]};
  }
  // 法向取 (-uy, ux)，与 wallPolygon 同向，保证门扇不会翻到墙的另一侧。
  const leaf = doorType === 'double' ? len / 2 : len;
  const openEnd = [hingePoint[0] - uy * sign * leaf, hingePoint[1] + ux * sign * leaf];
  return {...base, openEnd: openEnd.map(round), ...(doorType === 'double' ? {leafMm: round(leaf)} : {})};
}

// 窗：沿墙中线拉出的一条带，厚度 = 墙厚。
export function windowFootprint({from, to, thicknessMm = 200}) {
  const [x1, y1] = from;
  const [x2, y2] = to;
  const len = Math.hypot(x2 - x1, y2 - y1);
  if (!(len >= 1)) throw new Error('窗口的两点重合');
  const half = Number(thicknessMm) / 2;
  const nx = -(y2 - y1) / len * half;
  const ny = (x2 - x1) / len * half;
  return {
    outer: [[x1 + nx, y1 + ny], [x2 + nx, y2 + ny], [x2 - nx, y2 - ny], [x1 - nx, y1 - ny]].map(([x, y]) => [round(x), round(y)])
  };
}

// 柱/多边形：去掉相邻重复点与闭合重复点，保持输入方向。
export function columnPolygon(ring = []) {
  const points = [];
  for (const p of ring) {
    if (!Array.isArray(p) || p.length < 2) continue;
    const q = [round(Number(p[0])), round(Number(p[1]))];
    if (!Number.isFinite(q[0]) || !Number.isFinite(q[1])) continue;
    const last = points.at(-1);
    if (last && last[0] === q[0] && last[1] === q[1]) continue;
    points.push(q);
  }
  if (points.length > 1) {
    const first = points[0], last = points.at(-1);
    if (first[0] === last[0] && first[1] === last[1]) points.pop();
  }
  if (points.length < 3) throw new Error('多边形至少需要 3 个点');
  if (Math.abs(ringArea(points)) < 1) throw new Error('多边形面积为零');
  return points;
}

const ENTITY_KEYS = ['walls', 'columns', 'doors', 'windowOpenings'];
const entityId = (entity) => entity?.handle || entity?.id || null;

function locateEntity(floor, handle) {
  if (!handle) return null;
  for (const key of ENTITY_KEYS) {
    const arr = floor[key];
    if (!Array.isArray(arr)) continue;
    const index = arr.findIndex(e => entityId(e) === handle);
    if (index >= 0) return {key, arr, index, entity: arr[index]};
  }
  return null;
}

function sortById(floor) {
  for (const key of ENTITY_KEYS) {
    if (!Array.isArray(floor[key])) continue;
    floor[key].sort((a, b) => String(entityId(a)).localeCompare(String(entityId(b))));
  }
}

// 把标注项合并进模型：同 id/handle 的构件替换，其余保持；删除与判无效记进结果。
// 规则：只允许删除自绘构件（manual / 有 tracedBy）；识别来的只能判无效，保留原始主张。
export function mergeTrace(model, {floor, items, actor, at = null}) {
  if (!model || !Array.isArray(model.floors) || !model.floors.length) throw new Error('模型没有楼层，无法合并标注');
  const targetId = floor || model.floors[0].id;
  const target = model.floors.find(f => f.id === targetId);
  if (!target) throw new Error(`模型里没有楼层：${targetId}`);

  const next = structuredClone(model);
  const floorNext = next.floors.find(f => f.id === targetId);
  for (const key of ENTITY_KEYS) if (!Array.isArray(floorNext[key])) floorNext[key] = [];
  if (!Array.isArray(floorNext.windows)) floorNext.windows = [];

  const applied = [];
  const invalidHandles = [];
  const removed = [];
  const replaceMiss = [];

  const stamp = (item, existing) => ({
    provenance: item.provenance || existing?.provenance || DEFAULT_PROVENANCE,
    ...(item.confidence !== undefined ? {confidence: item.confidence} : {}),
    basis: item.basis || existing?.basis || null,
    sourceHandles: item.sourceHandles || existing?.sourceHandles || [],
    tracedAt: at,
    tracedBy: actor ?? null
  });

  const arrOf = (kind) => kind === 'wall' ? floorNext.walls
    : kind === 'column' ? floorNext.columns
    : kind === 'door' ? floorNext.doors : floorNext.windowOpenings;

  // 同 id/handle 的构件整体替换（几何与来源一起换），换不到的按新建处理。
  const upsert = (kind, item, handle, build) => {
    const existing = locateEntity(floorNext, handle);
    if (existing) {
      existing.arr[existing.index] = {...build(existing.entity), ...stamp(item, existing.entity)};
      applied.push({kind, handle, replaced: true});
      return;
    }
    arrOf(kind).push({...build(null), ...stamp(item, null)});
    applied.push({kind, handle, replaced: false});
  };

  // 显式替换目标已不存在时，记下来让界面提示，不静默当新建。
  const resolveHandle = (item, computed) => {
    if (!item.replaceHandle) return computed;
    if (!locateEntity(floorNext, item.replaceHandle)) replaceMiss.push(item.replaceHandle);
    return item.replaceHandle;
  };

  for (const item of items) {
    if (item.kind === 'invalid') {
      if (item.handle) invalidHandles.push(item.handle);
      continue;
    }
    if (item.kind === 'remove') {
      const hit = locateEntity(floorNext, item.handle);
      if (!hit) throw new Error(`找不到要删除的构件：${item.handle}`);
      // 只有人工画的构件可以删；AI/识别结果即使经标注写过，也只能判无效。
      const owned = hit.entity.provenance === 'manual';
      if (!owned) throw new Error(`只能删除人工画的构件；${item.handle} 是识别结果，请改用「判为无效」`);
      hit.arr.splice(hit.index, 1);
      removed.push(item.handle);
      continue;
    }

    if (item.kind === 'wall') {
      const handle = resolveHandle(item, traceHandle(item.from, item.to, item.thicknessMm));
      upsert('wall', item, handle, () => ({
        handle,
        polygon: {outer: wallPolygon(item.from, item.to, item.thicknessMm)},
        thicknessMm: item.thicknessMm
      }));
      continue;
    }

    if (item.kind === 'column') {
      const ring = columnPolygon(item.polygon);
      const handle = resolveHandle(item, traceId('column', ring));
      upsert('column', item, handle, () => ({handle, polygon: {outer: ring}}));
      continue;
    }

    if (item.kind === 'door') {
      const door = doorFromWall(item);
      const id = resolveHandle(item, traceId('door', [door.hinge, door.closedEnd], item.hinge));
      upsert('door', item, id, () => ({
        id,
        kind: 'door',
        doorType: door.doorType,
        hinge: door.hinge,
        closedEnd: door.closedEnd,
        openEnd: door.openEnd,
        ...(door.slideMm ? {slideMm: door.slideMm} : {}),
        ...(door.leafMm ? {leafMm: door.leafMm} : {}),
        heightMm: item.heightMm,
        thicknessMm: item.thicknessMm,
        heightFrom: item.heightFrom || 'estimated'
      }));
      continue;
    }

    if (item.kind === 'window') {
      const footprint = windowFootprint(item);
      const id = resolveHandle(item, traceId('window', [item.from, item.to]));
      upsert('window', item, id, () => ({
        id,
        kind: 'window',
        footprint,
        sillMm: item.sillMm,
        headMm: item.headMm,
        thicknessMm: item.thicknessMm,
        heightFrom: item.heightFrom || 'estimated'
      }));
    }
  }

  // 保持数组顺序稳定：按 id/handle 排序，避免顺序随提交顺序漂移。
  sortById(floorNext);
  floorNext.windows = floorNext.windowOpenings.map(w => w.footprint);
  return {model: next, applied, invalidHandles, removed, replaceMiss, floor: targetId};
}

// 统计一面墙的几何：长度与中心，供摘要与界面显示。
export function wallLength(from, to) {
  return round(Math.hypot(to[0] - from[0], to[1] - from[1]));
}

// 审查：按来源统计构件，列出低置信度（需要人看一眼）的构件。
export function reviewWalls(walls = []) {
  const byProvenance = {};
  const lowConfidence = [];
  let untyped = 0;
  for (const wall of walls) {
    const source = wall?.provenance || DEFAULT_PROVENANCE;
    byProvenance[source] = (byProvenance[source] || 0) + 1;
    if (wall?.provenance === undefined) untyped += 1;
    if (Number.isFinite(wall?.confidence) && wall.confidence < LOW_CONFIDENCE) lowConfidence.push(wall.handle || wall.id);
  }
  return {total: walls.length, byProvenance, lowConfidence, untyped};
}

const KIND_LABEL = {wall: '面墙', column: '根柱', door: '个门', window: '扇窗'};

function summarizeApplied(list) {
  const counts = {};
  for (const a of list) counts[a.kind] = (counts[a.kind] || 0) + 1;
  return Object.entries(counts).map(([kind, n]) => `${n} ${KIND_LABEL[kind] || '项'}`).join('、');
}

export function traceSummary({applied = [], invalidHandles = [], removed = [], replaceMiss = [], floor}) {
  const createdList = applied.filter(a => !a.replaced);
  const replacedList = applied.filter(a => a.replaced);
  const parts = [];
  if (createdList.length) parts.push(`新增 ${summarizeApplied(createdList)}`);
  else if (!replacedList.length) parts.push('没有新增构件');
  if (replacedList.length) parts.push(`更新 ${summarizeApplied(replacedList)}`);
  if (removed.length) parts.push(`删除 ${removed.length} 项`);
  if (invalidHandles.length) parts.push(`判无效 ${invalidHandles.length} 个`);
  if (replaceMiss.length) parts.push(`${replaceMiss.length} 个替换目标已不存在，按新建处理`);
  return {
    text: `${floor}：${parts.join('，')}`,
    created: createdList.length,
    replaced: replacedList.length,
    invalid: invalidHandles.length,
    removed: removed.length,
    replaceMiss: replaceMiss.length
  };
}
