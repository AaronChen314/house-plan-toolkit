// 工单 00：设计 payload 契约、模型扩充与合并/差异纯函数。
// 只做领域与契约测试；不写项目，合成样本只读。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {
  DESIGN_PAYLOAD_SCHEMA,
  deriveUsesFromPayload,
  emptyDesignPayload,
  normalizeDesignPayload,
  validateDesignPayload
} from '../src/contracts/design-payload.mjs';
import {designVersion, validateDesignVersion} from '../src/contracts/datasets.mjs';
import {validateModel, prepareModel} from '../src/domain/model.mjs';
import {checkDemolition} from '../src/domain/checks.mjs';
import {ringArea} from '../src/domain/geometry.mjs';
import {
  classifyPayloadRisk,
  diffDesign,
  mergeDesign,
  payloadHashData
} from '../src/domain/design.mjs';
import {lintProject} from '../src/checks/layout.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const SAMPLE = path.join(ROOT, 'examples/design-sample');
const readJson = (rel) => JSON.parse(fs.readFileSync(path.join(SAMPLE, rel), 'utf8'));

const ring = (x1, y1, x2, y2) => [[x1, y1], [x2, y1], [x2, y2], [x1, y2], [x1, y1]];
const poly = (x1, y1, x2, y2, holes = []) => ({outer: ring(x1, y1, x2, y2), holes});

const wall = (id, x1, y1, x2, y2, over = {}) => ({
  id,
  handle: id,
  kind: 'wall',
  label: id,
  polygon: poly(x1, y1, x2, y2),
  thicknessMm: 120,
  heightMm: 2800,
  heightFrom: 'design',
  ...over
});

const door = (id, hinge, closedEnd, openEnd, over = {}) => ({
  id,
  kind: 'door',
  label: id,
  hinge,
  closedEnd,
  openEnd,
  widthMm: 850,
  heightMm: 2100,
  thicknessMm: 40,
  heightFrom: 'preview',
  baseMm: 0,
  detail: [],
  sourceHandles: [],
  ...over
});

const furniture = (id, x1, y1, x2, y2, over = {}) => ({
  id,
  kind: 'chair',
  label: id,
  footprint: [poly(x1, y1, x2, y2)],
  bounds: [x1, y1, x2, y2],
  heightMm: 800,
  rotationDeg: 0,
  heightFrom: 'preview',
  baseMm: 0,
  detail: [],
  sourceHandles: [],
  ...over
});

// 最小但完整的底图：首层、承重墙 H5、轻质隔墙 H8 / H9、一樘门、两件家具、四间房。
function baseModel() {
  return prepareModel({
    schema: 'space-model/v1',
    projectId: 'design-domain-test',
    name: '设计领域测试',
    units: 'mm',
    defaults: {slab: 150},
    floors: [{
      id: 'ground',
      name: '首层',
      elevation: 0,
      clearHeight: 2900,
      wallHeight: 2800,
      slab: [poly(0, 0, 9000, 7000)],
      outdoor: [],
      walls: [
        wall('H5', 4400, 200, 4640, 6800, {structure: 'load-bearing', thicknessMm: 240}),
        wall('H8', 1000, 3000, 4000, 3120, {structure: 'partition'}),
        wall('H9', 5000, 3000, 8000, 3120, {structure: 'partition'})
      ],
      columns: [],
      doors: [door('D4', [2000, 3000], [2850, 3000], [2000, 3850])],
      windowOpenings: [],
      furniture: [
        furniture('F1', 600, 5000, 1600, 5800),
        furniture('F2', 5000, 500, 6000, 1500)
      ],
      rooms: [
        {id: 'R1', name: '主卧', use: 'bedroom', ring: ring(200, 200, 4300, 2900)},
        {id: 'R2', name: '客厅', use: 'living', ring: ring(200, 3200, 4300, 6800)},
        {id: 'R3', name: '次卧', use: 'bedroom', ring: ring(4700, 200, 8800, 2900)},
        {id: 'R4', name: '餐厨', use: 'kitchen', ring: ring(4700, 3200, 8800, 6800)}
      ],
      walkEntries: [],
      ceilingZones: [],
      guards: [],
      treads: [],
      trace: []
    }]
  });
}

