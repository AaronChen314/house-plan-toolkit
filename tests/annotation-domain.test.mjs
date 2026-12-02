import test from 'node:test';
import assert from 'node:assert/strict';
import {imageToModel, mergeTrace, doorFromWall, windowFootprint, columnPolygon, traceHandle, traceId, traceSummary} from '../src/domain/tracing.mjs';
import {applyLength, constrainOrtho, nearestWall, parseLengthMm, pickSnap, snapCandidates, wallCenterline} from '../src/domain/snapping.mjs';
import {calibrateByTwoPoints, modelToPixel, pixelToModel, underlayAffine, underlayPlacement} from '../src/domain/underlay.mjs';
import {emptyMarks, markItem, nextMarkId, reopenMark, resolveMark, validateMarks, validateMark} from '../src/contracts/markup.mjs';
import {clusterUnassigned, countBySource, lowConfidenceItems, markAtPoint, queueItems} from '../src/domain/markup.mjs';
import {validateTraceItem, traceItem} from '../src/contracts/tracing.mjs';
import {prepareModel, validateModel} from '../src/domain/model.mjs';
import {wallPolygon} from '../src/domain/tracing.mjs';

const MODEL = () => ({
  schema: 'space-model/v1', units: 'mm', projectId: 'anno-demo', defaults: {slab: 150},
  floors: [{
    id: 'ground', name: '首层', elevation: 0, clearHeight: 3000, wallHeight: 2800, slabThickness: 150,
    slab: [], walls: [], columns: [], doors: [], windowOpenings: [], furniture: [], trace: []
  }]
});

const entity = (points, extra = {}) => ({id: extra.id || 'E1', handle: extra.handle || 'H1', kind: 'line', points, ...extra});

test('标注几何：门、窗、柱与 id 稳定', () => {
  const left = doorFromWall({from: [0, 0], to: [900, 0], thicknessMm: 200, hinge: 'left', openDirection: 'in'});
  assert.deepEqual(left.hinge, [0, 0]);
  assert.deepEqual(left.closedEnd, [900, 0]);
  assert.deepEqual(left.openEnd, [0, 900]);
  assert.equal(left.widthMm, 900);
  const right = doorFromWall({from: [0, 0], to: [900, 0], hinge: 'right', openDirection: 'out'});
  assert.deepEqual(right.hinge, [900, 0]);
  assert.deepEqual(right.openEnd, [900, -900]);
  assert.throws(() => doorFromWall({from: [0, 0], to: [0, 0]}), /重合/);

  // 推拉门：没有 90° 开启端，宽度不再变成一条甩出墙外的扇线（阳台 4800mm 那种）
  const sliding = doorFromWall({from: [0, 0], to: [4800, 0], doorType: 'sliding'});
  assert.equal(sliding.doorType, 'sliding');
  assert.equal(sliding.openEnd, null);
  assert.deepEqual(sliding.slideMm, [2400, 0]);
  assert.equal(sliding.widthMm, 4800);

  // 双扇：单扇宽度折半，开启端只到半扇的位置
  const double = doorFromWall({from: [0, 0], to: [1800, 0], doorType: 'double'});
  assert.equal(double.doorType, 'double');
  assert.deepEqual(double.openEnd, [0, 900]);
  assert.equal(double.leafMm, 900);

  assert.deepEqual(windowFootprint({from: [0, 0], to: [1500, 0], thicknessMm: 200}).outer,
    [[0, 100], [1500, 100], [1500, -100], [0, -100]]);

  const ring = columnPolygon([[0, 0], [1000, 0], [1000, 1000], [0, 1000], [0, 0]]);
  assert.equal(ring.length, 4);
  assert.throws(() => columnPolygon([[0, 0], [0, 0], [0, 0]]), /至少需要 3 个点|面积/);

  assert.equal(traceId('column', ring), traceId('column', ring));
  assert.notEqual(traceId('door', [[0, 0], [900, 0]], 'left'), traceId('door', [[0, 0], [900, 0]], 'right'));
  // 墙 handle 格式不能变：已有数据靠它幂等覆盖
  assert.equal(traceHandle([0, 0], [1000, 0], 200), 'TR-0_0_1000_0_200');
});

