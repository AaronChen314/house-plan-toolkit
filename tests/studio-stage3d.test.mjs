// 工单 2C 自检：白模几何构建器（纯内存）、单实例 WebGL 守卫（注入 mock renderer）与 5 个视图组件的打包。
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import * as THREE from 'three';
import fs from 'node:fs';
import {build} from 'esbuild';
import {disposeGroupResources, populateWhiteModelScene, shapeFromPolygon} from '../src/viewers/white-model/scene-builder.mjs';
import {prepareModel} from '../src/domain/model.mjs';
import {
  disposeStage3D,
  flyCameraTo,
  mountStage3D,
  stage3dState,
  unmountStage3D
} from '../src/studio/app/views/stage3d/singleton.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

const rect = (x0, y0, x1, y1) => ({outer: [[x0, y0], [x1, y0], [x1, y1], [x0, y1]], holes: []});

// 两墙一层的极小空间数据：保留墙 W1、拆除墙 W2、新砌墙 W3。
function fixture() {
  return {
    schema: 'space-model/v1',
    projectId: 'stage3d-fixture',
    name: '白模测试',
    units: 'mm',
    defaults: {slab: 150},
    view: {centerMm: [0, 0], explodeGapMm: 3500, cutWallMm: 1400},
    floors: [{
      id: 'ground',
      name: '一层',
      elevation: 0,
      clearHeight: 2800,
      slab: [rect(-5000, -4000, 5000, 4000)],
      walls: [
        {id: 'W1', label: '原墙', polygon: rect(-3000, -2000, -2800, 2000)},
        {id: 'W2', label: '拆掉的墙', polygon: rect(-1000, -2000, -800, 2000), demolition: true, action: 'demolish'},
        {id: 'W3', label: '新砌墙', polygon: rect(1000, -2000, 1200, 2000), action: 'new', new: true, heightMm: 2800}
      ],
      columns: [],
      doors: [],
      windowOpenings: [],
      furniture: [],
      guards: []
    }]
  };
}

const wallsOf = (root) => {
  const found = [];
  root.traverse((node) => {
    if (node.userData?.pickTarget?.kind === 'wall') found.push(node);
  });
  return found;
};

const findPick = (root, id) => {
  let hit = null;
  root.traverse((node) => {
    if (!hit && node.userData?.pickKey === `wall:${id}`) hit = node;
  });
  return hit;
};

const heightOf = (mesh) => {
  mesh.geometry.computeBoundingBox();
  return mesh.geometry.boundingBox.max.y - mesh.geometry.boundingBox.min.y;
};

test('多边形转形状：毫米转米并翻转平面 y 方向', () => {
  const shape = shapeFromPolygon(rect(0, 0, 2000, 1000));
  assert.ok(shape, '有效多边形应转出形状');
  const points = shape.extractPoints(1).shape;
  const xs = points.map(p => p.x);
  const ys = points.map(p => p.y);
  assert.ok(Math.abs(Math.min(...xs)) < 1e-9 && Math.abs(Math.max(...xs) - 2) < 1e-9, '横向应换算成 0–2 米');
  assert.ok(Math.abs(Math.min(...ys) + 1) < 1e-9 && Math.abs(Math.max(...ys)) < 1e-9, '平面 y 轴应翻转成 -1–0 米');
  assert.equal(shapeFromPolygon({outer: [[0, 0]]}), null, '少于 3 个点的多边形不应生成形状');
});

