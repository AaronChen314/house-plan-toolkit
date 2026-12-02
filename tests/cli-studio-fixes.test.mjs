import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as THREE from 'three';
import {promoteComponentsToModel, resolveComponentRole} from '../src/domain/components-promote.mjs';
import {validateModel} from '../src/domain/model.mjs';
import {mergeDesign} from '../src/domain/design.mjs';
import {validateDesignPayload, deriveUsesFromPayload, DESIGN_PAYLOAD_SCHEMA} from '../src/contracts/design-payload.mjs';
import {buildColorplan} from '../src/domain/colorplan.mjs';
import {checkOpenings} from '../src/domain/checks.mjs';
import {autoFitScale, drawingArea} from '../src/domain/sheet-projection.mjs';
import {underlayOverlapsBox} from '../src/domain/underlay.mjs';
import {populateWhiteModelScene} from '../src/viewers/white-model/scene-builder.mjs';
import {cameraPoseOf} from '../src/studio/app/views/stage3d/singleton.js';
import {floorBoundsOf, furnitureOriginOf, drawPlanLayer} from '../src/studio/app/views/plan2d/draw.js';
import {runCapability} from '../src/capabilities/index.mjs';
import {startStudio} from '../src/server/studio.mjs';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

const SPACE_BIN = fileURLToPath(new URL('../bin/space.mjs', import.meta.url));

function makeTmpProject(id = 'fixes-demo') {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'hpt-fixes-'));
  const dir = path.join(base, id);
  fs.mkdirSync(path.join(dir, 'data', 'cad'), {recursive: true});
  fs.mkdirSync(path.join(dir, 'output', 'cad', 'source'), {recursive: true});
  const projectFile = path.join(dir, 'project.json');
  fs.writeFileSync(projectFile, JSON.stringify({
    schema: 'space-project/v1',
    id,
    name: '测试住宅',
    units: 'mm'
  }, null, 2));
  return {base, dir, projectFile};
}