test('契约：多构件标注项的校验', () => {
  const ok = (item) => validateTraceItem(traceItem(item));
  assert.deepEqual(ok({kind: 'wall', from: [0, 0], to: [1000, 0], thicknessMm: 200}), []);
  assert.deepEqual(ok({kind: 'column', polygon: [[0, 0], [500, 0], [500, 500]]}), []);
  assert.deepEqual(ok({kind: 'door', from: [0, 0], to: [900, 0], thicknessMm: 200, heightMm: 2100}), []);
  assert.deepEqual(ok({kind: 'window', from: [0, 0], to: [1500, 0], thicknessMm: 200, sillMm: 900, headMm: 2100}), []);

  assert.match(ok({kind: 'door', from: [0, 0], to: [100, 0], thicknessMm: 200, heightMm: 2100}).join(), /门洞宽度/);
  assert.match(ok({kind: 'door', from: [0, 0], to: [900, 0], thicknessMm: 200, heightMm: 9000}).join(), /门高/);
  assert.match(ok({kind: 'window', from: [0, 0], to: [1500, 0], thicknessMm: 200, sillMm: 2100, headMm: 900}).join(), /窗顶/);
  assert.match(ok({kind: 'column', polygon: [[0, 0], [1, 0], [0, 1]]}).join(), /截面太小/);
  assert.match(ok({kind: 'remove'}).join(), /删除需要 handle|删除要写原因/);
  assert.deepEqual(ok({kind: 'wall', from: [0, 0], to: [1000, 0], thicknessMm: 200, replaceHandle: 'TR-1'}), []);
});

test('推拉门：契约、合模与模型校验都不再生成 90° 开启端', () => {
  const item = traceItem({kind: 'door', doorType: 'sliding', from: [0, 0], to: [4800, 0], thicknessMm: 200, heightMm: 2100});
  assert.equal(item.doorType, 'sliding');
  assert.equal('hinge' in item, false, '推拉门不写铰链');
  assert.deepEqual(validateTraceItem(item), []);

  // 平开仍按旧规则校验铰链与开向（traceItem 会把非法值归一，这里直接验校验器）
  assert.match(validateTraceItem({kind: 'door', doorType: 'swing', from: [0, 0], to: [900, 0], thicknessMm: 200, heightMm: 2100, hinge: 'x', openDirection: 'in'}).join(), /铰链/);

  const merged = mergeTrace(MODEL(), {floor: 'ground', items: [item], actor: 'aaron'});
  const door = merged.model.floors[0].doors[0];
  assert.equal(door.doorType, 'sliding');
  assert.equal(door.openEnd, null);
  assert.deepEqual(door.slideMm, [2400, 0]);
  assert.deepEqual(validateModel(prepareModel(merged.model)).issues.filter(i => i.severity === 'error'), []);

  const swing = mergeTrace(MODEL(), {floor: 'ground', items: [traceItem({kind: 'door', from: [0, 0], to: [900, 0], thicknessMm: 200, heightMm: 2100})], actor: 'aaron'});
  assert.equal(swing.model.floors[0].doors[0].doorType, 'swing');
  assert.deepEqual(swing.model.floors[0].doors[0].openEnd, [0, 900]);
});

