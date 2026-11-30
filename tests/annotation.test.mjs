import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {runCapability} from '../src/capabilities/index.mjs';
import {openStore} from '../src/store/index.mjs';

const BIN = fileURLToPath(new URL('../bin/space.mjs', import.meta.url));
const space = (...args) => spawnSync(process.execPath, [BIN, ...args], {encoding: 'utf8', cwd: process.cwd()});

const COMPONENTS = {
  schema: 'cad-components/v1',
  source: {sha256: null},
  kinds: {
    wall: {label: '墙体', color: '#5b6b7a', group: 'structural', basis: '双线 + 填充'},
    furniture: {label: '家具', color: '#2563eb', group: 'structural'},
    dimension: {label: '尺寸标注', color: '#0f766e', group: 'auxiliary'}
  },
  assignments: {}
};

async function tempProject({entities} = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hpd-anno-'));
  fs.writeFileSync(path.join(dir, 'project.json'), JSON.stringify({schema: 'space-project/v1', id: 'anno', name: '标注用例', output: 'output'}, null, 2));
  fs.mkdirSync(path.join(dir, 'output/cad'), {recursive: true});
  fs.mkdirSync(path.join(dir, 'data/cad'), {recursive: true});
  const list = entities || [
    {id: 'E1', handle: 'H1', type: 'LINE', layer: 'WALL', points: [[0, 0], [3000, 0]]},
    {id: 'E2', handle: 'H2', type: 'LINE', layer: 'WALL', points: [[3000, 0], [3000, 2000]]},
    {id: 'E3', handle: 'H3', type: 'LINE', layer: 'DIM', points: [[-500, -500], [4000, -500]]},
    {id: 'E4', handle: 'H4', type: 'LINE', layer: 'FURN', points: [[5000, 5000], [6000, 5000]]}
  ];
  fs.writeFileSync(path.join(dir, 'output/cad/source.json'), JSON.stringify({schema: 'cad-source/v1', source: {file: 'plan.dxf'}, entities: list, issues: []}));
  fs.writeFileSync(path.join(dir, 'data/cad/components.json'), JSON.stringify(COMPONENTS, null, 2));
  const file = path.join(dir, 'project.json');
  await runCapability({project: file, capability: 'dataset.build', params: {source: 'output/cad/source.json', id: 'd1', confirm: true}});
  const store = openStore(file);
  return {dir, file, store};
}

const type = () => ({kind: 'wall', from: [0, 0], to: [4000, 0], thicknessMm: 200});

function hashTree(dir) {
  const out = {};
  const walk = (d) => {
    for (const e of fs.readdirSync(d, {withFileTypes: true})) {
      if (e.name === '.space' || e.name === 'node_modules') continue;
      const abs = path.join(d, e.name);
      if (e.isDirectory()) walk(abs);
      else out[path.relative(dir, abs)] = crypto.createHash('sha256').update(fs.readFileSync(abs)).digest('hex');
    }
  };
  walk(dir);
  return out;
}

const model = (store) => store.readJson('data/datasets/d1/model.json');
const dataset = (store) => store.readJson('data/datasets/d1/dataset.json');

