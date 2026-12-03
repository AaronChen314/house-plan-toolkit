// 共享方案 payload 纯函数：墙体拆改判定与草稿增量构造器。
// 视口只改本地草稿，不发请求；这里所有函数都是纯的（进 payload 出 payload），可在 Node 里直接跑。
import {emptyDesignPayload, normalizeDesignPayload} from '../../../contracts/design-payload.mjs';
import {isBounds4, isPoint2} from './camera.js';

export const DEFAULT_DEMOLISH_BASIS = '图上标记拆除，改造说明待补充';
export const DEFAULT_ADDITION_BASIS = '图上新增构件，用途说明待补充';

const sameId = (item, id) => String(item?.handle ?? item?.id ?? '') === String(id ?? '');

// 包围盒必须真的占面积：起止相同的退化盒子写进 payload 会被契约拦下。
const isUsableBox = (box) => isBounds4(box) && box[2] > box[0] && box[3] > box[1];

function baseOf(payload) {
  return normalizeDesignPayload(payload || emptyDesignPayload());
}

// ---------- 墙体结构属性与拆改动作判定 ----------

export function wallStructureOf(wall) {
  // 显式布尔优先：数据里若既有 structure 又标了承重，按最保守的结论处理，绝不误放拆改。
  if (wall?.loadBearing === true || wall?.bearing === true) return 'load-bearing';
  const raw = typeof wall?.structure === 'string' ? wall.structure.trim() : '';
  if (raw === 'load-bearing' || raw === 'exterior' || raw === 'partition') return raw;
  if (wall?.exterior === true) return 'exterior';
  return 'unknown';
}

export function isNewWall(wall) {
  return wall?.action === 'new' || wall?.new === true || wall?.newWall === true || wall?.provenance === 'design';
}

export function wallActionOf(wall) {
  if (wall?.demolition === true || wall?.demolish === true || wall?.action === 'demolish') return 'demolish';
  if (isNewWall(wall)) return 'new';
  return 'keep';
}

// ---------- 家具来源判定：新增 / 移动 / 原图 ----------

export function furnitureOriginOf(item) {
  if (item?.action === 'move') return 'moved';
  const hasSource = Array.isArray(item?.sourceHandles) && item.sourceHandles.length > 0;
  if (item?.provenance === 'import' || item?.provenance === 'ai') return 'original';
  if (hasSource && item?.action !== 'add') return 'original';
  if (hasSource && item?.action === 'add' && item?.provenance !== 'design') return 'original';
  const id = String(item?.id ?? '');
  if (item?.action === 'add' || (!hasSource && (id.startsWith('D-') || item?.provenance === 'design'))) {
    return 'new';
  }
  return 'original';
}

export function isNewFurniture(item) {
  return furnitureOriginOf(item) === 'new';
}

// ---------- 草稿增量构造器 ----------

export function nextDesignId(payload, prefix = 'D-W') {
  const used = new Set();
  for (const item of [...(payload?.additions || []), ...(payload?.furniture || [])]) {
    used.add(String(item?.id ?? ''));
  }
  for (let index = 1; index <= 999; index += 1) {
    const id = `${prefix}${String(index).padStart(2, '0')}`;
    if (!used.has(id)) return id;
  }
  return `${prefix}${used.size + 1}`;
}

// 单面墙在「拆除 / 保留」之间切换。保留 = 从增量里撤掉这条覆盖，回到原始房况。
export function withWallAction(payload, handle, action, basis) {
  const next = baseOf(payload);
  const walls = next.walls.filter(item => !sameId(item, handle));
  if (action === 'demolish') {
    walls.push({
      handle: String(handle),
      action: 'demolish',
      structureChecked: true,
      basis: String(basis || '').trim() || DEFAULT_DEMOLISH_BASIS
    });
  }
  next.walls = walls;
  return normalizeDesignPayload(next);
}

// 框选批量标拆除：一次写多条，说明文字统一填一次。
export function withWallDemolitions(payload, handles = [], basis) {
  let next = baseOf(payload);
  for (const handle of handles) {
    if (!handle) continue;
    next = withWallAction(next, handle, 'demolish', basis);
  }
  return normalizeDesignPayload(next);
}

export function withWallAddition(payload, {
  floor, a, b, thicknessMm = 120, heightMm = 2800, label, basis
} = {}) {
  if (!isPoint2(a) || !isPoint2(b) || !floor) return normalizeDesignPayload(payload || emptyDesignPayload());
  const next = baseOf(payload);
  const id = nextDesignId(next, 'D-W');
  next.additions = [...next.additions, {
    id,
    kind: 'wall',
    floor: String(floor),
    label: String(label || `新砌隔墙 ${id}`),
    a: [Math.round(a[0]), Math.round(a[1])],
    b: [Math.round(b[0]), Math.round(b[1])],
    thicknessMm,
    heightMm,
    basis: String(basis || '').trim() || DEFAULT_ADDITION_BASIS
  }];
  return normalizeDesignPayload(next);
}

const FURNITURE_DEFAULT_HEIGHT = {island: 900, bed: 500, sofa: 800, table: 750, wardrobe: 2400, desk: 750, cabinet: 900, chair: 450};

export function withFurnitureAddition(payload, {
  floor, kind = 'island', bounds, heightMm, label, basis
} = {}) {
  if (!isUsableBox(bounds) || !floor) return normalizeDesignPayload(payload || emptyDesignPayload());
  const next = baseOf(payload);
  const id = nextDesignId(next, 'D-F');
  const resolvedKind = String(kind || 'island');
  const [x1, y1, x2, y2] = bounds;
  next.furniture = [...next.furniture, {
    id,
    op: 'add',
    targetId: null,
    floor: String(floor),
    kind: resolvedKind,
    label: String(label || `新增${resolvedKind === 'island' ? '岛台' : '家具'} ${id}`),
    bounds: [Math.round(x1), Math.round(y1), Math.round(x2), Math.round(y2)],
    heightMm: Number.isFinite(heightMm) ? heightMm : (FURNITURE_DEFAULT_HEIGHT[resolvedKind] || 800),
    rotationDeg: 0,
    basis: String(basis || '').trim() || DEFAULT_ADDITION_BASIS
  }];
  return normalizeDesignPayload(next);
}

// 拖拽微调：已有家具与新增家具都走 move，几何与包围盒一起更新。
export function withFurnitureBounds(payload, id, bounds) {
  if (!isUsableBox(bounds) || !id) return normalizeDesignPayload(payload || emptyDesignPayload());
  const next = baseOf(payload);
  const [x1, y1, x2, y2] = bounds;
  const rounded = [Math.round(x1), Math.round(y1), Math.round(x2), Math.round(y2)];
  const target = next.furniture.find(item => String(item?.id ?? item?.targetId) === String(id));
  if (target) {
    // 本稿新增的家具继续走 add（只换位置）；原图家具才写成 move 覆盖。
    const isAddition = target.op === 'add';
    const merged = {
      ...target,
      op: isAddition ? 'add' : 'move',
      targetId: isAddition ? (target.targetId ?? null) : (target.targetId || target.id),
      bounds: rounded
    };
    next.furniture = next.furniture.map(item => (item === target ? merged : item));
    return normalizeDesignPayload(next);
  }
  next.furniture = [...next.furniture, {id: String(id), op: 'move', targetId: String(id), bounds: rounded}];
  return normalizeDesignPayload(next);
}