function sampleSourceAndComponents() {
  const source = {
    schema: 'cad-source/v1',
    entities: [
      // 柱：闭合 LWPOLYLINE
      {id: 'E-COL1', handle: 'E-COL1', type: 'LWPOLYLINE', layer: 'S-COL', points: [[32000, -18000], [32400, -18000], [32400, -17600], [32000, -17600], [32000, -18000]]},
      // 墙：双线墙段
      {id: 'E-W1', handle: 'E-W1', type: 'LINE', layer: 'A-WALL', points: [[32400, -18000], [38000, -18000]]},
      {id: 'E-W2', handle: 'E-W2', type: 'LINE', layer: 'A-WALL', points: [[32400, -17800], [38000, -17800]]},
      // 门：门扇 + 90° 开启弧
      {id: 'E-D1', handle: 'E-D1', type: 'LINE', layer: 'A-DOOR', points: [[34000, -17800], [34000, -17150]]},
      {id: 'E-D2', handle: 'E-D2', type: 'ARC', layer: 'A-DOOR', points: [[34650, -17800], [34460, -17340], [34000, -17150]]},
      // 窗：闭合矩形
      {id: 'E-WIN1', handle: 'E-WIN1', type: 'LWPOLYLINE', layer: 'A-WIN', points: [[35000, -18000], [36500, -18000], [36500, -17800], [35000, -17800], [35000, -18000]]},
      // 自定义类别构件（magazineDoor / 精细浴缸弧线+轮廓）
      {id: 'E-TUB1', handle: 'E-TUB1', type: 'LWPOLYLINE', layer: 'P-SAN', points: [[33000, -16000], [34700, -16000], [34700, -15200], [33000, -15200], [33000, -16000]]},
      {id: 'E-TUB2', handle: 'E-TUB2', type: 'ELLIPSE', layer: 'P-SAN', points: [[33200, -15850], [34500, -15850], [34500, -15350], [33200, -15350], [33200, -15850]]},
      {id: 'E-MAG1', handle: 'E-MAG1', type: 'LINE', layer: 'I-CUST', points: [[36000, -15000], [36800, -15000]]},
      {id: 'E-MAG2', handle: 'E-MAG2', type: 'LINE', layer: 'I-CUST', points: [[36000, -14850], [36800, -14850]]},
      {id: 'E-MAG3', handle: 'E-MAG3', type: 'LINE', layer: 'I-CUST', points: [[36000, -15000], [36000, -14850]]},
      {id: 'E-MAG4', handle: 'E-MAG4', type: 'LINE', layer: 'I-CUST', points: [[36800, -15000], [36800, -14850]]}
    ]
  };
  const components = {
    schema: 'cad-components/v1',
    source: {sha256: null},
    kinds: {
      columnPier: {label: '柱状构件', color: '#8a3535', geometry: 'ring'},
      wall: {label: '墙体边线', color: '#65409a', geometry: 'open'},
      door: {label: '平开门', color: '#ad2359', geometry: 'span'},
      window: {label: '外窗', color: '#007891', geometry: 'span'},
      bathtub: {label: '嵌入式浴缸', color: '#3b82f6', heightMm: 580},
      magazineDoor: {label: '杂志门展示柜', color: '#d97706', baseMm: 900, heightMm: 1200}
    },
    assignments: {},
    instances: {
      'P-1': {kind: 'columnPier', members: ['E-COL1']},
      'W-1': {kind: 'wall', members: ['E-W1', 'E-W2'], thickness: 200},
      'D-1': {kind: 'door', label: '主卫淋浴门', members: ['E-D1', 'E-D2']},
      'WIN-1': {kind: 'window', members: ['E-WIN1']},
      'F-TUB': {kind: 'bathtub', label: '主卫浴缸', members: ['E-TUB1', 'E-TUB2']},
      'F-MAG': {kind: 'magazineDoor', label: '定制杂志门', members: ['E-MAG1', 'E-MAG2', 'E-MAG3', 'E-MAG4']}
    }
  };
  return {source, components};
}

test('P0: components.json 通用提升不硬编码类别表，无损保留 CAD 矢量并自动抽取 footprint', () => {
  const {source, components} = sampleSourceAndComponents();
  assert.equal(resolveComponentRole('magazineDoor', components.kinds.magazineDoor), 'generic');
  assert.equal(resolveComponentRole('columnPier', components.kinds.columnPier), 'column');

  const {model, stats} = promoteComponentsToModel({source, components, projectId: 'demo', name: '测试'});
  assert.equal(stats.walls, 1);
  assert.equal(stats.columns, 1);
  assert.equal(stats.doors, 1);
  assert.equal(stats.windows, 1);
  assert.equal(stats.generic, 2);

  const report = validateModel(model);
  assert.equal(report.passed, true, JSON.stringify(report.issues));

  const floor = model.floors[0];
  const tub = floor.furniture.find(f => f.id === 'F-TUB');
  assert.ok(tub);
  assert.equal(tub.kind, 'bathtub');
  assert.equal(tub.vectors.length, 2, '浴缸两条 CAD 矢量完整保留');
  assert.ok(tub.transform && Number.isFinite(tub.transform.x) && Number.isFinite(tub.transform.y));
  assert.equal(tub.footprint.length, 1);
  assert.equal(tub.heightMm, 580);

  const mag = floor.furniture.find(f => f.id === 'F-MAG');
  assert.ok(mag);
  assert.equal(mag.kind, 'magazineDoor', '任意自定义 kind 原样透传');
  assert.equal(mag.baseMm, 900);
  assert.equal(mag.heightMm, 1200);
  assert.equal(mag.vectors.length, 4);

  // 彩平图渲染原生矢量细节
  const cp = buildColorplan(model, {scale: 50});
  assert.ok(cp.svg.includes('fill-opacity="0.45"'), '带 vectors 的家具 footprint 作为淡底');
  assert.ok(cp.svg.includes('fill="none"'), '彩平图绘制了原生 CAD 矢量线');

  // 2D 画布绘制不报错，且原图家具不被当成新添蓝框
  assert.equal(furnitureOriginOf(tub), 'original');
  const ops = [];
  const fakeCtx = {
    setTransform() {}, clearRect() {}, fillRect() {}, save() {}, restore() {},
    beginPath() {}, moveTo() {}, lineTo() {}, closePath() {}, stroke() { ops.push('stroke'); },
    fill() { ops.push('fill'); }, setLineDash() {}, clip() {}, strokeText() {}, fillText() {},
    measureText: () => ({width: 30})
  };
  drawPlanLayer({width: 800, height: 600, getContext: () => fakeCtx}, {
    view: {x: 31000, y: -19000, w: 8000, h: 6000},
    floor,
    layers: {}
  });
  assert.ok(ops.includes('stroke'));
});