test('标注能力：墙/柱/门/窗写进模型，默认值进假设', async () => {
  const {file, store} = await tempProject();
  const items = [
    {kind: 'wall', from: [0, 0], to: [4000, 0], thicknessMm: 200},
    {kind: 'column', polygon: [[0, 0], [400, 0], [400, 400], [0, 400]]},
    {kind: 'door', from: [1000, 0], to: [1900, 0], thicknessMm: 200, heightMm: 2100, basis: '图纸门洞'},
    {kind: 'window', from: [2200, 0], to: [2800, 0], thicknessMm: 200, sillMm: 900, headMm: 2100}
  ];
  const r = await runCapability({project: file, capability: 'annotation.trace', params: {dataset: 'd1', items, actor: 'aaron'}});
  assert.match(r.summary, /新增 1 面墙/);
  assert.match(r.summary, /1 个门/);
  const m = model(store);
  const floor = m.floors[0];
  assert.equal(floor.walls.length, 1);
  assert.equal(floor.columns.length, 1);
  assert.equal(floor.doors.length, 1);
  assert.equal(floor.windowOpenings.length, 1);
  assert.equal(floor.doors[0].heightMm, 2100);
  assert.equal(floor.doors[0].heightFrom, 'estimated');
  assert.equal(floor.windowOpenings[0].sillMm, 900);

  const ds = dataset(store);
  assert.equal(ds.traces.length, 1);
  assert.equal(ds.traces[0].items.length, 4, '记录里要存 items，重建才能重放');
  assert.equal(ds.traces[0].doors, 1);
  const assumed = ds.assumptions.filter(a => a.basis === 'trace-default');
  assert.ok(assumed.some(a => a.field === 'heightMm' && a.object === floor.doors[0].id));
  assert.ok(assumed.some(a => a.field === 'sillMm'));

  // 描图构件可以被确认（以前 objectExists 只认楼层与图元 handle）
  const confirmed = await runCapability({
    project: file, capability: 'annotation.confirm',
    params: {dataset: 'd1', object: floor.doors[0].id, field: 'heightMm', value: 2100, basis: '现场实测', actor: 'aaron'}
  });
  assert.match(confirmed.summary, /2100/);
  assert.equal(dataset(store).confirmations.length, 1);

  // dryRun 不写盘
  const before = hashTree(path.dirname(file));
  const dry = await runCapability({project: file, capability: 'annotation.trace', params: {dataset: 'd1', items, actor: 'aaron', dryRun: true}});
  assert.match(dry.summary, /未写盘/);
  assert.deepEqual(hashTree(path.dirname(file)), before);
});

test('标注能力：替换不新增、删除仅限自绘、AI 构件只能判无效', async () => {
  const {file, store} = await tempProject();
  await runCapability({project: file, capability: 'annotation.trace', params: {dataset: 'd1', items: [type()], actor: 'aaron'}});
  const handle = model(store).floors[0].walls[0].handle;

  const edited = await runCapability({
    project: file, capability: 'annotation.trace',
    params: {dataset: 'd1', items: [{kind: 'wall', from: [0, 0], to: [4600, 0], thicknessMm: 200, replaceHandle: handle}], actor: 'aaron'}
  });
  assert.match(edited.summary, /更新 1 面墙/);
  assert.equal(model(store).floors[0].walls.length, 1);
  assert.equal(model(store).floors[0].walls[0].handle, handle);

  // AI 提议：可修正，不可删除
  await runCapability({
    project: file, capability: 'annotation.trace',
    params: {dataset: 'd1', items: [{kind: 'wall', from: [0, 1000], to: [2000, 1000], thicknessMm: 200, provenance: 'ai', confidence: 0.55}], actor: 'agent'}
  });
  const aiWall = model(store).floors[0].walls.find(w => w.provenance === 'ai');
  await assert.rejects(
    runCapability({project: file, capability: 'annotation.trace', params: {dataset: 'd1', items: [{kind: 'remove', handle: aiWall.handle, reason: 'x'}], actor: 'aaron'}}),
    (e) => e.code === 'E_DATA_RULE'
  );
  const invalid = await runCapability({
    project: file, capability: 'annotation.trace',
    params: {dataset: 'd1', items: [{kind: 'invalid', handle: aiWall.handle, reason: '识别错误'}], actor: 'aaron'}
  });
  assert.equal(invalid.data.invalid, 1);
  assert.equal(dataset(store).traces.at(-1).invalid, 1);

  // 自绘构件可以删除
  const removed = await runCapability({project: file, capability: 'annotation.trace', params: {dataset: 'd1', items: [{kind: 'remove', handle, reason: '画错'}], actor: 'aaron'}});
  assert.equal(removed.data.removed, 1);
  assert.equal(model(store).floors[0].walls.length, 1, '只剩 AI 那面');
});

