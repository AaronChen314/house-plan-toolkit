import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {performance} from 'node:perf_hooks';

import {
  modeLabel,
  modalityLabel,
  statusLabel,
  datasetStatusLabel,
  actorLabel,
  structureLabel,
  riskLabel,
  versionLabel,
  errorGuidance,
  plainRebaseSummary
} from '../src/studio/app/core/copy.js';
import {parseHash, formatHash, defaultRoute} from '../src/studio/app/core/route.js';
import {
  MAX_UNDO,
  createDraft,
  applyDraftChange,
  undoDraft,
  redoDraft,
  isDraftDirty,
  checkDraftConflict
} from '../src/studio/app/core/draft.js';
import {
  createInitialState,
  studioReducer,
  createStudioStore,
  selectors,
  selectActiveScheme,
  selectActiveVersion,
  selectWorkingPayload,
  selectWorkingModel,
  selectNewerSurveyDataset,
  selectNextStep
} from '../src/studio/app/core/store.js';
import {getJson, runAction, fileUrl} from '../src/studio/app/core/transport.js';
import {connectProjectStream} from '../src/studio/app/core/stream.js';
import {UI_COMMANDS, resolveCommand, cliRecipeFor, cliRecipesForVersion} from '../src/studio/app/core/commands.js';
import {resolveTargetBounds} from '../src/studio/app/core/locate.js';
import {
  toleranceForScale,
  hitTestPlan,
  cycleCandidate,
  boxSelectPlan
} from '../src/studio/app/views/shared/pick.js';

const sampleModel = JSON.parse(
  fs.readFileSync(new URL('../examples/design-sample/data/datasets/d1/model.json', import.meta.url), 'utf8')
);
const sampleV2 = JSON.parse(
  fs.readFileSync(new URL('../examples/design-sample/data/designs/scheme-a/versions/002.json', import.meta.url), 'utf8')
);

const FORBIDDEN_TERMS = ['dataset', 'stale', 'superseded', 'rebase', '轨道', 'g1', 'g2', 'g3', 'g4'];

function assertPlainChinese(text, context) {
  const lower = String(text ?? '').toLowerCase();
  for (const term of FORBIDDEN_TERMS) {
    assert.equal(
      lower.includes(term),
      false,
      `${context} 不应包含底层工程术语 "${term}"，实际输出：${text}`
    );
  }
}

// ============================================================================
// 1. copy.js：大白话映射字典与术语禁令
// ============================================================================