function validPayload() {
  return {
    schema: DESIGN_PAYLOAD_SCHEMA,
    actor: 'studio',
    walls: [{handle: 'H8', action: 'demolish', structureChecked: true, basis: '120mm 轻质砖非承重'}],
    openings: [{handle: 'D4', action: 'resize', widthMm: 900, basis: '扩门洞满足净宽'}],
    additions: [
      {
        id: 'D-W01', kind: 'wall', floor: 'ground', label: '新砌入户隔墙',
        a: [7000, 1000], b: [7000, 2500], thicknessMm: 120, heightMm: 2800, basis: '增加视线遮挡'
      },
      {
        id: 'D-C01', kind: 'column', floor: 'ground', polygon: poly(100, 100, 300, 300),
        heightMm: 2800, basis: '结构补强'
      },
      {
        id: 'D-D01', kind: 'door', floor: 'ground', host: 'D-W01', offsetMm: 200,
        widthMm: 850, heightMm: 2100, basis: '新增套房门'
      }
    ],
    rooms: [{id: 'R1', name: '主卧套间', use: 'suite'}],
    furniture: [
      {
        id: 'D-F01', op: 'add', targetId: null, floor: 'ground', kind: 'island', label: '中岛',
        bounds: [5000, 4000, 6000, 5000], footprint: null, heightMm: 900, rotationDeg: 0, basis: '岛台'
      },
      {id: 'D-F02', op: 'move', targetId: 'F1', floor: 'ground', bounds: [1500, 1500, 2500, 2200], basis: '挪位'},
      {id: 'D-F03', op: 'hide', targetId: 'F2', floor: 'ground', basis: '隐藏'}
    ],
    cameras: [{
      id: 'cam-1', label: '主视角', target: [4500, 1200, 2600],
      azimuthDeg: 38, elevationDeg: 26, distanceMm: 5200, fovDeg: 45
    }]
  };
}

const wallOf = (model, id) => model.floors[0].walls.find(w => w.handle === id || w.id === id);

test('validateDesignPayload：合法完整对象通过，缺依据 / 非 D- 前缀 / 非法机位被拒', () => {
  const valid = validPayload();
  assert.deepEqual(validateDesignPayload(valid), []);

  const noBasis = structuredClone(valid);
  delete noBasis.walls[0].basis;
  assert.ok(validateDesignPayload(noBasis).some(p => /拆除墙体缺少依据/.test(p)));

  const additionNoBasis = structuredClone(valid);
  delete additionNoBasis.additions[0].basis;
  assert.ok(validateDesignPayload(additionNoBasis).some(p => /缺少依据/.test(p)));

  const badAdditionId = structuredClone(valid);
  badAdditionId.additions[0].id = 'W01';
  assert.ok(validateDesignPayload(badAdditionId).some(p => /D-/.test(p)));

  const badFurnitureId = structuredClone(valid);
  badFurnitureId.furniture[0].id = 'F01';
  assert.ok(validateDesignPayload(badFurnitureId).some(p => /D-/.test(p)));

  const badCamera = structuredClone(valid);
  badCamera.cameras[0].fovDeg = 200;
  assert.ok(validateDesignPayload(badCamera).some(p => /机位/.test(p)));

  const duplicate = structuredClone(valid);
  duplicate.walls.push({handle: 'H8', action: 'demolish', basis: '重复'});
  assert.ok(validateDesignPayload(duplicate).some(p => /重复/.test(p)));

  // resize 没有给任何尺寸，等于没改：拒绝。
  const emptyResize = structuredClone(valid);
  emptyResize.openings[0] = {handle: 'D4', action: 'resize', basis: '没有尺寸'};
  assert.ok(validateDesignPayload(emptyResize).some(p => /至少需要/.test(p)));

  // 设计版本在 payload 非 null 时必须走同一份校验。
  const version = designVersion({scheme: 'a', seq: 1, dataset: 'd1', status: 'draft', payload: noBasis});
  assert.ok(validateDesignVersion(version).some(p => /^payload：/.test(p)));
  const emptyVersion = designVersion({scheme: 'a', seq: 1, dataset: 'd1', status: 'draft', payload: emptyDesignPayload()});
  assert.deepEqual(validateDesignVersion(emptyVersion), []);
});

