// 设计工作台：统一传输层（读走只读端点，写 100% 经 POST /api/run）。
// 支持注入 fetchImpl 以便纯 Node 单元测试。

const RUN_ENDPOINT = '/api/run';

export function fileUrl(project, rel) {
  return `/api/file?project=${encodeURIComponent(project)}&path=${encodeURIComponent(rel)}`;
}

export function normalizeTransportError(data, status = 0, fallbackMessage = '请求失败') {
  const errObj = data && typeof data.error === 'object' ? data.error : null;
  const code = errObj?.code || data?.code || 'E_EXEC_PROCESS';
  const message = errObj?.message
    || (typeof data?.error === 'string' ? data.error : null)
    || data?.message
    || (status ? `HTTP ${status}` : fallbackMessage);
  const error = new Error(message);
  error.code = code;
  if (status) error.status = status;
  if (errObj?.category || data?.category) error.category = errObj?.category || data?.category;
  if (errObj?.detail !== undefined) error.detail = errObj.detail;
  else if (data?.detail !== undefined) error.detail = data.detail;
  return error;
}

export async function getJson(url, {fetchImpl = globalThis.fetch, signal, headers} = {}) {
  if (typeof fetchImpl !== 'function') {
    throw normalizeTransportError({code: 'E_EXEC_DEPENDENCY', message: '当前环境缺少 fetch 实现'});
  }
  const response = await fetchImpl(url, {
    method: 'GET',
    ...(headers ? {headers} : {}),
    ...(signal ? {signal} : {})
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw normalizeTransportError(data, response.status, `HTTP ${response.status}`);
  }
  return data;
}

// 文本读取（SVG / 说明文件等）：非 2xx 一律抛结构化错误，成功只回字符串。
export async function getText(url, {fetchImpl = globalThis.fetch, signal, headers} = {}) {
  if (typeof fetchImpl !== 'function') {
    throw normalizeTransportError({code: 'E_EXEC_DEPENDENCY', message: '当前环境缺少 fetch 实现'});
  }
  const response = await fetchImpl(url, {
    method: 'GET',
    ...(headers ? {headers} : {}),
    ...(signal ? {signal} : {})
  });
  if (!response.ok) {
    const data = await response.json().catch(() => ({}));
    throw normalizeTransportError(data, response.status, `HTTP ${response.status}`);
  }
  return response.text();
}

export async function runAction(project, capability, params = {}, {fetchImpl = globalThis.fetch, signal} = {}) {
  if (typeof fetchImpl !== 'function') {
    throw normalizeTransportError({code: 'E_EXEC_DEPENDENCY', message: '当前环境缺少 fetch 实现'});
  }
  const response = await fetchImpl(RUN_ENDPOINT, {
    method: 'POST',
    headers: {'content-type': 'application/json'},
    body: JSON.stringify({project, capability, params}),
    ...(signal ? {signal} : {})
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || data?.ok === false) {
    const error = normalizeTransportError(data, response.status, '能力执行失败');
    error.capability = capability;
    throw error;
  }
  return data;
}

// 视口几何分页：画布只拿当前包围盒内的折线点，不传整包 source.json。
export async function loadGeometry(project, box, {
  limit = 3000,
  signal,
  source = 'output/cad/source.json',
  fetchImpl = globalThis.fetch
} = {}) {
  const query = new URLSearchParams({
    project,
    limit: String(limit),
    path: source
  });
  if (Array.isArray(box) && box.length === 4) query.set('box', box.join(','));
  return getJson(`/api/geometry?${query.toString()}`, {fetchImpl, signal});
}

// 可选附属文件：不存在（404）属正常空态，其余错误必须原样抛出供上层提示。
export async function loadOptionalJson(project, rel, {fetchImpl = globalThis.fetch} = {}) {
  try {
    return await getJson(fileUrl(project, rel), {fetchImpl});
  } catch (error) {
    if (error?.status === 404) return null;
    throw error;
  }
}