test('合并：多构件、幂等覆盖、替换、删除、判无效', () => {
  const items = [
    {kind: 'wall', from: [0, 0], to: [3000, 0], thicknessMm: 200},
    {kind: 'column', polygon: [[0, 0], [400, 0], [400, 400], [0, 400]]},
    {kind: 'door', from: [1000, 0], to: [1900, 0], thicknessMm: 200, heightMm: 2100},
    {kind: 'window', from: [2100, 0], to: [2700, 0], thicknessMm: 200, sillMm: 900, headMm: 2100},
    {kind: 'invalid', handle: 'H9'}
  ];
  const merged = mergeTrace(MODEL(), {floor: 'ground', items, actor: 'aaron', at: '2026-05-10T00:00:00.000Z'});
  const floor = merged.model.floors[0];
  assert.equal(floor.walls.length, 1);
  assert.equal(floor.columns.length, 1);
  assert.equal(floor.doors.length, 1);
  assert.equal(floor.windowOpenings.length, 1);
  assert.deepEqual(floor.windows, floor.windowOpenings.map(w => w.footprint), 'windows 与 windowOpenings 同步');
  assert.equal(floor.walls[0].tracedBy, 'aaron');
  assert.deepEqual(merged.invalidHandles, ['H9']);

  const again = mergeTrace(merged.model, {floor: 'ground', items, actor: 'aaron'});
  assert.equal(again.model.floors[0].walls.length, 1, '重复提交不新增');
  assert.equal(again.applied.filter(a => a.replaced).length, 4, '四个构件都被替换');
  assert.equal(again.model.floors[0].doors.length, 1);
  assert.deepEqual(MODEL().floors[0].doors, [], '不修改输入模型');

  const handle = floor.walls[0].handle;
  const edited = mergeTrace(merged.model, {floor: 'ground', items: [
    {kind: 'wall', from: [0, 0], to: [4000, 0], thicknessMm: 200, replaceHandle: handle}
  ], actor: 'aaron'});
  assert.equal(edited.model.floors[0].walls.length, 1, '替换不新增');
  assert.equal(edited.model.floors[0].walls[0].handle, handle, '编辑后保留原 handle');
  assert.ok(Math.abs(edited.model.floors[0].walls[0].polygon.outer[1][0] - 4000) < 1e-6);

  const removed = mergeTrace(edited.model, {floor: 'ground', items: [{kind: 'remove', handle, reason: '画错了'}], actor: 'aaron'});
  assert.equal(removed.model.floors[0].walls.length, 0);
  assert.deepEqual(removed.removed, [handle]);

  // 识别来的构件只能判无效，不能被删除
  const ai = mergeTrace(MODEL(), {floor: 'ground', items: [{kind: 'wall', from: [0, 0], to: [1000, 0], thicknessMm: 200, provenance: 'ai'}], actor: 'ai'});
  const aiHandle = ai.model.floors[0].walls[0].handle;
  assert.equal(ai.model.floors[0].walls[0].provenance, 'ai');
  assert.throws(() => mergeTrace(ai.model, {floor: 'ground', items: [{kind: 'remove', handle: aiHandle, reason: 'x'}], actor: 'a'}), /只能删除人工画的构件/);

  // 编辑 AI 墙时来源沿用原构件，不被改判成 manual
  const fixed = mergeTrace(ai.model, {floor: 'ground', items: [{kind: 'wall', from: [0, 0], to: [1200, 0], thicknessMm: 200, replaceHandle: aiHandle}], actor: 'aaron'});
  assert.equal(fixed.model.floors[0].walls[0].provenance, 'ai');

  const missed = mergeTrace(MODEL(), {floor: 'ground', items: [{kind: 'wall', from: [0, 0], to: [1000, 0], thicknessMm: 200, replaceHandle: 'TR-none'}], actor: 'a'});
  assert.deepEqual(missed.replaceMiss, ['TR-none']);
  assert.equal(missed.model.floors[0].walls.length, 1, '替换目标不存在时按新建处理');
});

test('摘要：按构件类型说人话', () => {
  const s = traceSummary({floor: 'ground', applied: [{kind: 'wall', handle: 'a', replaced: false}, {kind: 'door', handle: 'b', replaced: true}], invalidHandles: ['H1'], removed: ['TR-1']});
  assert.match(s.text, /新增 1 面墙/);
  assert.match(s.text, /更新 1 个门/);
  assert.match(s.text, /删除 1 项/);
  assert.equal(s.created, 1);
  assert.equal(s.replaced, 1);
});