test('normalizeDesignPayload + payloadHashData：乱序与 keep 覆盖都归一到同一字节串', () => {
  const a = validPayload();
  const b = structuredClone(a);
  // 打乱各子数组顺序；wall 额外塞一条 keep（应被剔除）；对象键序故意不同。
  b.walls = [
    {basis: '120mm 轻质砖非承重', action: 'keep', handle: 'H9'},
    {action: 'demolish', basis: '120mm 轻质砖非承重', structureChecked: true, handle: 'H8'}
  ];
  b.openings = [{basis: '扩门洞满足净宽', widthMm: 900, handle: 'D4', action: 'resize'}];
  b.additions.reverse();
  b.rooms = [{use: 'suite', name: '主卧套间', id: 'R1'}];
  b.furniture.reverse();
  b.cameras = [{fovDeg: 45, distanceMm: 5200, target: [4500, 1200, 2600], elevationDeg: 26, azimuthDeg: 38, id: 'cam-1', label: '主视角'}];

  const beforeA = JSON.stringify(a);
  const beforeB = JSON.stringify(b);
  const normalizedA = normalizeDesignPayload(a);
  const normalizedB = normalizeDesignPayload(b);
  assert.deepEqual(normalizedA, normalizedB);
  assert.equal(payloadHashData(a), payloadHashData(b));
  assert.equal(JSON.stringify(normalizedA), JSON.stringify(normalizedB));
  assert.equal(JSON.stringify(a), beforeA, 'normalize 不改入参');
  assert.equal(JSON.stringify(b), beforeB, 'normalize 不改入参');
  // keep 等价于不覆盖，规范化时剔除。
  assert.equal(normalizedB.walls.length, 1);
  assert.equal(normalizedB.walls[0].handle, 'H8');
  // 数组按主键排序。
  assert.deepEqual(normalizedB.additions.map(item => item.id), ['D-C01', 'D-D01', 'D-W01']);
  assert.deepEqual(normalizedB.furniture.map(item => item.id), ['D-F01', 'D-F02', 'D-F03']);
  assert.equal(normalizedA.schema, DESIGN_PAYLOAD_SCHEMA);
});

test('deriveUsesFromPayload：只提取原图句柄，排除 D-* 自建 ID', () => {
  const payload = validPayload();
  payload.additions.push({
    id: 'D-W02', kind: 'wall', floor: 'ground', host: 'H5',
    a: [4500, 5000], b: [4500, 6000], thicknessMm: 120, basis: '补墙'
  });
  const uses = deriveUsesFromPayload(payload);
  assert.deepEqual(uses, ['D4', 'F1', 'F2', 'H5', 'H8']);
  // 目标家具里的原图 ID 也要进 uses。
  assert.deepEqual(deriveUsesFromPayload({
    furniture: [{op: 'hide', id: 'D-F09', targetId: 'F2'}],
    additions: [{id: 'D-D09', kind: 'door', host: 'D-W09'}]
  }), ['F2']);
});

test('模型契约扩充：rooms 环至少三点、不自交/零面积，structure 只能是枚举值', () => {
  const valid = baseModel();
  assert.equal(validateModel(valid).passed, true, JSON.stringify(validateModel(valid).issues));

  const crossing = baseModel();
  crossing.floors[0].rooms.push({id: 'R9', name: '自交房间', ring: [[3000, 6000], [3500, 6500], [3500, 6000], [3000, 6500], [3000, 6000]]});
  const crossingResult = validateModel(crossing);
  assert.equal(crossingResult.passed, false);
  assert.ok(crossingResult.issues.some(issue => issue.code === 'room-ring'));

  const flat = baseModel();
  flat.floors[0].rooms.push({id: 'R10', name: '零面积房间', ring: [[3000, 6000], [3500, 6000], [4000, 6000], [3000, 6000]]});
  const flatResult = validateModel(flat);
  assert.equal(flatResult.passed, false);
  assert.ok(flatResult.issues.some(issue => issue.code === 'room-area'));

  const badStructure = baseModel();
  badStructure.floors[0].walls.find(wall => wall.handle === 'H8').structure = 'loadbearing';
  const structureResult = validateModel(badStructure);
  assert.equal(structureResult.passed, false);
  assert.ok(structureResult.issues.some(issue => issue.code === 'structure'));

  const optional = baseModel();
  delete optional.floors[0].rooms;
  assert.equal(validateModel(optional).passed, true, 'rooms 是可选数组');
  optional.floors[0].walls[0].structure = 'unknown';
  assert.equal(validateModel(optional).passed, true, 'unknown 是合法枚举值');
});

