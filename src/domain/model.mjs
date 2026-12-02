// L1 领域：空间模型的归一化与校验。只接数据、出数据，不读文件。
import {boundsOf, pointInPoly, ringArea, segmentIntersection} from './geometry.mjs';
import {furnitureHeight, resolveLevels} from './levels.mjs';

// 墙体与柱体的结构属性枚举。unknown 表示尚未核实，不等于「可拆」。
export const MODEL_STRUCTURES = ['load-bearing', 'partition', 'exterior', 'unknown'];

export function prepareModel(input) {
  const data = structuredClone(input);
  data.defaults = {slab: 150, ...data.defaults};
  data.view = {explodeGapMm: 3500, cutWallMm: 1400, ...data.view};
  const normalizePoly = (p) => { if (p && Array.isArray(p.outer)) p.holes ??= []; };

  for (const f of data.floors || []) {
    for (const k of ['walls', 'columns', 'slab', 'outdoor', 'doors', 'windowOpenings', 'furniture', 'trace', 'walkEntries', 'guards', 'treads', 'ceilingZones']) f[k] ??= [];
    f.windows = f.windowOpenings.map(w => w.footprint);
    for (const k of ['walls', 'columns', 'slab', 'outdoor', 'roofSlab']) for (const p of f[k] || []) normalizePoly(p);
    for (const t of f.treads) normalizePoly(t.polygon || t);
    for (const z of f.ceilingZones) for (const p of z.footprint || []) normalizePoly(p);
    for (const w of f.windowOpenings) normalizePoly(w.footprint);
    for (const it of f.furniture) for (const p of it.footprint || []) normalizePoly(p);
    for (const it of [...f.furniture, ...f.doors, ...f.windowOpenings]) {
      it.sourceHandles ??= [];
      it.heightFrom ??= 'unknown';
      it.baseMm ??= 0;
      it.detail ??= [];
      if (it.footprint && Array.isArray(it.footprint)) it.bounds ??= boundsOf(it.footprint);
    }
  }
  let bounds = boundsOf(data.floors.flatMap(f => [...f.slab, ...f.outdoor]));
  if (!bounds.every(Number.isFinite)) {
    const fallbackPolys = data.floors.flatMap(f => [
      ...(f.walls || []).map(w => w?.polygon || w),
      ...(f.columns || []).map(c => c?.polygon || c),
      ...(f.furniture || []).flatMap(it => it?.footprint || [])
    ]).filter(p => p && Array.isArray(p.outer));
    bounds = boundsOf(fallbackPolys);
  }
  if (bounds.every(Number.isFinite)) {
    data.view.centerMm ??= [(bounds[0] + bounds[2]) / 2, (bounds[1] + bounds[3]) / 2];
  } else {
    data.view.centerMm ??= [0, 0];
  }
  return data;
}

