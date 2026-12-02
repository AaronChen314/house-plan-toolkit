// L1 领域：设计 payload 的合并、风险分级与版本差异。纯函数，无 IO。
// 前端与服务端共用这一份实现：同一个底图 + 同一份 payload，永远得到同一个模型。
// 不变量：
//   1. 不修改入参（结构克隆）；
//   2. 目标句柄找不到时进入 rejected，绝不静默丢弃；
//   3. 输出顺序由输入数组顺序与主键排序决定，不含时间、随机量。
import {normalizeDesignPayload} from '../contracts/design-payload.mjs';
import {ringArea} from './geometry.mjs';
import {DEFAULT_WALL_THICKNESS_MM} from './demolition.mjs';
import {
  extractFootprintFromVectors,
  normalizeTransform,
  transformPolygon,
  worldVectorsOf
} from './vectors.mjs';

// 风险分级由粗到细：表现（机位）→ 配置（家具/房间）→ 结构（拆改/新砌）。
export const PAYLOAD_RISKS = ['none', 'presentation', 'configurable', 'structural'];

const isObject = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const isText = (v) => typeof v === 'string' && v.trim().length > 0;
const isPoint = (v) => Array.isArray(v) && v.length === 2 && v.every(Number.isFinite);
const isNumber = (v) => Number.isFinite(v);
const pointCopy = (p) => [Number(p[0]), Number(p[1])];
const distance = (a, b) => Math.hypot(b[0] - a[0], b[1] - a[1]);

// 设计版本引用的对象可能写成 {polygon}、{outer} 或裸环；统一取外环。
function ringOf(value) {
  if (!Array.isArray(value)) return null;
  const points = value.filter(isPoint).map(pointCopy);
  return points.length >= 3 ? points : null;
}

function polygonOf(value) {
  if (!value) return null;
  if (Array.isArray(value)) {
    const outer = ringOf(value);
    return outer ? {outer, holes: []} : null;
  }
  if (!Array.isArray(value.outer)) return null;
  const outer = ringOf(value.outer);
  if (!outer) return null;
  const holes = (Array.isArray(value.holes) ? value.holes : []).map(ringOf).filter(Boolean);
  return {outer, holes};
}

// 家具 footprint 允许单环、单多边形或它们的数组；统一成多边形数组。
function polygonListOf(value) {
  if (!value) return [];
  if (Array.isArray(value) && value.length >= 3 && isPoint(value[0])) {
    const poly = polygonOf(value);
    return poly ? [poly] : [];
  }
  if (Array.isArray(value)) return value.map(polygonOf).filter(Boolean);
  const poly = polygonOf(value);
  return poly ? [poly] : [];
}

function boundsOfPolys(polys) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const poly of polys) {
    for (const [x, y] of poly.outer) {
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
    }
  }
  return Number.isFinite(minX) ? [minX, minY, maxX, maxY] : null;
}

function rectRing(bounds) {
  const [minX, minY, maxX, maxY] = bounds;
  return [[minX, minY], [maxX, minY], [maxX, maxY], [minX, maxY], [minX, minY]];
}

function rectPolygon(bounds) {
  return {outer: rectRing(bounds), holes: []};
}

// 线段墙 → 矩形外环：沿法向两侧各偏移半个墙厚。
function segmentPolygon(a, b, thicknessMm) {
  const length = distance(a, b);
  if (!(length > 0)) return null;
  const half = (isNumber(thicknessMm) && thicknessMm > 0 ? thicknessMm : DEFAULT_WALL_THICKNESS_MM) / 2;
  const nx = -(b[1] - a[1]) / length * half;
  const ny = (b[0] - a[0]) / length * half;
  return {
    outer: [
      [a[0] + nx, a[1] + ny],
      [b[0] + nx, b[1] + ny],
      [b[0] - nx, b[1] - ny],
      [a[0] - nx, a[1] - ny],
      [a[0] + nx, a[1] + ny]
    ],
    holes: []
  };
}

function wallOuter(wall) {
  const source = wall?.polygon ?? wall;
  if (Array.isArray(source)) return ringOf(source);
  if (Array.isArray(source?.outer)) return ringOf(source.outer);
  return null;
}

const sameId = (item, id) => String(item?.handle ?? item?.id ?? '') === String(id ?? '');