test('copy.js: 枚举文案映射准确且不含任何底层工程术语', () => {
  assert.equal(modeLabel('baseline'), '原始房况');
  assert.equal(modeLabel('design'), '方案设计');
  assert.equal(modeLabel('deliver'), '出图交付');

  assert.equal(modalityLabel('plan2d'), '平面');
  assert.equal(modalityLabel('stage3d'), '三维');
  assert.equal(modalityLabel('split'), '二三维');
  assert.equal(modalityLabel('compare'), '对比');
  assert.equal(modalityLabel('sheets'), '图纸·效果图');

  assert.equal(statusLabel('draft'), '推敲中');
  assert.equal(statusLabel('confirmed'), '已定稿');
  assert.equal(statusLabel('stale'), '底图有变·待核对');
  assert.equal(statusLabel('superseded'), '历史旧稿');

  assert.equal(actorLabel('agent:floor-plan-design'), 'AI 生成');
  assert.equal(actorLabel('cli'), '终端命令');
  assert.equal(actorLabel('human:designer'), '设计师');
  assert.equal(actorLabel('studio'), '设计师');

  assert.equal(structureLabel('load-bearing'), '承重墙（严禁拆改）');
  assert.equal(structureLabel('exterior'), '建筑外墙（不可拆）');
  assert.equal(structureLabel('partition'), '非承重隔墙（可拆改）');
  assert.equal(structureLabel('new'), '本方案新砌隔墙');
  assert.equal(structureLabel('unknown'), '待现场核实是否承重');

  assert.equal(riskLabel('structural'), '隔墙拆砌与门洞');
  assert.equal(riskLabel('configurable'), '家具与房间调整');
  assert.equal(riskLabel('presentation'), '视角与表现调整');
  assert.equal(riskLabel('none'), '未做拆改');

  assert.equal(versionLabel(3), '第 3 稿');
  assert.equal(versionLabel('latest'), '最新稿');

  const allLabels = [
    ...['baseline', 'design', 'deliver'].map(modeLabel),
    ...['plan2d', 'stage3d', 'split', 'compare', 'sheets'].map(modalityLabel),
    ...['draft', 'confirmed', 'stale', 'superseded'].map(statusLabel),
    ...['draft', 'confirmed', 'stale', 'superseded'].map(datasetStatusLabel),
    ...['agent:cad', 'cli', 'human'].map(actorLabel),
    ...['load-bearing', 'exterior', 'partition', 'new', 'unknown'].map(structureLabel),
    ...['structural', 'configurable', 'presentation', 'none'].map(riskLabel),
    versionLabel(1),
    versionLabel(12)
  ];
  for (const label of allLabels) assertPlainChinese(label, '标签');

  const errorCodes = [
    'E_STORE_CONFLICT',
    'E_STORE_BUSY',
    'E_DATA_RULE',
    'E_DATA_CONFIRM_REQUIRED',
    'E_DATA_REFERENCE',
    'E_EXEC_DEPENDENCY',
    'E_EXEC_NOT_IMPLEMENTED',
    'E_UNKNOWN'
  ];
  for (const code of errorCodes) {
    const g = errorGuidance({code, message: 'raw dataset stale rebase error'});
    assert.ok(g.title && g.detail && g.actionLabel && g.actionKind);
    assertPlainChinese(g.title, `${code}.title`);
    assertPlainChinese(g.detail, `${code}.detail`);
    assertPlainChinese(g.actionLabel, `${code}.actionLabel`);
    assertPlainChinese(g.actionKind, `${code}.actionKind`);
  }

  const rebaseSummary = plainRebaseSummary({
    fromDataset: 'd1',
    toDataset: 'd2',
    applied: [{kind: 'wall', target: 'H8'}, {kind: 'furniture', target: 'D-F01'}],
    rejected: [{kind: 'wall', target: 'H9', reason: '未找到墙体 H9，可能已被上游数据集移除'}]
  });
  assert.match(rebaseSummary.headline, /1 处改动/);
  assert.match(rebaseSummary.keptText, /2 处/);
  assert.equal(rebaseSummary.adjustedItems.length, 1);
  assert.match(rebaseSummary.adjustedItems[0].text, /H9/);
  assert.match(rebaseSummary.adjustedItems[0].text, /新实测底图中已变化/);
  assertPlainChinese(rebaseSummary.headline, 'rebaseSummary.headline');
  assertPlainChinese(rebaseSummary.keptText, 'rebaseSummary.keptText');
  assertPlainChinese(rebaseSummary.adjustedItems[0].text, 'rebaseSummary.adjustedItems[0]');
});

// ============================================================================
// 2. route.js：四种路由双向编解码恒等与脏输入降级
// ============================================================================

test('route.js: 四种路由双向编解码恒等，脏输入安全降级', () => {
  const canonicalHashes = [
    '#/baseline/d1/canvas',
    '#/baseline/d1/confirm',
    '#/baseline/d2/index',
    '#/design/scheme-a/2/plan2d',
    '#/design/scheme-a/latest/split?floor=ground',
    '#/design/scheme-a/3/stage3d?floor=upper',
    '#/design/scheme-a/2/sheets',
    '#/design/scheme-a/2/compare/scheme-b/1',
    '#/design/scheme-a/2/compare/scheme-b/latest?floor=ground',
    '#/deliver/scheme-a/2',
    '#/deliver/scheme-b/latest'
  ];

  for (const hash of canonicalHashes) {
    const parsed = parseHash(hash);
    assert.equal(formatHash(parsed), hash, `双向编解码应恒等：${hash}`);
    assert.deepEqual(parseHash(formatHash(parsed)), parsed);
  }

  // 省略子视图与模态时补默认值
  assert.deepEqual(parseHash('#/baseline/d1'), {workMode: 'baseline', dataset: 'd1', subview: 'canvas'});
  assert.deepEqual(parseHash('#/design/scheme-a/4'), {
    workMode: 'design',
    scheme: 'scheme-a',
    seq: 4,
    modality: 'plan2d',
    floor: null
  });

  // 空与脏输入安全回退
  const fallback = defaultRoute();
  assert.deepEqual(fallback, {workMode: 'design', scheme: null, seq: null, modality: 'plan2d', floor: null});
  const dirtyInputs = [
    '',
    '   ',
    null,
    undefined,
    '#',
    '#/',
    '#/unknown/path',
    '#/baseline',
    '#/baseline/d1/illegal',
    '#/design/scheme-a/0/plan2d',
    '#/design/scheme-a/-2/plan2d',
    '#/design/scheme-a/abc/plan2d',
    '#/design/scheme-a/2/invalidModality',
    '#/design/scheme-a/2/compare/scheme-b/0',
    '#/deliver/scheme-a/0',
    '#/design/%E0%A4%A/1/plan2d'
  ];
  for (const raw of dirtyInputs) {
    assert.deepEqual(parseHash(raw), fallback, `非法输入应安全回退：${String(raw)}`);
  }
});