export function validateModel(data) {
  const issues = [];
  const issue = (severity, code, object, message) => issues.push({severity, code, object, message});
  if (data.schema !== 'space-model/v1') issue('error', 'schema', 'document', 'Expected space-model/v1');
  if (data.units !== 'mm') issue('error', 'units', 'document', 'Only explicit millimetres supported');
  if (!data.projectId) issue('error', 'project-id', 'document', 'projectId is required for isolated settings');
  if (!Array.isArray(data.floors) || !data.floors.length) {
    return {passed: false, issues: [...issues, {severity: 'error', code: 'floors', message: 'At least one floor is required'}]};
  }

  const ids = new Set();
  let resolved;
  for (const f of data.floors) {
    if (!f.id || ids.has(f.id)) issue('error', 'floor-id', f.id, 'Missing or duplicate floor id');
    ids.add(f.id);
  }
  try { resolved = resolveLevels(data); } catch (e) { issue('error', 'height-relations', 'document', e.message); }

  const polyCheck = (p, id) => {
    if (!p || !Array.isArray(p.outer) || p.outer.length < 3) { issue('error', 'polygon', id, 'Missing polygon ring'); return; }
    for (const ring of [p.outer, ...(p.holes || [])]) {
      if (!Array.isArray(ring)) { issue('error', 'coordinates', id, 'Invalid coordinates'); continue; }
      if (ring.some(p => !Array.isArray(p) || p.length !== 2 || p.some(v => !Number.isFinite(v)))) issue('error', 'coordinates', id, 'Invalid coordinates');
    }
  };

  // 房间环：至少 3 个有效点、不自交、不为零面积。
  // 首尾重复点先去掉再判自交，否则闭合边会被当成两条零长度边。
  const ringCheck = (ring, id) => {
    if (!Array.isArray(ring) || ring.length < 3) { issue('error', 'room-ring', id, 'Room ring needs at least three points'); return; }
    if (ring.some(p => !Array.isArray(p) || p.length !== 2 || p.some(v => !Number.isFinite(v)))) {
      issue('error', 'coordinates', id, 'Invalid coordinates');
      return;
    }
    const path = ring.length > 3 && ring[0][0] === ring.at(-1)[0] && ring[0][1] === ring.at(-1)[1] ? ring.slice(0, -1) : ring;
    if (path.length < 3) { issue('error', 'room-ring', id, 'Room ring needs at least three points'); return; }
    for (let i = 0; i < path.length; i += 1) {
      for (let j = i + 1; j < path.length; j += 1) {
        // 相邻边共享端点，跳过；其余边相交即自交。
        if (j === i + 1 || (i === 0 && j === path.length - 1)) continue;
        const hit = segmentIntersection(path[i], path[(i + 1) % path.length], path[j], path[(j + 1) % path.length]);
        if (hit) { issue('error', 'room-ring', id, 'Room ring self-intersects'); return; }
      }
    }
    // 自交的环形可能正负面积抵消成 0，所以先判自交再判面积。
    if (Math.abs(ringArea(path)) < 1) { issue('error', 'room-area', id, 'Room ring has zero area'); return; }
  };

  for (const f of data.floors) {
    const names = new Set();
    for (const key of ['slab', 'outdoor', 'walls', 'columns', 'roofSlab', 'treads']) {
      for (const [i, p] of (f[key] || []).entries()) polyCheck(p.polygon || p, f.id + ':' + key + ':' + i);
    }
    // 墙体/柱体的结构属性是可选扩充：非法枚举值必须显式报出来，不能当成「未填写」蒙混。
    for (const key of ['walls', 'columns']) {
      for (const [i, item] of (f[key] || []).entries()) {
        if (item?.structure === undefined) continue;
        if (!MODEL_STRUCTURES.includes(item.structure)) {
          issue('error', 'structure', f.id + ':' + key + ':' + i, `structure 只能是 ${MODEL_STRUCTURES.join(' / ')}，读到 ${item.structure}`);
        }
      }
    }
    // 楼层可选 rooms[]：只校验形状、标识与环，不做面积推断。
    const roomIds = new Set();
    for (const [i, room] of (f.rooms || []).entries()) {
      const id = f.id + ':rooms:' + i;
      if (!room || typeof room !== 'object' || Array.isArray(room)) { issue('error', 'room', id, 'Room must be an object'); continue; }
      if (typeof room.id !== 'string' || !room.id.trim()) issue('error', 'room-id', id, 'Missing room id');
      else if (roomIds.has(room.id)) issue('error', 'room-id', id, 'Duplicate room id ' + room.id);
      roomIds.add(room.id);
      if (typeof room.name !== 'string' || !room.name.trim()) issue('error', 'room-name', id, 'Missing room name');
      if (room.use !== undefined && (typeof room.use !== 'string' || !room.use.trim())) issue('error', 'room-use', id, 'Room use must be a non-empty string');
      if (room.provenance !== undefined && (typeof room.provenance !== 'string' || !room.provenance.trim())) issue('error', 'room-provenance', id, 'Room provenance must be a non-empty string');
      const shape = room.polygon ?? room.ring;
      if (!shape) { issue('error', 'room-ring', id, 'Room needs polygon or ring'); continue; }
      if (Array.isArray(shape)) ringCheck(shape, id);
      else {
        if (!Array.isArray(shape.outer)) issue('error', 'room-ring', id, 'Room polygon needs outer ring');
        else ringCheck(shape.outer, id);
        for (const [h, hole] of (shape.holes || []).entries()) ringCheck(hole, id + ':hole:' + h);
      }
    }
    for (const [i, z] of f.ceilingZones.entries()) {
      for (const p of z.footprint || []) polyCheck(p, f.id + ':ceiling:' + i);
      if (resolved) {
        try { if (!Number.isFinite(resolved.expression(z.top))) throw new Error('Invalid local ceiling top'); }
        catch (e) { issue('error', 'ceiling-height', f.id + ':ceiling:' + i, e.message); }
      }
    }
    const l = resolved?.byId[f.id];
    if (l && (l.clearHeight <= 0 || l.wallHeight <= 0 || l.slab <= 0)) issue('error', 'height', f.id, 'Height and slab must be positive');
    for (const ref of [...(f.ceilingFromFloorIds || []), ...(f.stairsTo ? [f.stairsTo] : [])]) {
      if (!ids.has(ref)) issue('error', 'floor-reference', f.id, 'Unknown floor ' + ref);
    }
    if (f.treads?.length && !f.stairsTo) issue('error', 'stairs-target', f.id, 'Treads require stairsTo');

    for (const it of [...(f.furniture || []), ...(f.doors || []), ...(f.windowOpenings || [])]) {
      const id = f.id + ':' + it.id;
      if (!it.id || names.has(it.id)) issue('error', 'object-id', id, 'Missing or duplicate object id');
      names.add(it.id);
      if (it.heightFrom === 'unknown') issue('warning', 'height-source', id, 'Vertical source not specified');
      if (it.kind === 'window') {
        if (!(it.headMm > it.sillMm && it.sillMm >= 0)) issue('error', 'window-height', id, 'Head must be above sill');
        polyCheck(it.footprint, id);
      } else if (it.kind === 'door') {
        const doorType = it.doorType || 'swing';
        // 推拉门没有开启端；平开/双扇必须有，否则门扇与净空检查都无从谈起。
        const keys = doorType === 'sliding' ? ['hinge', 'closedEnd'] : ['hinge', 'closedEnd', 'openEnd'];
        for (const key of keys) {
          if (!Array.isArray(it[key]) || it[key].length !== 2 || it[key].some(v => !Number.isFinite(v))) issue('error', 'door-geometry', id, 'Missing ' + key);
        }
        if (doorType === 'sliding' && (!Array.isArray(it.slideMm) || it.slideMm.length !== 2 || it.slideMm.some(v => !Number.isFinite(v)))) {
          issue('error', 'door-geometry', id, 'Sliding door requires slideMm');
        }
        if (!(it.heightMm > 0 && it.thicknessMm > 0)) issue('error', 'door-height', id, 'Positive door height/thickness required');
      } else {
        for (const p of it.footprint || []) polyCheck(p, id);
        if (!it.footprint?.length) issue('error', 'furniture-footprint', id, 'Footprint required');
        if (it.baseMm !== undefined && (!Number.isFinite(it.baseMm) || it.baseMm < 0)) {
          issue('error', 'furniture-base', id, 'baseMm must be a non-negative number');
        }
        if (it.cabinetRole !== 'full' && !Number.isFinite(it.heightMm)) issue('error', 'unknown-height', id, 'Supply an explicit height or preview assumption');
      }
      if (l) {
        try {
          const h = it.kind === 'window' ? it.headMm
            : it.kind === 'door' ? it.heightMm
            : furnitureHeight(data, f, it, resolved) + (it.baseMm || 0);
          if (h <= 0 || h > l.clearHeight + 1) issue('warning', 'clearance', id, 'Component height conflicts with clear height');
        } catch (e) { issue('error', 'component-relations', id, e.message); }
      }
    }
    for (const e of f.walkEntries || []) {
      if (!f.slab.concat(f.outdoor || []).some(p => pointInPoly(...e.point, p))) issue('error', 'entry-support', f.id + ':' + e.name, 'Walk entry is outside floor support');
    }
  }
  return {passed: !issues.some(i => i.severity === 'error'), issues};
}
