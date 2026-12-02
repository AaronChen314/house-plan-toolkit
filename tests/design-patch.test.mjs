// 工单 1A：design.patch、design.rebase、design.fork 继承、program.check 版本检查、
// design.confirm 定稿门禁与对应 CLI 子命令端到端测试。
// 所有测试均在 os.tmpdir() 临时目录运行，绝不修改 examples/ 下任何文件。
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {runCli as dispatchRunCli} from '../src/cli/dispatch.mjs';
import {runCapability} from '../src/capabilities/index.mjs';
import {datasetFile, designFile, designVersionFile} from '../src/contracts/graph.mjs';
import {validateDesign, validateDesignVersion} from '../src/contracts/datasets.mjs';
import {DESIGN_PAYLOAD_SCHEMA} from '../src/contracts/design-payload.mjs';
import {payloadHashData} from '../src/domain/design.mjs';
import {openStore} from '../src/store/index.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const SAMPLE_DIR = path.join(ROOT, 'examples/design-sample');

const sha256Text = (text) => crypto.createHash('sha256').update(text, 'utf8').digest('hex');

function copySampleProject() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hpd-design-patch-'));
  fs.cpSync(SAMPLE_DIR, dir, {recursive: true});
  const file = path.join(dir, 'project.json');
  // 拷贝后重建存储登记，确保临时副本的 store.verify() 初始全绿。
  const store = openStore(file);
  store.rebuild({reason: 'test-setup'});
  return {dir, file, store};
}

async function cap(project, capability, params = {}) {
  return runCapability({project, capability, params});
}

async function runCli(args) {
  const r = await dispatchRunCli(args);
  if (r.status !== 0) throw new Error(`CLI 失败 (${r.status}): ${r.stderr || r.stdout}`);
  return r.stdout;
}

function makePayload(overrides = {}) {
  return {
    schema: DESIGN_PAYLOAD_SCHEMA,
    walls: [],
    openings: [],
    additions: [],
    rooms: [],
    furniture: [],
    cameras: [],
    ...overrides
  };
}

test('design.patch：正常提交生成 #002、自动推导 uses，重复提交幂等返回 unchanged: true', async () => {
  const {file} = copySampleProject();
  await cap(file, 'design.create', {scheme: 'alpha', dataset: 'd1'});

  const payload = makePayload({
    walls: [{handle: 'H8', action: 'demolish', basis: '120mm 非承重轻质砖隔墙，做开放餐厨'}],
    openings: [{handle: 'D3', action: 'flip', basis: '优化次卧开门动线'}],
    additions: [{
      id: 'D-W01',
      kind: 'wall',
      floor: 'ground',
      a: [3600, 4760],
      b: [3600, 5900],
      thicknessMm: 120,
      heightMm: 2800,
      basis: '新砌入户遮挡墙'
    }]
  });

  const patched = await cap(file, 'design.patch', {scheme: 'alpha', payload});
  assert.equal(patched.data.seq, 2);
  assert.equal(patched.data.parent, 1);
  assert.equal(patched.data.unchanged, false);
  assert.deepEqual(patched.data.uses, ['D3', 'H8'], '自动从 payload 推导 uses，不含 D-W01');

  const store = openStore(file);
  const v2 = store.readJson(designVersionFile('alpha', 2));
  assert.deepEqual(validateDesignVersion(v2), []);
  assert.equal(v2.parent, 1);
  assert.deepEqual(v2.uses, ['D3', 'H8']);
  assert.equal(v2.payload.actor, 'cli');

  // 相同语义（乱序字段 + 多余 keep）再次提交：不写盘、不递增版本号
  const eventsBefore = store.events().filter(e => e.type === 'write').length;
  const repeated = await cap(file, 'design.patch', {
    scheme: 'alpha',
    payload: {
      schema: DESIGN_PAYLOAD_SCHEMA,
      additions: payload.additions,
      openings: payload.openings,
      walls: [
        {handle: 'H9', action: 'keep'},
        {basis: '120mm 非承重轻质砖隔墙，做开放餐厨', action: 'demolish', handle: 'H8'}
      ]
    }
  });
  assert.equal(repeated.summary, '内容未变化，未生成新稿');
  assert.deepEqual(repeated.outputs, []);
  assert.deepEqual(repeated.data, {scheme: 'alpha', seq: 2, unchanged: true});
  assert.equal(store.exists(designVersionFile('alpha', 3)), false);
  assert.equal(store.events().filter(e => e.type === 'write').length, eventsBefore, '幂等命中时零写入');
  assert.equal(store.verify().ok, true);
});

