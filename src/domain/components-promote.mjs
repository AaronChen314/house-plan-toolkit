// L1 领域：从 cad-components/v1 + cad-source/v1 通用提升为 space-model/v1。
// 纯函数，零 IO；核心原则：不写死类别映射表，只认 4 类空间拓扑角色（wall / column / door / window）+ generic。
// 所有 generic（家具、定制柜、洁具、厨电、软装及任意项目自定义类别）一律无损保留原 CAD 矢量（vectors + transform）
// 并自动抽取简化占位多边形（footprint），未知 kind 照常进入模型、不丢弃、不报错。
import {COMPONENT_ROLES} from '../contracts/components.mjs';
import {prepareModel} from './model.mjs';
import {boundsOfPoints, extractFootprintFromVectors, pointsClosed} from './vectors.mjs';

const isPoint = (p) => Array.isArray(p) && p.length >= 2 && Number.isFinite(p[0]) && Number.isFinite(p[1]);
const round2 = (v) => {
  const r = Math.round(v * 100) / 100;
  return r === 0 ? 0 : r;
};
const dist = (a, b) => Math.hypot(b[0] - a[0], b[1] - a[1]);

// 只识别 4 类基础空间拓扑角色；其余一律按 generic 透传。
export function resolveComponentRole(kindKey, kindDef = null) {
  if (kindDef?.role && COMPONENT_ROLES.includes(kindDef.role)) return kindDef.role;
  const key = String(kindKey || '').trim();
  if (key === 'wall') return 'wall';
  if (key === 'column' || (key === 'columnPier' && kindDef?.geometry === 'ring')) return 'column';
  if (key === 'door') return 'door';
  if (key === 'window') return 'window';
  return 'generic';
}

function entityPoints(entity) {
  if (!Array.isArray(entity?.points)) return [];
  return entity.points.filter(isPoint).map(p => [Number(p[0]), Number(p[1])]);
}

function entityVector(entity) {
  const pts = entityPoints(entity);
  if (pts.length < 2) return null;
  const type = entity?.type || null;
  const closed = type === 'CIRCLE' || type === 'ELLIPSE' || type === 'HATCH' || type === 'WIPEOUT'
    || entity?.closed === true
    || pointsClosed(pts);
  return {points: pts, closed, type};
}

function packLocalVectors(worldVectors, anchor) {
  const [ax, ay] = anchor;
  return worldVectors.map(v => ({
    points: v.points.map(([x, y]) => [round2(x - ax), round2(y - ay)]),
    ...(v.closed ? {closed: true} : {}),
    ...(v.type ? {type: v.type} : {})
  }));
}

function rectPoly(box) {
  const [x0, y0, x1, y1] = box;
  return {
    outer: [[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]],
    holes: []
  };
}

function segmentBufferPoly(a, b, thicknessMm = 200) {
  const len = dist(a, b);
  if (!(len > 0)) return null;
  const half = Math.max(thicknessMm, 20) / 2;
  const nx = -(b[1] - a[1]) / len * half;
  const ny = (b[0] - a[0]) / len * half;
  return {
    outer: [
      [round2(a[0] + nx), round2(a[1] + ny)],
      [round2(b[0] + nx), round2(b[1] + ny)],
      [round2(b[0] - nx), round2(b[1] - ny)],
      [round2(a[0] - nx), round2(a[1] - ny)],
      [round2(a[0] + nx), round2(a[1] + ny)]
    ],
    holes: []
  };
}