test('重建数据集：保留标注构件与人工假设', async () => {
  const {file, store} = await tempProject();
  await runCapability({
    project: file, capability: 'annotation.trace',
    params: {dataset: 'd1', items: [{kind: 'wall', from: [0, 0], to: [3600, 0], thicknessMm: 200}, {kind: 'door', from: [500, 0], to: [1400, 0], thicknessMm: 200, heightMm: 2100}], actor: 'aaron'}
  });
  const before = model(store).floors[0];
  assert.equal(before.walls.length, 1);
  assert.equal(before.doors.length, 1);
  assert.ok(dataset(store).assumptions.some(a => a.basis === 'trace-default'));

  await runCapability({project: file, capability: 'dataset.build', params: {source: 'output/cad/source.json', id: 'd1', confirm: true}});
  const after = model(store).floors[0];
  assert.equal(after.walls.length, 1, '重建后墙还在');
  assert.equal(after.doors.length, 1, '重建后门还在');
  assert.equal(after.walls[0].panel, undefined);
  assert.ok(dataset(store).assumptions.some(a => a.basis === 'trace-default'), '人工假设不能被 previewAssumptions 冲掉');
});

test('指派类别：批量、依据、忽略、未知目标与 dryRun', async () => {
  const {dir, file, store} = await tempProject();
  const before = hashTree(dir);
  const dry = await runCapability({
    project: file, capability: 'annotation.assign',
    params: {dataset: 'd1', assignments: {E1: 'wall'}, basis: '试跑', actor: 'aaron', dryRun: true}
  });
  assert.match(dry.summary, /未写盘/);
  assert.deepEqual(hashTree(dir), before, 'dryRun 不写文件');

  const r = await runCapability({
    project: file, capability: 'annotation.assign',
    params: {dataset: 'd1', assignments: {E1: 'wall', E2: 'wall', E3: 'ignored'}, basis: 'CAD 图元 H1–H3', actor: 'aaron'}
  });
  assert.match(r.summary, /指派 3 个图元/);
  const doc = store.readJson('data/cad/components.json');
  assert.equal(doc.assignments.E1.kind, 'wall');
  assert.equal(doc.assignments.E1.provenance, 'manual');
  assert.equal(doc.assignments.E1.basis, 'CAD 图元 H1–H3');
  assert.equal(doc.assignments.E3.kind, 'ignored');
  assert.ok(doc.kinds.ignored, '忽略自动登记为辅助类别');

  await assert.rejects(
    runCapability({project: file, capability: 'annotation.assign', params: {dataset: 'd1', assignments: {NOPE: 'wall'}, basis: 'x', actor: 'a'}}),
    /图元索引里没有/
  );
  await assert.rejects(
    runCapability({project: file, capability: 'annotation.assign', params: {dataset: 'd1', assignments: {E1: 'nope'}, basis: 'x', actor: 'a'}}),
    /不在本项目的 kinds 里/
  );
  await assert.rejects(
    runCapability({project: file, capability: 'annotation.assign', params: {dataset: 'd1', assignments: {E1: 'wall'}, actor: 'a'}}),
    /依据/
  );
});

test('标记：新增、解决、忽略、撤回与清单联动', async () => {
  const {file, store} = await tempProject();
  const shape = {kind: 'rect', ring: [[0, 0], [1000, 0], [1000, 800], [0, 800]]};
  const added = await runCapability({
    project: file, capability: 'annotation.mark',
    params: {dataset: 'd1', action: 'add', marks: [{floor: 'ground', shape, note: '右上角看不清', guess: {kind: 'door', label: '疑似门'}}], actor: 'aaron', basis: '图纸 A-101 右上角'}
  });
  assert.match(added.summary, /待处理 1 条/);
  const doc = store.readJson('data/datasets/d1/marks.json');
  assert.equal(doc.marks.length, 1);
  assert.equal(doc.marks[0].id, 'MK-1');
  assert.equal(doc.marks[0].createdBy, 'aaron');

  const queueBefore = await runCapability({project: file, capability: 'annotation.queue', params: {dataset: 'd1'}});
  assert.ok(queueBefore.data.items.some(i => i.markId === 'MK-1'));
  assert.equal(queueBefore.data.counts.marks, 1);
  assert.ok(queueBefore.data.counts.unassigned > 0);

  await assert.rejects(
    runCapability({project: file, capability: 'annotation.mark', params: {dataset: 'd1', action: 'resolve', marks: [{id: 'MK-1'}], actor: 'aaron'}}),
    /依据/
  );

  const resolved = await runCapability({
    project: file, capability: 'annotation.mark',
    params: {dataset: 'd1', action: 'resolve', marks: [{id: 'MK-1', action: 'trace', targets: ['TR-1']}], actor: 'aaron', basis: '已补画为门'}
  });
  assert.match(resolved.summary, /已解决标记/);
  assert.equal(store.readJson('data/datasets/d1/marks.json').marks[0].status, 'resolved');
  const queueAfter = await runCapability({project: file, capability: 'annotation.queue', params: {dataset: 'd1'}});
  assert.equal(queueAfter.data.counts.marks, 0);

  const reopened = await runCapability({
    project: file, capability: 'annotation.mark',
    params: {dataset: 'd1', action: 'reopen', marks: [{id: 'MK-1', reason: '还要再看'}], actor: 'aaron'}
  });
  assert.match(reopened.summary, /已撤回/);
  assert.equal(store.readJson('data/datasets/d1/marks.json').marks[0].status, 'open');

  const dismissed = await runCapability({
    project: file, capability: 'annotation.mark',
    params: {dataset: 'd1', action: 'dismiss', marks: [{id: 'MK-1', note: '是家具边线'}], actor: 'aaron', basis: '对照图例确认不是构件'}
  });
  assert.equal(dismissed.data.dismissed, 1);
  await assert.rejects(
    runCapability({project: file, capability: 'annotation.mark', params: {dataset: 'd1', action: 'resolve', marks: [{id: 'MK-9'}], actor: 'a', basis: 'x'}}),
    /标记不存在/
  );
});

