// 2D 精密制图平面的验收测试：标签防压字、墙体样式四分类、面积取算、草稿增量与打包校验。
// 只用纯函数与内存打包，不启动浏览器、不写任何文件。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';

import {pointInPoly} from '../src/domain/geometry.mjs';
import {validateDesignPayload, emptyDesignPayload} from '../src/contracts/design-payload.mjs';
import {mergeDesign} from '../src/domain/design.mjs';
import {
  PLAN_COLORS,
  computeRoomLabelPosition,
  gridStepFor,
  formatRulerLabel,
  labelFontSizes,
  layoutRoomLabels,
  nextDesignId,
  obstacleBoxes,
  polygonOf,
  resolveFloorModel,
  roomAreaM2,
  roomObstacles,
  rulerTicks,
  wallActionOf,
  wallStructureOf,
  wallVisualStyle,
  withFurnitureAddition,
  withFurnitureBounds,
  withWallAction,
  withWallAddition,
  withWallDemolitions
} from '../src/studio/app/views/plan2d/draw.js';

const rootFile = (rel) => fileURLToPath(new URL(`../${rel}`, import.meta.url));
const readText = (rel) => fs.readFileSync(rootFile(rel), 'utf8');

const RECT_ROOM = {id: 'R1', name: '主卧', polygon: {outer: [[0, 0], [4000, 0], [4000, 4000], [0, 4000], [0, 0]], holes: []}};
const BIG_BED = [1100, 1500, 2900, 3500];

const distToBox = ([x, y], [x1, y1, x2, y2]) => {
  const dx = x < x1 ? x1 - x : x > x2 ? x - x2 : 0;
  const dy = y < y1 ? y1 - y : y > y2 ? y - y2 : 0;
  return Math.hypot(dx, dy);
};

// ---------- 1. 房间标签防压字 ----------

test('标签避让：房间中央有大床时自动挪开，且严格落在房间内', () => {
  const poly = polygonOf(RECT_ROOM);
  const centre = [2000, 2500];
  assert.equal(pointInPoly(centre[0], centre[1], poly), true, '几何中心应当在房间内');
  assert.equal(distToBox(centre, BIG_BED), 0, '这张床必须真的盖住房间中心，测试才有意义');

  const point = computeRoomLabelPosition(RECT_ROOM, [BIG_BED]);
  assert.equal(pointInPoly(point[0], point[1], poly), true, `标签锚点必须落在房间多边形内，实际 ${point}`);
  assert.ok(distToBox(point, BIG_BED) >= 150, `标签锚点要离大床至少 150mm，实际 ${distToBox(point, BIG_BED).toFixed(0)}mm`);
  assert.ok(Math.hypot(point[0] - centre[0], point[1] - centre[1]) > 100, '不能停在被家具占用的几何中心');

  // 同一输入必须得到同一个点：草稿重放、截图核对都依赖这个确定性。
  assert.deepEqual(computeRoomLabelPosition(RECT_ROOM, [BIG_BED]), point);
});

test('标签避让：茶几 + 大床一起挡在中间时仍然找到自由点', () => {
  const poly = polygonOf(RECT_ROOM);
  const obstacles = [
    {bounds: BIG_BED},
    {footprint: [{outer: [[1400, 600], [2600, 600], [2600, 1200], [1400, 1200], [1400, 600]], holes: []}]}
  ];
  const point = computeRoomLabelPosition(RECT_ROOM, obstacles);
  assert.equal(pointInPoly(point[0], point[1], poly), true);
  for (const box of obstacleBoxes(obstacles)) {
    assert.ok(distToBox(point, box) > 40, `锚点不能贴在任何障碍物上（${box}）`);
  }
});

test('标签避让：障碍物来自多边形轮廓（家具 footprint）也能识别', () => {
  const footprint = {outer: [[1500, 1500], [2500, 1500], [2500, 2500], [1500, 2500], [1500, 1500]], holes: []};
  const point = computeRoomLabelPosition(RECT_ROOM, [{footprint: [footprint]}]);
  assert.equal(pointInPoly(point[0], point[1], polygonOf(RECT_ROOM)), true);
  assert.ok(distToBox(point, [1500, 1500, 2500, 2500]) > 40);
});