// ============================================================================
// 3. draft.js：修改、50 步撤销上限、重做、判重与基准锁冲突
// ============================================================================

test('draft.js: 50 步撤销上限、重做、无改动判重与三元基准冲突检测', () => {
  const baseHash = {datasetHash: 'ds-1', modelHash: 'm-1', payloadHash: 'p-1'};
  let draft = createDraft({
    scheme: 'scheme-a',
    parentSeq: 1,
    datasetId: 'd1',
    baseHash,
    initialPayload: null
  });

  assert.equal(isDraftDirty(draft, null), false);

  // 仅写入 action: 'keep' 规范化后与空 payload 等价，不应标脏也不污染撤销栈
  const sameDraft = applyDraftChange(draft, {
    walls: [{handle: 'H8', action: 'keep'}]
  });
  assert.equal(sameDraft, draft);
  assert.equal(isDraftDirty(sameDraft, null), false);
  assert.equal(sameDraft.undoStack.length, 0);

  // 连续写入 60 步，验证 MAX_UNDO = 50 上限
  assert.equal(MAX_UNDO, 50);
  for (let i = 1; i <= 60; i += 1) {
    draft = applyDraftChange(draft, (p) => {
      p.rooms = [{id: 'R1', name: `客厅方案${i}`, use: 'living'}];
    });
  }
  assert.equal(draft.undoStack.length, 50);
  assert.equal(draft.redoStack.length, 0);
  assert.equal(draft.payload.rooms[0].name, '客厅方案60');
  assert.equal(isDraftDirty(draft, null), true);

  // 撤销 2 步再重做 1 步
  draft = undoDraft(draft);
  assert.equal(draft.payload.rooms[0].name, '客厅方案59');
  draft = undoDraft(draft);
  assert.equal(draft.payload.rooms[0].name, '客厅方案58');
  assert.equal(draft.redoStack.length, 2);

  draft = redoDraft(draft);
  assert.equal(draft.payload.rooms[0].name, '客厅方案59');
  assert.equal(draft.redoStack.length, 1);

  // 撤销后再修改新内容应清空 redoStack
  draft = applyDraftChange(draft, (p) => {
    p.rooms = [{id: 'R1', name: '新分支房间', use: 'living'}];
  });
  assert.equal(draft.redoStack.length, 0);

  // 连续撤销到顶不抛错且停在最早保留快照
  let count = 0;
  while (draft.undoStack.length > 0) {
    draft = undoDraft(draft);
    count += 1;
  }
  assert.equal(count, 50);
  assert.equal(undoDraft(draft), draft);

  // 基准锁冲突检测
  assert.deepEqual(checkDraftConflict(draft, baseHash), {conflict: false, changedFields: []});
  assert.deepEqual(
    checkDraftConflict(draft, {datasetHash: 'ds-2', modelHash: 'm-1', payloadHash: 'p-2'}),
    {conflict: true, changedFields: ['datasetHash', 'payloadHash']}
  );
});

// ============================================================================
// 4. store.js：四档状态机、Follow CLI 协同与草稿绝对保护
// ============================================================================

