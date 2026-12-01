#!/usr/bin/env node
// 工作台端到端浏览器冒烟：首屏零整包、三阶段五模态零报错、单 WebGL、防挤压、终端实时联动与交付门禁。
//
// 用法：node src/checks/studio.mjs <project.json> [输出目录]
//   - 传入项目本身跑基础检查（首屏落点、标注画布 / 待核房况清单 / 几何索引、零整包）；
//   - 项目里带 data/designs 时再跑多模态、单 WebGL 与防挤压；
//   - 若仓库里存在 examples/design-sample，再在系统临时目录的副本上跑「终端提交新稿 → 界面自动跟进 →
//     定稿出图 → 导出交付包」的完整闭环（绝不写仓库示例目录）。
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import assert from 'node:assert/strict';
import {launch} from './browser.mjs';
import {writeFileAtomic} from '../store/atomic.mjs';

const FORBIDDEN_TERMS = ['轨道一', '轨道二', 'stale', 'superseded', 'rebase'];
const ROOT = path.resolve(new URL('../..', import.meta.url).pathname);
const DESIGN_SAMPLE = path.join(ROOT, 'examples/design-sample');

const projectFile = path.resolve(process.argv[2] || '');
if (!process.argv[2] || !fs.existsSync(projectFile)) {
  console.error('用法：node src/checks/studio.mjs <project.json> [输出目录]');
  process.exit(2);
}

const {startStudio} = await import('../server/studio.mjs');
const {runCapability} = await import('../capabilities/index.mjs');
const out = path.resolve(process.argv[3] || path.join(os.tmpdir(), 'studio-check'));
fs.mkdirSync(out, {recursive: true});

const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));
const scratchDirs = [];
const report = {project: projectFile, checks: {}, errors: []};

function copyProject(sourceProject, prefix) {
  const sourceDir = path.dirname(sourceProject);
  const base = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  scratchDirs.push(base);
  const dir = path.join(base, path.basename(sourceDir));
  fs.cpSync(sourceDir, dir, {recursive: true});
  return path.join(dir, path.basename(sourceProject));
}

// 打开标注画布会让服务端跑一次 annotation.queue（会写 .space 派生进度），
// 所以只要项目可能产生写入，就先复制到系统临时目录再冒烟，绝不污染仓库示例。
const sourceDirOfProject = path.dirname(projectFile);
const inRepo = projectFile.startsWith(ROOT + path.sep);
const writableProject = fs.existsSync(path.join(sourceDirOfProject, 'data', 'designs'))
  || fs.existsSync(path.join(sourceDirOfProject, 'data', 'datasets'));
const workProject = inRepo && writableProject ? copyProject(projectFile, 'studio-smoke-') : projectFile;
const hasDesigns = fs.existsSync(path.join(path.dirname(workProject), 'data', 'designs'));

// 首屏可能落在「方案设计」或「原始房况」：两种入口都等到，再判断后续分支。
async function waitForFirstScreen(page) {
  await page.waitForSelector('.lt-app', {timeout: 20000});
  await page.waitForFunction(() => (
    document.querySelector('[data-testid="plan2d-view"]')
    || document.querySelector('[data-testid="canvas-nav"]')
    || document.querySelector('.stage-placeholder')
  ), {timeout: 20000});
  await sleep(250);
}

async function readLanding(page) {
  return page.evaluate(() => ({
    mode: document.querySelector('.mode-btn.on')?.textContent.trim() || '',
    designMode: Boolean(document.querySelector('[data-testid="plan2d-view"]')),
    baselineNav: Boolean(document.querySelector('[data-testid="canvas-nav"]')),
    legacyChrome: document.querySelectorAll('aside nav, [data-testid^="cap-"]').length,
    planned: document.querySelectorAll('[data-testid^="planned-"]').length,
    forms: document.querySelectorAll('.form').length,
    modeButtons: ['mode-baseline', 'mode-design', 'mode-deliver'].map(id => Boolean(document.querySelector(`[data-testid="${id}"]`)))
  }));
}

async function layoutSnapshot(page) {
  return page.evaluate((terms) => {
    const clipped = [...document.querySelectorAll('.lt-app button, .lt-app .tag, .lt-app .nav-state')]
      .filter(el => el.getClientRects().length > 0)
      .filter(el => el.scrollWidth > el.clientWidth + 2)
      .map(el => (el.textContent || '').trim().slice(0, 24));
    const visibleText = [...document.querySelectorAll('.lt-app h1, .lt-app h2, .lt-app h3, .lt-app strong, .lt-app button, .lt-app .tag, .lt-app .sec-title')]
      .filter(el => el.getClientRects().length > 0)
      .map(el => (el.textContent || '').trim())
      .join(' ');
    return {
      overflowX: document.documentElement.scrollWidth - window.innerWidth,
      stageBarHeight: Math.round(document.querySelector('.stage-bar')?.getBoundingClientRect().height || 0),
      clipped,
      jargon: terms.filter(term => visibleText.includes(term))
    };
  }, FORBIDDEN_TERMS);
}