// 墙体中心线：优先用显式 a/b（新砌墙），否则从外环最长边推算。
// 门洞定位需要中心线的起点、方向、长度与墙厚，这三个量都必须可解释。
function wallAxis(wall) {
  if (isPoint(wall?.a) && isPoint(wall?.b)) {
    const a = pointCopy(wall.a), b = pointCopy(wall.b);
    const length = distance(a, b);
    if (!(length > 0)) return null;
    return {
      a,
      b,
      dir: [(b[0] - a[0]) / length, (b[1] - a[1]) / length],
      length,
      thicknessMm: isNumber(wall.thicknessMm) && wall.thicknessMm > 0 ? wall.thicknessMm : DEFAULT_WALL_THICKNESS_MM
    };
  }

  const ring = wallOuter(wall);
  if (!ring) return null;
  const count = ring.length;
  let edge = 0, edgeLength = 0;
  for (let i = 0; i < count; i += 1) {
    const len = distance(ring[i], ring[(i + 1) % count]);
    if (len > edgeLength) { edge = i; edgeLength = len; }
  }
  if (!(edgeLength > 0)) return null;

  const p = ring[edge], q = ring[(edge + 1) % count];
  const dir = [(q[0] - p[0]) / edgeLength, (q[1] - p[1]) / edgeLength];
  const normal = [-dir[1], dir[0]];
  const mid = [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2];
  const centroid = ring.reduce((acc, point) => [acc[0] + point[0] / count, acc[1] + point[1] / count], [0, 0]);
  const toward = normal[0] * (centroid[0] - mid[0]) + normal[1] * (centroid[1] - mid[1]);
  const sign = toward >= 0 ? 1 : -1;
  const thicknessMm = isNumber(wall.thicknessMm) && wall.thicknessMm > 0
    ? wall.thicknessMm
    : estimateWallThickness(ring, edge, mid);
  const offset = sign * thicknessMm / 2;
  return {
    a: [p[0] + normal[0] * offset, p[1] + normal[1] * offset],
    b: [q[0] + normal[0] * offset, q[1] + normal[1] * offset],
    dir,
    length: edgeLength,
    thicknessMm
  };
}

// 缺 thicknessMm 时，用与选中边平行的最近对边距离作为墙厚。
function estimateWallThickness(ring, edge, mid) {
  const count = ring.length;
  const p = ring[edge], q = ring[(edge + 1) % count];
  const dx = q[0] - p[0], dy = q[1] - p[1];
  const length = Math.hypot(dx, dy);
  let best = Infinity;
  for (let i = 0; i < count; i += 1) {
    if (i === edge || i === (edge - 1 + count) % count || i === (edge + 1) % count) continue;
    const u = ring[i], v = ring[(i + 1) % count];
    const ex = v[0] - u[0], ey = v[1] - u[1];
    const edgeLen = Math.hypot(ex, ey);
    if (!edgeLen) continue;
    if (Math.abs(dx * ey - dy * ex) / (length * edgeLen) > 0.05) continue;
    const apart = Math.abs((mid[0] - u[0]) * ey - (mid[1] - u[1]) * ex) / edgeLen;
    if (apart > 1 && apart < best) best = apart;
  }
  return Number.isFinite(best) ? best : DEFAULT_WALL_THICKNESS_MM;
}

// 门扇开向翻转：交换铰链/关闭端，并把开启端镜像到洞口轴线另一侧。
function flipDoor(door) {
  const {hinge, closedEnd, openEnd} = door || {};
  if (!isPoint(hinge) || !isPoint(closedEnd)) return null;
  const next = {...door, hinge: pointCopy(closedEnd), closedEnd: pointCopy(hinge)};
  if (isPoint(openEnd)) {
    const dx = closedEnd[0] - hinge[0], dy = closedEnd[1] - hinge[1];
    const len2 = dx * dx + dy * dy;
    if (len2 > 0) {
      const t = ((openEnd[0] - hinge[0]) * dx + (openEnd[1] - hinge[1]) * dy) / len2;
      const foot = [hinge[0] + t * dx, hinge[1] + t * dy];
      next.openEnd = [openEnd[0] - 2 * (openEnd[0] - foot[0]), openEnd[1] - 2 * (openEnd[1] - foot[1])];
    }
  }
  return next;
}

function alongPoint(axis, at) {
  return [axis.a[0] + axis.dir[0] * at, axis.a[1] + axis.dir[1] * at];
}