test('P0: dataset.build --components 端到端产出带 CAD 矢量的模型与数据集', async () => {
  const {base, dir, projectFile} = makeTmpProject('comp-build');
  try {
    const {source, components} = sampleSourceAndComponents();
    fs.writeFileSync(path.join(dir, 'output/cad/source/source.json'), JSON.stringify(source));
    fs.writeFileSync(path.join(dir, 'data/cad/components.json'), JSON.stringify(components));

    const res = await runCapability({
      project: projectFile,
      capability: 'dataset.build',
      params: {source: 'output/cad/source/source.json', id: 'd1', confirm: true, components: 'data/cad/components.json'}
    });
    assert.equal(res.data.promoted.generic, 2);
    const builtModel = JSON.parse(fs.readFileSync(path.join(dir, res.data.model), 'utf8'));
    assert.equal(builtModel.floors[0].furniture.length, 2);
    assert.equal(builtModel.floors[0].furniture[0].vectors.length > 0, true);
  } finally {
    fs.rmSync(base, {recursive: true, force: true});
  }
});

test('P1a: design-payload 与 mergeDesign 透传 baseMm / cabinetRole / sourceHandles / vectors / parts 及刚体移动', () => {
  const {source, components} = sampleSourceAndComponents();
  const {model: baseModel} = promoteComponentsToModel({source, components, projectId: 'demo', name: '测试'});

  const payload = {
    schema: DESIGN_PAYLOAD_SCHEMA,
    actor: 'studio',
    furniture: [
      {
        id: 'D-TV01',
        op: 'add',
        floor: 'ground',
        kind: 'tv',
        label: '客厅电视屏',
        bounds: [33000, -17000, 34600, -16900],
        baseMm: 750,
        heightMm: 900,
        cabinetRole: 'appliance',
        sourceHandles: ['E-TV-1'],
        parts: [
          {name: '底座', footprint: {outer: [[33000, -17000], [34600, -17000], [34600, -16900], [33000, -16900]]}, baseMm: 0, heightMm: 100},
          {name: '屏幕', footprint: {outer: [[33050, -16980], [34550, -16980], [34550, -16920], [33050, -16920]]}, baseMm: 100, heightMm: 800}
        ]
      },
      {
        id: 'M-TUB',
        op: 'move',
        targetId: 'F-TUB',
        dx: 500,
        dy: -300,
        rotationDeg: 90
      }
    ]
  };
  assert.deepEqual(validateDesignPayload(payload), []);
  // sourceHandles 不混入 uses（仅 targetId 进入 uses）
  assert.deepEqual(deriveUsesFromPayload(payload), ['F-TUB']);

  const merged = mergeDesign(baseModel, payload);
  assert.deepEqual(merged.rejected, []);
  const tv = merged.model.floors[0].furniture.find(f => f.id === 'D-TV01');
  assert.equal(tv.baseMm, 750);
  assert.equal(tv.cabinetRole, 'appliance');
  assert.deepEqual(tv.sourceHandles, ['E-TV-1']);
  assert.equal(tv.parts.length, 2);

  const movedTub = merged.model.floors[0].furniture.find(f => f.id === 'F-TUB');
  const origTub = baseModel.floors[0].furniture.find(f => f.id === 'F-TUB');
  assert.equal(movedTub.transform.x, origTub.transform.x + 500);
  assert.equal(movedTub.transform.y, origTub.transform.y - 300);
  assert.equal(movedTub.transform.rotationDeg, 90);
  assert.deepEqual(movedTub.vectors, origTub.vectors, '局部矢量保持零失真不变');
  assert.equal(furnitureOriginOf(movedTub), 'moved');
});