test('标签避让：L 形凹房间不会把锚点放到房间外', () => {
  const lShape = {
    id: 'R2',
    name: '餐厨',
    ring: [[0, 0], [5000, 0], [5000, 2000], [2000, 2000], [2000, 5000], [0, 5000], [0, 0]]
  };
  const poly = polygonOf(lShape);
  const point = computeRoomLabelPosition(lShape, [[2500, 300], [4500, 300], [4500, 1700], [2500, 1700]]);
  assert.equal(pointInPoly(point[0], point[1], poly), true);
});

test('标签避让：家具几乎占满房间时仍退回房间内部的自由点', () => {
  const poly = polygonOf(RECT_ROOM);
  const point = computeRoomLabelPosition(RECT_ROOM, [[100, 100, 3900, 3900]]);
  assert.equal(pointInPoly(point[0], point[1], poly), true);
});

test('标签排版：紧凑房间依次缩字号、只留名称、外引线', () => {
  assert.equal(labelFontSizes(320, 260).mode, 'stack');
  const compact = labelFontSizes(120, 90);
  assert.equal(compact.mode, 'stack');
  assert.ok(compact.name < 14, '紧凑房间的字号要更小');
  assert.equal(labelFontSizes(60, 50).mode, 'name');
  assert.equal(labelFontSizes(30, 24).mode, 'leader');
  assert.equal(labelFontSizes(30, 24).area, 0);
});

test('房间净面积：用多边形面积算，不用矩形估算', () => {
  const room = {id: 'R1', ring: [[0, 0], [4000, 0], [4000, 3000], [0, 3000], [0, 0]]};
  assert.equal(roomAreaM2(room), 12);
  const withHole = {
    id: 'R2',
    ring: [[0, 0], [4000, 0], [4000, 3000], [0, 3000], [0, 0]],
    polygon: {
      outer: [[0, 0], [4000, 0], [4000, 3000], [0, 3000], [0, 0]],
      holes: [[[1000, 1000], [2000, 1000], [2000, 2000], [1000, 2000], [1000, 1000]]]
    }
  };
  assert.equal(roomAreaM2(withHole), 11);
  assert.equal(roomAreaM2({id: 'R3'}), 0);
});

// ---------- 2. 墙体样式四分类 ----------

test('墙体样式：承重墙 / 隔墙 / 拆除 / 新砌 四类映射正确', () => {
  const bearing = wallVisualStyle({handle: 'H5', structure: 'load-bearing', thicknessMm: 240});
  assert.equal(bearing.key, 'load-bearing');
  assert.equal(bearing.fill, PLAN_COLORS.wallBearing, '承重墙要深炭黑实填');
  assert.equal(bearing.dash, null, '已核定事实用实线');
  assert.equal(bearing.hatch, false);
  assert.equal(bearing.locked, true);
  assert.equal(bearing.removable, false);
  assert.match(bearing.title, /承重墙/);

  const exterior = wallVisualStyle({handle: 'H1', structure: 'exterior'});
  assert.equal(exterior.key, 'exterior');
  assert.equal(exterior.fill, PLAN_COLORS.wallExterior);
  assert.equal(exterior.locked, true);
  assert.match(exterior.title, /外墙/);

  const partition = wallVisualStyle({handle: 'H8', structure: 'partition'});
  assert.equal(partition.key, 'partition');
  assert.equal(partition.fill, PLAN_COLORS.wallPartition, '非承重隔墙用冷灰');
  assert.equal(partition.dash, null);
  assert.equal(partition.removable, true);
  assert.match(partition.title, /非承重/);

  const demolish = wallVisualStyle({handle: 'H8', structure: 'partition', action: 'demolish'});
  assert.equal(demolish.key, 'demolish');
  assert.equal(demolish.stroke, PLAN_COLORS.wallDemolish, '拆除用朱砂红');
  assert.ok(Array.isArray(demolish.dash) && demolish.dash.length === 2, '拆除要用虚线');
  assert.equal(demolish.hatch, true, '拆除要加斜影线');
  assert.equal(demolish.removable, true);

  // 合并模型同时带 demolition 与 action 两个字段，两种写法必须给出同一套样式。
  assert.deepEqual(
    wallVisualStyle({handle: 'H8', structure: 'partition', demolition: true}),
    demolish
  );

  const brandNew = wallVisualStyle({id: 'D-W01', action: 'new', thicknessMm: 120});
  assert.equal(brandNew.key, 'new');
  assert.equal(brandNew.fill, PLAN_COLORS.wallNew, '新砌墙用群青蓝实填');
  assert.equal(brandNew.dash, null);
  assert.equal(brandNew.hatch, false);
  assert.equal(brandNew.locked, false);

  // 承重墙被误标拆除时：样式仍然是拆除，但锁死不可操作，避免界面放出「可以拆」的信号。
  const wrong = wallVisualStyle({handle: 'H5', structure: 'load-bearing', action: 'demolish'});
  assert.equal(wrong.key, 'demolish');
  assert.equal(wrong.removable, false);
  assert.equal(wrong.locked, true);
});