// 从门的成员图元（ARC + LINE）提取 hinge / closedEnd / openEnd。
function promoteDoor(id, inst, kindDef, members) {
  const vectors = members.map(entityVector).filter(Boolean);
  const allPts = vectors.flatMap(v => v.points);
  const box = boundsOfPoints(allPts);
  if (!box) return null;

  const arcs = members.filter(e => e?.type === 'ARC' && entityPoints(e).length >= 3);
  const lines = members.filter(e => (e?.type === 'LINE' || e?.type === 'LWPOLYLINE') && entityPoints(e).length >= 2);
  const label = inst.label || kindDef?.label || id;
  const heightMm = Number.isFinite(inst.heightMm) && inst.heightMm > 0 ? inst.heightMm : 2100;
  const thicknessMm = Number.isFinite(inst.thickness) && inst.thickness > 0 ? inst.thickness : 40;
  const base = {
    id,
    handle: id,
    kind: 'door',
    label,
    sourceHandles: inst.members.slice(),
    heightFrom: 'preview',
    baseMm: 0,
    heightMm,
    thicknessMm,
    provenance: inst.provenance || 'import',
    ...(inst.doorRole ? {doorRole: inst.doorRole} : {}),
    ...(inst.basis ? {basis: inst.basis} : {})
  };

  // 有圆弧：三点求圆心作为铰链（hinge），圆弧首尾即为 closedEnd / openEnd。
  if (arcs.length) {
    const arcPts = entityPoints(arcs[0]);
    const p1 = arcPts[0];
    const p2 = arcPts[Math.floor(arcPts.length / 2)];
    const p3 = arcPts[arcPts.length - 1];
    const d = 2 * (p1[0] * (p2[1] - p3[1]) + p2[0] * (p3[1] - p1[1]) + p3[0] * (p1[1] - p2[1]));
    if (Math.abs(d) > 1e-3) {
      const p1s = p1[0] * p1[0] + p1[1] * p1[1];
      const p2s = p2[0] * p2[0] + p2[1] * p2[1];
      const p3s = p3[0] * p3[0] + p3[1] * p3[1];
      const cx = (p1s * (p2[1] - p3[1]) + p2s * (p3[1] - p1[1]) + p3s * (p1[1] - p2[1])) / d;
      const cy = (p1s * (p3[0] - p2[0]) + p2s * (p1[0] - p3[0]) + p3s * (p2[0] - p1[0])) / d;
      const hinge = [round2(cx), round2(cy)];
      const r1 = dist(hinge, p1);
      if (r1 >= 250 && r1 <= 3000) {
        // 如果有门扇直线连接 hinge 到 p1 或 p3，用它判断哪端是 openEnd
        let closedEnd = [round2(p1[0]), round2(p1[1])];
        let openEnd = [round2(p3[0]), round2(p3[1])];
        for (const l of lines) {
          const lp = entityPoints(l);
          const a = lp[0], b = lp[lp.length - 1];
          const nearH = dist(a, hinge) < 80 || dist(b, hinge) < 80;
          if (!nearH) continue;
          const far = dist(a, hinge) > dist(b, hinge) ? a : b;
          if (dist(far, p1) < dist(far, p3)) {
            openEnd = [round2(p1[0]), round2(p1[1])];
            closedEnd = [round2(p3[0]), round2(p3[1])];
          }
          break;
        }
        return {
          ...base,
          doorType: inst.doorType || 'swing',
          hinge,
          closedEnd,
          openEnd,
          widthMm: round2(Number.isFinite(inst.width) ? inst.width : dist(hinge, closedEnd))
        };
      }
    }
  }

  // 无圆弧：按推拉门或最长跨度生成洞口线段。
  const w = box[2] - box[0];
  const h = box[3] - box[1];
  const horizontal = w >= h;
  const hinge = horizontal ? [box[0], round2((box[1] + box[3]) / 2)] : [round2((box[0] + box[2]) / 2), box[1]];
  const closedEnd = horizontal ? [box[2], round2((box[1] + box[3]) / 2)] : [round2((box[0] + box[2]) / 2), box[3]];
  const span = Math.max(dist(hinge, closedEnd), Number.isFinite(inst.width) ? inst.width : 600);
  if (inst.doorType === 'sliding') {
    const ux = (closedEnd[0] - hinge[0]) / Math.max(dist(hinge, closedEnd), 1);
    const uy = (closedEnd[1] - hinge[1]) / Math.max(dist(hinge, closedEnd), 1);
    return {
      ...base,
      doorType: 'sliding',
      hinge,
      closedEnd,
      openEnd: null,
      slideMm: [round2(ux * span * 0.45), round2(uy * span * 0.45)],
      widthMm: round2(span)
    };
  }
  const dx = closedEnd[0] - hinge[0];
  const dy = closedEnd[1] - hinge[1];
  return {
    ...base,
    doorType: inst.doorType || 'swing',
    hinge,
    closedEnd,
    openEnd: [round2(hinge[0] - dy), round2(hinge[1] + dx)],
    widthMm: round2(span)
  };
}

