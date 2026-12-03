import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {DERIVED_STORES, derivedSpec} from '../src/contracts/store.mjs';
import {workerFrame} from '../src/contracts/transport.mjs';
import {openStore} from '../src/store/index.mjs';
import {appendJobFrame, jobStreamFile, lockState, readEvents, readEventsAfter, readRecentJobs} from '../src/store/events.mjs';
import {createContext, runProcess} from '../src/capabilities/context.mjs';
import {runCapability} from '../src/capabilities/index.mjs';
import {startStudio} from '../src/server/studio.mjs';

const SAMPLE_DIR = fileURLToPath(new URL('../examples/design-sample', import.meta.url));

function copyDesignSample() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'hpd-studio-stream-'));
  const dir = path.join(base, 'design-sample');
  fs.cpSync(SAMPLE_DIR, dir, {recursive: true});
  return {base, dir, project: path.join(dir, 'project.json')};
}

function createSseReader(response) {
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  const frames = [];
  const waiters = [];
  let done = false;

  const notify = () => {
    while (waiters.length) {
      const idx = waiters.findIndex(w => w.predicate(frames));
      if (idx < 0) break;
      const [w] = waiters.splice(idx, 1);
      clearTimeout(w.timer);
      w.resolve(w.pick(frames));
    }
  };

  const pump = (async () => {
    try {
      while (true) {
        const {value, done: streamDone} = await reader.read();
        if (streamDone) break;
        buffer += decoder.decode(value, {stream: true});
        while (true) {
          const split = buffer.indexOf('\n\n');
          if (split < 0) break;
          const raw = buffer.slice(0, split);
          buffer = buffer.slice(split + 2);
          if (!raw.trim() || raw.startsWith(':')) continue;
          let event = 'message';
          let id = null;
          const dataLines = [];
          for (const line of raw.split('\n')) {
            if (line.startsWith('event:')) event = line.slice(6).trim();
            else if (line.startsWith('id:')) id = line.slice(3).trim();
            else if (line.startsWith('data:')) dataLines.push(line.slice(5).trim());
          }
          const rawData = dataLines.join('\n');
          let data = rawData;
          try { data = JSON.parse(rawData); } catch {}
          frames.push({event, id, data, receivedAt: Date.now()});
          notify();
        }
      }
    } catch {
      // 连接主动中止或服务端关闭时正常结束
    } finally {
      done = true;
      while (waiters.length) {
        const w = waiters.shift();
        clearTimeout(w.timer);
        w.reject(new Error('SSE stream closed before expected frame arrived'));
      }
    }
  })();

  const waitFor = (predicate, {timeoutMs = 1500} = {}) => {
    const existing = frames.find(predicate);
    if (existing) return Promise.resolve(existing);
    if (done) return Promise.reject(new Error('SSE stream already closed'));
    return new Promise((resolve, reject) => {
      const entry = {
        predicate: (list) => list.some(predicate),
        pick: (list) => list.find(predicate),
        resolve,
        reject,
        timer: setTimeout(() => {
          const pos = waiters.indexOf(entry);
          if (pos >= 0) waiters.splice(pos, 1);
          reject(new Error(`Timed out after ${timeoutMs}ms waiting for SSE frame; received: ${JSON.stringify(frames.map(f => ({event: f.event, id: f.id, state: f.data?.state, op: f.data?.op})))}`));
        }, timeoutMs)
      };
      waiters.push(entry);
    });
  };

  return {
    frames,
    waitFor,
    async cancel() {
      try { await reader.cancel(); } catch {}
      await pump;
    }
  };
}