function openingRing(axis, start, end) {
  const normal = [-axis.dir[1], axis.dir[0]];
  const half = Math.max(1, (axis.thicknessMm || DEFAULT_WALL_THICKNESS_MM) / 2);
  const points = [
    [start[0] + normal[0] * half, start[1] + normal[1] * half],
    [end[0] + normal[0] * half, end[1] + normal[1] * half],
    [end[0] - normal[0] * half, end[1] - normal[1] * half],
    [start[0] - normal[0] * half, start[1] - normal[1] * half]
  ];
  return [...points, points[0]];
}

function roomAreaMm2(room) {
  const poly = polygonOf(room?.polygon ?? room?.ring);
  if (!poly) return 0;
  let area = Math.abs(ringArea(poly.outer));
  for (const hole of poly.holes) area -= Math.abs(ringArea(hole));
  return Math.max(0, Math.round(area));
}

function wallLengthMm(wall) {
  if (isPoint(wall?.a) && isPoint(wall?.b)) return Math.round(distance(wall.a, wall.b));
  const ring = wallOuter(wall);
  if (!ring) return 0;
  let longest = 0;
  for (let i = 0; i < ring.length; i += 1) {
    longest = Math.max(longest, distance(ring[i], ring[(i + 1) % ring.length]));
  }
  return Math.round(longest);
}

const isNewWall = (wall) => wall?.demolition !== true && (
  wall?.newWall === true || wall?.new === true || wall?.built === false || wall?.status === 'new' || wall?.action === 'new'
);

// 风险只由「改了什么」决定：结构 > 配置 > 表现。
export function classifyPayloadRisk(payload) {
  if (payload === null || payload === undefined) return 'none';
  const design = normalizeDesignPayload(payload);
  if (design.walls.length || design.openings.length || design.additions.length) return 'structural';
  if (design.rooms.length || design.furniture.length) return 'configurable';
  if (design.cameras.length) return 'presentation';
  return 'none';
}

// 供上层算哈希或幂等判重：返回确定性字符串，不依赖 node:crypto。
export function payloadHashData(payload) {
  return JSON.stringify(normalizeDesignPayload(payload));
}

function summaryOf(applied) {
  const count = (predicate) => applied.filter(predicate).length;
  const parts = [];
  const demolish = count(item => item.kind === 'wall' && item.action === 'demolish');
  const openings = count(item => item.kind === 'opening');
  const additions = (kind) => count(item => item.kind === 'addition' && item.additionKind === kind);
  const rooms = count(item => item.kind === 'room');
  const furniture = (action) => count(item => item.kind === 'furniture' && item.action === action);

  if (demolish) parts.push(`拆除 ${demolish} 面墙`);
  if (openings) parts.push(`调整 ${openings} 处门窗洞口`);
  if (additions('wall')) parts.push(`新砌 ${additions('wall')} 段墙`);
  if (additions('column')) parts.push(`新增 ${additions('column')} 根柱`);
  if (additions('door')) parts.push(`新开 ${additions('door')} 樘门`);
  if (additions('window')) parts.push(`新开 ${additions('window')} 樘窗`);
  if (rooms) parts.push(`调整 ${rooms} 个房间`);
  for (const [action, label] of [['add', '布置'], ['move', '移动'], ['replace', '替换'], ['hide', '隐藏']]) {
    const n = furniture(action);
    if (n) parts.push(`${label} ${n} 件家具`);
  }
  return parts.length ? parts.join(' · ') : '未做拆改';
}