test('mergeDesign：拆墙、新砌、改房间、增删改家具都落到模型，且不污染入参', () => {
  const base = baseModel();
  const baseSnapshot = structuredClone(base);
  const payload = validPayload();
  const payloadSnapshot = structuredClone(payload);

  const merged = mergeDesign(base, payload);
  assert.notEqual(merged.model, base);
  assert.deepEqual(base, baseSnapshot, '底图未被修改');
  assert.deepEqual(payload, payloadSnapshot, 'payload 未被修改');
  assert.deepEqual(merged.rejected, []);
  assert.equal(merged.risk, 'structural');
  assert.match(merged.summary, /拆除 1 面墙/);
  assert.match(merged.summary, /新砌 1 段墙/);
  assert.match(merged.summary, /布置 1 件家具/);

  const floor = merged.model.floors[0];
  const h8 = wallOf(merged.model, 'H8');
  assert.equal(h8.demolition, true, 'checkDemolition 读 demolition');
  assert.equal(h8.demolish, true);
  assert.equal(h8.action, 'demolish');
  assert.match(h8.basis, /非承重/);

  const newWall = floor.walls.find(w => w.id === 'D-W01');
  assert.equal(newWall.action, 'new');
  assert.equal(newWall.newWall, true);
  assert.equal(newWall.provenance, 'design');
  assert.equal(newWall.polygon.outer.length, 5, '线段墙自动生成矩形外环');
  assert.deepEqual(floor.walls.filter(w => w.id === 'D-W01').map(w => w.thicknessMm), [120]);
  const newColumn = floor.columns.find(c => c.id === 'D-C01');
  assert.ok(newColumn, '柱放进 columns');

  const newDoor = floor.doors.find(d => d.id === 'D-D01');
  assert.ok(newDoor, '门放进 doors');
  assert.deepEqual(newDoor.sourceHandles, ['D-W01']);
  assert.equal(Math.round(Math.hypot(
    newDoor.closedEnd[0] - newDoor.hinge[0],
    newDoor.closedEnd[1] - newDoor.hinge[1]
  )), 850);

  const r1 = floor.rooms.find(r => r.id === 'R1');
  assert.equal(r1.name, '主卧套间');
  assert.equal(r1.use, 'suite');

  const island = floor.furniture.find(f => f.id === 'D-F01');
  assert.ok(island, '新增家具');
  assert.deepEqual(island.bounds, [5000, 4000, 6000, 5000]);
  assert.equal(island.footprint.length, 1, '缺 footprint 时由 bounds 生成矩形环');
  assert.equal(island.provenance, 'design');

  const moved = floor.furniture.find(f => f.id === 'F1');
  assert.deepEqual(moved.bounds, [1500, 1500, 2500, 2200]);
  assert.equal(floor.furniture.some(f => f.id === 'F2'), false, 'hide 从合并结果移除');
  assert.equal(floor.doors.find(d => d.id === 'D4').widthMm, 900);

  const validation = validateModel(merged.model);
  assert.equal(validation.passed, true, JSON.stringify(validation.issues));
  assert.equal(checkDemolition(merged.model).passed, true);

  // 拆承重墙：允许合并，但检查必须报 error（是否可拆由规则判定，不由合并层拦截）。
  const bearing = mergeDesign(base, {
    schema: DESIGN_PAYLOAD_SCHEMA,
    walls: [{handle: 'H5', action: 'demolish', basis: '业主坚持'}]
  });
  const demolition = checkDemolition(bearing.model);
  assert.equal(demolition.passed, false);
  assert.ok(demolition.issues.some(i => i.code === 'demolition-bearing-wall'));
});