test('store.js: 查看态 Follow CLI 自动推进与关闭跟随时不切走历史稿', () => {
  const store = createStudioStore(createInitialState('#/design/scheme-a/1/plan2d'));
  let notifications = 0;
  const unsub = store.subscribe(() => { notifications += 1; });

  // 查看态 + followCli=true：收到外部新版本事件自动推进并记录 pulseHandles
  store.dispatch({
    type: 'runtime/storeEvent',
    event: {
      schema: 'space-events/v1',
      seq: 21,
      type: 'write',
      mode: 'data',
      op: 'design.patch',
      path: 'data/designs/scheme-a/versions/003.json',
      actor: 'agent:floor-plan-design',
      handles: ['H8', 'D-W01']
    }
  });

  let s = store.getState();
  assert.equal(notifications, 1);
  assert.equal(s.remote.needsRefresh, true);
  assert.equal(s.route.seq, 3);
  assert.deepEqual(s.runtime.pulseHandles, ['H8', 'D-W01']);
  assert.equal(s.runtime.latestEventSeq, 21);

  // 切回历史稿并关闭 Follow CLI
  store.dispatch({type: 'route/change', hash: '#/design/scheme-a/1/plan2d'});
  store.dispatch({type: 'runtime/followToggle', value: false});
  store.dispatch({
    type: 'runtime/storeEvent',
    event: {
      schema: 'space-events/v1',
      seq: 22,
      type: 'write',
      mode: 'data',
      op: 'design.patch',
      path: 'data/designs/scheme-a/versions/004.json',
      actor: 'cli',
      handles: ['D-F01']
    }
  });

  s = store.getState();
  assert.equal(s.route.seq, 1, '关闭跟随时不应强切正在查看的历史稿');
  assert.equal(s.remote.needsRefresh, true);
  assert.equal(s.runtime.upstreamNotice?.kind, 'newVersion');
  assert.equal(s.runtime.upstreamNotice?.seq, 4);

  unsub();
});

test('store.js: 草稿态有改动时收到外部 CLI 更新，草稿分毫不损且写入 upstreamNotice', () => {
  const store = createStudioStore(createInitialState('#/design/scheme-a/2/plan2d'));
  store.dispatch({
    type: 'remote/designLoaded',
    data: {
      design: {scheme: 'scheme-a', dataset: 'd1'},
      version: sampleV2,
      baseHash: {datasetHash: 'ds-1', modelHash: 'm-1', payloadHash: 'p-2'}
    }
  });
  store.dispatch({type: 'remote/baseModelLoaded', data: sampleModel});
  store.dispatch({type: 'draft/enter'});
  store.dispatch({
    type: 'draft/mutate',
    mutator: (p) => {
      p.rooms = [{id: 'R2', name: '开放式大客厅', use: 'living'}];
    }
  });

  const draftSnapshotBefore = structuredClone(store.getState().draft);
  const routeBefore = structuredClone(store.getState().route);

  // 外部 Agent 并发写入第 3 稿
  const cliEvent = {
    schema: 'space-events/v1',
    seq: 88,
    type: 'write',
    mode: 'data',
    op: 'design.patch',
    path: 'data/designs/scheme-a/versions/003.json',
    actor: 'agent:floor-plan-design',
    handles: ['H9']
  };
  store.dispatch({type: 'runtime/storeEvent', event: cliEvent});

  const after = store.getState();
  assert.deepEqual(after.draft, draftSnapshotBefore, '外部事件绝不能修改或清空本地草稿');
  assert.deepEqual(after.route, routeBefore, '草稿保护期绝不能强切当前路由');
  assert.equal(after.runtime.upstreamNotice?.kind, 'conflict');
  assert.deepEqual(after.runtime.upstreamNotice?.event, cliEvent);

  // selectWorkingModel 在草稿态实时调用 mergeDesign
  const liveModel = selectWorkingModel(after);
  const r2 = liveModel.floors[0].rooms.find(r => r.id === 'R2');
  const h8 = liveModel.floors[0].walls.find(w => w.handle === 'H8');
  assert.equal(r2?.name, '开放式大客厅');
  assert.equal(h8?.demolition, true);

  // 下一步建议为大白话且不含禁用词
  const next = selectNextStep(after);
  assert.equal(next.actionId, 'draft.rebaseToLatest');
  assertPlainChinese(`${next.label} ${next.title} ${next.desc} ${next.actionLabel}`, 'selectNextStep(conflict)');

  // 变基到最新稿后保留手头改动并清除冲突横幅
  store.dispatch({
    type: 'draft/rebaseToLatest',
    parentSeq: 3,
    baseHash: {datasetHash: 'ds-1', modelHash: 'm-1', payloadHash: 'p-3'}
  });
  const rebased = store.getState();
  assert.equal(rebased.draft.parentSeq, 3);
  assert.equal(rebased.draft.payload.rooms.find(r => r.id === 'R2')?.name, '开放式大客厅');
  assert.equal(rebased.runtime.upstreamNotice, null);
});