async function assertLayout(page, label) {
  const layout = await layoutSnapshot(page);
  assert.ok(layout.overflowX <= 0, `${label}：出现横向滚动（${layout.overflowX}px）`);
  assert.ok(layout.stageBarHeight > 0 && layout.stageBarHeight <= 56, `${label}：舞台顶条高度 ${layout.stageBarHeight}px，说明被挤成两行了`);
  assert.deepEqual(layout.clipped, [], `${label}：这些按钮/标签文字被裁切：${layout.clipped.join(' / ')}`);
  assert.deepEqual(layout.jargon, [], `${label}：界面出现底层工程术语：${layout.jargon.join(' / ')}`);
  return layout;
}

// ---------------------------------------------------------------------------
// 1. 基础项目：首屏落点、零整包、三个核对入口
// ---------------------------------------------------------------------------
await (async () => {
  const server = await startStudio({project: workProject, port: 0});
  const browser = await launch({viewport: {width: 1360, height: 860}});
  try {
    const page = await browser.newPage();
    const errors = [];
    const requests = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('request', request => requests.push(request.url()));

    await page.goto(server.url, {waitUntil: 'domcontentloaded'});
    await waitForFirstScreen(page);
    const landing = await readLanding(page);
    report.checks.landing = landing;
    assert.ok(landing.mode, '首屏没有落在任何一个工作阶段');
    assert.deepEqual(landing.modeButtons, [true, true, true], '顶栏缺少三阶段切换');
    assert.equal(landing.legacyChrome, 0, '工作台不应显示旧版能力侧栏');
    assert.equal(landing.planned, 0, '计划中的能力不应出现在工作台');
    assert.equal(landing.forms, 0, '能力表单不应出现在工作台');

    // 首屏零整包：只允许概览与视口取数，不允许把 source.json 整包拉下来。
    const initialBulk = requests.filter(url => /\/api\/file\?.*source\.json/.test(url));
    assert.deepEqual(initialBulk, [], `首屏请求了整包图纸：${initialBulk.join(', ')}`);

    if (!hasDesigns) {
      assert.ok(landing.baselineNav, '没有设计方案的项目应直接落在原始房况的标注画布入口');
    }

    // 原始房况：标注画布 / 待核房况清单 / 几何索引三个入口都要能用。
    await page.click('[data-testid="mode-baseline"]');
    await page.waitForSelector('[data-testid="canvas-nav"]', {timeout: 15000});
    await page.click('[data-testid="index-nav"]');
    await page.waitForSelector('[data-testid="index-panel"]', {timeout: 15000});
    await page.waitForFunction(() => ['index-missing', 'index-empty', 'index-unavailable', 'index-meta']
      .some(id => document.querySelector(`[data-testid="${id}"]`)), {timeout: 15000});
    const indexState = await page.evaluate(() => {
      if (document.querySelector('[data-testid="index-missing"]')) return 'missing';
      if (document.querySelector('[data-testid="index-empty"]')) return 'empty';
      if (document.querySelector('[data-testid="index-unavailable"]')) return 'unavailable';
      return 'ready';
    });
    let drawn = 0;
    if (indexState === 'ready') {
      await page.waitForFunction(() => document.querySelectorAll('[data-testid="index-viewport"] rect').length > 0, {timeout: 15000});
      drawn = await page.evaluate(() => document.querySelectorAll('[data-testid="index-viewport"] rect').length);
    }

    await page.click('[data-testid="confirm-nav"]');
    await page.waitForSelector('[data-testid="confirm-panel"]', {timeout: 15000});
    await page.waitForFunction(() => document.querySelector('[data-testid="confirm-status"], [data-testid="confirm-empty"]'), {timeout: 15000});
    const confirmMode = await page.evaluate(() => (
      document.querySelector('[data-testid="confirm-status"]') ? 'dataset'
        : document.querySelector('[data-testid="confirm-empty"]') ? 'empty' : 'none'
    ));
    assert.notEqual(confirmMode, 'none', '待核房况清单没有渲染出内容');

    await page.click('[data-testid="canvas-nav"]');
    await page.waitForSelector('[data-testid="canvas-panel"]', {timeout: 15000});
    // 有数据集的项目要等画布真的把图元画出来，再判断走没走视口取数。
    await page.waitForFunction(() => (
      document.querySelector('[data-testid="canvas-empty"]')
      || (document.querySelector('[data-testid="canvas-svg"]')?.childElementCount || 0) > 0
    ), {timeout: 15000}).catch(() => {});
    await sleep(300);
    const canvas = await page.evaluate(() => ({
      stage: Boolean(document.querySelector('[data-testid="canvas-stage"]')),
      empty: Boolean(document.querySelector('[data-testid="canvas-empty"]')),
      nodes: document.querySelectorAll('[data-testid="canvas-svg"] *').length
    }));
    assert.ok(canvas.stage || canvas.empty, '标注画布既没有画布也没有提示');
    if (canvas.stage) assert.ok(canvas.nodes < 1500, `标注画布叠加层节点过多（${canvas.nodes}）`);

    const geometryRequests = requests.filter(url => url.includes('/api/geometry'));
    const bulk = requests.filter(url => /\/api\/file\?.*source\.json/.test(url));
    assert.equal(bulk.length, 0, `加载了整包图纸：${bulk.join(', ')}`);
    if (indexState === 'ready') {
      const entityRequests = requests.filter(url => url.includes('/api/entities') && url.includes('box='));
      assert.ok(entityRequests.length >= 1, '几何索引没有走视口取数接口');
    }

    await assertLayout(page, '1360 原始房况');
    await page.screenshot({path: path.join(out, 'baseline-1360.png')});

    report.checks.baseline = {indexState, drawn, confirmMode, canvas, geometryRequests: geometryRequests.length, bulk: bulk.length};
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
    await server.close();
  }
  return true;
})();

