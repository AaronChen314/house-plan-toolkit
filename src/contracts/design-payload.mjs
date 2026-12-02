// L0 契约：设计版本内容（space-design-payload/v1）。
//
// 设计版本 = 底图（数据集）+ 增量（payload）。payload 只描述「相对数据集改了什么」，
// 不复制整份模型；因此所有目标句柄必须能回到数据集，自带的新构件用 D- 前缀与图纸命名空间隔离。
// 本文件只做形状、命名与依据校验，不含任何业务规则（合并与风险分级在 src/domain/design.mjs）。
import {validateCamera} from './rendering.mjs';

export const DESIGN_PAYLOAD_SCHEMA = 'space-design-payload/v1';

// 对数据集已有墙体的动作：拆除，或显式恢复保留。
export const DESIGN_WALL_ACTIONS = ['demolish', 'keep'];
// 对已有门窗洞口的动作：改尺寸、翻转开向、封洞。
export const DESIGN_OPENING_ACTIONS = ['resize', 'flip', 'seal'];
// 方案新增构件：墙、柱、门、窗。
export const DESIGN_ADDITION_KINDS = ['wall', 'column', 'door', 'window'];
// 家具动作：新增、移动、替换、隐藏。
export const DESIGN_FURNITURE_OPS = ['add', 'move', 'replace', 'hide'];
// 定制柜/设备角色：透传到 space-model/v1。
export const DESIGN_CABINET_ROLES = ['full', 'counter', 'low', 'bar', 'appliance'];
// 门洞功能角色：透传到 space-model/v1，供 program.check 分档校验。
export const DESIGN_DOOR_ROLES = ['entry', 'room', 'bath', 'shower', 'closet', 'sliding', 'panel'];

// 新增构件与家具的独立命名空间：与原图 handle（H8 / D4）严格隔离。
export const DESIGN_ID_PREFIX = 'D-';
export const DESIGN_ID_PATTERN = /^D-[A-Za-z0-9._-]+$/;

const ARRAY_FIELDS = ['walls', 'openings', 'additions', 'rooms', 'furniture', 'cameras'];

const isObject = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const isText = (v) => typeof v === 'string' && v.trim().length > 0;
const isPoint = (v) => Array.isArray(v) && v.length === 2 && v.every(Number.isFinite);
const isNumber = (v) => Number.isFinite(v);

export function isDesignId(value) {
  return DESIGN_ID_PATTERN.test(String(value ?? ''));
}

// 字典序比较用原始码点，避免 locale 差异导致同一份 payload 在不同机器上排序不同。
function compareText(a, b) {
  const left = String(a ?? '');
  const right = String(b ?? '');
  return left < right ? -1 : left > right ? 1 : 0;
}

// 键序也参与字节比较：递归按字段名排序，保证同一语义的 JSON 逐字节一致。
function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (isObject(value)) {
    const out = {};
    for (const key of Object.keys(value).sort(compareText)) {
      if (value[key] === undefined) continue;
      out[key] = canonical(value[key]);
    }
    return out;
  }
  return value;
}

function arrayOf(source, key) {
  return Array.isArray(source?.[key]) ? source[key] : [];
}

function sortBy(list, key) {
  return [...list].sort((a, b) => compareText(a?.[key], b?.[key]));
}

// 合法空 payload。overrides 里给的数组与 actor 会一并规范化。
export function emptyDesignPayload(overrides = {}) {
  return normalizeDesignPayload({
    schema: DESIGN_PAYLOAD_SCHEMA,
    walls: [],
    openings: [],
    additions: [],
    rooms: [],
    furniture: [],
    cameras: [],
    ...overrides
  });
}