test('store.js: selectors 覆盖方案/版本选择、新复测底图检测与大白话下一步建议', () => {
  let state = createInitialState('#/design/scheme-a/2/plan2d');
  state = studioReducer(state, {
    type: 'remote/designsLoaded',
    data: {
      datasets: [
        {id: 'd1', status: 'confirmed', createdAt: '2026-01-01T00:00:00.000Z'},
        {id: 'd2', status: 'draft', createdAt: '2026-01-10T00:00:00.000Z'}
      ],
      schemes: [
        {
          scheme: 'scheme-a',
          dataset: 'd1',
          versions: [
            {seq: 1, status: 'confirmed'},
            {seq: 2, status: 'draft'}
          ]
        }
      ]
    }
  });
  state = studioReducer(state, {
    type: 'remote/designLoaded',
    data: {
      design: {scheme: 'scheme-a', dataset: 'd1'},
      version: sampleV2,
      checks: {passed: true, issues: []},
      gate: {confirmable: true, deliverable: false}
    }
  });

  assert.equal(selectActiveScheme(state)?.scheme, 'scheme-a');
  assert.equal(selectActiveVersion(state)?.seq, 2);
  assert.equal(selectWorkingPayload(state)?.walls?.[0]?.handle, 'H8');
  assert.equal(selectNewerSurveyDataset(state)?.id, 'd2');

  const step = selectors.selectNextStep(state);
  assert.equal(step.actionId, 'design.openRebase');
  assertPlainChinese(`${step.label} ${step.title} ${step.desc} ${step.actionLabel}`, 'selectNextStep(newerSurvey)');

  // 作业进度帧与写锁状态更新
  state = studioReducer(state, {type: 'runtime/lockChanged', lock: {locked: true, pid: 1234, at: '2026-01-06T09:00:00Z'}});
  assert.equal(state.runtime.lock.locked, true);
  state = studioReducer(state, {
    type: 'runtime/jobFrame',
    frame: {
      jobId: 'j1',
      capability: 'render.colorplan',
      state: 'running',
      percent: 60,
      step: '渲染彩平',
      preview: {kind: 'svg', path: 'output/render/colorplan/scheme-a-002.svg'}
    }
  });
  assert.equal(state.runtime.activeJob?.percent, 60);
  assert.equal(state.runtime.previews.length, 1);
  state = studioReducer(state, {
    type: 'runtime/jobFrame',
    frame: {jobId: 'j1', capability: 'render.colorplan', state: 'done', percent: 100}
  });
  assert.equal(state.runtime.activeJob, null);
});

// ============================================================================
// 5. transport.js / stream.js / commands.js / locate.js
// ============================================================================