test('墙体分类：结构缺失或待核实时按「待现场核实」处理', () => {
  assert.equal(wallStructureOf({handle: 'H6', structure: 'unknown'}), 'unknown');
  assert.equal(wallStructureOf({handle: 'H7'}), 'unknown');
  assert.equal(wallStructureOf({structure: 'partition'}), 'partition');
  assert.equal(wallStructureOf({structure: 'partition', loadBearing: true}), 'load-bearing');

  const unknown = wallVisualStyle({handle: 'H6', structure: 'unknown'});
  assert.equal(unknown.key, 'unknown');
  assert.ok(Array.isArray(unknown.dash), '待核实性质用虚线');
  assert.equal(unknown.removable, false);
  assert.match(unknown.lockReason, /核实/);

  assert.equal(wallActionOf({action: 'demolish'}), 'demolish');
  assert.equal(wallActionOf({action: 'new'}), 'new');
  assert.equal(wallActionOf({action: 'keep'}), 'keep');
});

// ---------- 3. 自适应毫米网格与标尺 ----------

test('网格步长随缩放自动切换 200 / 1000 / 5000', () => {
  assert.equal(gridStepFor(2), 100);
  assert.equal(gridStepFor(10), 200);
  assert.equal(gridStepFor(40), 1000);
  assert.equal(gridStepFor(200), 5000);
  assert.equal(gridStepFor(5000), 100000);
});

test('标尺刻度：位置落在面板内、文字为毫米或米', () => {
  const rect = {width: 1000, height: 600};

  const zoomedIn = rulerTicks({view: {x: 0, y: 0, w: 2000, h: 1200}, rect, axis: 'x'});
  assert.equal(zoomedIn.step, 200);
  assert.equal(zoomedIn.ticks[0].mm, 0);
  assert.equal(zoomedIn.ticks[0].label, '0');
  for (const tick of zoomedIn.ticks) {
    assert.ok(tick.pos >= -0.5 && tick.pos <= rect.width + 0.5, `刻度 ${tick.mm} 超出面板：${tick.pos}`);
  }

  const mid = rulerTicks({view: {x: 0, y: 0, w: 10000, h: 6000}, rect, axis: 'x'});
  assert.equal(mid.step, 1000);
  assert.match(mid.ticks[1].label, /m$/);

  const zoomedOut = rulerTicks({view: {x: 0, y: 0, w: 40000, h: 24000}, rect, axis: 'x'});
  assert.equal(zoomedOut.step, 5000);

  const vertical = rulerTicks({view: {x: 0, y: 0, w: 10000, h: 6000}, rect, axis: 'y'});
  assert.ok(vertical.ticks.every(tick => tick.pos <= rect.height + 0.5));

  assert.equal(formatRulerLabel(1000), '1 m');
  assert.equal(formatRulerLabel(1500), '1.5 m');
  assert.equal(formatRulerLabel(500), '500');
});

// ---------- 4. 草稿增量：只改本地 payload ----------

test('草稿增量：拆除与保留来回切换，重复标记不会写出两条', () => {
  const base = emptyDesignPayload();
  const once = withWallAction(base, 'H8', 'demolish');
  assert.deepEqual(validateDesignPayload(once), []);
  assert.equal(once.walls.length, 1);
  assert.equal(once.walls[0].action, 'demolish');
  assert.ok(once.walls[0].basis.length > 0, '拆除必须带改造说明，缺省也要给出占位说明');

  const twice = withWallAction(once, 'H8', 'demolish');
  assert.deepEqual(twice.walls, once.walls);

  const kept = withWallAction(once, 'H8', 'keep');
  assert.equal(kept.walls.length, 0, '恢复保留等于从增量里撤掉这条覆盖');
  assert.deepEqual(validateDesignPayload(kept), []);
});

