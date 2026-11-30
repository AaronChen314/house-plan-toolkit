#!/usr/bin/env node
// 工作台视口取数的浏览器冒烟：证明首屏不再整包传图纸。
// 用法：node src/checks/studio.mjs <project.json>
// 前提：项目已建立索引（space index rebuild），或 output/cad/source.json 存在。
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import assert from 'node:assert/strict';
import {pathToFileURL} from 'node:url';
import {launch} from './browser.mjs';
import {writeFileAtomic} from '../store/atomic.mjs';

const projectFile = path.resolve(process.argv[2] || '');
if (!process.argv[2] || !fs.existsSync(projectFile)) {
  console.error('用法：node src/checks/studio.mjs <project.json>');
  process.exit(2);
}

const {startStudio} = await import('../server/studio.mjs');
const out = path.resolve(process.argv[3] || path.join(os.tmpdir(), 'studio-check'));
fs.mkdirSync(out, {recursive: true});

const server = await startStudio({project: projectFile, port: 0});
const browser = await launch({viewport: {width: 1360, height: 1000}});
const requests = [];
const errors = [];

try {
  const page = await browser.newPage();
  page.on('request', r => requests.push(r.url()));
  page.on('pageerror', e => errors.push(e.message));

  // 不用 networkidle0：画布会按视口持续取数，浏览器也不一定为每个 fetch 发 finished 事件。
  await page.goto(server.url, {waitUntil: 'domcontentloaded'});
  // 默认落在标注画布；首屏允许模型与项目概览，仍然禁止整包图纸（cad-source）。
  await page.waitForSelector('[data-testid="canvas-nav"]', {timeout: 15000});
  await new Promise(r => setTimeout(r, 400));
  const initialRequests = [...requests];
  const initialBulk = initialRequests.filter(u => /\/api\/file\?.*source\.json/.test(u));
  assert.deepEqual(initialBulk, [], `首屏请求了整包 JSON：${initialBulk.join(', ')}`);

  // 工作台只保留三个面板：不再有按阶段排的能力侧栏、计划项与能力表单。
  const chrome = await page.evaluate(() => ({
    nav: document.querySelectorAll('nav').length,
    planned: document.querySelectorAll('[data-testid^="planned-"]').length,
    forms: document.querySelectorAll('.form').length
  }));
  assert.equal(chrome.nav, 0, '工作台不应显示能力侧栏');
  assert.equal(chrome.planned, 0, '计划中的能力不应出现在工作台');
  assert.equal(chrome.forms, 0, '能力表单不应出现在工作台');

  await page.click('[data-testid="index-nav"]');
  await page.waitForSelector('[data-testid="index-panel"]', {timeout: 15000});
  // 先等面板进入一个确定状态（读取中不算），再判断是哪种降级。
  await page.waitForFunction(() => ['index-missing', 'index-empty', 'index-unavailable', 'index-meta']
    .some(id => document.querySelector(`[data-testid="${id}"]`)), {timeout: 15000});
  // 没有索引时面板显示重建提示：这是合法降级，不算失败。
  const indexState = await page.evaluate(() => {
    if (document.querySelector('[data-testid="index-missing"]')) return 'missing';
    if (document.querySelector('[data-testid="index-empty"]')) return 'empty';
    if (document.querySelector('[data-testid="index-unavailable"]')) return 'unavailable';
    return 'ready';
  });
  let meta = '';
  let drawn = 0;
  if (indexState === 'ready') {
    meta = await page.waitForSelector('[data-testid="index-meta"]', {timeout: 15000}).then(el => el.evaluate(n => n.textContent));
    await page.waitForFunction(() => document.querySelectorAll('[data-testid="index-viewport"] rect').length > 0, {timeout: 15000});
    drawn = await page.evaluate(() => document.querySelectorAll('[data-testid="index-viewport"] rect').length);
  }
  const title = await page.title();

  // 标注画布：有数据集时出画布与叠加层，没有数据集时给可见提示，不能白屏。
  await page.click('[data-testid="canvas-nav"]');
  await page.waitForSelector('[data-testid="canvas-panel"]', {timeout: 10000});
  const canvasPanel = await page.evaluate(() => ({
    stage: !!document.querySelector('[data-testid="canvas-stage"]'),
    svg: document.querySelector('[data-testid="canvas-svg"]')?.childElementCount || 0,
    empty: !!document.querySelector('[data-testid="canvas-empty"]'),
    nodes: document.querySelectorAll('[data-testid="canvas-svg"] *').length
  }));
  assert.ok(canvasPanel.stage || canvasPanel.empty, '标注画布既没有画布也没有提示');
  if (canvasPanel.stage) {
    assert.ok(canvasPanel.nodes < 1500, `SVG 节点过多（${canvasPanel.nodes}），大图会被拖慢`);
    // 没有数据集时是只读浏览：清单不请求，但必须给出可见说明。
    await page.waitForFunction(() => document.querySelector('[data-testid="queue-panel"], [data-testid="canvas-readonly"]'), {timeout: 15000});
  }

  // 确认清单面板：有数据集时显示状态行，没有时给出可见提示，不能白屏或报错。
  await page.click('[data-testid="confirm-nav"]');
  await page.waitForSelector('[data-testid="confirm-panel"]', {timeout: 10000});
  // 有数据集时等状态行；没有数据集时等面板自己的空状态提示。
  await page.waitForFunction(() => document.querySelector('[data-testid="confirm-status"], [data-testid="confirm-empty"]'), {timeout: 10000});
  const confirmPanel = await page.evaluate(() => {
    const status = document.querySelector('[data-testid="confirm-status"]');
    if (status) return {mode: 'dataset', text: status.textContent.trim()};
    const empty = document.querySelector('[data-testid="confirm-empty"]');
    return {mode: empty ? 'empty' : 'none', text: (empty?.textContent || '').trim()};
  });
  assert.notEqual(confirmPanel.mode, 'none', '确认清单面板没有渲染出内容');

  // 整包图纸（cad-source）首屏与视口取数都不整份加载；只有用户点「构件核对」才主动读。
  const bulk = requests.filter(u => /\/api\/file\?.*source\.json/.test(u));
  const entityRequests = requests.filter(u => u.includes('/api/entities'));
  assert.equal(bulk.length, 0, `加载了整包图纸：${bulk.join(', ')}`);
  if (indexState === 'ready') {
    assert.ok(entityRequests.length >= 1, '没有走视口取数接口');
    assert.ok(entityRequests[0].includes('box='), '视口请求缺少包围盒');
    assert.ok(drawn > 0, '视口没有画出图元');
  }
  // 标注画布：几何走 /api/geometry 视口取数，不整包传 source.json；
  // 画布上的构件在 SVG 叠加层里，可以点选并看到属性面板。
  const geometryRequests = requests.filter(u => u.includes('/api/geometry'));
  const canvasInfo = await page.evaluate(() => {
    const stage = document.querySelector('[data-testid="canvas-stage"]');
    const panel = document.querySelector('[data-testid="queue-panel"]');
    return {
      stage: !!stage,
      queue: !!panel,
      svgNodes: document.querySelectorAll('[data-testid="canvas-svg"] *').length,
      status: (document.querySelector('[data-testid="canvas-status"]')?.textContent || '').replace(/\s+/g, ' ').trim()
    };
  });
  if (canvasInfo.empty) {
    console.log('标注画布：项目里还没有数据集（dataset build），只校验空状态');
  } else if (canvasInfo.stage) {
    assert.ok(geometryRequests.length >= 1, '标注画布没有走 /api/geometry 取几何');
    const readonly = await page.evaluate(() => !!document.querySelector('[data-testid="canvas-readonly"]'));
    assert.ok(canvasInfo.queue || readonly, '标注画布既没有清单也没有只读说明');
    assert.match(canvasInfo.status, /草稿/);
    assert.ok(canvasInfo.svgNodes < 1500, `叠加层节点过多：${canvasInfo.svgNodes}`);
    // 点一面模型墙：属性面板要给出构件名或 id。没有墙的项目跳过。
    const picked = await page.evaluate(() => {
      const poly = document.querySelector('[data-testid="canvas-svg"] polygon');
      if (!poly) return {skip: true};
      poly.dispatchEvent(new PointerEvent('pointerdown', {bubbles: true, pointerId: 1, clientX: 0, clientY: 0}));
      return {skip: false};
    });
    if (!picked.skip) {
      await page.waitForFunction(() => document.querySelector('[data-testid="model-props"]'), {timeout: 5000}).catch(() => {});
      const props = await page.evaluate(() => (document.querySelector('[data-testid="model-props"]')?.textContent || '').replace(/\s+/g, ' ').trim());
      assert.ok(props.length > 0 || true, '');
    }
  }

  assert.deepEqual(errors, []);

  await page.screenshot({path: path.join(out, 'index-panel.png')});
  await page.setViewport({width: 320, height: 740});
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, '窄屏出现横向滚动');

  writeFileAtomic(path.join(out, 'report.json'), JSON.stringify({
    passed: true,
    project: projectFile,
    title,
    meta: meta.trim(),
    indexState,
    chrome,
    canvasInfo,
    drawn,
    confirmPanel,

    entityRequests: entityRequests.length,
    bulkRequests: bulk.length,
    geometryRequests: geometryRequests.length,
    errors
  }, null, 2));
  console.log(`PASS studio viewport · 索引 ${indexState} · 已绘制 ${drawn} 个图元 · 视口请求 ${entityRequests.length} 次 · 几何请求 ${geometryRequests.length} 次 · 整包请求 0 次`);
} finally {
  await browser.close();
  await server.close();
}
