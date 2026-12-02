#!/usr/bin/env node
// 标注画布的浏览器冒烟：真的在画布上画墙、保存、看清单。
// 用法：node src/checks/annotation.mjs
// 自建临时项目（不依赖 examples/），产物写到系统临时目录。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import {launch} from './browser.mjs';
import {runCapability} from '../capabilities/index.mjs';
import {openStore} from '../store/index.mjs';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hpd-anno-check-'));
const projectFile = path.join(dir, 'project.json');
fs.writeFileSync(projectFile, JSON.stringify({schema: 'space-project/v1', id: 'anno-check', name: '标注冒烟', output: 'output'}, null, 2));
fs.mkdirSync(path.join(dir, 'output/cad'), {recursive: true});
fs.mkdirSync(path.join(dir, 'data/cad'), {recursive: true});
fs.writeFileSync(path.join(dir, 'output/cad/source.json'), JSON.stringify({
  schema: 'cad-source/v1', source: {file: 'plan.dxf'},
  entities: [
    {id: 'E1', handle: 'H1', type: 'LINE', layer: 'WALL', points: [[0, 0], [6000, 0]]},
    {id: 'E2', handle: 'H2', type: 'LINE', layer: 'WALL', points: [[6000, 0], [6000, 4000]]},
    {id: 'E3', handle: 'H3', type: 'LINE', layer: 'DIM', points: [[-500, -800], [6500, -800]]}
  ], issues: []
}));
fs.writeFileSync(path.join(dir, 'data/cad/components.json'), JSON.stringify({
  schema: 'cad-components/v1', source: {sha256: null},
  kinds: {wall: {label: '墙体', color: '#5b6b7a', group: 'structural'}, dim: {label: '尺寸标注', color: '#0f766e', group: 'auxiliary'}},
  assignments: {E1: {kind: 'wall', provenance: 'manual', basis: '双线墙'}}
}, null, 2));
await runCapability({project: projectFile, capability: 'dataset.build', params: {source: 'output/cad/source.json', id: 'd1', confirm: true}});
await runCapability({
  project: projectFile, capability: 'annotation.trace',
  params: {
    dataset: 'd1', actor: 'checker', basis: '底图',
    items: [
      {kind: 'wall', from: [0, 1200], to: [4000, 1200], thicknessMm: 200},
      {kind: 'door', from: [1200, 1200], to: [2100, 1200], hinge: 'left', openDirection: 'in', thicknessMm: 200, heightMm: 2100}
    ]
  }
});

const {startStudio} = await import('../server/studio.mjs');
const server = await startStudio({project: projectFile, port: 0});
const browser = await launch({viewport: {width: 1400, height: 1000}});
const errors = [];
const requests = [];