test('P1b: 3D 白模支持多部件 parts 拉伸与单件 assetId 槽位登记 + Studio 资产接口', async () => {
  const model = {
    schema: 'space-model/v1',
    units: 'mm',
    projectId: 'p1b',
    name: '多部件与资产测试',
    defaults: {slab: 150},
    view: {centerMm: [0, 0]},
    floors: [{
      id: 'ground',
      name: '首层',
      elevation: 0,
      clearHeight: 2800,
      slab: [{outer: [[0, 0], [6000, 0], [6000, 5000], [0, 5000]], holes: []}],
      walls: [],
      columns: [],
      doors: [],
      windowOpenings: [],
      furniture: [
        {
          id: 'F-SOFA',
          kind: 'sofa',
          label: '三人沙发',
          assetId: 'sofa-main',
          bounds: [1000, 1000, 3200, 1900],
          footprint: [{outer: [[1000, 1000], [3200, 1000], [3200, 1900], [1000, 1900]], holes: []}],
          heightMm: 850,
          parts: [
            {name: '底座', footprint: {outer: [[1000, 1000], [3200, 1000], [3200, 1900], [1000, 1900]]}, baseMm: 0, heightMm: 420},
            {name: '靠背', footprint: {outer: [[1000, 1000], [3200, 1000], [3200, 1200], [1000, 1200]]}, baseMm: 420, heightMm: 430}
          ]
        }
      ]
    }]
  };
  const root = new THREE.Group();
  const result = populateWhiteModelScene(root, model);
  const furnPickables = result.pickables.filter(m => m.userData?.pickTarget?.id === 'F-SOFA');
  assert.equal(furnPickables.length, 2, '多部件家具应生成 2 个可拾取体块');
  assert.equal(result.assetSlots.length, 1);
  assert.equal(result.assetSlots[0].assetId, 'sofa-main');

  const server = await startStudio({port: 0});
  try {
    const res = await fetch(`${server.url}api/assets/furniture/sofa-main.glb`);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('content-type'), 'model/gltf-binary');
    const bad = await fetch(`${server.url}api/assets/furniture/..%2F..%2Fpackage.json`);
    assert.equal(bad.status, 400);
  } finally {
    await server.close();
  }
});

test('缺陷 2: 真实 CAD 非原点坐标下 cameras 3D 减 centerMm 且 2D 不被越界机位撑爆', () => {
  const centerMm = [39000, -11000];
  const pose = cameraPoseOf({
    target: [40000, -10000, 1400],
    azimuthDeg: 0,
    elevationDeg: 0,
    distanceMm: 3000,
    fovDeg: 45
  }, {centerMm});
  // target 世界坐标 = [(40000-39000)/1000, 1400/1000, (-10000 - (-11000))/1000] = [1, 1.4, 1]
  assert.ok(Math.abs(pose.target.x - 1) < 1e-6);
  assert.ok(Math.abs(pose.target.y - 1.4) < 1e-6);
  assert.ok(Math.abs(pose.target.z - 1) < 1e-6);
  assert.ok(Math.abs(pose.position.x - 4) < 1e-6);

  const floor = {
    slab: [{outer: [[32000, -18000], [46000, -18000], [46000, -5000], [32000, -5000]], holes: []}],
    cameras: [{id: 'bad-cam', target: [0, 1500, 0]}]
  };
  const box = floorBoundsOf(floor);
  assert.deepEqual(box, [32000, -18000, 46000, -5000], '越界机位不应撑爆楼板自适应包围盒');
});