test('未识别清单：只读，三源计数，缺图元索引时降级', async () => {
  const {dir, file, store} = await tempProject();
  await runCapability({project: file, capability: 'annotation.assign', params: {dataset: 'd1', assignments: {E4: 'furniture'}, basis: '家具图层', actor: 'aaron'}});
  const before = hashTree(dir);
  const r = await runCapability({project: file, capability: 'annotation.queue', params: {dataset: 'd1', limit: 50}});
  assert.equal(r.data.available, true);
  assert.ok(r.data.counts.unassigned >= 1);
  assert.equal(r.data.counts.marks, 0);
  assert.ok(Array.isArray(r.data.items));
  assert.match(r.summary, /未处理/);
  assert.deepEqual(hashTree(dir), before, 'queue 不写任何文件');

  fs.rmSync(path.join(dir, 'output/cad/source.json'));
  const degraded = await runCapability({project: file, capability: 'annotation.queue', params: {dataset: 'd1'}});
  assert.equal(degraded.data.available, false);
  assert.match(degraded.data.reason, /cad\.inspect/);
  assert.equal(degraded.data.counts.unassigned, 0);
  assert.equal(store.verify().ok, true);
});

test('CLI：annotation assign / mark / queue', async () => {
  const {dir, file, store} = await tempProject();
  const assignFile = path.join(dir, 'assign.json');
  fs.writeFileSync(assignFile, JSON.stringify({E1: 'wall', E2: 'wall'}));
  const assigned = space('annotation', 'assign', '--project', file, '--dataset', 'd1', '--file', assignFile, '--actor', 'tester', '--basis', 'CAD 图元 H1–H2');
  assert.equal(assigned.status, 0, assigned.stderr + assigned.stdout);
  assert.match(assigned.stdout, /指派 2 个图元/);
  assert.equal(store.readJson('data/cad/components.json').assignments.E1.kind, 'wall');

  const markFile = path.join(dir, 'mark.json');
  fs.writeFileSync(markFile, JSON.stringify([{floor: 'ground', shape: {kind: 'rect', ring: [[0, 0], [900, 0], [900, 600], [0, 600]]}, note: '这块看不懂'}]));
  const marked = space('annotation', 'mark', 'add', '--project', file, '--dataset', 'd1', '--file', markFile, '--actor', 'tester', '--basis', '图纸右上角');
  assert.equal(marked.status, 0, marked.stderr + marked.stdout);
  assert.match(marked.stdout, /待处理 1 条/);

  const queue = space('annotation', 'queue', '--project', file, '--dataset', 'd1', '--json');
  assert.equal(queue.status, 0, queue.stderr);
  const data = JSON.parse(queue.stdout);
  assert.equal(data.counts.marks, 1);
  assert.ok(data.items.some(i => i.markId === 'MK-1'));

  const bad = space('annotation', 'queue', '--project', file);
  assert.equal(bad.status, 1);
});