// 确定性规范化：补空数组、按主键排序、剔除无意义的 keep 覆盖、统一键序。
// 同一语义的输入经 JSON.stringify 后必须逐字节相同（上层据此算哈希与判重）。
export function normalizeDesignPayload(input = {}) {
  const source = isObject(input) ? input : {};
  const payload = {
    schema: DESIGN_PAYLOAD_SCHEMA
  };
  if (isText(source.actor)) payload.actor = source.actor.trim();
  // action === 'keep' 等价于「不覆盖数据集」，规范化时直接剔除，避免同一语义两种写法。
  payload.walls = sortBy(
    arrayOf(source, 'walls').filter(item => item?.action !== 'keep'),
    'handle'
  );
  payload.openings = sortBy(arrayOf(source, 'openings'), 'handle');
  payload.additions = sortBy(arrayOf(source, 'additions'), 'id');
  payload.rooms = sortBy(arrayOf(source, 'rooms'), 'id');
  payload.furniture = sortBy(arrayOf(source, 'furniture'), 'id');
  payload.cameras = sortBy(arrayOf(source, 'cameras'), 'id');
  return canonical(payload);
}

function ringProblems(ring, where) {
  if (!Array.isArray(ring) || ring.length < 3) return [`${where} 至少需要 3 个点`];
  if (ring.some(point => !isPoint(point))) return [`${where} 含无效坐标`];
  return [];
}

function polygonProblems(polygon, where) {
  if (Array.isArray(polygon)) return ringProblems(polygon, where);
  if (!isObject(polygon)) return [`${where} 需要多边形（{outer, holes}）或点环`];
  const problems = ringProblems(polygon.outer, `${where}.outer`);
  for (const [i, hole] of (Array.isArray(polygon.holes) ? polygon.holes : []).entries()) {
    problems.push(...ringProblems(hole, `${where}.holes[${i}]`));
  }
  return problems;
}

function validateBounds(bounds, where) {
  if (!Array.isArray(bounds) || bounds.length !== 4 || !bounds.every(isNumber)) {
    return [`${where}.bounds 需要 [minx, miny, maxx, maxy] 四个数字`];
  }
  if (!(bounds[0] < bounds[2] && bounds[1] < bounds[3])) return [`${where}.bounds 的最小值必须小于最大值`];
  return [];
}

function uniqueKey(items, key, where, problems) {
  const seen = new Set();
  for (const [i, item] of items.entries()) {
    const value = item?.[key];
    if (!isText(value)) continue;
    if (seen.has(value)) problems.push(`${where}[${i}].${key} 重复：${value}`);
    seen.add(value);
  }
}