test('派生存储 jobs 契约与进度帧/事件尾部/写锁原语', () => {
  assert.ok(DERIVED_STORES.some(d => d.name === 'jobs' && d.path === '.space/jobs'));
  assert.equal(derivedSpec('jobs')?.path, '.space/jobs');

  const {dir, project} = copyDesignSample();
  const store = openStore(project);
  store.rebuild({op: 'test.rebuild'});

  const beforeSeq = readEvents(dir).at(-1)?.seq || 0;
  store.writeArtifact('output/tmp-probe.json', {ok: true}, {op: 'test.probe'});
  const after = readEventsAfter(dir, beforeSeq);
  assert.equal(after.length, 1);
  assert.equal(after[0].path, 'output/tmp-probe.json');
  assert.equal(after[0].seq, beforeSeq + 1);

  const f1 = appendJobFrame(dir, {type: 'progress', jobId: 'j1', capability: 'demo', state: 'running', percent: 25, step: 'step 1'});
  const f2 = appendJobFrame(dir, {type: 'result', jobId: 'j1', capability: 'demo', state: 'done', percent: 100, summary: 'ok', outputs: []});
  assert.equal(f1.schema, 'space-job/v1');
  assert.equal(f2.type, 'result');
  assert.equal(fs.existsSync(jobStreamFile(dir)), true);

  const recent = readRecentJobs(dir, {limit: 10});
  assert.equal(recent.length, 2);
  assert.equal(recent[0].percent, 25);
  assert.equal(recent[1].state, 'done');

  // 派生进度文件位于 .space/jobs 内，不进 files.json，不干扰 store.verify
  assert.equal(store.verify().ok, true);

  // lockState：无锁、活跃锁、超时锁
  assert.deepEqual(lockState(dir), {locked: false, pid: null, at: null});
  const lockPath = path.join(dir, '.space', 'write.lock');
  fs.writeFileSync(lockPath, JSON.stringify({pid: 12345, at: '2026-01-01T00:00:00.000Z'}));
  const active = lockState(dir);
  assert.equal(active.locked, true);
  assert.equal(active.pid, 12345);
  assert.equal(lockState(dir, {staleMs: -1}).locked, false);
  fs.rmSync(lockPath, {force: true});
});

test('ctx.progress 与 runProcess 自动转发 space-worker/v1 进度帧', () => {
  const {project} = copyDesignSample();
  const seen = [];
  const ctx = createContext(project, {progress: (p) => seen.push(p)});
  const line = workerFrame('progress', {percent: 60, step: '解析图层', message: '完成 60%'});
  runProcess(ctx, process.execPath, ['-e', `console.log(${JSON.stringify(line)})`]);
  assert.equal(seen.length, 1);
  assert.equal(seen[0].percent, 60);
  assert.equal(seen[0].step, '解析图层');
  assert.equal(seen[0].message, '完成 60%');
});