test('草稿增量：框选批量拆除一次写多条且共用一句说明', () => {
  const payload = withWallDemolitions(emptyDesignPayload(), ['H8', 'H9'], '轻质砖隔墙，做开放餐厨');
  assert.deepEqual(validateDesignPayload(payload), []);
  assert.equal(payload.walls.length, 2);
  assert.ok(payload.walls.every(item => item.basis === '轻质砖隔墙，做开放餐厨'));
});

test('草稿增量：新砌隔墙与家具用 D- 命名空间，连续添加不撞号', () => {
  let payload = emptyDesignPayload();
  const wall1 = withWallAddition(payload, {floor: 'ground', a: [3600, 4760], b: [3600, 5900]});
  assert.deepEqual(validateDesignPayload(wall1), []);
  assert.equal(wall1.additions.length, 1);
  assert.equal(wall1.additions[0].id, 'D-W01');
  assert.equal(wall1.additions[0].kind, 'wall');

  const wall2 = withWallAddition(wall1, {floor: 'ground', a: [0, 0], b: [1000, 0]});
  assert.deepEqual(wall2.additions.map(item => item.id).sort(), ['D-W01', 'D-W02']);

  const furn = withFurnitureAddition(wall2, {floor: 'ground', kind: 'island', bounds: [6300, 4400, 7200, 5000]});
  assert.deepEqual(validateDesignPayload(furn), []);
  assert.equal(furn.furniture.length, 1);
  assert.equal(furn.furniture[0].id, 'D-F01');
  assert.equal(furn.furniture[0].heightMm, 900);

  const moved = withFurnitureBounds(furn, 'D-F01', [6400, 4500, 7300, 5100]);
  assert.deepEqual(validateDesignPayload(moved), []);
  assert.equal(moved.furniture[0].op, 'add', '新增家具只换位置，仍然是一条新增');
  assert.deepEqual(moved.furniture[0].bounds, [6400, 4500, 7300, 5100]);

  assert.equal(nextDesignId(furn, 'D-W'), 'D-W03');
});

test('草稿增量：拖动本稿新增家具仍走新增（add），合并时不会因句柄对不上被拒', () => {
  const payload = withFurnitureAddition(emptyDesignPayload(), {
    floor: 'ground',
    kind: 'island',
    bounds: [6300, 4400, 7200, 5000]
  });
  const moved = withFurnitureBounds(payload, 'D-F01', [6300, 5000, 7200, 5600]);
  assert.deepEqual(validateDesignPayload(moved), []);
  assert.equal(moved.furniture[0].op, 'add', '新增家具换位置后仍是新增');
  assert.deepEqual(moved.furniture[0].bounds, [6300, 5000, 7200, 5600]);

  const merged = mergeDesign(sampleModel, moved);
  assert.deepEqual(merged.rejected, [], '改动应当能完整合并，不被静默丢弃');
  const floor = resolveFloorModel(merged.model, 'ground');
  const island = (floor.furniture || []).find(item => String(item.id) === 'D-F01');
  assert.ok(island, '拖动后的岛台仍在合并模型里');
  assert.deepEqual(island.bounds, [6300, 5000, 7200, 5600]);
});

test('草稿增量：原图家具的拖动写成 move 覆盖并带上目标句柄', () => {
  const moved = withFurnitureBounds(emptyDesignPayload(), 'F2', [1000, 2000, 2600, 3800]);
  assert.deepEqual(validateDesignPayload(moved), []);
  assert.equal(moved.furniture[0].op, 'move');
  assert.equal(moved.furniture[0].targetId, 'F2');
});

test('草稿增量：非法输入不抛异常，原样返回合法空 payload', () => {
  const base = emptyDesignPayload();
  assert.equal(withWallAddition(base, {floor: '', a: [0, 0], b: [1000, 0]}).additions.length, 0);
  assert.equal(withFurnitureAddition(base, {floor: 'ground', bounds: [0, 0, 0, 0]}).furniture.length, 0);
  assert.equal(withFurnitureBounds(base, '', [0, 0, 10, 10]).furniture.length, 0);
  assert.deepEqual(validateDesignPayload(withWallAction(base, 'H8', 'keep')), []);
});