test('design.patch：baseDatasetHash 或 basePayloadHash 不匹配时抛 E_STORE_CONFLICT', async () => {
  const {file} = copySampleProject();
  await cap(file, 'design.create', {scheme: 'lock-test', dataset: 'd1'});
  const store = openStore(file);
  const dsHash = store.hashOf(datasetFile('d1'));
  const v1 = store.readJson(designVersionFile('lock-test', 1));
  const v1PayloadHash = sha256Text(payloadHashData(v1.payload));

  const payload = makePayload({
    rooms: [{id: 'R1', name: '主卧套房', use: 'suite'}]
  });

  await assert.rejects(
    () => cap(file, 'design.patch', {scheme: 'lock-test', payload, baseDatasetHash: 'deadbeef'}),
    e => e.code === 'E_STORE_CONFLICT'
  );

  await assert.rejects(
    () => cap(file, 'design.patch', {scheme: 'lock-test', payload, basePayloadHash: 'deadbeef'}),
    e => e.code === 'E_STORE_CONFLICT'
  );

  // 传正确双哈希可以顺利通过
  const ok = await cap(file, 'design.patch', {
    scheme: 'lock-test',
    payload,
    baseDatasetHash: dsHash,
    basePayloadHash: v1PayloadHash
  });
  assert.equal(ok.data.seq, 2);

  // 用旧的 v1PayloadHash 再提交到最新版 #002 应触发冲突
  await assert.rejects(
    () => cap(file, 'design.patch', {
      scheme: 'lock-test',
      payload: makePayload({rooms: [{id: 'R2', name: '大客厅', use: 'living'}]}),
      basePayloadHash: v1PayloadHash
    }),
    e => e.code === 'E_STORE_CONFLICT'
  );
});

test('design.patch：尝试拆除承重墙（load-bearing）或外墙（exterior）直接以 E_DATA_RULE 拦截', async () => {
  const {file} = copySampleProject();
  await cap(file, 'design.create', {scheme: 'guard', dataset: 'd1'});

  // H5 为承重墙
  await assert.rejects(
    () => cap(file, 'design.patch', {
      scheme: 'guard',
      payload: makePayload({
        walls: [{handle: 'H5', action: 'demolish', basis: '想打通中部墙体'}]
      })
    }),
    e => e.code === 'E_DATA_RULE'
  );

  // H1 为外墙
  await assert.rejects(
    () => cap(file, 'design.patch', {
      scheme: 'guard',
      payload: makePayload({
        walls: [{handle: 'H1', action: 'demolish', basis: '想拆南侧外墙'}]
      })
    }),
    e => e.code === 'E_DATA_RULE'
  );

  // 错误 schema 抛 E_DATA_SCHEMA，字段不合法抛 E_DATA_INVALID
  await assert.rejects(
    () => cap(file, 'design.patch', {scheme: 'guard', payload: {schema: 'space-design-payload/v0'}}),
    e => e.code === 'E_DATA_SCHEMA'
  );
  await assert.rejects(
    () => cap(file, 'design.patch', {
      scheme: 'guard',
      payload: makePayload({walls: [{handle: 'H8', action: 'demolish'}]})
    }),
    e => e.code === 'E_DATA_INVALID'
  );

  const store = openStore(file);
  assert.equal(store.exists(designVersionFile('guard', 2)), false, '被拦截时不得落盘任何新版本');
});