test('只读聚合端点：/api/designs、/api/design、/api/model、/api/diff 与路径守卫', async () => {
  const {dir, project} = copyDesignSample();

  // 补充一个 components.json 与 dataset.traces 以测试 confidence 聚合且不污染模型本体
  const compDir = path.join(dir, 'data', 'cad');
  fs.mkdirSync(compDir, {recursive: true});
  fs.writeFileSync(path.join(compDir, 'components.json'), JSON.stringify({
    schema: 'cad-components/v1',
    source: {sha256: null},
    kinds: {wall: {label: '墙体', color: '#445566', group: 'structural'}},
    assignments: {H8: {kind: 'wall', provenance: 'ai', confidence: 0.72, basis: '合成置信度'}}
  }, null, 2));
  const d1Path = path.join(dir, 'data', 'datasets', 'd1', 'dataset.json');
  const d1 = JSON.parse(fs.readFileSync(d1Path, 'utf8'));
  d1.traces = [{
    at: '2026-01-02T10:00:00.000Z',
    actor: 'designer',
    floor: 'ground',
    items: [{kind: 'wall', replaceHandle: 'H6', provenance: 'manual', confidence: 0.95, sourceHandles: ['E1', 'E2']}]
  }];
  fs.writeFileSync(d1Path, JSON.stringify(d1, null, 2));

  const storeBefore = openStore(project);
  storeBefore.rebuild({op: 'test.rebuild'});
  // output/ 不入 Git：干净检出或 worktree 中需先在临时副本内生成拆改图与彩平图产物
  await runCapability({project, capability: 'doc.wall-demolition', params: {scheme: 'scheme-a', seq: 1, force: true}});
  await runCapability({project, capability: 'render.colorplan', params: {scheme: 'scheme-a', seq: 2, force: true}});
  const eventsBefore = readEvents(dir).length;

  const studio = await startStudio({project, port: 0});
  const get = (p) => fetch(new URL(p, studio.url));
  const qProj = encodeURIComponent(project);

  try {
    // 1. GET /api/designs
    const designsRes = await get(`/api/designs?project=${qProj}`);
    assert.equal(designsRes.status, 200);
    const designs = await designsRes.json();
    assert.deepEqual(designs.datasets.map(d => d.id), ['d1', 'd2']);
    const d1Info = designs.datasets.find(d => d.id === 'd1');
    assert.equal(d1Info.status, 'confirmed');
    assert.equal(d1Info.sourcesCount, 1);
    assert.equal(d1Info.assumptionsCount, 1);
    assert.equal(d1Info.pendingConfirmations, 1);
    assert.equal(d1Info.floors.length, 1);
    assert.equal(d1Info.floors[0].id, 'ground');

    const schemeA = designs.schemes.find(s => s.scheme === 'scheme-a');
    assert.ok(schemeA);
    assert.equal(schemeA.dataset, 'd1');
    assert.equal(schemeA.versions.length, 2);
    assert.equal(schemeA.versions[1].seq, 2);
    assert.equal(schemeA.versions[1].parent, 1);
    assert.equal(schemeA.versions[1].actor, 'studio');
    assert.equal(schemeA.versions[1].risk, 'structural');
    assert.deepEqual(schemeA.versions[1].uses, ['H8']);
    assert.match(schemeA.versions[1].summary, /拆除 1 面墙/);

    const schemeB = designs.schemes.find(s => s.scheme === 'scheme-b');
    assert.deepEqual(schemeB.versions[0].forkedFrom, {scheme: 'scheme-a', seq: 1});
    assert.ok(designs.outputs.docs.length >= 1);
    assert.ok(designs.outputs.renders.length >= 1);
    assert.ok(Array.isArray(designs.outputs.bundles));
    assert.ok(Array.isArray(designs.outputs.snapshots));

    // 2. GET /api/design（显式 seq 与缺省最新稿）
    const design2Res = await get(`/api/design?project=${qProj}&scheme=scheme-a&seq=2`);
    assert.equal(design2Res.status, 200);
    const design2 = await design2Res.json();
    assert.equal(design2.version.seq, 2);
    assert.ok(design2.baseHash.datasetHash);
    assert.ok(design2.baseHash.modelHash);
    assert.ok(design2.baseHash.payloadHash);
    assert.equal(design2.merge.risk, 'structural');
    assert.equal(design2.merge.rejected.length, 0);
    assert.ok(design2.merge.applied.length >= 4);
    assert.equal(design2.checks.passed, true);
    assert.equal(design2.gate.confirmable, true);
    assert.equal(design2.gate.deliverable, false, 'draft 版本未定版不可交付');
    assert.ok(design2.outputs.some(o => o.category === 'render' && o.kind === 'colorplan'));

    const latestRes = await get(`/api/design?project=${qProj}&scheme=scheme-a`);
    assert.equal(latestRes.status, 200);
    assert.equal((await latestRes.json()).version.seq, 2);

    const design1Res = await get(`/api/design?project=${qProj}&scheme=scheme-a&seq=1`);
    assert.equal(design1Res.status, 200);
    const design1 = await design1Res.json();
    assert.equal(design1.version.status, 'confirmed');
    assert.equal(design1.gate.confirmable, true);
    assert.ok(design1.outputs.some(o => o.category === 'doc' && o.kind === 'wall-demolition'));

    // 3. GET /api/model（原模型 / 单层 / 方案内存合并）
    const rawModelRes = await get(`/api/model?project=${qProj}&dataset=d1`);
    assert.equal(rawModelRes.status, 200);
    const rawModel = await rawModelRes.json();
    assert.equal(rawModel.mergedFrom, null);
    assert.equal(rawModel.floors.length, 1);
    assert.ok(rawModel.model.floors[0].walls.some(w => w.handle === 'H8' && !w.demolition));
    assert.equal(rawModel.confidence.H8.confidence, 0.72);
    assert.equal(rawModel.confidence.H8.provenance, 'ai');
    assert.equal(rawModel.confidence.H6.confidence, 0.95);
    assert.equal(rawModel.confidence.H6.sourceCount, 2);
    assert.ok(rawModel.model.floors[0].walls.every(w => !('confidence' in w)), '模型本体不得掺杂 confidence');

    const floorOnlyRes = await get(`/api/model?project=${qProj}&dataset=d1&floor=ground`);
    assert.equal(floorOnlyRes.status, 200);
    const floorOnly = await floorOnlyRes.json();
    assert.equal(floorOnly.floor.id, 'ground');
    assert.equal(floorOnly.model, undefined);

    const mergedModelRes = await get(`/api/model?project=${qProj}&dataset=d1&scheme=scheme-a&seq=2&floor=ground`);
    assert.equal(mergedModelRes.status, 200);
    const mergedModel = await mergedModelRes.json();
    assert.equal(mergedModel.mergedFrom.scheme, 'scheme-a');
    assert.equal(mergedModel.mergedFrom.seq, 2);
    assert.ok(mergedModel.floor.walls.some(w => w.handle === 'H8' && w.demolition === true));
    assert.ok(mergedModel.floor.walls.some(w => w.id === 'D-W01' && w.newWall === true));
    assert.ok(mergedModel.floor.furniture.some(f => f.id === 'D-F01'));
    assert.equal(mergedModel.cameras.length, 1);

    // 确认只读端点未写任何文件或事件
    assert.equal(readEvents(dir).length, eventsBefore, '只读端点绝不写入事件或文件');
    assert.equal(openStore(project).verify().ok, true);

    // 4. GET /api/diff（方案版本对比 & 数据集对比）
    const designDiffRes = await get(`/api/diff?project=${qProj}&left=scheme-a:1&right=scheme-a:2`);
    assert.equal(designDiffRes.status, 200);
    const designDiff = await designDiffRes.json();
    assert.equal(designDiff.kind, 'design');
    assert.ok(designDiff.payloadDiff.length >= 4);
    assert.ok(designDiff.metricsDiff.demolishMm.delta > 0);
    assert.ok(designDiff.metricsDiff.newWallMm.delta > 0);
    assert.equal(designDiff.metricsDiff.furnitureCount.delta, 1);

    const crossSchemeRes = await get(`/api/diff?project=${qProj}&left=scheme-a:2&right=scheme-b:1`);
    assert.equal(crossSchemeRes.status, 200);
    assert.equal((await crossSchemeRes.json()).kind, 'design');

    const dsDiffRes = await get(`/api/diff?project=${qProj}&left=dataset:d1&right=dataset:d2`);
    assert.equal(dsDiffRes.status, 200);
    const dsDiff = await dsDiffRes.json();
    assert.equal(dsDiff.kind, 'dataset');
    assert.ok(dsDiff.records.confirmations.changed.includes('H9::structure'));

    // 5. 参数非法与路径越界一律返回 400/404
    assert.equal((await get('/api/designs')).status, 400);
    assert.equal((await get(`/api/designs?project=${encodeURIComponent(path.join(dir, 'nope.json'))}`)).status, 404);
    assert.equal((await get(`/api/design?project=${qProj}`)).status, 400);
    assert.equal((await get(`/api/design?project=${qProj}&scheme=../escape&seq=1`)).status, 400);
    assert.equal((await get(`/api/design?project=${qProj}&scheme=scheme-a&seq=abc`)).status, 400);
    assert.equal((await get(`/api/design?project=${qProj}&scheme=scheme-a&seq=999`)).status, 404);
    assert.equal((await get(`/api/model?project=${qProj}`)).status, 400);
    assert.equal((await get(`/api/model?project=${qProj}&dataset=../outside`)).status, 400);
    assert.equal((await get(`/api/model?project=${qProj}&dataset=d1&floor=no-such-floor`)).status, 404);
    assert.equal((await get(`/api/diff?project=${qProj}&left=dataset:d1&right=scheme-a:1`)).status, 400);
    assert.equal((await get(`/api/diff?project=${qProj}&left=dataset:../x&right=dataset:d2`)).status, 400);
    assert.equal((await get(`/api/diff?project=${qProj}&left=bad&right=also-bad`)).status, 400);
  } finally {
    await studio.close();
  }
});