// ---------------------------------------------------------------------------
// 2. 设计项目：五模态、单 WebGL、双视口防挤压
// ---------------------------------------------------------------------------
if (hasDesigns) {
  const server = await startStudio({project: workProject, port: 0});
  const browser = await launch({viewport: {width: 1360, height: 860}});
  try {
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(server.url, {waitUntil: 'domcontentloaded'});
    await page.waitForSelector('[data-testid="plan2d-view"]', {timeout: 20000});
    await sleep(300);

    const webglCounts = {};
    for (const modality of ['plan2d', 'stage3d', 'split', 'compare', 'sheets']) {
      await page.click(`[data-testid="modality-${modality}"]`, {timeout: 15000});
      await sleep(900);
      webglCounts[modality] = await page.evaluate(() => document.querySelectorAll('canvas[data-webgl="stage3d"]').length);
      assert.ok(webglCounts[modality] <= 1, `${modality}：出现 ${webglCounts[modality]} 个 WebGL 舞台`);
      const expecting = {
        plan2d: '[data-testid="plan2d-view"]',
        stage3d: '.stage3d-view',
        split: '.split-sync-view',
        compare: '.compare-view',
        sheets: '.sheet-viewer, .geometry-lock-view'
      }[modality];
      await page.waitForSelector(expecting, {timeout: 20000});
    }
    // 三维 → 二三维 → 平面 连续切换后仍只有一个 WebGL 上下文
    await page.click('[data-testid="modality-stage3d"]', {timeout: 15000});
    await sleep(500);
    await page.click('[data-testid="modality-split"]', {timeout: 15000});
    await sleep(500);
    await page.click('[data-testid="modality-plan2d"]', {timeout: 15000});
    await sleep(500);
    const webglAfterRoundTrip = await page.evaluate(() => document.querySelectorAll('canvas[data-webgl="stage3d"]').length);
    assert.ok(webglAfterRoundTrip <= 1, `模态往返后出现 ${webglAfterRoundTrip} 个 WebGL 舞台`);

    // 对比模态：两侧必须是不同的稿次（左右各一份平面）
    await page.click('[data-testid="modality-compare"]', {timeout: 15000});
    await page.waitForSelector('.compare-view', {timeout: 20000});
    await sleep(600);
    const compare = await page.evaluate(() => ({
      panes: document.querySelectorAll('[data-testid="plan2d-view"]').length,
      labels: [...document.querySelectorAll('.compare-view strong')].map(el => el.textContent.trim()).slice(0, 4),
      table: (document.querySelector('.compare-table')?.innerText || '').replace(/\s+/g, ' ').slice(0, 900),
      rows: document.querySelectorAll('.compare-table tbody tr').length
    }));
    assert.ok(compare.panes >= 2, `对比视图只画出 ${compare.panes} 份平面`);
    assert.match(compare.table, /拆掉的墙|新砌的墙/, '对比表没有拿到两稿差异（/api/diff 未生效）');
    assert.ok(compare.rows >= 2, '对比表没有列出差异条目');
    await page.click('[data-testid="modality-plan2d"]', {timeout: 15000});
    await sleep(400);

    await assertLayout(page, '1360 方案设计');
    await page.screenshot({path: path.join(out, 'design-1360.png')});

    await page.setViewport({width: 1200, height: 800});
    await sleep(700);
    await assertLayout(page, '1200 方案设计');
    await page.screenshot({path: path.join(out, 'design-1200.png')});

    // 三阶段切到出图交付，再回方案设计
    await page.click('[data-testid="mode-deliver"]', {timeout: 15000});
    await page.waitForSelector('[data-testid="export-bundle"]', {timeout: 15000});
    await page.click('[data-testid="mode-design"]', {timeout: 15000});
    await page.waitForSelector('[data-testid="plan2d-view"]', {timeout: 15000});

    assert.deepEqual(errors, [], `切换过程中出现页面报错：${errors.join(' | ')}`);
    report.checks.design = {webglCounts, webglAfterRoundTrip, compare};
  } finally {
    await browser.close();
    await server.close();
  }
}