// 合并：底图模型 + payload → 新模型 + 已应用清单 + 未应用清单 + 摘要 + 风险。
export function mergeDesign(baseModel, payload, options = {}) {
  const model = structuredClone(baseModel ?? {});
  const applied = [];
  const rejected = [];
  if (payload === null || payload === undefined) {
    return {model, applied, rejected, summary: '未做拆改', risk: 'none'};
  }

  const design = normalizeDesignPayload(payload);
  const risk = classifyPayloadRisk(design);
  const floors = Array.isArray(model.floors) ? model.floors : [];
  model.floors = floors;

  const floorById = (id) => floors.find(floor => floor && floor.id === id) || null;
  const entriesOf = (key) => floors.flatMap(floor => {
    const list = Array.isArray(floor?.[key]) ? floor[key] : [];
    return list.map((item, index) => ({floor, list, index, item, key}));
  });
  const reject = (kind, target, reason) => rejected.push({kind, target: String(target ?? ''), reason});

  // 1) 墙体拆除。数据集原墙只打标，不物理删除：拆改图与检查都读 demolition 字段。
  for (const action of design.walls) {
    if (action.action !== 'demolish') continue;
    const hit = entriesOf('walls').find(entry => sameId(entry.item, action.handle));
    if (!hit) {
      reject('wall', action.handle, `未找到墙体 ${action.handle}，可能已被上游数据集移除`);
      continue;
    }
    hit.item.demolition = true;
    // demolish 与 demolition 并存：前者是设计动作名，后者是检查与出图既有字段。
    hit.item.demolish = true;
    hit.item.action = 'demolish';
    if (isText(action.basis)) hit.item.basis = action.basis.trim();
    if (action.structureChecked === true) hit.item.structureChecked = true;
    applied.push({kind: 'wall', target: String(action.handle), action: 'demolish'});
  }

  // 2) 门窗洞口调整。
  for (const action of design.openings) {
    const hit = [...entriesOf('doors'), ...entriesOf('windowOpenings')]
      .find(entry => sameId(entry.item, action.handle));
    if (!hit) {
      reject('opening', action.handle, `未找到门窗洞口 ${action.handle}，可能已被上游数据集移除`);
      continue;
    }
    const item = hit.item;
    const basis = isText(action.basis) ? action.basis.trim() : undefined;

    if (action.action === 'resize') {
      for (const field of ['widthMm', 'sillMm', 'headMm']) {
        if (isNumber(action[field])) item[field] = action[field];
      }
      item.action = 'resize';
      if (basis) item.basis = basis;
      applied.push({kind: 'opening', target: String(action.handle), action: 'resize'});
      continue;
    }

    if (action.action === 'flip') {
      const flipped = hit.key === 'doors' ? flipDoor(item) : null;
      if (!flipped) {
        reject('opening', action.handle, '窗洞或缺少铰链/关闭端的洞口无法翻转开向');
        continue;
      }
      Object.assign(item, flipped);
      item.action = 'flip';
      item.swingFlipped = true;
      if (basis) item.basis = basis;
      applied.push({kind: 'opening', target: String(action.handle), action: 'flip'});
      continue;
    }

    // seal：只标记封洞，保留原洞口记录，便于追溯「原来这里有门」。
    item.sealed = true;
    item.action = 'seal';
    if (basis) item.basis = basis;
    applied.push({kind: 'opening', target: String(action.handle), action: 'seal'});
  }

  // 3) 新增构件。先砌墙柱，再挂门窗：门窗的宿主可能正是同一份 payload 里的新墙。
  const additions = [...design.additions].sort((a, b) => {
    const rank = (item) => (item.kind === 'wall' || item.kind === 'column' ? 0 : 1);
    return rank(a) - rank(b);
  });

  for (const addition of additions) {
    if (addition.kind !== 'wall' && addition.kind !== 'column') continue;
    const floor = floorById(addition.floor);
    if (!floor) { reject('addition', addition.id, `楼层不存在：${addition.floor}`); continue; }
    const targetKey = addition.kind === 'wall' ? 'walls' : 'columns';
    floor[targetKey] ??= [];
    if (entriesOf(targetKey).some(entry => sameId(entry.item, addition.id))) {
      reject('addition', addition.id, `构件 id 已存在：${addition.id}`);
      continue;
    }

    const thicknessMm = isNumber(addition.thicknessMm) ? addition.thicknessMm : DEFAULT_WALL_THICKNESS_MM;
    const polygon = addition.polygon !== undefined && addition.polygon !== null
      ? polygonOf(addition.polygon)
      : (isPoint(addition.a) && isPoint(addition.b) ? segmentPolygon(addition.a, addition.b, thicknessMm) : null);
    if (!polygon) { reject('addition', addition.id, '缺少可用的墙体轮廓'); continue; }

    const item = {
      id: addition.id,
      handle: addition.id,
      kind: addition.kind,
      label: isText(addition.label) ? addition.label : addition.id,
      polygon,
      thicknessMm,
      action: 'new',
      newWall: addition.kind === 'wall',
      new: true,
      provenance: 'design',
      basis: isText(addition.basis) ? addition.basis : undefined
    };
    if (isNumber(addition.heightMm)) item.heightMm = addition.heightMm;
    if (isPoint(addition.a) && isPoint(addition.b)) { item.a = pointCopy(addition.a); item.b = pointCopy(addition.b); }
    floor[targetKey].push(item);
    applied.push({kind: 'addition', target: addition.id, action: 'new', additionKind: addition.kind});
  }

  for (const addition of additions) {
    if (addition.kind !== 'door' && addition.kind !== 'window') continue;
    const floor = floorById(addition.floor);
    if (!floor) { reject('addition', addition.id, `楼层不存在：${addition.floor}`); continue; }
    const targetKey = addition.kind === 'door' ? 'doors' : 'windowOpenings';
    floor[targetKey] ??= [];
    if (entriesOf(targetKey).some(entry => sameId(entry.item, addition.id))) {
      reject('addition', addition.id, `构件 id 已存在：${addition.id}`);
      continue;
    }

    const host = entriesOf('walls').find(entry => sameId(entry.item, addition.host));
    if (!host) { reject('addition', addition.id, `未找到宿主墙 ${addition.host}`); continue; }
    if (host.floor !== floor) { reject('addition', addition.id, `宿主墙 ${addition.host} 不在楼层 ${addition.floor}`); continue; }
    const axis = wallAxis(host.item);
    if (!axis) { reject('addition', addition.id, `宿主墙 ${addition.host} 的轮廓无法定位洞口`); continue; }

    const widthMm = isNumber(addition.widthMm) ? addition.widthMm : (addition.kind === 'door' ? 850 : 1200);
    const offsetMm = isNumber(addition.offsetMm) ? addition.offsetMm : 0;
    if (!(widthMm > 0) || offsetMm < 0 || offsetMm + widthMm > axis.length + 1e-6) {
      reject('addition', addition.id, `洞口超出宿主墙 ${addition.host} 的长度`);
      continue;
    }

    const start = alongPoint(axis, offsetMm);
    const end = alongPoint(axis, offsetMm + widthMm);
    const normal = [-axis.dir[1], axis.dir[0]];
    const common = {
      id: addition.id,
      handle: addition.id,
      kind: addition.kind,
      label: isText(addition.label) ? addition.label : addition.id,
      widthMm,
      sourceHandles: [addition.host],
      heightFrom: 'design',
      baseMm: 0,
      detail: [],
      inserted: true,
      action: 'new',
      provenance: 'design',
      basis: isText(addition.basis) ? addition.basis : undefined
    };

    if (addition.kind === 'door') {
      const heightMm = isNumber(addition.heightMm) ? addition.heightMm : 2100;
      floor.doors.push({
        ...common,
        hinge: start,
        closedEnd: end,
        openEnd: [start[0] + normal[0] * widthMm, start[1] + normal[1] * widthMm],
        heightMm,
        thicknessMm: isNumber(addition.thicknessMm) ? addition.thicknessMm : 40,
        ...(isText(addition.doorRole) ? {doorRole: addition.doorRole} : {})
      });
    } else {
      const sillMm = isNumber(addition.sillMm) ? addition.sillMm : 900;
      const headMm = isNumber(addition.headMm) ? addition.headMm : 2100;
      if (!(headMm > sillMm)) { reject('addition', addition.id, '窗洞 headMm 必须高于 sillMm'); continue; }
      floor.windowOpenings.push({
        ...common,
        footprint: {outer: openingRing(axis, start, end), holes: []},
        sillMm,
        headMm
      });
    }
    applied.push({kind: 'addition', target: addition.id, action: 'new', additionKind: addition.kind});
  }

  // 4) 房间名称与用途覆盖：只改已有房间，不凭空造房间。
  for (const change of design.rooms) {
    const hit = entriesOf('rooms').find(entry => String(entry.item?.id ?? '') === String(change.id));
    if (!hit) { reject('room', change.id, `未找到房间 ${change.id}`); continue; }
    if (change.name !== undefined) hit.item.name = change.name;
    if (change.use !== undefined) hit.item.use = change.use;
    applied.push({kind: 'room', target: String(change.id), action: 'modify'});
  }

  // 5) 家具：新增、移动、替换、隐藏。
  for (const change of design.furniture) {
    if (change.op === 'add') {
      const floor = floorById(change.floor);
      if (!floor) { reject('furniture', change.id, `楼层不存在：${change.floor}`); continue; }
      floor.furniture ??= [];
      if (floor.furniture.some(item => String(item?.id ?? '') === String(change.id))) {
        reject('furniture', change.id, `家具 id 已存在：${change.id}`);
        continue;
      }
      const hasVectors = Array.isArray(change.vectors) && change.vectors.length > 0;
      const transform = change.transform ? normalizeTransform(change.transform) : null;
      const polygonList = change.footprint ? polygonListOf(change.footprint) : [];
      const rawBounds = Array.isArray(change.bounds) && change.bounds.length === 4 && change.bounds.every(Number.isFinite)
        ? change.bounds.map(Number)
        : null;
      let footprint = polygonList.length ? polygonList : (rawBounds ? [rectPolygon(rawBounds)] : []);
      let resolvedBounds = rawBounds ?? (footprint.length ? boundsOfPolys(footprint) : null);
      if ((!footprint.length || !resolvedBounds) && hasVectors) {
        const derived = extractFootprintFromVectors(worldVectorsOf({vectors: change.vectors, transform}));
        if (!footprint.length) footprint = derived.footprint;
        if (!resolvedBounds) resolvedBounds = derived.bounds;
      }
      if (!footprint.length || !resolvedBounds) { reject('furniture', change.id, '缺少可用的 bounds、footprint 或 vectors'); continue; }
      const isFullCabinet = change.cabinetRole === 'full';
      if (!isFullCabinet && !isNumber(change.heightMm)) { reject('furniture', change.id, '散件家具必须给 heightMm'); continue; }

      const baseMm = isNumber(change.baseMm) && change.baseMm >= 0 ? change.baseMm : 0;
      const sourceHandles = Array.isArray(change.sourceHandles)
        ? change.sourceHandles.filter(isText)
        : [];
      const item = {
        id: change.id,
        kind: isText(change.kind) ? change.kind : 'furniture',
        label: isText(change.label) ? change.label : change.id,
        ...(isText(change.assetId) ? {assetId: change.assetId} : {}),
        ...(isText(change.cabinetRole) ? {cabinetRole: change.cabinetRole} : {}),
        ...(isNumber(change.facing) ? {facing: change.facing} : {}),
        footprint,
        bounds: resolvedBounds,
        heightMm: isNumber(change.heightMm) ? change.heightMm : null,
        rotationDeg: isNumber(change.rotationDeg) ? change.rotationDeg : (transform?.rotationDeg ?? 0),
        heightFrom: 'design',
        baseMm,
        detail: [],
        sourceHandles,
        action: 'add',
        provenance: 'design',
        basis: isText(change.basis) ? change.basis : undefined
      };
      if (hasVectors) item.vectors = structuredClone(change.vectors);
      if (transform) item.transform = transform;
      if (Array.isArray(change.parts) && change.parts.length) item.parts = structuredClone(change.parts);
      floor.furniture.push(item);
      applied.push({kind: 'furniture', target: change.id, action: 'add'});
      continue;
    }

    const hit = entriesOf('furniture').find(entry => String(entry.item?.id ?? '') === String(change.targetId));
    if (!hit) { reject('furniture', change.targetId, `未找到家具 ${change.targetId}`); continue; }

    if (change.op === 'hide') {
      hit.list.splice(hit.index, 1);
      applied.push({kind: 'furniture', target: String(change.targetId), action: 'hide'});
      continue;
    }

    const targetFloor = change.floor !== undefined ? floorById(change.floor) : hit.floor;
    if (!targetFloor) { reject('furniture', change.targetId, `楼层不存在：${change.floor}`); continue; }

    const item = hit.item;
    if (change.op === 'replace') {
      if (isText(change.kind)) item.kind = change.kind;
      if (isText(change.label)) item.label = change.label;
      if (change.assetId !== undefined) item.assetId = change.assetId ?? null;
      if (isNumber(change.heightMm)) item.heightMm = change.heightMm;
      if (isNumber(change.baseMm) && change.baseMm >= 0) item.baseMm = change.baseMm;
      if (change.cabinetRole !== undefined) item.cabinetRole = change.cabinetRole ?? undefined;
      if (Array.isArray(change.sourceHandles)) item.sourceHandles = change.sourceHandles.filter(isText);
      if (Array.isArray(change.vectors)) item.vectors = structuredClone(change.vectors);
      if (change.transform) item.transform = normalizeTransform(change.transform);
      if (Array.isArray(change.parts)) item.parts = structuredClone(change.parts);
    }

    const hasRigidDelta = isNumber(change.dx) || isNumber(change.dy) || (change.op === 'move' && isNumber(change.rotationDeg) && !change.bounds && !change.footprint);
    if (hasRigidDelta) {
      const dx = isNumber(change.dx) ? change.dx : 0;
      const dy = isNumber(change.dy) ? change.dy : 0;
      const prevRot = Number.isFinite(item.transform?.rotationDeg) ? item.transform.rotationDeg : (Number.isFinite(item.rotationDeg) ? item.rotationDeg : 0);
      const nextRot = isNumber(change.rotationDeg) ? change.rotationDeg : prevRot;
      const dRot = nextRot - prevRot;
      const oldBounds = Array.isArray(item.bounds) && item.bounds.length === 4 ? item.bounds : boundsOfPolys(polygonListOf(item.footprint));
      const anchor = item.transform
        ? [item.transform.x, item.transform.y]
        : (oldBounds ? [(oldBounds[0] + oldBounds[2]) / 2, (oldBounds[1] + oldBounds[3]) / 2] : [0, 0]);
      if (item.transform) {
        item.transform = {x: item.transform.x + dx, y: item.transform.y + dy, rotationDeg: nextRot};
      }
      const curPolys = polygonListOf(item.footprint);
      if (curPolys.length) {
        const movedPolys = curPolys.map(p => transformPolygon(p, {dx, dy, rotationDeg: dRot, anchor})).filter(Boolean);
        if (movedPolys.length) {
          item.footprint = movedPolys;
          item.bounds = boundsOfPolys(movedPolys);
        }
      } else if (oldBounds) {
        item.bounds = [oldBounds[0] + dx, oldBounds[1] + dy, oldBounds[2] + dx, oldBounds[3] + dy];
        item.footprint = [rectPolygon(item.bounds)];
      }
      item.rotationDeg = nextRot;
    }

    if (isNumber(change.baseMm) && change.baseMm >= 0) item.baseMm = change.baseMm;
    if (change.transform && change.op !== 'replace') item.transform = normalizeTransform(change.transform);

    const nextBounds = Array.isArray(change.bounds) && change.bounds.length === 4 && change.bounds.every(Number.isFinite)
      ? change.bounds.map(Number)
      : null;
    if (nextBounds) {
      const oldBounds = Array.isArray(item.bounds) && item.bounds.length === 4 ? item.bounds : boundsOfPolys(polygonListOf(item.footprint));
      if (item.transform && oldBounds && !hasRigidDelta) {
        const dx = (nextBounds[0] + nextBounds[2]) / 2 - (oldBounds[0] + oldBounds[2]) / 2;
        const dy = (nextBounds[1] + nextBounds[3]) / 2 - (oldBounds[1] + oldBounds[3]) / 2;
        item.transform = {...item.transform, x: item.transform.x + dx, y: item.transform.y + dy};
      }
      item.bounds = nextBounds;
    }
    if (change.footprint !== undefined && change.footprint !== null) {
      const polys = polygonListOf(change.footprint);
      if (polys.length) item.footprint = polys;
    } else if (nextBounds) {
      // 只给 bounds 的移动/替换：footprint 跟着新包围盒走，避免几何与包围盒脱节。
      item.footprint = [rectPolygon(nextBounds)];
    }
    if (isNumber(change.rotationDeg)) {
      item.rotationDeg = change.rotationDeg;
      if (item.transform && !hasRigidDelta) item.transform = {...item.transform, rotationDeg: change.rotationDeg};
    }
    item.action = change.op;
    if (isText(change.basis)) item.basis = change.basis;

    if (targetFloor !== hit.floor) {
      hit.list.splice(hit.index, 1);
      targetFloor.furniture ??= [];
      targetFloor.furniture.push(item);
    }
    applied.push({kind: 'furniture', target: String(change.targetId), action: change.op});
  }

  return {model, applied, rejected, summary: summaryOf(applied), risk};
}