function promoteWall(id, inst, kindDef, members) {
  const vectors = members.map(entityVector).filter(Boolean);
  if (!vectors.length) return null;
  const thickness = Number.isFinite(inst.thickness) && inst.thickness > 0 ? inst.thickness : 200;
  const extracted = extractFootprintFromVectors(vectors);
  let poly = extracted.footprint[0] || null;

  // 若仅为单线段（无面积），按墙厚外扩成矩形多边形
  const box = extracted.bounds;
  if (!poly && box) {
    poly = rectPoly(box);
  }
  if (vectors.length === 1 && !vectors[0].closed && vectors[0].points.length === 2) {
    const buf = segmentBufferPoly(vectors[0].points[0], vectors[0].points[1], thickness);
    if (buf) poly = buf;
  }
  if (!poly) return null;

  return {
    id,
    handle: id,
    label: inst.label || kindDef?.label || id,
    outer: poly.outer,
    holes: poly.holes || [],
    thicknessMm: thickness,
    structure: inst.structure || 'unknown',
    sourceHandles: inst.members.slice(),
    provenance: inst.provenance || 'import',
    ...(inst.basis ? {basis: inst.basis} : {})
  };
}

function promoteColumn(id, inst, kindDef, members) {
  const vectors = members.map(entityVector).filter(Boolean);
  if (!vectors.length) return null;
  const extracted = extractFootprintFromVectors(vectors);
  const poly = extracted.footprint[0] || (extracted.bounds ? rectPoly(extracted.bounds) : null);
  if (!poly) return null;
  return {
    id,
    handle: id,
    label: inst.label || kindDef?.label || id,
    outer: poly.outer,
    holes: poly.holes || [],
    structure: inst.structure || 'unknown',
    sourceHandles: inst.members.slice(),
    provenance: inst.provenance || 'import',
    ...(inst.basis ? {basis: inst.basis} : {})
  };
}

function promoteWindow(id, inst, kindDef, members) {
  const vectors = members.map(entityVector).filter(Boolean);
  if (!vectors.length) return null;
  const extracted = extractFootprintFromVectors(vectors);
  const poly = extracted.footprint[0] || (extracted.bounds ? rectPoly(extracted.bounds) : null);
  if (!poly) return null;
  const sillMm = Number.isFinite(inst.sillMm) ? inst.sillMm : 900;
  const headMm = Number.isFinite(inst.headMm) ? inst.headMm : 2100;
  return {
    id,
    handle: id,
    kind: 'window',
    label: inst.label || kindDef?.label || id,
    footprint: poly,
    sillMm,
    headMm: headMm > sillMm ? headMm : sillMm + 1200,
    ...(Number.isFinite(inst.width) ? {widthMm: inst.width} : {}),
    sourceHandles: inst.members.slice(),
    heightFrom: 'preview',
    baseMm: 0,
    provenance: inst.provenance || 'import',
    ...(inst.basis ? {basis: inst.basis} : {})
  };
}

function promoteGeneric(id, inst, kindDef, members) {
  const worldVectors = members.map(entityVector).filter(Boolean);
  if (!worldVectors.length) return null;
  const {footprint, bounds} = extractFootprintFromVectors(worldVectors);
  if (!footprint.length || !bounds) return null;
  const anchor = [round2((bounds[0] + bounds[2]) / 2), round2((bounds[1] + bounds[3]) / 2)];
  const vectors = packLocalVectors(worldVectors, anchor);
  const baseMm = Number.isFinite(inst.baseMm) && inst.baseMm >= 0
    ? inst.baseMm
    : (Number.isFinite(kindDef?.baseMm) && kindDef.baseMm >= 0 ? kindDef.baseMm : 0);
  const heightMm = Number.isFinite(inst.heightMm) && inst.heightMm > 0
    ? inst.heightMm
    : (Number.isFinite(kindDef?.heightMm) && kindDef.heightMm > 0 ? kindDef.heightMm : 800);

  return {
    id,
    kind: inst.kind,
    label: inst.label || kindDef?.label || inst.kind,
    sourceHandles: inst.members.slice(),
    transform: {x: anchor[0], y: anchor[1], rotationDeg: 0},
    vectors,
    footprint,
    bounds,
    baseMm,
    heightMm,
    heightFrom: Number.isFinite(inst.heightMm) ? 'component' : 'preview',
    provenance: inst.provenance || 'import',
    ...(inst.cabinetRole ? {cabinetRole: inst.cabinetRole} : {}),
    ...(inst.assetId ? {assetId: inst.assetId} : {}),
    ...(kindDef?.color ? {color: kindDef.color} : {}),
    ...(inst.basis ? {basis: inst.basis} : {})
  };
}

