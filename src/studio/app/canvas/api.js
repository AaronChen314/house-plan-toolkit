// 画布的数据读取：视口几何走 /api/geometry，剩下的都走能力。
// 传输与业务逻辑分开：这里不判断该不该写，写一律交给能力层。

const enc = encodeURIComponent;

export async function getJson(url, options) {
  const r = await fetch(url, options);
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error || `HTTP ${r.status}`);
  return data;
}

export function fileUrl(project, rel) {
  return `/api/file?project=${enc(project)}&path=${enc(rel)}`;
}

export async function loadProject(project) {
  return getJson(`/api/project?path=${enc(project)}`);
}

// box: [minx, miny, maxx, maxy]；不传只取摘要（总数与范围）。
export async function loadGeometry(project, box, {limit = 3000, signal, source = 'output/cad/source.json'} = {}) {
  if (!source) return {available: false, reason: '还没有图元索引：先跑 cad.inspect', rows: [], total: 0, bounds: null};
  const params = new URLSearchParams({project, path: source});
  if (box) params.set('box', box.map(v => Math.round(v)).join(','));
  params.set('limit', String(limit));
  return getJson(`/api/geometry?${params}`, {signal});
}

export async function runCapability({project, capability, params}) {
  const data = await getJson('/api/run', {
    method: 'POST',
    headers: {'content-type': 'application/json'},
    body: JSON.stringify({project, capability, params})
  });
  if (!data.ok) {
    const error = new Error(data.error || '执行失败');
    error.code = data.code;
    throw error;
  }
  return data;
}

export async function loadJson(project, rel) {
  const r = await fetch(fileUrl(project, rel));
  if (!r.ok) return null;
  return r.json().catch(() => null);
}