// 校验 payload 形状。返回问题数组，不抛异常：上层（能力、服务端、前端）共用同一份结论。
export function validateDesignPayload(obj) {
  if (!isObject(obj)) return ['设计 payload 必须是对象'];
  const problems = [];
  if (obj.schema !== DESIGN_PAYLOAD_SCHEMA) {
    problems.push(`schema 应为 ${DESIGN_PAYLOAD_SCHEMA}，读到 ${obj.schema}`);
  }
  if (obj.actor !== undefined && !isText(obj.actor)) problems.push('actor 需为非空字符串');

  const groups = {};
  for (const key of ARRAY_FIELDS) {
    if (obj[key] === undefined) {
      groups[key] = [];
      continue;
    }
    if (!Array.isArray(obj[key])) {
      problems.push(`${key} 必须是数组`);
      groups[key] = [];
      continue;
    }
    groups[key] = obj[key];
  }

  // 墙体：只允许拆除/保留；拆除必须带依据（结构与砌筑变动是工程决策，不留空依据）。
  uniqueKey(groups.walls, 'handle', 'walls', problems);
  for (const [i, item] of groups.walls.entries()) {
    const at = `walls[${i}]`;
    if (!isObject(item)) { problems.push(`${at} 必须是对象`); continue; }
    if (!isText(item.handle)) problems.push(`${at}.handle 不能为空`);
    if (!DESIGN_WALL_ACTIONS.includes(item.action)) problems.push(`${at}.action 只能是 ${DESIGN_WALL_ACTIONS.join(' / ')}`);
    if (item.action === 'demolish' && !isText(item.basis)) problems.push(`${at} 拆除墙体缺少依据（basis）`);
  }

  // 门窗洞口：任何调整都必须带依据；resize 至少要改一项尺寸。
  uniqueKey(groups.openings, 'handle', 'openings', problems);
  for (const [i, item] of groups.openings.entries()) {
    const at = `openings[${i}]`;
    if (!isObject(item)) { problems.push(`${at} 必须是对象`); continue; }
    if (!isText(item.handle)) problems.push(`${at}.handle 不能为空`);
    if (!DESIGN_OPENING_ACTIONS.includes(item.action)) problems.push(`${at}.action 只能是 ${DESIGN_OPENING_ACTIONS.join(' / ')}`);
    if (!isText(item.basis)) problems.push(`${at} 缺少依据（basis）`);
    for (const field of ['widthMm', 'sillMm', 'headMm', 'offsetMm']) {
      if (item[field] !== undefined && !isNumber(item[field])) problems.push(`${at}.${field} 必须是数字`);
    }
    if (isNumber(item.widthMm) && item.widthMm <= 0) problems.push(`${at}.widthMm 必须为正`);
    if (isNumber(item.sillMm) && item.sillMm < 0) problems.push(`${at}.sillMm 不能为负`);
    if (isNumber(item.sillMm) && isNumber(item.headMm) && item.headMm <= item.sillMm) {
      problems.push(`${at}.headMm 必须高于 sillMm`);
    }
    if (item.action === 'resize' && !['widthMm', 'sillMm', 'headMm'].some(field => isNumber(item[field]))) {
      problems.push(`${at} 的 resize 至少需要 widthMm / sillMm / headMm 之一`);
    }
  }

  // 新增构件：D- 命名空间；墙体给多边形或线段，门窗给宿主；一律带依据。
  uniqueKey(groups.additions, 'id', 'additions', problems);
  for (const [i, item] of groups.additions.entries()) {
    const at = `additions[${i}]`;
    if (!isObject(item)) { problems.push(`${at} 必须是对象`); continue; }
    if (!isText(item.id)) problems.push(`${at}.id 不能为空`);
    else if (!isDesignId(item.id)) problems.push(`${at}.id 必须以 ${DESIGN_ID_PREFIX} 开头（${item.id}）`);
    if (!DESIGN_ADDITION_KINDS.includes(item.kind)) problems.push(`${at}.kind 只能是 ${DESIGN_ADDITION_KINDS.join(' / ')}`);
    if (!isText(item.floor)) problems.push(`${at}.floor 不能为空`);
    if (!isText(item.basis)) problems.push(`${at} 缺少依据（basis）`);
    if (item.heightMm !== undefined && (!isNumber(item.heightMm) || item.heightMm <= 0)) problems.push(`${at}.heightMm 必须为正数`);
    if (item.thicknessMm !== undefined && (!isNumber(item.thicknessMm) || item.thicknessMm <= 0)) problems.push(`${at}.thicknessMm 必须为正数`);

    if (item.kind === 'door' && item.doorRole !== undefined && !DESIGN_DOOR_ROLES.includes(item.doorRole)) {
      problems.push(`${at}.doorRole 只能是 ${DESIGN_DOOR_ROLES.join(' / ')}`);
    }
    if (item.kind === 'wall' || item.kind === 'column') {
      if (item.polygon !== undefined && item.polygon !== null) {
        problems.push(...polygonProblems(item.polygon, `${at}.polygon`));
      } else if (item.kind === 'wall' && isPoint(item.a) && isPoint(item.b)) {
        if (!isNumber(item.thicknessMm) || item.thicknessMm <= 0) problems.push(`${at} 线段墙需要正的 thicknessMm`);
      } else {
        problems.push(`${at} 需要 polygon${item.kind === 'wall' ? '（或 a / b / thicknessMm 线段）' : ''}`);
      }
    } else {
      if (!isText(item.host)) problems.push(`${at} 的 ${item.kind} 必须给宿主墙 host`);
      const width = item.widthMm ?? (item.kind === 'door' ? 850 : 1200);
      if (!isNumber(width) || width <= 0) problems.push(`${at}.widthMm 必须为正数`);
      if (item.sillMm !== undefined && !isNumber(item.sillMm)) problems.push(`${at}.sillMm 必须是数字`);
      if (item.headMm !== undefined && !isNumber(item.headMm)) problems.push(`${at}.headMm 必须是数字`);
      if (isNumber(item.sillMm) && isNumber(item.headMm) && item.headMm <= item.sillMm) {
        problems.push(`${at}.headMm 必须高于 sillMm`);
      }
    }
  }

  // 房间覆盖：只改名称与用途，不新建房间。
  uniqueKey(groups.rooms, 'id', 'rooms', problems);
  for (const [i, item] of groups.rooms.entries()) {
    const at = `rooms[${i}]`;
    if (!isObject(item)) { problems.push(`${at} 必须是对象`); continue; }
    if (!isText(item.id)) problems.push(`${at}.id 不能为空`);
    if (item.name === undefined && item.use === undefined) problems.push(`${at} 至少要覆盖 name 或 use`);
    if (item.name !== undefined && !isText(item.name)) problems.push(`${at}.name 不能为空`);
    if (item.use !== undefined && !isText(item.use)) problems.push(`${at}.use 不能为空`);
  }

  // 家具：新增用 D- 前缀；移动/替换/隐藏必须给 targetId。
  uniqueKey(groups.furniture, 'id', 'furniture', problems);
  for (const [i, item] of groups.furniture.entries()) {
    const at = `furniture[${i}]`;
    if (!isObject(item)) { problems.push(`${at} 必须是对象`); continue; }
    if (!isText(item.id)) problems.push(`${at}.id 不能为空`);
    else if (item.op === 'add' && !isDesignId(item.id)) problems.push(`${at}.id 必须以 ${DESIGN_ID_PREFIX} 开头（${item.id}）`);
    if (!DESIGN_FURNITURE_OPS.includes(item.op)) problems.push(`${at}.op 只能是 ${DESIGN_FURNITURE_OPS.join(' / ')}`);
    if (item.op !== 'add' && !isText(item.targetId)) problems.push(`${at} 的 ${item.op} 需要 targetId`);
    if (item.op === 'add') {
      if (!isText(item.floor)) problems.push(`${at}.floor 不能为空`);
      const hasBounds = item.bounds !== undefined && item.bounds !== null;
      const hasFootprint = item.footprint !== undefined && item.footprint !== null;
      const hasVectors = Array.isArray(item.vectors) && item.vectors.length > 0;
      if (!hasBounds && !hasFootprint && !hasVectors) problems.push(`${at} 需要 bounds、footprint 或 vectors`);
    }
    if (item.bounds !== undefined && item.bounds !== null) problems.push(...validateBounds(item.bounds, at));
    if (item.footprint !== undefined && item.footprint !== null && !Array.isArray(item.footprint) && !isObject(item.footprint)) {
      problems.push(`${at}.footprint 需要点环、多边形或多边形数组`);
    }
    if (item.heightMm !== undefined && item.heightMm !== null && (!isNumber(item.heightMm) || item.heightMm <= 0)) {
      problems.push(`${at}.heightMm 必须为正数`);
    }
    if (item.baseMm !== undefined && (!isNumber(item.baseMm) || item.baseMm < 0)) {
      problems.push(`${at}.baseMm 必须是非负数`);
    }
    if (item.cabinetRole !== undefined && item.cabinetRole !== null && !DESIGN_CABINET_ROLES.includes(item.cabinetRole)) {
      problems.push(`${at}.cabinetRole 只能是 ${DESIGN_CABINET_ROLES.join(' / ')}`);
    }
    if (item.sourceHandles !== undefined) {
      if (!Array.isArray(item.sourceHandles) || item.sourceHandles.some(h => !isText(h))) {
        problems.push(`${at}.sourceHandles 必须是非空字符串数组`);
      }
    }
    if (item.dx !== undefined && !isNumber(item.dx)) problems.push(`${at}.dx 必须是数字`);
    if (item.dy !== undefined && !isNumber(item.dy)) problems.push(`${at}.dy 必须是数字`);
    if (item.transform !== undefined && item.transform !== null) {
      if (!isObject(item.transform)) {
        problems.push(`${at}.transform 必须是对象`);
      } else {
        for (const f of ['x', 'y', 'rotationDeg']) {
          if (item.transform[f] !== undefined && !isNumber(item.transform[f])) {
            problems.push(`${at}.transform.${f} 必须是数字`);
          }
        }
      }
    }
    if (item.vectors !== undefined && item.vectors !== null) {
      if (!Array.isArray(item.vectors)) {
        problems.push(`${at}.vectors 必须是数组`);
      } else {
        for (const [vi, vec] of item.vectors.entries()) {
          const pts = Array.isArray(vec) ? vec : vec?.points;
          if (!Array.isArray(pts) || pts.length < 2 || pts.some(p => !isPoint(p))) {
            problems.push(`${at}.vectors[${vi}] 需要至少 2 个有效坐标点`);
          }
        }
      }
    }
    if (item.parts !== undefined && item.parts !== null) {
      if (!Array.isArray(item.parts)) {
        problems.push(`${at}.parts 必须是数组`);
      } else {
        for (const [pi, part] of item.parts.entries()) {
          if (!isObject(part) || (part.footprint === undefined || part.footprint === null)) {
            problems.push(`${at}.parts[${pi}] 需要包含 footprint 的对象`);
          } else {
            if (part.baseMm !== undefined && (!isNumber(part.baseMm) || part.baseMm < 0)) {
              problems.push(`${at}.parts[${pi}].baseMm 必须是非负数`);
            }
            if (part.heightMm !== undefined && (!isNumber(part.heightMm) || part.heightMm <= 0)) {
              problems.push(`${at}.parts[${pi}].heightMm 必须为正数`);
            }
          }
        }
      }
    }
    if (item.rotationDeg !== undefined && !isNumber(item.rotationDeg)) problems.push(`${at}.rotationDeg 必须是数字`);
    if (item.label !== undefined && !isText(item.label)) problems.push(`${at}.label 不能为空`);
    if (item.basis !== undefined && !isText(item.basis)) problems.push(`${at}.basis 不能为空`);
  }

  // 机位直接复用渲染契约的校验：同一组参数必须得到同一张图。
  uniqueKey(groups.cameras, 'id', 'cameras', problems);
  for (const [i, item] of groups.cameras.entries()) {
    const at = `cameras[${i}]`;
    if (!isObject(item)) { problems.push(`${at} 必须是对象`); continue; }
    if (!isText(item.id)) problems.push(`${at}.id 不能为空`);
    if (item.label !== undefined && !isText(item.label)) problems.push(`${at}.label 不能为空`);
    problems.push(...validateCamera(item).map(problem => `${at}：${problem}`));
  }

  return problems;
}

// uses 自动提取：payload 引用到的所有原数据集句柄（墙、洞口、既有家具、宿主墙）。
// D-* 是方案自建命名空间，不能出现在 uses 里，否则会被误判为「依赖数据集图元」。
export function deriveUsesFromPayload(payload) {
  const source = isObject(payload) ? payload : {};
  const uses = new Set();
  const add = (value) => {
    if (isText(value) && !isDesignId(value)) uses.add(value.trim());
  };
  for (const item of arrayOf(source, 'walls')) add(item?.handle);
  for (const item of arrayOf(source, 'openings')) add(item?.handle);
  for (const item of arrayOf(source, 'furniture')) add(item?.targetId);
  for (const item of arrayOf(source, 'additions')) add(item?.host);
  return [...uses].sort(compareText);
}
