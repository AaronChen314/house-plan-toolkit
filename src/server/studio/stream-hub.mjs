// L4 宿主（工作台服务端）实时流：单项目共享 Watcher 广播中心（StreamHub）。
// 同一项目（同一 store.dir）的多个 SSE 连接共用 1 套 fs.watch + 800ms 兜底对账 + 20ms 防抖 flush，
// 向该项目所有订阅客户端扇出 store / job / lock 事件帧；项目最后一个客户端断开即回收 watcher 与定时器。
// 严格只读：只读 .space 下的事件流、进度流与写锁状态。
import fs from 'node:fs';
import path from 'node:path';
import {eventFile, jobStreamFile, lockState, readEvents, readEventsAfter} from '../../store/events.mjs';
import {openValidProject, sendJson} from './shared.mjs';

const POLL_MS = 800;
const DEBOUNCE_MS = 20;
const PING_MS = 15_000;

function fileSize(file) {
  try {
    return fs.statSync(file).size;
  } catch {
    return 0;
  }
}

// 尾部按字节偏移增量读取完整 JSON 行；文件被截断时自动归零重读。
function readNewLines(file, offset) {
  const size = fileSize(file);
  const start = size < offset ? 0 : offset;
  if (size <= start) return {nextOffset: start, records: []};
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const buf = Buffer.alloc(size - start);
    const bytesRead = fs.readSync(fd, buf, 0, buf.length, start);
    fs.closeSync(fd);
    fd = undefined;
    if (bytesRead <= 0) return {nextOffset: start, records: []};

    const chunk = buf.subarray(0, bytesRead);
    const lastNl = chunk.lastIndexOf(0x0a);
    if (lastNl < 0) return {nextOffset: start, records: []};

    const records = [];
    for (const line of chunk.subarray(0, lastNl).toString('utf8').split('\n')) {
      if (!line.trim()) continue;
      try {
        records.push(JSON.parse(line));
      } catch {}
    }
    return {nextOffset: start + lastNl + 1, records};
  } catch {
    return {nextOffset: start, records: []};
  } finally {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd);
      } catch {}
    }
  }
}