test('mergeDesign：句柄缺失、楼层不存在、宿主不存在都进 rejected，不抛异常', () => {
  const base = baseModel();
  const payload = {
    schema: DESIGN_PAYLOAD_SCHEMA,
    walls: [{handle: 'H99', action: 'demolish', basis: '不存在'}],
    openings: [{handle: 'D99', action: 'seal', basis: '不存在'}],
    additions: [
      {id: 'D-W90', kind: 'wall', floor: 'roof', a: [0, 0], b: [1000, 0], thicknessMm: 120, basis: '没有楼层'},
      {id: 'D-D90', kind: 'door', floor: 'ground', host: 'H99', widthMm: 850, basis: '没有宿主'}
    ],
    rooms: [{id: 'R99', name: '不存在'}],
    furniture: [
      {id: 'D-F90', op: 'move', targetId: 'F99', floor: 'ground'},
      {id: 'D-F91', op: 'add', floor: 'roof', kind: 'chair', bounds: [0, 0, 100, 100], heightMm: 500}
    ]
  };
  assert.deepEqual(validateDesignPayload(payload), []);
  const merged = mergeDesign(base, payload);
  const rejected = merged.rejected.map(item => `${item.kind}:${item.target}`);
  for (const expected of ['wall:H99', 'opening:D99', 'addition:D-W90', 'addition:D-D90', 'room:R99', 'furniture:F99', 'furniture:D-F91']) {
    assert.ok(rejected.includes(expected), `缺少 rejected：${expected}；实际 ${rejected.join(', ')}`);
  }
  assert.equal(merged.applied.length, 0);
  assert.equal(merged.summary, '未做拆改');
  assert.equal(merged.risk, 'structural', '风险按 payload 内容分级，不因被拒而降级');

  const none = mergeDesign(base, null);
  assert.deepEqual(none.applied, []);
  assert.deepEqual(none.rejected, []);
  assert.equal(none.summary, '未做拆改');
  assert.equal(none.risk, 'none');
  assert.notEqual(none.model, base);
  assert.deepEqual(none.model, base);
});

test('classifyPayloadRisk：结构 > 配置 > 表现，空 payload 为 none', () => {
  assert.equal(classifyPayloadRisk(null), 'none');
  assert.equal(classifyPayloadRisk(emptyDesignPayload()), 'none');
  assert.equal(classifyPayloadRisk({schema: DESIGN_PAYLOAD_SCHEMA, cameras: validPayload().cameras}), 'presentation');
  assert.equal(classifyPayloadRisk({
    schema: DESIGN_PAYLOAD_SCHEMA,
    rooms: [{id: 'R1', name: '书房'}],
    furniture: [{id: 'D-F01', op: 'add', floor: 'ground', bounds: [0, 0, 100, 100], heightMm: 700}]
  }), 'configurable');
  assert.equal(classifyPayloadRisk({schema: DESIGN_PAYLOAD_SCHEMA, walls: [{handle: 'H8', action: 'demolish', basis: 'x'}]}), 'structural');
  assert.equal(classifyPayloadRisk({schema: DESIGN_PAYLOAD_SCHEMA, walls: [{handle: 'H8', action: 'keep'}]}), 'none', 'keep 不算改动');
});

test('diffDesign：拆砌墙长度、房间面积与家具件数差都按 ringArea 算', () => {
  const leftBase = baseModel();
  const rightBase = baseModel();
  // 右版底图把主卧改小：面积差必须由 ringArea 精确反映。
  rightBase.floors[0].rooms[0].ring = ring(200, 200, 3000, 3000);

  const leftPayload = {
    schema: DESIGN_PAYLOAD_SCHEMA,
    walls: [{handle: 'H8', action: 'demolish', basis: '拆轻质墙'}]
  };
  const rightPayload = {
    schema: DESIGN_PAYLOAD_SCHEMA,
    walls: [
      {handle: 'H8', action: 'demolish', basis: '拆轻质墙'},
      {handle: 'H9', action: 'demolish', basis: '拆另一段'}
    ],
    additions: [
      {id: 'D-W02', kind: 'wall', floor: 'ground', a: [7000, 4000], b: [7000, 5500], thicknessMm: 120, basis: '补墙'}
    ],
    furniture: [
      {id: 'D-F10', op: 'add', floor: 'ground', kind: 'chair', bounds: [5000, 4000, 5500, 4500], heightMm: 800}
    ]
  };

  const left = mergeDesign(leftBase, leftPayload);
  const right = mergeDesign(rightBase, rightPayload);
  assert.deepEqual(left.rejected, []);
  assert.deepEqual(right.rejected, []);
  const diff = diffDesign(left.model, right.model, leftPayload, rightPayload);

  const added = diff.payloadDiff.filter(item => item.change === 'added').map(item => `${item.group}:${item.id}`);
  assert.deepEqual(added, ['wall:H9', 'addition:D-W02', 'furniture:D-F10']);

  const r1 = diff.metricsDiff.areaByRoom.find(row => row.id === 'R1');
  const leftArea = Math.abs(ringArea(ring(200, 200, 4300, 2900)));
  const rightArea = Math.abs(ringArea(ring(200, 200, 3000, 3000)));
  assert.equal(r1.leftMm2, Math.round(leftArea));
  assert.equal(r1.rightMm2, Math.round(rightArea));
  assert.equal(r1.deltaMm2, Math.round(rightArea - leftArea));
  assert.equal(r1.leftM2, Math.round(leftArea / 1000) / 1000);

  assert.deepEqual(diff.metricsDiff.demolishMm, {left: 3000, right: 6000, delta: 3000});
  assert.deepEqual(diff.metricsDiff.newWallMm, {left: 0, right: 1500, delta: 1500});
  assert.deepEqual(diff.metricsDiff.furnitureCount, {left: 2, right: 3, delta: 1});

  // 空 payload 的差异：没有逐条决策，指标仍可比较。
  const same = diffDesign(left.model, left.model, null, null);
  assert.deepEqual(same.payloadDiff, []);
  assert.equal(same.metricsDiff.demolishMm.delta, 0);
});