test('保留墙、拆除墙、新砌墙各自生成可拾取网格', () => {
  const root = new THREE.Group();
  const result = populateWhiteModelScene(root, fixture());
  const walls = wallsOf(root);
  assert.equal(walls.length, 3, '三面墙都应生成网格');
  assert.ok(result.pickables.length >= 3);
  for (const id of ['W1', 'W2', 'W3']) {
    const mesh = findPick(root, id);
    assert.ok(mesh, `墙体 ${id} 缺少可拾取网格`);
    assert.deepEqual(mesh.userData.pickTarget, {kind: 'wall', id});
    assert.equal(mesh.userData.pickKey, `wall:${id}`);
  }
  // 材质语义：原墙素白、新砌浅青、拆除幽灵半透明。
  assert.equal(findPick(root, 'W1').material.color.getHex(), 0xfafaf7);
  assert.equal(findPick(root, 'W3').material.color.getHex(), 0xdceaf2);
  const ghost = findPick(root, 'W2');
  assert.equal(ghost.material.transparent, true);
  assert.equal(ghost.material.opacity, 0.22);
  assert.equal(ghost.material.depthWrite, false);
});

test('ghostDemolish 关掉时拆除墙不生成，打开时是半透明体块', () => {
  const off = new THREE.Group();
  populateWhiteModelScene(off, fixture(), {ghostDemolish: false});
  assert.equal(findPick(off, 'W2'), null, '关掉拆改幽灵后不应生成拆除墙');
  assert.ok(findPick(off, 'W1') && findPick(off, 'W3'), '保留墙与新砌墙不受影响');
  assert.equal(wallsOf(off).length, 2);

  const on = new THREE.Group();
  populateWhiteModelScene(on, fixture(), {ghostDemolish: true});
  assert.ok(findPick(on, 'W2'), '打开拆改幽灵后应生成半透明拆除墙');
  assert.equal(wallsOf(on).length, 3);
});

test('剖低鸟瞰只拉到 1.4 米，全高模式下按净高压满', () => {
  const low = new THREE.Group();
  populateWhiteModelScene(low, fixture(), {cutWallLow: true, ghostDemolish: false});
  assert.ok(Math.abs(heightOf(findPick(low, 'W1')) - 1.4) < 1e-6, '剖低墙体高度应为 1.4 米');

  const full = new THREE.Group();
  populateWhiteModelScene(full, fixture(), {cutWallLow: false, ghostDemolish: false});
  assert.ok(Math.abs(heightOf(findPick(full, 'W1')) - 2.8) < 1e-6, '全高墙体高度应为净高 2.8 米');
});

test('选中与问题构件各加一层框，且不改墙体本色', () => {
  const root = new THREE.Group();
  populateWhiteModelScene(root, fixture(), {selectedId: 'W1', errorIds: ['W3']});
  const names = [];
  root.traverse((node) => { if (node.name) names.push(node.name); });
  assert.ok(names.some(name => name.includes('选中框')), '选中构件缺少高亮框');
  assert.ok(names.some(name => name.includes('问题框')), '问题构件缺少红框');
  assert.equal(findPick(root, 'W1').material.color.getHex(), 0xfafaf7, '选中不应改掉原墙材质色');
  assert.equal(findPick(root, 'W1').userData.selected, true);
  assert.equal(findPick(root, 'W3').userData.problem, true);
});

test('没有视图中心的空间数据也能构建（自动补中心点）', () => {
  const raw = fixture();
  delete raw.view;
  const root = new THREE.Group();
  const result = populateWhiteModelScene(root, raw);
  assert.ok(result.groups.length === 1);
  assert.ok(wallsOf(root).length === 3);
});

