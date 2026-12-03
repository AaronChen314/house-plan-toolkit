// L4 宿主（工作台服务端）视口取数层：索引摘要、包围盒图元分页与画布折线几何。
// 严格只读：只查索引与 cad-source，绝不写任何项目文件。
import path from 'node:path';
import {queryIndex, statIndexFor} from '../../indexer/build.mjs';
import {geometryFor, inBox} from '../../indexer/geometry.mjs';
import {queryProblems} from '../../contracts/index-query.mjs';
import {openStore} from '../../store/index.mjs';
import {sendJson} from './shared.mjs';

// 1) GET /api/index：大图纸的首屏只拿这个，不再传完整 JSON。
async function handleIndex(store, res) {
  sendJson(res, 200, await statIndexFor(store));
}

// 2) GET /api/entities：按包围盒分页返回图元，工作台滚动加载。
async function handleEntities(store, url, res) {
  const rawBox = url.searchParams.get('box');
  const query = {
    dataset: url.searchParams.get('dataset') || undefined,
    box: rawBox ? rawBox.split(',').map(v => Number(v.trim())) : undefined,
    layers: url.searchParams.get('layer') || undefined,
    types: url.searchParams.get('type') || undefined,
    limit: url.searchParams.get('limit') || undefined,
    offset: url.searchParams.get('offset') || undefined,
    count: ['1', 'true'].includes(url.searchParams.get('count') || '')
  };
  const problems = queryProblems(query);
  if (problems.length) return sendJson(res, 400, {error: problems.join('；'), problems});
  sendJson(res, 200, await queryIndex(store, query));
}

// 3) GET /api/geometry：画布要折线点，索引只有包围盒，所以从 cad-source 读并做进程内缓存。
async function handleGeometry(store, url, res) {
  const rawBox = url.searchParams.get('box');
  const box = rawBox ? rawBox.split(',').map(v => Number(v.trim())) : null;
  if (box && (box.length !== 4 || box.some(v => !Number.isFinite(v)))) {
    return sendJson(res, 400, {error: 'box 需要 minx,miny,maxx,maxy'});
  }
  const limit = Math.max(1, Math.min(5000, Number(url.searchParams.get('limit')) || 2000));
  // 允许指定哪个 cad-source：老项目把索引放在 output/cad/source/source.json。
  const rel = url.searchParams.get('path') || 'output/cad/source.json';
  if (!rel.startsWith('output/') || rel.includes('..')) {
    return sendJson(res, 400, {error: 'path 必须是项目 output/ 下的路径'});
  }
  const geom = await geometryFor(store, rel);
  if (!geom.available) {
    return sendJson(res, 200, {available: false, reason: geom.reason, rows: [], total: 0, bounds: null});
  }
  if (!box) {
    return sendJson(res, 200, {available: true, rows: [], total: geom.total, bounds: geom.bounds, truncated: false});
  }
  const page = inBox(geom.entities, box, limit);
  return sendJson(res, 200, {available: true, bounds: geom.bounds, total: page.total, truncated: page.truncated, rows: page.rows});
}

const GEOMETRY_ROUTES = new Set(['/api/index', '/api/entities', '/api/geometry']);

// 统一路由入口：命中返回 true，未命中返回 false 交由 index.mjs 继续分发。
export async function handleReadGeometry(req, res, url) {
  if (!GEOMETRY_ROUTES.has(url.pathname) || req.method !== 'GET') return false;
  try {
    const file = url.searchParams.get('project');
    if (!file) {
      sendJson(res, 400, {error: '缺少 project'});
      return true;
    }
    const store = openStore(path.resolve(file));
    if (url.pathname === '/api/index') await handleIndex(store, res);
    else if (url.pathname === '/api/entities') await handleEntities(store, url, res);
    else await handleGeometry(store, url, res);
  } catch (e) {
    sendJson(res, 500, {error: e?.message || '内部错误'});
  }
  return true;
}
