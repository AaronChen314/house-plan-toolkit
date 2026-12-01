// 工单 1B：拆改图与彩平图叠加设计 payload、以及交付包与快照三道硬门禁测试。
// 一律在 os.tmpdir() 临时目录执行，绝不改动 examples/design-sample/。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {runCapability} from '../src/capabilities/index.mjs';
import {openStore} from '../src/store/index.mjs';
import {bundleManifestFile, snapshotFile, validateBundle, validateRender, validateSnapshot} from '../src/contracts/rendering.mjs';
import {docManifestFile} from '../src/contracts/documents.mjs';
import {buildColorplan} from '../src/domain/colorplan.mjs';
import {demolitionSpec} from '../src/domain/demolition.mjs';
import {mergeDesign} from '../src/domain/design.mjs';

const SAMPLE_DIR = fileURLToPath(new URL('../examples/design-sample', import.meta.url));
const cap = (project, capability, params = {}) => runCapability({project, capability, params});

function copySampleProject() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hpd-1b-'));
  fs.cpSync(path.join(SAMPLE_DIR, 'project.json'), path.join(dir, 'project.json'));
  fs.cpSync(path.join(SAMPLE_DIR, 'data'), path.join(dir, 'data'), {recursive: true});
  if (fs.existsSync(path.join(SAMPLE_DIR, 'source'))) {
    fs.cpSync(path.join(SAMPLE_DIR, 'source'), path.join(dir, 'source'), {recursive: true});
  }
  const file = path.join(dir, 'project.json');
  openStore(file).rebuild({op: 'test.init'});
  return {dir, file, store: () => openStore(file)};
}

function writeVersion(dir, file, scheme, seq, mutate) {
  const rel = `data/designs/${scheme}/versions/${String(seq).padStart(3, '0')}.json`;
  const abs = path.join(dir, rel);
  const current = JSON.parse(fs.readFileSync(abs, 'utf8'));
  const next = mutate(structuredClone(current));
  fs.writeFileSync(abs, JSON.stringify(next, null, 2) + '\n');
  openStore(file).rebuild({op: 'test.version'});
  return next;
}

async function rejectsWith(promise, code, pattern) {
  return assert.rejects(promise, (e) => {
    assert.equal(e.code, code, `错误码应为 ${code}，实际 ${e.code}：${e.message}`);
    if (pattern) assert.match(e.message, pattern);
    return true;
  });
}

test('拆改图叠加 payload：#002 含拆除/新砌图层与改造依据，与 #001 不同且完全确定性', async () => {
  const one = copySampleProject();
  const r1 = await cap(one.file, 'doc.wall-demolition', {scheme: 'scheme-a', seq: 1});
  const r2 = await cap(one.file, 'doc.wall-demolition', {scheme: 'scheme-a', seq: 2});

  assert.notEqual(r2.data.sha256, r1.data.sha256, '叠加 payload 后的 #002 拆改图必须与空 payload #001 不同');
  assert.ok(!r1.data.layers.includes('wall-demolish'), '#001 未拆墙不应有 wall-demolish 图层');
  assert.ok(!r1.data.layers.includes('wall-new'), '#001 未新砌不应有 wall-new 图层');
  assert.ok(r2.data.layers.includes('wall-demolish'), '#002 拆 H8 必须有 wall-demolish 图层');
  assert.ok(r2.data.layers.includes('wall-new'), '#002 新砌 D-W01 必须有 wall-new 图层');

  const svg2 = one.store().readText(r2.data.file);
  assert.match(svg2, /data-layer="wall-demolish"/);
  assert.match(svg2, /data-layer="wall-new"/);
  assert.match(svg2, /data-layer="note"/);
  assert.match(svg2, /120mm 轻质砖非承重隔墙，业主确认做开放餐厨/);
  assert.match(svg2, /增加入户视线遮挡/);
  assert.match(svg2, /H8/);
  assert.match(svg2, /D-W01/);
  assert.ok(!/\d{4}-\d{2}-\d{2}T\d{2}:/.test(svg2), '拆改图 SVG 严禁出现时间戳');

  // 重复执行 #002：幂等未变化且哈希一致
  const again = await cap(one.file, 'doc.wall-demolition', {scheme: 'scheme-a', seq: 2});
  assert.equal(again.data.unchanged, true);
  assert.equal(again.data.sha256, r2.data.sha256);

  // 换一个全新临时目录重跑 #002：SVG 字节与 SHA-256 100% 恒定
  const two = copySampleProject();
  const fresh = await cap(two.file, 'doc.wall-demolition', {scheme: 'scheme-a', seq: 2});
  assert.equal(fresh.data.sha256, r2.data.sha256);
  assert.equal(two.store().readText(fresh.data.file), svg2);

  // 领域纯函数：不同墙序下 basis 说明排序保持确定性
  const baseModel = one.store().readJson('data/datasets/d1/model.json');
  const v2 = one.store().readJson('data/designs/scheme-a/versions/002.json');
  const merged = mergeDesign(baseModel, v2.payload).model;
  const specA = demolitionSpec(merged, {title: '拆改图'});
  const specB = demolitionSpec(merged, {title: '拆改图'});
  assert.deepEqual(specA, specB);
  assert.ok(specA.notes.some(n => n.includes('H8') && n.includes('120mm 轻质砖非承重隔墙')));
  assert.ok(specA.notes.some(n => n.includes('D-W01') && n.includes('增加入户视线遮挡')));
});