test('transport.js & stream.js: 统一 /api/run 通道与 SSE 四类事件监听', async () => {
  assert.equal(fileUrl('a/project.json', 'output/doc/a.svg'), '/api/file?project=a%2Fproject.json&path=output%2Fdoc%2Fa.svg');

  const calls = [];
  const mockFetch = async (url, init) => {
    calls.push({url, init});
    if (url === '/api/designs?project=p') {
      return {ok: true, status: 200, json: async () => ({schemes: []})};
    }
    if (url === '/api/run') {
      const body = JSON.parse(init.body);
      if (body.capability === 'fail.cap') {
        return {ok: false, status: 409, json: async () => ({ok: false, error: {code: 'E_STORE_CONFLICT', message: '冲突'}})};
      }
      return {ok: true, status: 200, json: async () => ({ok: true, capability: body.capability, summary: '完成'})};
    }
    return {ok: false, status: 404, json: async () => ({error: 'not found'})};
  };

  const designs = await getJson('/api/designs?project=p', {fetchImpl: mockFetch});
  assert.deepEqual(designs, {schemes: []});

  const res = await runAction('p/project.json', 'design.confirm', {scheme: 'a', seq: 2}, {fetchImpl: mockFetch});
  assert.equal(res.ok, true);
  assert.equal(calls[1].url, '/api/run');
  assert.equal(calls[1].init.method, 'POST');
  assert.deepEqual(JSON.parse(calls[1].init.body), {
    project: 'p/project.json',
    capability: 'design.confirm',
    params: {scheme: 'a', seq: 2}
  });

  await assert.rejects(
    () => runAction('p/project.json', 'fail.cap', {}, {fetchImpl: mockFetch}),
    (err) => err.code === 'E_STORE_CONFLICT' && err.status === 409
  );

  // Mock EventSource 测试 SSE 监听与断线清理
  let instance = null;
  class FakeEventSource {
    constructor(url) {
      this.url = url;
      this.listeners = new Map();
      this.closed = false;
      instance = this;
    }
    addEventListener(type, fn) {
      this.listeners.set(type, fn);
    }
    removeEventListener(type) {
      this.listeners.delete(type);
    }
    emit(type, payload) {
      const fn = this.listeners.get(type);
      if (fn) fn({data: typeof payload === 'string' ? payload : JSON.stringify(payload)});
    }
    close() {
      this.closed = true;
    }
  }

  const received = {hello: null, store: null, job: null, lock: null, statuses: []};
  const disconnect = connectProjectStream(
    'examples/design-sample/project.json',
    {
      onHello: (d) => { received.hello = d; },
      onStore: (d) => { received.store = d; },
      onJob: (d) => { received.job = d; },
      onLock: (d) => { received.lock = d; },
      onStatus: (st) => { received.statuses.push(st.connected); }
    },
    {EventSourceImpl: FakeEventSource}
  );

  assert.equal(instance.url, '/api/stream?project=examples%2Fdesign-sample%2Fproject.json');
  instance.emit('hello', {latestEventSeq: 10, lock: {locked: false}});
  instance.emit('store', {seq: 11, op: 'design.patch'});
  instance.emit('job', {jobId: 'j1', percent: 50});
  instance.emit('lock', {locked: true, pid: 99});

  assert.equal(received.hello.latestEventSeq, 10);
  assert.equal(received.store.seq, 11);
  assert.equal(received.job.percent, 50);
  assert.equal(received.lock.locked, true);

  disconnect();
  assert.equal(instance.closed, true);
  assert.equal(instance.listeners.size, 0);
  assert.equal(received.statuses.at(-1), false);
});