export function createStreamHub() {
  // store.dir → 项目广播上下文（1 套 watcher + 1 个兜底定时器 + 订阅客户端集合）。
  const projects = new Map();

  function writeFrame(client, event, data, id) {
    if (client.closed || client.res.writableEnded || client.res.destroyed) return;
    let text = `event: ${event}\n`;
    if (id !== undefined && id !== null) text += `id: ${id}\n`;
    text += `data: ${JSON.stringify(data)}\n\n`;
    try {
      client.res.write(text);
    } catch {
      closeClient(client);
    }
  }

  function flush(ctx) {
    // 每次对账前先补齐监听：jobs 目录可能刚由首个进度帧创建。
    ensureWatchers(ctx);
    const evRead = readNewLines(ctx.evPath, ctx.eventOffset);
    ctx.eventOffset = evRead.nextOffset;
    for (const ev of evRead.records) {
      if (!Number.isFinite(ev?.seq)) continue;
      for (const client of ctx.clients) {
        if (ev.seq <= client.lastSentSeq) continue;
        client.lastSentSeq = ev.seq;
        writeFrame(client, 'store', ev, ev.seq);
      }
    }

    const jobRead = readNewLines(ctx.jobPath, ctx.jobOffset);
    ctx.jobOffset = jobRead.nextOffset;
    for (const frame of jobRead.records) {
      for (const client of ctx.clients) writeFrame(client, 'job', frame);
    }

    const currentLock = lockState(ctx.dir);
    const nextLockKey = JSON.stringify(currentLock);
    if (nextLockKey !== ctx.lastLockKey) {
      ctx.lastLockKey = nextLockKey;
      for (const client of ctx.clients) writeFrame(client, 'lock', currentLock);
    }
  }

  function scheduleFlush(ctx) {
    if (ctx.debounceTimer || !projects.has(ctx.dir)) return;
    ctx.debounceTimer = setTimeout(() => {
      ctx.debounceTimer = null;
      ensureWatchers(ctx);
      flush(ctx);
    }, DEBOUNCE_MS);
    ctx.debounceTimer.unref();
  }

  function watchDir(ctx, key, target) {
    if (ctx.watchers.has(key) || !fs.existsSync(target)) return;
    try {
      const w = fs.watch(target, () => scheduleFlush(ctx));
      w.on('error', () => {
        try {
          w.close();
        } catch {}
        ctx.watchers.delete(key);
      });
      ctx.watchers.set(key, w);
    } catch {}
  }

  function ensureWatchers(ctx) {
    watchDir(ctx, 'space', ctx.spaceDir);
    watchDir(ctx, 'jobs', ctx.jobsDir);
  }

  function startContext(ctx) {
    ensureWatchers(ctx);
    ctx.pollTimer = setInterval(() => {
      ensureWatchers(ctx);
      flush(ctx);
    }, POLL_MS);
    ctx.pollTimer.unref();
  }

  function stopContext(ctx) {
    if (ctx.debounceTimer) {
      clearTimeout(ctx.debounceTimer);
      ctx.debounceTimer = null;
    }
    if (ctx.pollTimer) {
      clearInterval(ctx.pollTimer);
      ctx.pollTimer = null;
    }
    for (const w of ctx.watchers.values()) {
      try {
        w.close();
      } catch {}
    }
    ctx.watchers.clear();
    projects.delete(ctx.dir);
  }

  function contextOf(store) {
    const existing = projects.get(store.dir);
    if (existing) return existing;
    const ctx = {
      dir: store.dir,
      spaceDir: path.join(store.dir, '.space'),
      jobsDir: path.join(store.dir, '.space', 'jobs'),
      evPath: eventFile(store.dir),
      jobPath: jobStreamFile(store.dir),
      clients: new Set(),
      watchers: new Map(),
      debounceTimer: null,
      pollTimer: null,
      eventOffset: fileSize(eventFile(store.dir)),
      jobOffset: fileSize(jobStreamFile(store.dir)),
      lastLockKey: JSON.stringify(lockState(store.dir))
    };
    projects.set(store.dir, ctx);
    startContext(ctx);
    return ctx;
  }

  function closeClient(client) {
    if (client.closed) return;
    client.closed = true;
    clearInterval(client.pingTimer);
    const ctx = client.ctx;
    ctx.clients.delete(client);
    try {
      if (!client.res.writableEnded && !client.res.destroyed) client.res.end();
    } catch {}
    if (ctx.clients.size === 0) stopContext(ctx);
  }

  function replayMissed(client, afterSeq) {
    for (const ev of readEventsAfter(client.ctx.dir, afterSeq)) {
      if (!Number.isFinite(ev?.seq)) continue;
      writeFrame(client, 'store', ev, ev.seq);
      if (ev.seq > client.lastSentSeq) client.lastSentSeq = ev.seq;
    }
  }

  function handleStream(req, res, url) {
    let store;
    try {
      store = openValidProject(url.searchParams.get('project'));
    } catch (e) {
      return sendJson(res, e.status || 400, {error: e.message, ...(e.detail || {})});
    }

    res.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      'connection': 'keep-alive',
      'x-accel-buffering': 'no'
    });
    if (typeof res.flushHeaders === 'function') res.flushHeaders();

    const ctx = contextOf(store);
    const latest = readEvents(store.dir, {limit: 1});
    const initialLock = lockState(store.dir);
    const client = {
      ctx,
      res,
      closed: false,
      lastSentSeq: Number.isFinite(latest[0]?.seq) ? latest[0].seq : 0,
      pingTimer: null
    };
    ctx.clients.add(client);

    req.on('close', () => closeClient(client));
    res.on('close', () => closeClient(client));
    res.on('error', () => closeClient(client));

    writeFrame(client, 'hello', {latestEventSeq: client.lastSentSeq, lock: initialLock});

    const rawLastId = req.headers['last-event-id'] ?? url.searchParams.get('lastEventId');
    if (rawLastId !== undefined && rawLastId !== null && String(rawLastId).trim() !== '') {
      const afterSeq = Number(rawLastId);
      if (Number.isFinite(afterSeq) && afterSeq >= 0) replayMissed(client, afterSeq);
    }

    client.pingTimer = setInterval(() => {
      if (client.closed || res.writableEnded || res.destroyed) return;
      try {
        res.write(': ping\n\n');
      } catch {
        closeClient(client);
      }
    }, PING_MS);
    client.pingTimer.unref();

    // 接入瞬间先对一次账：hello 之后立刻可能已有新事件落盘。
    scheduleFlush(ctx);
  }

  function broadcastReload(payload = {at: new Date().toISOString()}) {
    for (const ctx of projects.values()) {
      for (const client of ctx.clients) writeFrame(client, 'reload', payload);
    }
  }

  function closeAll() {
    for (const ctx of [...projects.values()]) {
      for (const client of [...ctx.clients]) closeClient(client);
      stopContext(ctx);
    }
    projects.clear();
  }

  return {handleStream, broadcastReload, closeAll};
}