// ---------- 5. 与合并模型联调：新砌墙与会挡字的家具 ----------

const sampleModel = JSON.parse(readText('examples/design-sample/data/datasets/d1/model.json'));
const sampleVersion = JSON.parse(readText('examples/design-sample/data/designs/scheme-a/versions/002.json'));

test('合并模型：新砌隔墙带 action=new，中岛落在餐厨房间里', () => {
  const merged = mergeDesign(sampleModel, sampleVersion.payload);
  const floor = resolveFloorModel(merged.model, 'ground');
  assert.ok(floor, '合并后必须能按楼层取到平面数据');

  const newWall = (floor.walls || []).find(wall => String(wall.id) === 'D-W01');
  assert.ok(newWall, '新砌隔墙应当出现在合并模型里');
  assert.equal(wallVisualStyle(newWall).key, 'new');

  const demolished = (floor.walls || []).find(wall => String(wall.handle ?? wall.id) === 'H8');
  assert.equal(wallVisualStyle(demolished).key, 'demolish');
  assert.equal(wallVisualStyle(demolished).removable, true);

  const kitchen = (floor.rooms || []).find(room => room.id === 'R4');
  const obstacles = roomObstacles(floor, kitchen);
  assert.ok(obstacles.length >= 1, '餐厨里的中岛应当被识别为会挡住文字的障碍物');

  const point = computeRoomLabelPosition(kitchen, obstacles);
  const poly = polygonOf(kitchen);
  assert.equal(pointInPoly(point[0], point[1], poly), true);
});

test('房间标签数据：每个房间都有名称、面积与房间内锚点', () => {
  const merged = mergeDesign(sampleModel, sampleVersion.payload);
  const floor = resolveFloorModel(merged.model, 'ground');
  const labels = layoutRoomLabels(floor);
  assert.equal(labels.length, (floor.rooms || []).length);
  for (const label of labels) {
    assert.ok(label.name.length > 0);
    assert.ok(label.areaM2 > 0, `${label.name} 的面积必须大于 0`);
    const room = floor.rooms.find(item => String(item.id) === label.id);
    assert.equal(pointInPoly(label.point[0], label.point[1], polygonOf(room)), true, `${label.name} 的锚点跑出房间了`);
  }
});

// ---------- 6. Canvas 绘制：纯上下文冒烟 ----------

function stubCanvas(width, height) {
  const texts = [];
  const ctx = {
    canvas: null,
    measureText: (text) => ({width: String(text).length * 7}),
    setTransform() {}, clearRect() {}, fillRect() {}, beginPath() {}, closePath() {},
    moveTo() {}, lineTo() {}, rect() {}, arc() {}, fill() {}, stroke() {}, save() {},
    restore() {}, clip() {}, setLineDash() {}, drawImage() {},
    strokeText: (text, x, y) => texts.push({kind: 'stroke', text: String(text), x, y}),
    fillText: (text, x, y) => texts.push({kind: 'fill', text: String(text), x, y})
  };
  for (const key of ['fillStyle', 'strokeStyle', 'lineWidth', 'font', 'globalAlpha', 'textAlign', 'textBaseline', 'lineJoin']) {
    ctx[key] = null;
  }
  const canvas = {clientWidth: width, clientHeight: height, width, height, getContext: () => ctx};
  return {canvas, texts};
}

test('Canvas 绘制：平面图层跑完不报错，房间名称与面积都落到图面上', async () => {
  const {drawPlanLayer} = await import('../src/studio/app/views/plan2d/draw.js');
  const merged = mergeDesign(sampleModel, sampleVersion.payload);
  const floor = resolveFloorModel(merged.model, 'ground');
  const {canvas, texts} = stubCanvas(900, 620);
  const view = {x: 0, y: 0, w: 10000, h: 6889};

  const result = drawPlanLayer(canvas, {
    view,
    dpr: 2,
    floor,
    layers: {grid: true, cadRaw: false},
    cadRows: null,
    labels: layoutRoomLabels(floor),
    hover: null
  });

  assert.ok(result && result.mmPerPx > 0, '绘制结果要带回毫米/像素比例');
  const drawn = texts.map(item => item.text);
  const names = layoutRoomLabels(floor).map(label => label.name);
  assert.ok(names.length > 0);
  assert.ok(drawn.some(text => names.includes(text)), `房间名称要画出来，实际画了：${drawn.slice(0, 8).join(' / ')}`);
  assert.ok(drawn.some(text => /m²$/.test(text)), '净面积要画出来');
  assert.ok(texts.some(item => item.kind === 'stroke'), '文字要有浅底描边光晕');
});