test('design.patch：从历史 #001 指定 parentSeq: 1 提交，生成 #003 且 #002 原封不动', async () => {
  const {file} = copySampleProject();
  await cap(file, 'design.create', {scheme: 'branch', dataset: 'd1'});

  const p2 = makePayload({rooms: [{id: 'R1', name: '方案二主卧'}]});
  await cap(file, 'design.patch', {scheme: 'branch', payload: p2, note: '第二稿'});

  const store = openStore(file);
  const v2Before = store.readJson(designVersionFile('branch', 2));
  const v2HashBefore = store.hashOf(designVersionFile('branch', 2));

  const p3 = makePayload({rooms: [{id: 'R2', name: '从初稿分叉的客厅'}]});
  const r3 = await cap(file, 'design.patch', {scheme: 'branch', payload: p3, parentSeq: 1, note: '回到初稿另改'});
  assert.equal(r3.data.seq, 3);
  assert.equal(r3.data.parent, 1);

  const v3 = store.readJson(designVersionFile('branch', 3));
  assert.equal(v3.parent, 1);
  assert.equal(v3.seq, 3);
  assert.deepEqual(store.readJson(designVersionFile('branch', 2)), v2Before, '#002 内容不变');
  assert.equal(store.hashOf(designVersionFile('branch', 2)), v2HashBefore, '#002 文件哈希不变');
});

test('design.fork：完整继承源版本的 payload 与 uses', async () => {
  const {file} = copySampleProject();
  const store = openStore(file);
  const src = store.readJson(designVersionFile('scheme-a', 2));

  const forked = await cap(file, 'design.fork', {from: 'scheme-a#2', scheme: 'scheme-forked'});
  assert.equal(forked.data.seq, 1);
  assert.deepEqual(forked.data.forkedFrom, {scheme: 'scheme-a', seq: 2});
  assert.deepEqual(forked.data.uses, src.uses);

  const v1 = store.readJson(designVersionFile('scheme-forked', 1));
  assert.deepEqual(validateDesignVersion(v1), []);
  assert.deepEqual(v1.payload, src.payload);
  assert.deepEqual(v1.uses, src.uses);
  assert.equal(v1.parent, null);
});

test('program.check 与 design.confirm：未确认 structure 的拆墙报错并阻断定稿，确认后通过', async () => {
  const {file} = copySampleProject();
  await cap(file, 'design.create', {scheme: 'gate', dataset: 'd1'});

  // H6 在 d1 中 structure === 'unknown' 且在 assumptions 中待确认
  await cap(file, 'design.patch', {
    scheme: 'gate',
    payload: makePayload({
      walls: [{handle: 'H6', action: 'demolish', basis: '计划扩大客厅，待确认结构'}]
    })
  });

  const before = await cap(file, 'program.check', {scheme: 'gate', seq: 2});
  assert.equal(before.data.passed, false);
  assert.equal(before.data.scope, 'version');
  assert.equal(before.data.scheme, 'gate');
  assert.equal(before.data.seq, 2);
  assert.equal(before.data.dataset, 'd1');
  assert.ok(
    before.data.issues.some(i => i.severity === 'error' && i.code === 'unconfirmed-wall-structure'),
    '应报 unconfirmed-wall-structure'
  );

  // 定稿门禁应以 E_DATA_RULE 拒绝
  await assert.rejects(
    () => cap(file, 'design.confirm', {scheme: 'gate', seq: 2}),
    e => e.code === 'E_DATA_RULE'
  );
  const store = openStore(file);
  assert.equal(store.readJson(designVersionFile('gate', 2)).status, 'draft');

  // 通过 annotation.confirm 确认 H6 为非承重隔墙
  await cap(file, 'annotation.confirm', {
    dataset: 'd1',
    object: 'H6',
    field: 'structure',
    value: 'partition',
    basis: '现场打孔确认 120mm 轻质砖隔墙'
  });

  const after = await cap(file, 'program.check', {scheme: 'gate', seq: 2});
  assert.equal(after.data.passed, true);
  assert.equal(
    after.data.issues.some(i => i.code === 'unconfirmed-wall-structure'),
    false,
    '确认后 unconfirmed-wall-structure 应消失'
  );

  // 门禁通过，定稿成功
  const confirmed = await cap(file, 'design.confirm', {scheme: 'gate', seq: 2});
  assert.equal(confirmed.data.status, 'confirmed');
  assert.equal(store.readJson(designVersionFile('gate', 2)).status, 'confirmed');
});