test('吸附：优先级、交点、垂足、轴向与长度输入', () => {
  const entities = [entity([[0, 0], [1000, 0]]), entity([[500, -500], [500, 500]], {id: 'E2', handle: 'H2'})];
  const endpoint = pickSnap(snapCandidates({entities, point: [1002, 3], radiusMm: 20, lastPoint: null}));
  assert.equal(endpoint.type, 'endpoint');
  assert.deepEqual(endpoint.point, [1000, 0]);

  const mid = pickSnap(snapCandidates({entities, point: [503, 2], radiusMm: 20, lastPoint: [0, 0], modes: ['midpoint', 'online']}));
  assert.equal(mid.type, 'midpoint');
  assert.deepEqual(mid.point, [500, 0]);

  const cross = snapCandidates({entities, point: [502, 2], radiusMm: 20, lastPoint: null, modes: ['intersection']});
  assert.equal(cross[0].type, 'intersection');
  assert.deepEqual(cross[0].point, [500, 0]);

  const axis = pickSnap(snapCandidates({entities: [], point: [1000, 20], radiusMm: 30, lastPoint: [0, 0], modes: ['axis']}));
  assert.equal(axis.type, 'axis');
  assert.deepEqual(axis.point, [1000, 0]);

  // 屏幕外/超阈值不吸附
  assert.deepEqual(snapCandidates({entities, point: [1002, 3], radiusMm: 1}), []);

  const ortho = constrainOrtho([0, 0], [1000, 60]);
  assert.deepEqual(ortho, [1000, 0]);
  const len = applyLength([0, 0], [1000, 1000], 2000);
  assert.ok(Math.abs(Math.hypot(...len) - 2000) < 0.2);

  assert.equal(parseLengthMm('3600'), 3600);
  assert.equal(parseLengthMm('3.6m'), 3600);
  assert.equal(parseLengthMm('360cm'), 3600);
  assert.equal(parseLengthMm('-2000'), -2000);
  assert.equal(parseLengthMm(''), null);
  assert.equal(parseLengthMm('abc'), null);

  const ring = wallPolygon([0, 0], [3000, 0], 200);
  assert.deepEqual(wallCenterline(ring), {from: [0, 0], to: [3000, 0], thicknessMm: 200});
  const host = nearestWall({walls: [{handle: 'TR-1', thicknessMm: 200, polygon: {outer: ring}}]}, [1500, 30], 100);
  assert.equal(host.wall.handle, 'TR-1');
  assert.equal(host.thicknessMm, 200);
  assert.ok(host.t > 0.4 && host.t < 0.6);
  assert.equal(nearestWall({walls: [{handle: 'TR-1', polygon: {outer: ring}}]}, [1500, 500], 100), null);
});