test('缺陷 3: program check 细分门类型阈值（淋浴门 650 不阻断）且支持 confirmation 豁免', () => {
  const makeModel = (doors) => ({
    schema: 'space-model/v1',
    units: 'mm',
    projectId: 'door-check',
    name: '门宽检查',
    floors: [{id: 'ground', name: '首层', elevation: 0, clearHeight: 2800, slab: [], walls: [], columns: [], doors, windowOpenings: [], furniture: []}]
  });
  const showerDoor = {
    id: 'D-6', kind: 'door', label: '主卫淋浴门',
    hinge: [0, 0], closedEnd: [650, 0], openEnd: [0, 650],
    heightMm: 2100, thicknessMm: 40
  };
  assert.equal(checkOpenings(makeModel([showerDoor])).passed, true, '淋浴门 650mm 不应阻断定稿');

  const explicitShower = {
    id: 'D-7', kind: 'door', label: '玻璃门', doorRole: 'shower',
    hinge: [0, 0], closedEnd: [520, 0], openEnd: [0, 520],
    heightMm: 2100, thicknessMm: 40
  };
  const rShower = checkOpenings(makeModel([explicitShower]));
  assert.equal(rShower.passed, true, '淋浴门过窄仅提示 warning 不阻断');
  assert.equal(rShower.issues[0].severity, 'warning');

  const narrowRoomDoor = {
    id: 'D-9', kind: 'door', label: '次卧门',
    hinge: [0, 0], closedEnd: [720, 0], openEnd: [0, 720],
    heightMm: 2100, thicknessMm: 40
  };
  assert.equal(checkOpenings(makeModel([narrowRoomDoor])).passed, false, '普通室内门 720mm 仍判 error');
  const exempted = checkOpenings(makeModel([narrowRoomDoor]), {
    confirmations: [{object: 'D-9', field: 'widthMm', value: 720, basis: '既有墙垛受限，业主确认保留'}]
  });
  assert.equal(exempted.passed, true, '经人工确认豁免后降为 warning 不再阻断');
  assert.equal(exempted.issues[0].severity, 'warning');
});

test('缺陷 1: space index rebuild 自动发现 output/cad/source/source.json', () => {
  const {base, dir, projectFile} = makeTmpProject('idx-discover');
  try {
    const {source} = sampleSourceAndComponents();
    fs.writeFileSync(path.join(dir, 'output/cad/source/source.json'), JSON.stringify(source));
    const stdout = execFileSync(process.execPath, [SPACE_BIN, 'index', 'rebuild', '--project', projectFile, '--json'], {encoding: 'utf8'});
    const parsed = JSON.parse(stdout);
    assert.equal(parsed.source, 'output/cad/source/source.json');
    assert.ok(parsed.entities >= 10);
  } finally {
    fs.rmSync(base, {recursive: true, force: true});
  }
});

test('缺陷 4 & 5: autoFitScale 自动紧凑比例 + underlayOverlapsBox 偏离检测', () => {
  const area = drawingArea();
  const scale = autoFitScale({width: 14000, height: 13700}, area);
  assert.ok(scale <= 50, `14m × 13.7m 住宅在 A1 上应自动匹配 1:50 或更紧凑比例，实际 1:${scale}`);

  const meta = {mmPerPx: 10, origin: [0, 0], rotationDeg: 0};
  assert.equal(underlayOverlapsBox(meta, {width: 500, height: 500}, [32000, -18000, 46000, -5000]), false);
  assert.equal(underlayOverlapsBox({mmPerPx: 10, origin: [32000, -18000], rotationDeg: 0}, {width: 1500, height: 1500}, [32000, -18000, 46000, -5000]), true);
});