test('拆改图与彩平图遇到失效构件引用（rejected）抛 E_DATA_RULE；版本变化后 doc.check 标 stale', async () => {
  const {dir, file, store} = copySampleProject();
  await cap(file, 'doc.wall-demolition', {scheme: 'scheme-a', seq: 2});
  assert.equal((await cap(file, 'doc.check')).data.stale, 0);

  // 修改 #002 payload 中某个说明 → 版本文件哈希变化 → doc.check 准确标 stale
  writeVersion(dir, file, 'scheme-a', 2, (v) => {
    v.payload.walls[0].basis = '复核确认：非承重轻质隔墙可拆';
    return v;
  });
  const checked = await cap(file, 'doc.check');
  assert.equal(checked.data.stale, 1);
  assert.match(checked.data.docs[0].reasons.join('；'), /设计版本文件已变化/);

  // 注入一个不存在的墙体句柄 → rejected.length > 0 → 拆改图与彩平图都抛 E_DATA_RULE
  writeVersion(dir, file, 'scheme-a', 2, (v) => {
    v.payload.walls.push({handle: 'H-MISSING', action: 'demolish', basis: '无效句柄'});
    return v;
  });
  await rejectsWith(cap(file, 'doc.wall-demolition', {scheme: 'scheme-a', seq: 2, force: true}), 'E_DATA_RULE', /失效/);
  await rejectsWith(cap(file, 'render.colorplan', {scheme: 'scheme-a', seq: 2, force: true}), 'E_DATA_RULE', /失效/);
  assert.equal(store().readJson(docManifestFile()).docs['wall-demolition:scheme-a:2'].status, 'stale');
});

test('彩平图叠加 payload：不画已拆墙体，绘制新砌墙、新增中岛、隐藏家具与新房间名和净面积', async () => {
  const one = copySampleProject();
  const r1 = await cap(one.file, 'render.colorplan', {scheme: 'scheme-a', seq: 1});
  const r2 = await cap(one.file, 'render.colorplan', {scheme: 'scheme-a', seq: 2});

  assert.notEqual(r2.data.sha256, r1.data.sha256, '#002 彩平必须反映 payload 变化');
  const svg1 = one.store().readText(r1.data.file);
  const svg2 = one.store().readText(r2.data.file);

  // 提取 walls 图层内容验证 H8 拆除后不再绘制实体墙，D-W01 新砌墙正常绘制
  const wallsLayer = (svg) => {
    const m = svg.match(/<g data-layer="walls"[^>]*>([\s\S]*?)<\/g>/);
    return m ? m[1] : '';
  };
  assert.ok(wallsLayer(svg1).includes('M5120 4040'), '#001 应包含 H8 墙体路径');
  assert.ok(!wallsLayer(svg2).includes('M5120 4040'), '#002 已拆除的 H8 不得在彩平实体墙中出现');
  assert.ok(wallsLayer(svg2).includes('3540') && wallsLayer(svg2).includes('5900'), '#002 新砌墙 D-W01 应作为实体墙绘制');

  // 新增中岛 D-F01 与覆盖后的房间名「主卧套间」及净面积
  assert.ok(!svg1.includes('中岛吧台'), '#001 不应含新增中岛');
  assert.ok(svg2.includes('中岛吧台'), '#002 应包含新增中岛 D-F01');
  assert.equal(r2.data.stats.furniture, r1.data.stats.furniture + 1);
  assert.ok(svg1.includes('主卧') && !svg1.includes('主卧套间'), '#001 保留原房间名');
  assert.ok(svg2.includes('主卧套间'), '#002 应显示覆盖后的房间名「主卧套间」');
  assert.ok(svg2.includes('20.8 ㎡'), '#002 应显示按 ringArea 计算的 R1 净面积 20.8 ㎡');
  assert.ok(!/\d{4}-\d{2}-\d{2}T\d{2}:/.test(svg2), '彩平 SVG 严禁出现时间戳');
  assert.deepEqual(validateRender(one.store().readJson(r2.data.recordFile)), []);

  // 家具隐藏（hide）与移动（move）：被隐藏家具不再出现，移动家具更新坐标
  const baseModel = one.store().readJson('data/datasets/d1/model.json');
  const mergedHideMove = mergeDesign(baseModel, {
    schema: 'space-design-payload/v1',
    furniture: [
      {id: 'hide-sofa', op: 'hide', targetId: 'F1'},
      {id: 'move-table', op: 'move', targetId: 'F3', bounds: [5800, 5200, 7000, 6200]}
    ]
  });
  assert.deepEqual(mergedHideMove.rejected, []);
  const planHideMove = buildColorplan(mergedHideMove.model);
  assert.ok(!planHideMove.svg.includes('三人沙发'), '被 hide 的家具不得绘制');
  assert.ok(planHideMove.svg.includes('餐桌'), '被 move 的家具仍应正常绘制');
  assert.ok(planHideMove.svg.includes('M5800 5200'), '被 move 的家具应使用新位置');

  // 另一临时目录复现 #002 彩平：字节与 SHA-256 完全一致
  const two = copySampleProject();
  const fresh = await cap(two.file, 'render.colorplan', {scheme: 'scheme-a', seq: 2});
  assert.equal(fresh.data.sha256, r2.data.sha256);
  assert.equal(two.store().readText(fresh.data.file), svg2);
});