test('examples/design-sample：lint、契约与合并全部通过', () => {
  const lint = lintProject(path.join(SAMPLE, 'project.json'));
  assert.deepEqual(lint.errors, []);
  assert.equal(lint.passed, true);

  const d1 = readJson('data/datasets/d1/model.json');
  const d2 = readJson('data/datasets/d2/model.json');
  assert.equal(validateModel(d1).passed, true, JSON.stringify(validateModel(d1).issues));
  assert.equal(validateModel(d2).passed, true, JSON.stringify(validateModel(d2).issues));
  assert.equal(d1.floors[0].rooms.length, 5);
  assert.equal(wallOf(d1, 'H5').structure, 'load-bearing');
  assert.ok(wallOf(d1, 'H6'), 'H6 待确认假设墙存在');
  assert.equal(wallOf(d1, 'H6').structure, 'unknown');
  assert.ok(wallOf(d2, 'H9') === undefined, 'd2 中 H9 不再是墙体');
  assert.equal(wallOf(d2, 'H4').polygon.outer[1][0], 10080, 'd2 开间 +80mm');

  for (const scheme of ['scheme-a', 'scheme-b']) {
    const design = readJson(`data/designs/${scheme}/design.json`);
    for (const version of design.versions) {
      const file = readJson(`data/designs/${scheme}/versions/${String(version.seq).padStart(3, '0')}.json`);
      assert.deepEqual(validateDesignVersion(file), [], `${scheme}#${version.seq}`);
    }
  }

  const v1 = readJson('data/designs/scheme-a/versions/001.json');
  const v2 = readJson('data/designs/scheme-a/versions/002.json');
  assert.equal(v1.payload, null);
  assert.deepEqual(validateDesignPayload(v2.payload), []);
  assert.deepEqual(v2.uses, deriveUsesFromPayload(v2.payload));

  const merged = mergeDesign(d1, v2.payload);
  assert.deepEqual(merged.rejected, []);
  assert.equal(merged.risk, 'structural');
  assert.equal(validateModel(merged.model).passed, true, JSON.stringify(validateModel(merged.model).issues));
  assert.equal(wallOf(merged.model, 'H8').demolition, true);
  assert.ok(merged.model.floors[0].walls.some(w => w.id === 'D-W01'));
  assert.ok(merged.model.floors[0].furniture.some(f => f.id === 'D-F01'));
  assert.equal(merged.model.floors[0].rooms.find(r => r.id === 'R1').name, '主卧套间');

  // 变基到复测数据集：H9 已经不存在，必须显式进 rejected。
  const rebasePayload = structuredClone(v2.payload);
  rebasePayload.walls = [{handle: 'H9', action: 'demolish', basis: '复测后已不是墙体'}];
  const rebased = mergeDesign(d2, rebasePayload);
  assert.ok(rebased.rejected.some(item => item.kind === 'wall' && item.target === 'H9'));
});