function stableValue(value) {
  if (Array.isArray(value)) return value.map(stableValue);
  if (isObject(value)) {
    const out = {};
    for (const key of Object.keys(value).sort()) {
      if (value[key] === undefined) continue;
      out[key] = stableValue(value[key]);
    }
    return out;
  }
  return value;
}

const stableText = (value) => JSON.stringify(stableValue(value));

const toM2 = (mm2) => Math.round(mm2 / 1000) / 1000;

function roomAreasOf(model) {
  const rows = new Map();
  for (const floor of Array.isArray(model?.floors) ? model.floors : []) {
    for (const room of Array.isArray(floor?.rooms) ? floor.rooms : []) {
      if (!room || !isText(room.id)) continue;
      rows.set(`${floor.id}:${room.id}`, {
        floor: floor.id,
        id: room.id,
        name: isText(room.name) ? room.name : room.id,
        mm2: roomAreaMm2(room)
      });
    }
  }
  return rows;
}

function wallMetrics(model) {
  let demolishMm = 0;
  let newWallMm = 0;
  let furnitureCount = 0;
  for (const floor of Array.isArray(model?.floors) ? model.floors : []) {
    for (const wall of Array.isArray(floor?.walls) ? floor.walls : []) {
      if (wall?.demolition === true) demolishMm += wallLengthMm(wall);
      else if (isNewWall(wall)) newWallMm += wallLengthMm(wall);
    }
    furnitureCount += Array.isArray(floor?.furniture) ? floor.furniture.length : 0;
  }
  return {demolishMm, newWallMm, furnitureCount};
}