function traceOf(entities) {
  const trace = [];
  for (const [i, item] of (entities || []).entries()) {
    const handle = item?.id ?? item?.handle ?? `#${i}`;
    const base = {handle: String(handle), type: item?.type ?? null, layer: item?.layer ?? null};
    const source = {handle: String(handle), type: item?.type ?? null, layer: item?.layer ?? null};
    if (Array.isArray(item?.points) && item.points.length > 1) {
      trace.push({...base, kind: 'line', points: item.points, source});
      continue;
    }
    const at = isPoint(item?.at) ? [Number(item.at[0]), Number(item.at[1])]
      : (item?.points?.length === 1 && isPoint(item.points[0]) ? [Number(item.points[0][0]), Number(item.points[0][1])] : null);
    if (item?.text && at) {
      trace.push({...base, kind: 'text', text: item.text, at, source});
      continue;
    }
    if (Array.isArray(item?.points) && item.points.length) {
      trace.push({...base, kind: 'point', points: item.points, source});
    }
  }
  return trace;
}

/**
 * 通用提升：cad-components/v1 + cad-source/v1 → space-model/v1。
 * 确定性：实例按 id 字典序排序，所有非 auxiliary 实例按 4 类拓扑角色 + generic 无损进入模型。
 */
export function promoteComponentsToModel({
  source,
  components,
  projectId = 'project',
  name = '空间模型',
  floorId = 'ground',
  floorName = '首层'
} = {}) {
  const entityById = new Map();
  for (const entity of source?.entities || []) {
    const key = entity?.id ?? entity?.handle;
    if (key !== undefined && key !== null) entityById.set(String(key), entity);
    if (entity?.handle && !entityById.has(String(entity.handle))) {
      entityById.set(String(entity.handle), entity);
    }
  }

  const kinds = components?.kinds || {};
  const instances = components?.instances || {};
  const walls = [];
  const columns = [];
  const doors = [];
  const windowOpenings = [];
  const furniture = [];
  const stats = {walls: 0, columns: 0, doors: 0, windows: 0, generic: 0, skipped: 0};

  const sortedIds = Object.keys(instances).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  for (const iid of sortedIds) {
    const inst = instances[iid];
    if (!inst || !inst.kind || !Array.isArray(inst.members) || !inst.members.length) {
      stats.skipped += 1;
      continue;
    }
    const kindDef = kinds[inst.kind] || null;
    if (kindDef?.group === 'auxiliary') {
      stats.skipped += 1;
      continue;
    }
    const members = inst.members.map(m => entityById.get(String(m))).filter(Boolean);
    if (!members.length) {
      stats.skipped += 1;
      continue;
    }
    const role = resolveComponentRole(inst.kind, kindDef);
    if (role === 'wall') {
      const w = promoteWall(iid, inst, kindDef, members);
      if (w) { walls.push(w); stats.walls += 1; } else stats.skipped += 1;
    } else if (role === 'column') {
      const c = promoteColumn(iid, inst, kindDef, members);
      if (c) { columns.push(c); stats.columns += 1; } else stats.skipped += 1;
    } else if (role === 'door') {
      const d = promoteDoor(iid, inst, kindDef, members);
      if (d) { doors.push(d); stats.doors += 1; } else stats.skipped += 1;
    } else if (role === 'window') {
      const win = promoteWindow(iid, inst, kindDef, members);
      if (win) { windowOpenings.push(win); stats.windows += 1; } else stats.skipped += 1;
    } else {
      const g = promoteGeneric(iid, inst, kindDef, members);
      if (g) { furniture.push(g); stats.generic += 1; } else stats.skipped += 1;
    }
  }

  const floor = {
    id: floorId,
    name: floorName,
    elevation: 0,
    clearHeight: 3000,
    wallHeight: 2800,
    slabThickness: 150,
    slab: [],
    walls,
    columns,
    doors,
    windowOpenings,
    furniture,
    trace: traceOf(source?.entities)
  };

  const model = prepareModel({
    schema: 'space-model/v1',
    units: 'mm',
    projectId,
    name,
    defaults: {slab: 150},
    floors: [floor],
    notes: [`由 cad-components/v1 实例通用提升（墙 ${stats.walls} · 柱 ${stats.columns} · 门 ${stats.doors} · 窗 ${stats.windows} · 构件 ${stats.generic}）；竖向值 basis=preview，待确认。`]
  });

  return {model, stats};
}