test('真示例空间数据：墙、门洞、家具都生成可拾取网格，拆改幽灵开关只增减拆除墙', () => {
  const raw = JSON.parse(fs.readFileSync(path.join(ROOT, 'examples/two-level/data/model.json'), 'utf8'));
  const data = prepareModel(raw);
  const root = new THREE.Group();
  const result = populateWhiteModelScene(root, data);
  assert.equal(result.groups.length, data.floors.length, '每层都应有一个根组');
  const kinds = {};
  for (const mesh of result.pickables) {
    const kind = mesh.userData.pickTarget.kind;
    kinds[kind] = (kinds[kind] ?? 0) + 1;
  }
  assert.ok(kinds.wall > 0, '墙应生成可拾取网格');
  assert.ok(kinds.door > 0, '门洞应生成可拾取网格');
  assert.ok(kinds.furniture > 0, '家具应生成可拾取网格');

  // 把首层第一面墙标成拆除：幽灵关掉时它不出现，打开时多一块半透明体块。
  const demolished = {
    ...data,
    floors: data.floors.map((floor, index) => (index === 0
      ? {...floor, walls: floor.walls.map((wall, wallIndex) => (wallIndex === 0 ? {...wall, demolition: true, action: 'demolish'} : wall))}
      : floor))
  };
  const off = populateWhiteModelScene(new THREE.Group(), demolished, {ghostDemolish: false});
  const on = populateWhiteModelScene(new THREE.Group(), demolished, {ghostDemolish: true});
  assert.equal(off.pickables.length, result.pickables.length - 1, '关掉拆改幽灵后应少一面拆除墙');
  assert.equal(on.pickables.length, result.pickables.length, '打开拆改幽灵后那面墙仍在场景里');
  const ghost = on.pickables.filter(mesh => mesh.userData.pickTarget.kind === 'wall' && mesh.material.opacity === 0.22);
  assert.equal(ghost.length, 1, '拆除墙应渲染成半透明体块');
});

test('disposeGroupResources 释放全部几何与材质，并可只放几何保留共享材质', () => {
  const root = new THREE.Group();
  populateWhiteModelScene(root, fixture());
  const geometries = new Set();
  const materials = new Set();
  root.traverse((node) => {
    if (node.geometry) geometries.add(node.geometry);
    if (node.material) {
      const list = Array.isArray(node.material) ? node.material : [node.material];
      for (const material of list) materials.add(material);
    }
  });
  assert.ok(geometries.size > 0 && materials.size > 0);

  let disposedGeometry = 0;
  let disposedMaterial = 0;
  for (const geometry of geometries) geometry.dispose = () => { disposedGeometry += 1; };
  for (const material of materials) material.dispose = () => { disposedMaterial += 1; };

  const freed = disposeGroupResources(root);
  assert.equal(disposedGeometry, geometries.size, '有几何没被释放');
  assert.equal(disposedMaterial, materials.size, '有材质没被释放');
  assert.equal(freed.geometries, geometries.size);
  assert.equal(freed.materials, materials.size);

  // 离线白模的材质是模块级共享的，只放几何时不能碰材质。
  const shared = new THREE.Group();
  populateWhiteModelScene(shared, fixture());
  let sharedMaterialDisposed = 0;
  const seen = new Set();
  shared.traverse((node) => {
    const list = node.material ? (Array.isArray(node.material) ? node.material : [node.material]) : [];
    for (const material of list) {
      if (seen.has(material)) continue;
      seen.add(material);
      material.dispose = () => { sharedMaterialDisposed += 1; };
    }
  });
  disposeGroupResources(shared, {materials: false});
  assert.equal(sharedMaterialDisposed, 0, '只放几何时材质不能被释放');
});

function fakeHost(width = 800, height = 600) {
  const children = [];
  return {
    width,
    height,
    get clientWidth() { return this.width; },
    get clientHeight() { return this.height; },
    getBoundingClientRect() { return {width: this.width, height: this.height}; },
    children,
    appendChild(node) {
      children.push(node);
      node.parentNode = this;
      return node;
    },
    removeChild(node) {
      const index = children.indexOf(node);
      if (index >= 0) children.splice(index, 1);
      node.parentNode = null;
      return node;
    }
  };
}

function mockRenderer() {
  const canvas = {
    dataset: {},
    style: {},
    parentNode: null,
    setAttribute() {},
    addEventListener() {},
    removeEventListener() {},
    getBoundingClientRect() { return {width: 800, height: 600}; }
  };
  const sizes = [];
  return {
    domElement: canvas,
    sizes,
    setSize(width, height) { sizes.push([width, height]); },
    setPixelRatio() {},
    setClearColor() {},
    render() {},
    dispose() {},
    forceContextLoss() {}
  };
}