// 两版方案的结构化差异：逐条决策 + 面积/墙长/家具件数。
export function diffDesign(leftMerged, rightMerged, leftPayload = null, rightPayload = null) {
  const left = normalizeDesignPayload(leftPayload);
  const right = normalizeDesignPayload(rightPayload);
  const payloadDiff = [];
  const groups = [
    ['wall', 'walls', 'handle'],
    ['opening', 'openings', 'handle'],
    ['addition', 'additions', 'id'],
    ['room', 'rooms', 'id'],
    ['furniture', 'furniture', 'id']
  ];

  for (const [group, key, field] of groups) {
    const before = new Map((left[key] || []).map(item => [String(item?.[field] ?? ''), item]));
    const after = new Map((right[key] || []).map(item => [String(item?.[field] ?? ''), item]));
    const ids = [...new Set([...before.keys(), ...after.keys()])].sort();
    for (const id of ids) {
      const a = before.get(id), b = after.get(id);
      if (a && !b) payloadDiff.push({group, id, change: 'removed', before: stableValue(a), after: null});
      else if (!a && b) payloadDiff.push({group, id, change: 'added', before: null, after: stableValue(b)});
      else if (stableText(a) !== stableText(b)) {
        payloadDiff.push({group, id, change: 'modified', before: stableValue(a), after: stableValue(b)});
      }
    }
  }

  const leftRooms = roomAreasOf(leftMerged);
  const rightRooms = roomAreasOf(rightMerged);
  const roomKeys = [...new Set([...leftRooms.keys(), ...rightRooms.keys()])].sort();
  const areaByRoom = roomKeys.map(key => {
    const before = leftRooms.get(key) || null;
    const after = rightRooms.get(key) || null;
    const leftMm2 = before?.mm2 ?? 0;
    const rightMm2 = after?.mm2 ?? 0;
    return {
      floor: before?.floor ?? after.floor,
      id: before?.id ?? after.id,
      name: after?.name ?? before.name,
      leftMm2,
      rightMm2,
      deltaMm2: rightMm2 - leftMm2,
      leftM2: toM2(leftMm2),
      rightM2: toM2(rightMm2),
      deltaM2: toM2(rightMm2 - leftMm2)
    };
  });

  const leftMetrics = wallMetrics(leftMerged);
  const rightMetrics = wallMetrics(rightMerged);
  const delta = (a, b) => b - a;

  return {
    payloadDiff,
    metricsDiff: {
      areaByRoom,
      demolishMm: {
        left: leftMetrics.demolishMm,
        right: rightMetrics.demolishMm,
        delta: delta(leftMetrics.demolishMm, rightMetrics.demolishMm)
      },
      newWallMm: {
        left: leftMetrics.newWallMm,
        right: rightMetrics.newWallMm,
        delta: delta(leftMetrics.newWallMm, rightMetrics.newWallMm)
      },
      furnitureCount: {
        left: leftMetrics.furnitureCount,
        right: rightMetrics.furnitureCount,
        delta: delta(leftMetrics.furnitureCount, rightMetrics.furnitureCount)
      }
    }
  };
}