test('design.confirm 与 program.check：存在失效句柄（rejected）或门洞过窄等阻断项时拒绝定稿', async () => {
  const {file} = copySampleProject();
  await cap(file, 'design.create', {scheme: 'narrow', dataset: 'd1'});

  // 1) 失效句柄：引用不存在的墙体 H999，program.check 应报 design-target-rejected，design.confirm 拒绝定稿
  await cap(file, 'design.patch', {
    scheme: 'narrow',
    payload: makePayload({
      walls: [{handle: 'H999', action: 'demolish', basis: '测试失效目标句柄'}]
    })
  });
  const rejCheck = await cap(file, 'program.check', {scheme: 'narrow', seq: 2});
  assert.equal(rejCheck.data.passed, false);
  assert.ok(rejCheck.data.rejected.some(r => r.target === 'H999'));
  assert.ok(
    rejCheck.data.issues.some(i => i.severity === 'error' && i.code === 'design-target-rejected' && i.object === 'H999'),
    '应将 rejected 报为 design-target-rejected'
  );
  await assert.rejects(
    () => cap(file, 'design.confirm', {scheme: 'narrow', seq: 2}),
    e => e.code === 'E_DATA_RULE'
  );

  // 2) 把 D3 改窄到 650mm（< 800mm 阻断错误）
  await cap(file, 'design.patch', {
    scheme: 'narrow',
    payload: makePayload({
      openings: [{handle: 'D3', action: 'resize', widthMm: 650, basis: '测试过窄门洞'}]
    })
  });
  await assert.rejects(
    () => cap(file, 'design.confirm', {scheme: 'narrow', seq: 3}),
    e => e.code === 'E_DATA_RULE'
  );

  // 3) 改回 850mm 后定稿通过
  await cap(file, 'design.patch', {
    scheme: 'narrow',
    payload: makePayload({
      openings: [{handle: 'D3', action: 'resize', widthMm: 850, basis: '满足最小净宽要求'}]
    })
  });
  const ok = await cap(file, 'design.confirm', {scheme: 'narrow', seq: 4});
  assert.equal(ok.data.status, 'confirmed');
});

test('design.rebase：dryRun 零写盘列出失效 H9；默认拒绝；dropRejected 成功升级至 d2 且保留旧稿 d1', async () => {
  const {file} = copySampleProject();
  await cap(file, 'design.create', {scheme: 'rebaser', dataset: 'd1'});

  // 引用 H8（d2 仍在）与 H9（d2 已移除）
  await cap(file, 'design.patch', {
    scheme: 'rebaser',
    payload: makePayload({
      walls: [
        {handle: 'H8', action: 'demolish', basis: '拆非承重隔墙 H8'},
        {handle: 'H9', action: 'demolish', basis: '拆非承重隔墙 H9'}
      ],
      rooms: [{id: 'R1', name: '套房主卧'}]
    })
  });

  const store = openStore(file);
  const writesBefore = store.events().filter(e => e.type === 'write').length;

  // dryRun：不写盘，准确指出 H9 失效
  const preview = await cap(file, 'design.rebase', {scheme: 'rebaser', toDataset: 'd2', dryRun: true});
  assert.equal(preview.data.dryRun, true);
  assert.equal(preview.data.fromDataset, 'd1');
  assert.equal(preview.data.toDataset, 'd2');
  assert.equal(preview.data.canAutoApply, false);
  assert.deepEqual(preview.outputs, []);
  assert.ok(preview.data.rejected.some(r => r.kind === 'wall' && r.target === 'H9'));
  assert.equal(store.events().filter(e => e.type === 'write').length, writesBefore, 'dryRun 不写盘');

  // 正式执行但未传 dropRejected：应以 E_DATA_RULE 拒绝
  await assert.rejects(
    () => cap(file, 'design.rebase', {scheme: 'rebaser', toDataset: 'd2'}),
    e => e.code === 'E_DATA_RULE'
  );
  assert.equal(store.exists(designVersionFile('rebaser', 3)), false);

  // 带 dropRejected: true：自动剔除 H9，保留 H8 与 R1，写入 #003 绑定 d2
  const rebased = await cap(file, 'design.rebase', {scheme: 'rebaser', toDataset: 'd2', dropRejected: true});
  assert.equal(rebased.data.dryRun, false);
  assert.equal(rebased.data.seq, 3);
  assert.equal(rebased.data.fromDataset, 'd1');
  assert.equal(rebased.data.toDataset, 'd2');
  assert.deepEqual(rebased.data.uses, ['H8']);
  assert.deepEqual(rebased.data.rejected, []);
  assert.ok(rebased.data.dropped.some(r => r.target === 'H9'));

  const design = store.readJson(designFile('rebaser'));
  assert.deepEqual(validateDesign(design), []);
  assert.equal(design.dataset, 'd2', '方案顶层 dataset 更新为 d2');
  assert.equal(store.readJson(designVersionFile('rebaser', 2)).dataset, 'd1', '历史版本仍保留 d1');
  const v3 = store.readJson(designVersionFile('rebaser', 3));
  assert.deepEqual(validateDesignVersion(v3), []);
  assert.equal(v3.dataset, 'd2');
  assert.deepEqual(v3.payload.walls.map(w => w.handle), ['H8']);
  assert.deepEqual(v3.payload.rooms.map(r => r.id), ['R1']);
  assert.equal(store.verify().ok, true);
});