test('底图：比例、定位校准与像素往返', () => {
  const scale = calibrateByTwoPoints({a: [0, 0], b: [100, 0], distanceMm: 1000});
  assert.equal(scale.mode, 'scale');
  assert.equal(scale.mmPerPx, 10);
  assert.equal(scale.origin, null);

  const full = calibrateByTwoPoints({a: [0, 0], b: [100, 0], distanceMm: 1000, anchorPixel: [0, 200], anchorModel: [5000, 1000]});
  assert.equal(full.mode, 'scale+origin');
  // y 同为向下：锚点偏移 (0, 200px × 10) = (0, 2000)，origin = 锚点模型坐标 − 偏移
  assert.deepEqual(full.origin, [5000, -1000]);
  assert.throws(() => calibrateByTwoPoints({a: [0, 0], b: [0, 0], distanceMm: 1000}), /重合/);
  assert.throws(() => calibrateByTwoPoints({a: [0, 0], b: [10, 0], distanceMm: 0}), /正数/);

  const ul = {file: 'a.png', mmPerPx: 10, origin: [1000, 2000], rotationDeg: 0};
  assert.deepEqual(pixelToModel(ul, [0, 0]), [1000, 2000], '像素左上角 → origin');
  assert.deepEqual(pixelToModel(ul, [0, 200]), [1000, 4000], 'y 向下：像素往下，模型 y 变大');
  assert.deepEqual(imageToModel(ul, [0, 200]), [1000, 4000], '不翻 y');
  const back = modelToPixel(ul, pixelToModel(ul, [35, 70]));
  assert.ok(Math.abs(back[0] - 35) < 1e-6 && Math.abs(back[1] - 70) < 1e-6);

  const placement = underlayPlacement(ul, {width: 200, height: 200});
  assert.deepEqual(placement.corners[0], [1000, 2000], '图片左上角 = origin');
  assert.deepEqual(placement.corners[2], [3000, 4000]);
  assert.equal(placement.widthMm, 2000);

  // 贴图仿射：图片的 y 轴必须映射成屏幕 +y，否则底图上下镜像（曾经两处都手写负号）。
  const view = {x: 0, y: 0, w: 4000, h: 3000};
  const rect = {width: 4000, height: 3000};
  const affine = underlayAffine(placement, {width: 200, height: 200, view, rect});
  assert.ok(affine.d > 0, 'd 必须为正，否则底图上下镜像');
  assert.ok(Math.abs(affine.a - 10) < 1e-9 && Math.abs(affine.b) < 1e-9, '图片 x 轴 → 屏幕 +x（10mm/像素，1:1 视口）');
  assert.ok(Math.abs(affine.d - 10) < 1e-9 && Math.abs(affine.c) < 1e-9, '图片 y 轴 → 屏幕 +y');
  assert.ok(affine.a * affine.d - affine.b * affine.c > 0, '行列式为正：只有缩放，没有镜像');
  const rot90 = underlayAffine(underlayPlacement({...ul, rotationDeg: 90}, {width: 200, height: 200}),
    {width: 200, height: 200, view, rect});
  assert.ok(rot90.a * rot90.d - rot90.b * rot90.c > 0, '旋转 90 也不能变成镜像');
});

test('标记：id 递增、状态机、解决必须写依据', () => {
  const mark = markItem({id: 'MK-1', floor: 'ground', shape: {kind: 'rect', ring: [[0, 0], [100, 0], [100, 100], [0, 100]]}, note: '这里是什么', basis: '图纸右上角', createdBy: 'aaron', createdAt: '2026-05-10T00:00:00.000Z'});
  assert.equal(nextMarkId([mark]), 'MK-2');
  assert.deepEqual(validateMark(mark, {floors: ['ground']}), []);
  assert.match(validateMark({...mark, note: ''}).join(), /说明/);
  assert.match(validateMark({...mark, basis: ''}).join(), /依据/);
  assert.match(validateMark({...mark, shape: {kind: 'rect', ring: [[0, 0], [1, 0], [0, 1]]}}).join(), /范围太小/);

  const resolved = resolveMark(mark, {action: 'trace', targets: ['TR-1'], basis: '补画为门', by: 'aaron', at: '2026-05-11T00:00:00.000Z'});
  assert.equal(resolved.status, 'resolved');
  assert.deepEqual(resolved.resolution.targets, ['TR-1']);
  assert.throws(() => resolveMark(mark, {action: 'trace', basis: '', by: 'a', at: 'x'}), /依据/);
  assert.throws(() => resolveMark(mark, {action: 'dismiss', basis: '不是构件', by: 'a', at: 'x'}), /原因/);
  assert.throws(() => resolveMark(resolved, {action: 'trace', basis: 'b', by: 'a', at: 'x'}), /处理过了/);

  const reopened = reopenMark(resolved, {by: 'aaron', at: '2026-05-12T00:00:00.000Z', reason: '误点'});
  assert.equal(reopened.status, 'open');
  assert.equal(reopened.history.length, 1);

  const doc = emptyMarks('d1');
  doc.marks = [reopened];
  assert.deepEqual(validateMarks(doc, {dataset: 'd1', floors: ['ground']}), []);
  assert.match(validateMarks({...doc, dataset: 'd2'}, {dataset: 'd1'})[0], /不一致/);
});