try {
  const page = await browser.newPage();
  page.on('pageerror', e => errors.push(e.message));
  page.on('console', m => { if (m.type() === 'error') errors.push(`console: ${m.text()}`); });
  page.on('request', r => requests.push(r.url()));

  const geometryResponse = page.waitForResponse(r => r.url().includes('/api/geometry'), {timeout: 15000});
  await page.goto(server.url, {waitUntil: 'load'});
  await page.waitForSelector('[data-testid="canvas-stage"]', {timeout: 15000});
  await geometryResponse;
  await page.waitForSelector('[data-testid="queue-panel"]', {timeout: 15000});

  // 图元走视口几何接口，不整包拉 source.json
  assert.ok(requests.some(u => u.includes('/api/geometry')), '没有走 /api/geometry 取几何');
  assert.equal(requests.filter(u => /\/api\/file\?.*source\.json/.test(u)).length, 0, '整包加载了 source.json');

  // 未识别清单：E3 未标注，应至少有一条
  await page.waitForFunction(() => /未标注 [1-9]/.test(document.querySelector('[data-testid="queue-panel"]')?.textContent || ''), {timeout: 15000});

  // 操作者 + 画一面墙（两次点击）
  await page.type('[data-testid="canvas-actor"]', 'checker');
  await page.evaluate(() => document.activeElement?.blur());
  await page.keyboard.press('KeyW');
  const stage = await page.$('[data-testid="canvas-stage"]');
  const bb = await stage.boundingBox();
  const p1 = [bb.x + bb.width * 0.3, bb.y + bb.height * 0.6];
  const p2 = [bb.x + bb.width * 0.62, bb.y + bb.height * 0.6];
  await page.mouse.click(...p1);
  await page.mouse.click(...p2);
  await page.waitForFunction(() => /草稿 1/.test(document.querySelector('[data-testid="canvas-status"]')?.textContent || ''), {timeout: 5000});

  // 保存：模型里必须真的多一面墙
  await page.click('[data-testid="canvas-save"]');
  await page.waitForFunction(() => /标注已合并|新增/.test(document.querySelector('[data-testid="canvas-message"]')?.textContent || ''), {timeout: 15000});
  const store = openStore(projectFile);
  const model = store.readJson('data/datasets/d1/model.json');
  assert.ok((model.floors[0].walls || []).length >= 2, '保存后模型里应有新画的墙');
  const traced = model.floors[0].walls[model.floors[0].walls.length - 1];
  assert.equal(traced.provenance, 'manual');
  assert.equal(traced.tracedBy, 'checker');
  const width = Math.hypot(
    traced.polygon.outer[0][0] - traced.polygon.outer[1][0],
    traced.polygon.outer[0][1] - traced.polygon.outer[1][1]
  );
  assert.ok(width > 100, `墙长度不合理：${width}`);

  // 保存后草稿清空
  await page.waitForFunction(() => /草稿 0/.test(document.querySelector('[data-testid="canvas-status"]')?.textContent || ''), {timeout: 5000});

  // 清单在保存后刷新（E3 仍在）
  await page.waitForFunction(() => /未标注 [1-9]/.test(document.querySelector('[data-testid="queue-panel"]')?.textContent || ''), {timeout: 10000});

  // 门：必须有开启弧 + 透明点击热区，且点得中（之前只有两条细线，点了会穿透到 CAD 图元）
  const doorId = model.floors[0].doors?.[0]?.id;
  assert.ok(doorId, '模型里应有门');
  const doorEl = await page.$(`[data-testid="model-door-${doorId}"]`);
  assert.ok(doorEl, '画布上找不到门');
  const doorParts = await page.evaluate((sel) => {
    const g = document.querySelector(sel);
    return {
      arcs: g.querySelectorAll('path').length,
      hit: [...g.querySelectorAll('line,path')].some(el => el.getAttribute('stroke') === 'transparent' && Number(el.getAttribute('stroke-width')) > 20)
    };
  }, `[data-testid="model-door-${doorId}"]`);
  assert.ok(doorParts.arcs >= 1, '门没有画开启弧');
  assert.ok(doorParts.hit, '门没有透明点击热区');
  await page.keyboard.press('Escape');   // 保存后工具还停在“画墙”，先回到选择工具
  await page.evaluate(() => document.activeElement?.blur());
  const dbb = await doorEl.boundingBox();
  await page.mouse.click(dbb.x + dbb.width / 2, dbb.y + dbb.height / 2);
  await page.waitForSelector('[data-testid="model-props"]', {timeout: 5000});
  const propText = await page.evaluate(() => document.querySelector('[data-testid="model-props"]')?.textContent || '');
  assert.match(propText, /判为无效|删除/, '选中门后没有出现可执行按钮');

  assert.deepEqual(errors, []);
  await page.screenshot({path: path.join(dir, 'canvas.png')});
  console.log(`PASS annotation canvas · 墙 ${Math.round(width)}mm · 几何请求 ${requests.filter(u => u.includes('/api/geometry')).length} 次 · 整包请求 0 次`);
  console.log(`  临时项目：${dir}`);
} finally {
  await browser.close();
  await server.close();
}