test('交付包与快照三关硬门禁：未定稿 / 承重墙拆改 error / 施工图停留在旧版均拦截，三关全过后成功', async () => {
  const {dir, file, store} = copySampleProject();

  // 先为 #001 出拆改图
  await cap(file, 'doc.wall-demolition', {scheme: 'scheme-a', seq: 1});

  // 门禁 1：scheme-a#002 初始状态为 draft（未定稿）→ bundle.export 与 deliver.snapshot 均被 E_DATA_RULE 拦截
  await rejectsWith(cap(file, 'bundle.export', {scheme: 'scheme-a', seq: 2}), 'E_DATA_RULE', /未定稿|confirmed/);
  await rejectsWith(cap(file, 'deliver.snapshot', {scheme: 'scheme-a', seq: 2}), 'E_DATA_RULE', /未定稿|confirmed/);

  // 门禁 2：构造已定稿但拆除承重墙 H5 的版本 → 触发 demolition-bearing-wall error 被拦截
  writeVersion(dir, file, 'scheme-a', 2, (v) => {
    v.status = 'confirmed';
    v.payload.walls.push({handle: 'H5', action: 'demolish', structureChecked: true, basis: '测试非法拆承重墙'});
    return v;
  });
  await rejectsWith(cap(file, 'bundle.export', {scheme: 'scheme-a', seq: 2}), 'E_DATA_RULE', /承重|检查/);
  await rejectsWith(cap(file, 'deliver.snapshot', {scheme: 'scheme-a', seq: 2}), 'E_DATA_RULE', /承重|检查/);

  // 门禁 3a：移除承重墙拆除，保持 confirmed，但拆改图仍停留在 #001（尚未出 #002）→ 被拦截
  writeVersion(dir, file, 'scheme-a', 2, (v) => {
    v.status = 'confirmed';
    v.payload.walls = v.payload.walls.filter(w => w.handle !== 'H5');
    return v;
  });
  await rejectsWith(cap(file, 'bundle.export', {scheme: 'scheme-a', seq: 2}), 'E_DATA_RULE', /#001|#002|施工图/);
  await rejectsWith(cap(file, 'deliver.snapshot', {scheme: 'scheme-a', seq: 2}), 'E_DATA_RULE', /#001|#002|施工图/);

  // 补齐 #002 拆改图与彩平图
  await cap(file, 'doc.wall-demolition', {scheme: 'scheme-a', seq: 2});
  await cap(file, 'render.colorplan', {scheme: 'scheme-a', seq: 2});

  // 门禁 3b：若 #002 版本文件被改动导致拆改图与版本哈希不一致 → 被拦截
  writeVersion(dir, file, 'scheme-a', 2, (v) => {
    v.note = '补注后未重出拆改图';
    return v;
  });
  await rejectsWith(cap(file, 'bundle.export', {scheme: 'scheme-a', seq: 2}), 'E_DATA_RULE', /待复核|输入不一致|设计版本文件已变化/);

  // 用 force 重出 #002 拆改图，并确认 doc.check 零 stale
  await cap(file, 'doc.wall-demolition', {scheme: 'scheme-a', seq: 2, force: true});
  assert.equal((await cap(file, 'doc.check')).data.stale, 0);

  // 三关全过：bundle.export 与 deliver.snapshot 成功生成只读交付物
  const exported = await cap(file, 'bundle.export', {scheme: 'scheme-a', seq: 2, name: 'release-v2'});
  assert.equal(exported.data.readOnly, true);
  assert.equal(exported.data.name, 'release-v2');
  const manifest = store().readJson(bundleManifestFile('release-v2'));
  assert.deepEqual(validateBundle(manifest), []);
  assert.equal(manifest.readOnly, true);
  assert.ok(manifest.entries.some(e => e.path === 'doc/wall-demolition/scheme-a-002.svg' && e.role === 'document'));
  assert.ok(manifest.entries.some(e => e.path === 'render/colorplan/scheme-a-002.svg' && e.role === 'render'));

  const snap = await cap(file, 'deliver.snapshot', {scheme: 'scheme-a', seq: 2, name: 'release-v2'});
  assert.equal(snap.data.writable, false);
  assert.equal(snap.data.offline, true);
  assert.ok(store().exists(snapshotFile('release-v2')));
  assert.deepEqual(validateSnapshot(store().readJson(snap.data.record)), []);
});