test('commands.js & locate.js: CLI 等价命令生成与跨模态包围盒定位', () => {
  assert.ok(UI_COMMANDS['design.patch']);
  const cmd = resolveCommand('doc.render', {scheme: 'scheme-a', seq: 2, force: true});
  assert.equal(cmd.capability, 'doc.wall-demolition');
  assert.deepEqual(cmd.params, {scheme: 'scheme-a', seq: 2, force: true});

  assert.equal(
    cliRecipeFor({action: 'design.patch', project: 'examples/design-sample/project.json', scheme: 'scheme-a', file: 'patch.json'}),
    'space design patch --project examples/design-sample/project.json --scheme scheme-a --file patch.json'
  );
  assert.equal(
    cliRecipeFor({action: 'design.rebase', project: 'my proj/project.json', scheme: 'scheme-a', toDataset: 'd2', dryRun: true}),
    "space design rebase --project 'my proj/project.json' --scheme scheme-a --to-dataset d2 --dry-run"
  );
  const recipes = cliRecipesForVersion({project: 'p/project.json', scheme: 'a', seq: 2, toDataset: 'd2'});
  assert.match(recipes.confirm, /^space design confirm /);
  assert.match(recipes.rebase, /--dry-run$/);

  // locate.js
  const wallLoc = resolveTargetBounds(sampleModel, {kind: 'wall', id: 'H6'});
  assert.deepEqual(wallLoc.bounds2d, [200, 4640, 4880, 4760]);
  assert.deepEqual(wallLoc.center3d, [2540, 4700, 1400]);

  const doorLoc = resolveTargetBounds(sampleModel, {kind: 'door', id: 'D2'});
  assert.deepEqual(doorLoc.bounds2d, [1200, 4640, 2050, 5490]);
  assert.equal(doorLoc.center3d[2], 1050);

  const winLoc = resolveTargetBounds(sampleModel, {kind: 'window', id: 'W1'});
  assert.deepEqual(winLoc.bounds2d, [1800, 7800, 3200, 8000]);
  assert.equal(winLoc.center3d[2], 1650);

  const roomLoc = resolveTargetBounds(sampleModel, {kind: 'room', id: 'R2'});
  assert.deepEqual(roomLoc.bounds2d, [200, 4760, 4880, 7800]);
  assert.equal(roomLoc.center3d[2], 1200);

  const furnLoc = resolveTargetBounds(sampleModel, {kind: 'furniture', id: 'F1'});
  assert.deepEqual(furnLoc.bounds2d, [600, 6000, 2600, 6900]);
  assert.equal(furnLoc.center3d[2], 425);

  const modelWithCam = {...sampleModel, cameras: sampleV2.payload.cameras};
  const camLoc = resolveTargetBounds(modelWithCam, {kind: 'camera', id: 'cam-living-01'});
  assert.deepEqual(camLoc.center3d, [4500, 1200, 2600]);
  assert.equal(resolveTargetBounds(sampleModel, {kind: 'wall', id: 'NON_EXISTENT'}), null);
});

// ============================================================================
// 6. views/shared/pick.js：容差拾取、门弧穿透、3 秒循环候选与 200 墙框选性能
// ============================================================================

test('pick.js: 120mm 薄墙低缩放容差拾取、门弧穿透与 3 秒循环候选', () => {
  const floor = sampleModel.floors[0];

  // 低缩放倍率下 10px 容差换算：scale = 0.02 px/mm => 10 / 0.02 = 500mm
  assert.equal(toleranceForScale(0.02), 500);
  assert.equal(toleranceForScale(0.1), 150);

  // H6 墙在 y=[4640, 4760]，点在 y=4340（距墙面 300mm <= 500mm 容差）仍能准确点中 H6
  const lowZoomHits = hitTestPlan({
    pointMm: [3500, 4340],
    scalePxPerMm: 0.02,
    floorModel: floor
  });
  assert.equal(lowZoomHits[0]?.kind, 'wall');
  assert.equal(lowZoomHits[0]?.id, 'H6');

  // 开启扇弧不参与门拾取：D2 hinge=[1200,4640], closedEnd=[2050,4640], openEnd=[1200,5490]
  // 扇弧中点在 [1200 + 850*cos(45°), 4640 + 850*sin(45°)] ≈ [1801, 5241]
  const arcHits = hitTestPlan({
    pointMm: [1801, 5241],
    scalePxPerMm: 0.1,
    floorModel: floor
  });
  assert.equal(arcHits.some(c => c.kind === 'door' && c.id === 'D2'), false, '点击门开启扇弧不应命中门');

  // 门洞靠近关闭端的墙段 [1950, 4700] 可以直接点中墙 H6，不被门遮挡
  const wallAtOpeningHits = hitTestPlan({
    pointMm: [1950, 4700],
    scalePxPerMm: 0.1,
    floorModel: floor
  });
  assert.equal(wallAtOpeningHits[0]?.kind, 'wall');
  assert.equal(wallAtOpeningHits[0]?.id, 'H6');

  // 门洞重叠处 [1200, 4800]：命中门扇实体线 D2 + 墙 H6（40mm <= 150mm）+ 房间 R2
  // 优先级严格为 door > wall > room；3 秒内连续点击循环切出 门 → 墙 → 房间
  const overlapHits = hitTestPlan({
    pointMm: [1200, 4800],
    scalePxPerMm: 0.1,
    floorModel: floor
  });
  assert.deepEqual(
    overlapHits.map(c => `${c.kind}:${c.id}`),
    ['door:D2', 'wall:H6', 'room:R2']
  );

  const p1 = cycleCandidate(null, overlapHits, 1000);
  assert.equal(p1.selected.kind, 'door');
  assert.equal(p1.index, 0);
  assert.equal(p1.total, 3);

  const p2 = cycleCandidate(p1, overlapHits, 1800);
  assert.equal(p2.selected.kind, 'wall');
  assert.equal(p2.index, 1);

  const p3 = cycleCandidate(p2, overlapHits, 2600);
  assert.equal(p3.selected.kind, 'room');
  assert.equal(p3.index, 2);

  const p4 = cycleCandidate(p3, overlapHits, 3200);
  assert.equal(p4.selected.kind, 'door');
  assert.equal(p4.index, 0);

  // 超过 3000ms 后重回首位候选
  const pReset = cycleCandidate(p2, overlapHits, 5000);
  assert.equal(pReset.selected.kind, 'door');
  assert.equal(pReset.index, 0);

  // 机位锚点优先级高于门/墙
  const camHits = hitTestPlan({
    pointMm: [1200, 4800],
    scalePxPerMm: 0.1,
    floorModel: floor,
    cameras: [{id: 'cam-1', label: '门厅视角', anchor: [1200, 4800]}]
  });
  assert.equal(camHits[0]?.kind, 'camera');
  assert.equal(camHits[0]?.id, 'cam-1');

  // 隐藏图层生效
  const hiddenWallHits = hitTestPlan({
    pointMm: [1200, 4800],
    scalePxPerMm: 0.1,
    floorModel: floor,
    hiddenLayers: new Set(['wall'])
  });
  assert.equal(hiddenWallHits.some(c => c.kind === 'wall'), false);
});

