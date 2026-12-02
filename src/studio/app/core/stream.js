// 设计工作台：SSE 实时流适配器（封装 GET /api/stream?project=...）。
// 监听 hello / store / job / lock 四类事件与断线状态，支持注入 EventSourceImpl 供 Node 单测。

function parseEventData(event, onError) {
  const raw = event?.data;
  if (raw === undefined || raw === null || raw === '') return {};
  if (typeof raw !== 'string') return raw;
  try {
    return JSON.parse(raw);
  } catch (err) {
    onError?.(err);
    return null;
  }
}

export function connectProjectStream(projectPath, handlers = {}, {
  EventSourceImpl = globalThis.EventSource,
  baseUrl = '/api/stream'
} = {}) {
  if (!projectPath || typeof EventSourceImpl !== 'function') {
    const err = new Error(!projectPath ? '缺少项目路径' : '当前环境不支持 EventSource');
    handlers.onStatus?.({connected: false, error: err});
    handlers.onError?.(err);
    const noop = () => {};
    noop.close = noop;
    return noop;
  }

  const url = `${baseUrl}?project=${encodeURIComponent(projectPath)}`;
  const source = new EventSourceImpl(url);
  let closed = false;

  const listeners = [];
  const bind = (type, fn) => {
    if (typeof source.addEventListener === 'function') {
      source.addEventListener(type, fn);
      listeners.push([type, fn]);
    }
  };

  bind('open', () => {
    if (closed) return;
    handlers.onStatus?.({connected: true});
    handlers.onOpen?.();
  });

  bind('error', (err) => {
    if (closed) return;
    handlers.onStatus?.({connected: false, error: err});
    handlers.onError?.(err);
  });

  bind('hello', (event) => {
    if (closed) return;
    const data = parseEventData(event, handlers.onError);
    if (data === null) return;
    handlers.onStatus?.({connected: true});
    handlers.onHello?.(data, event);
  });

  bind('store', (event) => {
    if (closed) return;
    const data = parseEventData(event, handlers.onError);
    if (data === null) return;
    handlers.onStore?.(data, event);
  });

  bind('job', (event) => {
    if (closed) return;
    const data = parseEventData(event, handlers.onError);
    if (data === null) return;
    handlers.onJob?.(data, event);
  });

  bind('lock', (event) => {
    if (closed) return;
    const data = parseEventData(event, handlers.onError);
    if (data === null) return;
    handlers.onLock?.(data, event);
  });

  // 开发态 `space studio --watch` 增量重编完成后推这个事件，浏览器整页重载。
  bind('reload', (event) => {
    if (closed) return;
    handlers.onReload?.(parseEventData(event, handlers.onError), event);
  });

  function disconnect() {
    if (closed) return;
    closed = true;
    if (typeof source.removeEventListener === 'function') {
      for (const [type, fn] of listeners) {
        source.removeEventListener(type, fn);
      }
    }
    listeners.length = 0;
    if (typeof source.close === 'function') {
      source.close();
    }
    handlers.onStatus?.({connected: false});
  }

  disconnect.close = disconnect;
  return disconnect;
}