test('未识别清单：聚类、低置信、标记合并与排序', () => {
  const entities = [
    {id: 'A', handle: 'H1', layer: 'WALL', points: [[0, 0], [1000, 0]]},
    {id: 'B', handle: 'H2', layer: 'WALL', points: [[0, 300], [1000, 300]]},
    {id: 'C', handle: 'H3', layer: 'DIM', points: [[20000, 20000], [21000, 20000]]},
    {id: 'D', handle: 'H4', layer: 'DIM', points: [[0, 0], [500, 0]], assigned: true}
  ];
  const clusters = clusterUnassigned({entities, assigned: {D: {kind: 'wall'}}});
  assert.equal(clusters.length, 2, '两片区域：近的合并，远的独立');
  assert.equal(clusters[0].count, 2);
  assert.deepEqual(clusters[0].id, 'UNASSIGNED-1');
  assert.deepEqual(clusters[0].handles, ['A', 'B']);
  assert.ok(clusters[0].bbox[3] >= 300, '包围盒覆盖两个图元');

  const model = MODEL();
  model.floors[0].walls.push({handle: 'TR-LOW', confidence: 0.55, polygon: {outer: wallPolygon([0, 0], [1000, 0], 200)}, thicknessMm: 200});
  model.floors[0].walls.push({handle: 'TR-OK', confidence: 0.95, polygon: {outer: wallPolygon([0, 1000], [1000, 1000], 200)}, thicknessMm: 200});
  model.floors[0].doors.push({id: 'TR-D-1', kind: 'door', confidence: 0.5, hinge: [0, 0], closedEnd: [900, 0], openEnd: [0, 900], heightMm: 2100, thicknessMm: 200});
  const low = lowConfidenceItems(model, 'ground');
  assert.equal(low.length, 2);
  assert.ok(low.some(i => i.kind === 'door'));

  const mark = markItem({id: 'MK-1', floor: 'ground', shape: {kind: 'rect', ring: [[0, 0], [100, 0], [100, 100], [0, 100]]}, note: '看不懂', basis: '右上角', createdBy: 'a', createdAt: 'x'});
  const items = queueItems({model, assignments: {D: {kind: 'wall'}}, marks: [mark], entities, floor: 'ground'});
  assert.deepEqual(countBySource(items), {unassigned: 2, lowConfidence: 2, marks: 1, total: 5});
  assert.equal(items[0].source, 'unassigned', '未标注排在最前');
  assert.ok(items.at(-1).markId === 'MK-1');
  assert.equal(markAtPoint([mark], [50, 50])?.id, 'MK-1');
  assert.equal(markAtPoint([mark], [500, 500]), null);

  // 图纸层的低置信 AI 提议也要进清单（还没进模型，不能只查构件）
  const withProposal = queueItems({
    model: null, marks: [], entities,
    assignments: {A: {kind: 'wall', confidence: 0.4}, B: {kind: 'wall', confidence: 0.95}},
    floor: 'ground'
  });
  assert.equal(withProposal.filter(i => i.source === 'lowConfidence').length, 1);
  assert.deepEqual(withProposal.find(i => i.source === 'lowConfidence').handles, ['A']);
  assert.ok(withProposal.every(i => i.bbox && i.bbox.length === 4));

  // 楼层过滤：别的楼层的标记不进本层清单
  const other = {...mark, id: 'MK-2', floor: 'upper'};
  const groundOnly = queueItems({model, assignments: {}, marks: [mark, other], entities: [], floor: 'ground'});
  assert.ok(!groundOnly.some(i => i.markId === 'MK-2'));
});