test('pick.js: 左拖包含框选 vs 右拖相交框选区分，且 200 面墙框选耗时 < 25ms', () => {
  // 构造 200 面合成墙：每面 1000mm × 120mm，排成 20 列 × 10 行
  const walls = [];
  for (let row = 0; row < 10; row += 1) {
    for (let col = 0; col < 20; col += 1) {
      const x0 = col * 1500;
      const y0 = row * 1000;
      const x1 = x0 + 1000;
      const y1 = y0 + 120;
      const id = `W-${row}-${col}`;
      walls.push({
        handle: id,
        id,
        label: `隔墙 ${id}`,
        polygon: {
          outer: [[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]],
          holes: []
        }
      });
    }
  }
  const synthFloor = {id: 'ground', walls, columns: [], doors: [], windowOpenings: [], furniture: [], rooms: []};

  // 第 (0,0) 面墙范围 [0..1000, 0..120]，第 (0,1) 面墙范围 [1500..2500, 0..120]
  // 框 X=[ -50 → 1800 ], Y=[ -50 → 300 ]：完全包含 W-0-0，只穿过 W-0-1 的左半段
  const t0 = performance.now();
  const containRes = boxSelectPlan({boxMm: [-50, -50, 1800, 300], floorModel: synthFloor});
  const containMs = performance.now() - t0;

  assert.equal(containRes.mode, 'contain');
  assert.deepEqual(containRes.items.map(i => i.id), ['W-0-0']);
  assert.ok(containMs < 25, `200 面墙包含框选耗时应 < 25ms，实际 ${containMs.toFixed(2)}ms`);

  // 反向拖拽（右→左，x2 < x1）：相交模式应同时选中 W-0-0 与 W-0-1
  const t1 = performance.now();
  const intersectRes = boxSelectPlan({boxMm: [1800, -50, -50, 300], floorModel: synthFloor});
  const intersectMs = performance.now() - t1;

  assert.equal(intersectRes.mode, 'intersect');
  assert.deepEqual(intersectRes.items.map(i => i.id), ['W-0-0', 'W-0-1']);
  assert.ok(intersectMs < 25, `200 面墙相交框选耗时应 < 25ms，实际 ${intersectMs.toFixed(2)}ms`);
});