test('CLI 端到端：space design patch / space design rebase --dry-run / space program check --scheme', async () => {
  const {dir, file} = copySampleProject();
  const payloadFile = path.join(dir, 'patch-input.json');
  fs.writeFileSync(payloadFile, JSON.stringify(makePayload({
    walls: [
      {handle: 'H8', action: 'demolish', basis: 'CLI 提交拆 H8'},
      {handle: 'H9', action: 'demolish', basis: 'CLI 提交拆 H9'}
    ]
  }), null, 2));

  // 1) space design patch（工作目录外部路径 JSON）
  const patchOut = JSON.parse(await runCli([
    'design', 'patch',
    '--project', file,
    '--scheme', 'scheme-a',
    '--file', payloadFile,
    '--note', 'CLI 补丁',
    '--json'
  ]));
  assert.equal(patchOut.data.seq, 3);
  assert.deepEqual(patchOut.data.uses, ['H8', 'H9']);

  // 1b) 项目内相对路径 --file（从仓库根目录执行，走能力内 file 参数读取）
  const relPayloadPath = path.join(dir, 'data/patch-rel.json');
  fs.writeFileSync(relPayloadPath, JSON.stringify(makePayload({
    walls: [
      {handle: 'H8', action: 'demolish', basis: 'CLI 提交拆 H8'},
      {handle: 'H9', action: 'demolish', basis: 'CLI 提交拆 H9'}
    ],
    rooms: [{id: 'R2', name: '开放客厅'}]
  }), null, 2));
  const relPatchOut = JSON.parse(await runCli([
    'design', 'patch',
    '--project', file,
    '--scheme', 'scheme-a',
    '--file', 'data/patch-rel.json',
    '--json'
  ]));
  assert.equal(relPatchOut.data.seq, 4);
  assert.deepEqual(relPatchOut.data.uses, ['H8', 'H9']);

  // 2) space design rebase --dry-run
  const rebaseOut = JSON.parse(await runCli([
    'design', 'rebase',
    '--project', file,
    '--scheme', 'scheme-a',
    '--to-dataset', 'd2',
    '--dry-run',
    '--json'
  ]));
  assert.equal(rebaseOut.data.dryRun, true);
  assert.equal(rebaseOut.data.canAutoApply, false);
  assert.ok(rebaseOut.data.rejected.some(r => r.target === 'H9'));

  // 3) space program check --scheme --seq
  const checkOut = JSON.parse(await runCli([
    'program', 'check',
    '--project', file,
    '--scheme', 'scheme-a',
    '--seq', '4',
    '--json'
  ]));
  assert.equal(checkOut.data.passed, true);
  assert.equal(checkOut.data.scope, 'version');
  assert.equal(checkOut.data.scheme, 'scheme-a');
  assert.equal(checkOut.data.seq, 4);
});