test('单实例守卫：跨容器切换只创建 1 个 renderer，canvas 被搬到新容器', () => {
  const created = [];
  const createRenderer = () => {
    const renderer = mockRenderer();
    created.push(renderer);
    return renderer;
  };
  const hostA = fakeHost();
  const hostB = fakeHost();

  const stage = mountStage3D(hostA, {createRenderer});
  assert.equal(created.length, 1);
  assert.equal(stage.canvas.dataset.webgl, 'stage3d');
  assert.deepEqual(hostA.children, [stage.canvas]);

  mountStage3D(hostB, {createRenderer});
  assert.equal(created.length, 1, '换了容器也不能再建第二个 WebGL 渲染器');
  assert.equal(hostA.children.length, 0, '旧容器里不应残留 canvas');
  assert.deepEqual(hostB.children, [stage.canvas]);
  assert.equal(stage3dState().host, hostB);

  // 旧容器晚到的卸载不能掐掉新容器的舞台。
  assert.equal(unmountStage3D(hostA), false);
  assert.equal(stage3dState().host, hostB);
  assert.equal(unmountStage3D(hostB), true);
  assert.equal(stage3dState().host, null);
  assert.equal(hostB.children.length, 0);

  assert.equal(disposeStage3D(), true);
  assert.equal(stage3dState(), null);
});

test('固定机位换算：目标点加方位角与俯角直接落位', () => {
  const createRenderer = () => mockRenderer();
  const host = fakeHost();
  mountStage3D(host, {createRenderer});
  const stage = stage3dState();
  flyCameraTo({target: [0, 1500, 0], azimuthDeg: 0, elevationDeg: 0, distanceMm: 6000, fovDeg: 45}, {instant: true});
  const position = stage.camera.position;
  assert.ok(Math.abs(position.x - 6) < 1e-6, `x 应为 6 米，实际 ${position.x}`);
  assert.ok(Math.abs(position.y - 1.5) < 1e-6, `y 应为 1.5 米，实际 ${position.y}`);
  assert.ok(Math.abs(position.z) < 1e-6, `z 应回到目标点所在面，实际 ${position.z}`);
  assert.equal(stage.camera.fov, 45);
  unmountStage3D(host);
  disposeStage3D();
});

test('5 个视图组件都能打包（JSX 零报错，不落临时文件）', async () => {
  const entries = [
    'src/studio/app/views/stage3d/Stage3DView.jsx',
    'src/studio/app/views/split/SplitSyncView.jsx',
    'src/studio/app/views/compare/CompareView.jsx',
    'src/studio/app/views/gallery/SheetViewer.jsx',
    'src/studio/app/views/gallery/GeometryLockView.jsx'
  ].map(rel => path.join(ROOT, rel));

  const result = await build({
    entryPoints: entries,
    absWorkingDir: ROOT,
    bundle: true,
    write: false,
    outdir: 'studio-bundle-check',
    format: 'esm',
    splitting: true,
    jsx: 'transform',
    jsxFactory: 'h',
    jsxFragment: 'Fragment',
    loader: {'.jsx': 'jsx'},
    logLevel: 'silent'
  });
  assert.equal(result.errors.length, 0, JSON.stringify(result.errors));
  assert.ok(result.outputFiles.length >= entries.length, '每个视图都应产出打包结果');
  const texts = result.outputFiles.map(file => Buffer.from(file.contents).toString('utf8'));
  for (const [index, file] of result.outputFiles.entries()) {
    assert.ok(texts[index].length > 0, `${file.path} 打包结果为空`);
  }
  assert.ok(texts.some(text => text.includes('Stage3DView')), '打包结果里应包含三维视图');
  assert.ok(texts.some(text => text.includes('GeometryLockView')), '打包结果里应包含几何锁核验视图');
});