// ---------------------------------------------------------------------------
// 3. 终端实时联动 + 交付门禁闭环（只在 design-sample 的临时副本上跑）
// ---------------------------------------------------------------------------
const sampleAvailable = fs.existsSync(path.join(DESIGN_SAMPLE, 'project.json'));
const flowProject = hasDesigns
  ? workProject
  : (sampleAvailable ? copyProject(path.join(DESIGN_SAMPLE, 'project.json'), 'studio-flow-') : '');

if (flowProject) {
  const tmp = path.dirname(flowProject);

  const server = await startStudio({project: flowProject, port: 0});
  const browser = await launch({viewport: {width: 1360, height: 860}});
  try {
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(server.url, {waitUntil: 'domcontentloaded'});
    await page.waitForSelector('[data-testid="plan2d-view"]', {timeout: 20000});
    await page.waitForFunction(() => document.querySelector('[data-testid="sse-state"]')?.textContent.includes('终端实时连接'), {timeout: 15000});

    // 交付前：未定稿时导出按钮必须是禁用的
    await page.click('[data-testid="mode-deliver"]', {timeout: 15000});
    await page.waitForSelector('[data-testid="export-bundle"]', {timeout: 15000});
    const beforeGate = await page.evaluate(() => ({
      disabled: document.querySelector('[data-testid="export-bundle"]')?.disabled,
      blockers: [...document.querySelectorAll('.gate-blocker')].map(el => el.textContent.trim())
    }));
    assert.equal(beforeGate.disabled, true, '未定稿时「导出离线交付包」应保持禁用');
    // 缺项提示只讲大白话：不允许出现方案 id、版本号或状态枚举。
    const rawBlocker = beforeGate.blockers.find(line => /scheme-|#\d{3}|\b(draft|confirmed|stale|superseded|unknown)\b/.test(line));
    assert.equal(rawBlocker, undefined, `交付看板缺少项露出了内部写法：${rawBlocker}`);
    await page.click('[data-testid="mode-design"]', {timeout: 15000});

    // 终端提交一稿：界面应通过 SSE 自动跟进到新稿次
    const versionsDir = path.join(tmp, 'data/designs/scheme-a/versions');
    const before = fs.readdirSync(versionsDir).filter(name => /^\d+\.json$/.test(name)).length;
    const baseVersion = JSON.parse(fs.readFileSync(path.join(versionsDir, String(before).padStart(3, '0') + '.json'), 'utf8'));
    const payload = structuredClone(baseVersion.payload || {});
    payload.furniture = [...(payload.furniture || []), {
      id: 'D-F09',
      op: 'add',
      floor: 'ground',
      kind: 'desk',
      label: '书桌',
      bounds: [1200, 1200, 2400, 1800],
      heightMm: 750,
      basis: '冒烟补一张书桌'
    }];
    const patched = await runCapability({
      project: flowProject,
      capability: 'design.patch',
      params: {scheme: 'scheme-a', payload, parentSeq: baseVersion.seq, note: '冒烟补一张书桌'}
    });
    const newSeq = patched?.data?.seq;
    assert.ok(Number.isInteger(newSeq) && newSeq > baseVersion.seq, '终端没有提交出新的稿次');

    await page.waitForFunction(
      (seq) => Boolean(document.querySelector(`[data-testid="version-${seq}"]`)),
      {timeout: 20000},
      newSeq
    );
    await page.waitForFunction(
      () => document.querySelector('.ver-card.on')?.getAttribute('data-testid')?.startsWith('version-'),
      {timeout: 20000}
    );
    const afterPatch = await page.evaluate(() => ({
      active: document.querySelector('.ver-card.on')?.getAttribute('data-testid') || '',
      commitLabel: document.querySelector('[data-testid="btn-edit"]')?.textContent.trim() || '',
      notice: Boolean(document.querySelector('.stage-notice'))
    }));
    assert.equal(afterPatch.active, `version-${newSeq}`, `界面没有通过 SSE 跟到第 ${newSeq} 稿（当前 ${afterPatch.active}）`);
    assert.equal(afterPatch.notice, false, '跟随模式自动跟进时不应弹出并发冲突横幅');

    // 定稿 + 出图：都走真实能力，界面由 SSE 刷新
    await runCapability({project: flowProject, capability: 'design.confirm', params: {scheme: 'scheme-a', seq: newSeq}});
    await runCapability({project: flowProject, capability: 'doc.wall-demolition', params: {scheme: 'scheme-a', seq: newSeq}});
    await runCapability({project: flowProject, capability: 'render.colorplan', params: {scheme: 'scheme-a', seq: newSeq}});

    await page.waitForFunction(() => document.querySelector('[data-testid="stage-version-tag"]')?.textContent.includes('已定稿'), {timeout: 20000});

    await page.click('[data-testid="mode-deliver"]', {timeout: 15000});
    await page.waitForSelector('[data-testid="export-bundle"]', {timeout: 15000});
    await page.waitForFunction(() => document.querySelector('[data-testid="export-bundle"]')?.disabled === false, {timeout: 20000});
    const gates = await page.evaluate(() => ({
      rows: document.querySelectorAll('.gate-row').length,
      exportEnabled: document.querySelector('[data-testid="export-bundle"]')?.disabled === false,
      snapshotEnabled: document.querySelector('[data-testid="export-snapshot"]')?.disabled === false
    }));
    assert.equal(gates.rows, 3, '交付清点应有三项达标核对');
    assert.equal(gates.exportEnabled, true, '定稿并出图后「导出离线交付包」应可用');

    // 真的点一次导出：交付包落到副本项目的 output/bundle 下
    await page.click('[data-testid="export-bundle"]', {timeout: 15000});
    await page.waitForFunction(() => {
      const cells = [...document.querySelectorAll('.data-tb tbody tr')];
      const row = cells.find(tr => (tr.textContent || '').includes('离线可双击打开的交付包'));
      return Boolean(row) && (row.textContent || '').includes('已打包');
    }, {timeout: 30000});
    const bundleRoot = path.join(tmp, 'output/bundle');
    const bundles = fs.existsSync(bundleRoot) ? fs.readdirSync(bundleRoot) : [];
    assert.ok(bundles.length >= 1, '导出后 output/bundle 下没有生成交付包');

    await page.screenshot({path: path.join(out, 'deliver-flow.png')});
    await assertLayout(page, '1360 出图交付');
    assert.deepEqual(errors, [], `交付闭环出现页面报错：${errors.join(' | ')}`);

    report.checks.flow = {newSeq, gates, bundles, afterPatch, blockers: beforeGate.blockers};
  } finally {
    await browser.close();
    await server.close();
  }
}

// ---------------------------------------------------------------------------
// 4. 收尾：窄屏不横向滚动 + 写报告
// ---------------------------------------------------------------------------
{
  const server = await startStudio({project: workProject, port: 0});
  const browser = await launch({viewport: {width: 320, height: 740}});
  try {
    const page = await browser.newPage();
    await page.goto(server.url, {waitUntil: 'domcontentloaded'});
    await waitForFirstScreen(page);
    const narrow = await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
    assert.equal(narrow, true, '窄屏出现横向滚动');
    report.checks.narrow = {passed: narrow};
  } finally {
    await browser.close();
    await server.close();
  }
}

if (!process.env.KEEP_STUDIO_SMOKE_TMP) {
  for (const dir of scratchDirs) {
    try { fs.rmSync(dir, {recursive: true, force: true}); } catch {}
  }
}

writeFileAtomic(path.join(out, 'report.json'), JSON.stringify({passed: true, ...report}, null, 2));
console.log(
  `PASS studio end-to-end · 落点 ${report.checks.landing?.mode} · 索引 ${report.checks.baseline?.indexState ?? '-'} · `
  + `五模态 ${report.checks.design ? Object.keys(report.checks.design.webglCounts).join('/') : '跳过'} · `
  + `实时联动 ${report.checks.flow ? `第 ${report.checks.flow.newSeq} 稿 + 交付包 ${report.checks.flow.bundles.join(',')}` : '跳过'}`
);