test('Canvas 绘制：房间标签不会画在大床包围盒里', () => {
  const floor = {
    id: 'ground',
    rooms: [RECT_ROOM],
    furniture: [{id: 'F1', kind: 'bed', bounds: BIG_BED, footprint: [{outer: [[1100, 1500], [2900, 1500], [2900, 3500], [1100, 3500], [1100, 1500]], holes: []}]}],
    walls: [],
    doors: [],
    windowOpenings: []
  };
  const labels = layoutRoomLabels(floor);
  assert.equal(labels.length, 1);
  assert.equal(labels[0].obstacleCount, 1);
  assert.ok(distToBox(labels[0].point, BIG_BED) >= 150);
});

// ---------- 7. 发布红线：无本机绝对路径、无绕过存储的写入 ----------

test('新增视口文件不含本机绝对路径与外部网络直连', () => {
  const files = [
    'src/studio/app/views/shared/rulers.jsx',
    'src/studio/app/views/plan2d/Plan2DView.jsx',
    'src/studio/app/views/plan2d/draw.js',
    'src/studio/app/views/plan2d/overlay.jsx',
    'tests/studio-plan2d.test.mjs'
  ];
  const absolute = [/\/(?:Users)\/[A-Za-z0-9._-]+/, /\/(?:home)\/[A-Za-z0-9._-]+/, /[A-Za-z]:\\Users\\/];
  for (const rel of files) {
    const text = readText(rel);
    for (const pattern of absolute) {
      assert.doesNotMatch(text, pattern, `${rel} 里出现了本机绝对路径`);
    }
    assert.doesNotMatch(text, /writeFileSync\s*\(|appendFileSync\s*\(/, `${rel} 不允许直接写文件`);
  }
  const draw = readText('src/studio/app/views/plan2d/draw.js');
  assert.doesNotMatch(draw, /\bdocument\.|\bwindow\.|<canvas/, '绘制逻辑必须是纯函数，不碰 DOM 全局');
  assert.doesNotMatch(draw, /\bfetch\s*\(/, '视口不发网络请求');
});

// ---------- 8. esbuild 打包：语法与导入解析 ----------

test('esbuild 打包：2D 视口与子模块零语法错误、零未解析导入', async () => {
  const entry = rootFile('src/studio/app/views/plan2d/Plan2DView.jsx');
  const result = await build({
    entryPoints: [entry],
    bundle: true,
    write: false,
    format: 'esm',
    target: ['es2022'],
    jsxFactory: 'h',
    jsxFragment: 'Fragment',
    loader: {'.jsx': 'jsx'},
    define: {'process.env.NODE_ENV': '"production"'},
    logLevel: 'silent',
    metafile: true
  });

  const code = result.outputFiles[0].text;
  assert.ok(code.length > 20000, '打包产物太小，可能是入口没被真正解析');
  for (const marker of ['plan2d-view', 'plan2d-canvas', 'plan2d-selected', 'plan2d-overlay', 'plan2d-rulers']) {
    assert.ok(code.includes(marker), `打包产物缺少 ${marker} 标记`);
  }

  const inputs = Object.keys(result.metafile.inputs);
  const expected = ['plan2d/Plan2DView.jsx', 'plan2d/draw.js', 'plan2d/overlay.jsx', 'views/shared/rulers.jsx'];
  for (const part of expected) {
    assert.ok(inputs.some(input => input.split('\\').join('/').endsWith(part)), `打包没有包含 ${part}`);
  }

  // 只允许打包仓库内的模块，避免把本机路径或外部包误带进产物。
  for (const input of inputs) {
    assert.ok(!input.startsWith('/') && !/^[A-Za-z]:\\/.test(input), `打包输入里出现了绝对路径：${input}`);
  }
});