test('SSE 实时流：hello、300ms 内收到 job 与 store、lock 变化、Last-Event-ID 断线补发与干净关闭', async () => {
  const {dir, project} = copyDesignSample();
  const studio = await startStudio({project, port: 0});
  const streamUrl = new URL(`/api/stream?project=${encodeURIComponent(project)}`, studio.url);

  let reader1 = null;
  let reader2 = null;
  const ac1 = new AbortController();
  const ac2 = new AbortController();

  try {
    // 参数校验
    const badStream = await fetch(new URL('/api/stream', studio.url));
    assert.equal(badStream.status, 400);

    // 打开 SSE 连接
    const res1 = await fetch(streamUrl, {signal: ac1.signal});
    assert.equal(res1.status, 200);
    assert.match(res1.headers.get('content-type') || '', /text\/event-stream/);
    reader1 = createSseReader(res1);

    const hello = await reader1.waitFor(f => f.event === 'hello', {timeoutMs: 1000});
    assert.equal(typeof hello.data.latestEventSeq, 'number');
    assert.equal(hello.data.lock.locked, false);
    const startSeq = hello.data.latestEventSeq;

    // 触发能力执行 + 显式进度帧
    const t0 = Date.now();
    const runPromise = runCapability({
      project,
      capability: 'design.version',
      params: {scheme: 'scheme-a', note: 'SSE 实测新稿'},
      actor: 'test:sse'
    });
    const runResult = await runPromise;
    assert.equal(runResult.data.seq, 3);

    // 额外通过 appendJobFrame 验证中间 progress 也能实时推送
    appendJobFrame(dir, {
      type: 'progress',
      jobId: 'manual-mid',
      capability: 'design.version',
      actor: 'test:sse',
      state: 'running',
      percent: 50,
      step: '写入版本文件'
    });

    const runningJob = await reader1.waitFor(
      f => f.event === 'job' && f.data?.capability === 'design.version' && f.data?.state === 'running',
      {timeoutMs: 300}
    );
    const doneJob = await reader1.waitFor(
      f => f.event === 'job' && f.data?.capability === 'design.version' && f.data?.state === 'done',
      {timeoutMs: 300}
    );
    const storeEv = await reader1.waitFor(
      f => f.event === 'store' && f.data?.op === 'design.version' && Number(f.data?.seq) > startSeq,
      {timeoutMs: 300}
    );
    const elapsed = Math.max(runningJob.receivedAt, doneJob.receivedAt, storeEv.receivedAt) - t0;
    assert.ok(elapsed < 300, `SSE 推送延迟过高：${elapsed}ms`);
    assert.equal(doneJob.data.percent, 100);
    assert.equal(storeEv.id, String(storeEv.data.seq));

    // 验证 lock 出现与消失事件
    const lockFile = path.join(dir, '.space', 'write.lock');
    fs.writeFileSync(lockFile, JSON.stringify({pid: process.pid, at: new Date().toISOString()}));
    const lockOn = await reader1.waitFor(f => f.event === 'lock' && f.data?.locked === true, {timeoutMs: 500});
    assert.equal(lockOn.data.pid, process.pid);
    fs.rmSync(lockFile, {force: true});
    const lockOff = await reader1.waitFor(f => f.event === 'lock' && f.data?.locked === false, {timeoutMs: 500});
    assert.equal(lockOff.data.locked, false);

    // 记录当前最后一个 store 事件序号，断开后触发新写入，再用 Last-Event-ID 重连补收
    const lastSeenSeq = Math.max(...reader1.frames.filter(f => f.event === 'store').map(f => Number(f.data.seq)));
    ac1.abort();
    await reader1.cancel();
    reader1 = null;

    await runCapability({
      project,
      capability: 'design.version',
      params: {scheme: 'scheme-a', note: '断线期间提交的新稿'},
      actor: 'test:reconnect'
    });

    const res2 = await fetch(streamUrl, {
      signal: ac2.signal,
      headers: {'Last-Event-ID': String(lastSeenSeq)}
    });
    assert.equal(res2.status, 200);
    reader2 = createSseReader(res2);

    const replayed = await reader2.waitFor(
      f => f.event === 'store' && f.data?.path === 'data/designs/scheme-a/versions/004.json' && Number(f.data?.seq) > lastSeenSeq,
      {timeoutMs: 1000}
    );
    assert.ok(replayed.data.seq > lastSeenSeq);

    // 故意在 SSE 连接仍打开时关闭 studio，确认不会挂起
    const closeStart = Date.now();
    await studio.close();
    assert.ok(Date.now() - closeStart < 1000, 'studio.close() 应当立即回收活跃 SSE 连接');
  } finally {
    ac1.abort();
    ac2.abort();
    if (reader1) await reader1.cancel();
    if (reader2) await reader2.cancel();
    try { await studio.close(); } catch {}
  }
});
