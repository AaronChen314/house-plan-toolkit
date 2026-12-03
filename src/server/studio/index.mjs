// L4 宿主（工作台服务端）唯一入口：静态前端 + 只读聚合端点 + 唯一写入口 POST /api/run。
// 仅绑定回环地址；项目写入 100% 走已注册能力，本层不存在任何专用写路由。
// 开发态 --watch：esbuild context() 增量重编前端包、动态读取最新样式并经 StreamHub 推送 reload。
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import {fileURLToPath} from 'node:url';
import {build as esbuildBuild, context as esbuildContext} from 'esbuild';
import {ROOT} from '../../root.mjs';
import {STAGES, initPlugins, listCapabilities, listPlanned, pluginSummary, projectOverview, runCapability} from '../../capabilities/index.mjs';
import {resolveInside} from '../../capabilities/context.mjs';
import {pluginsEnabled} from '../../contracts/plugins.mjs';
import {readJsonBody, send} from './shared.mjs';
import {handleReadModel} from './read-model.mjs';
import {handleReadGeometry} from './read-geometry.mjs';
import {createStreamHub} from './stream-hub.mjs';

const STUDIO = path.join(ROOT, 'src/studio');
const APP_ENTRY = path.join(STUDIO, 'app/main.jsx');
const STYLES = path.join(STUDIO, 'styles.css');
const DIST = path.join(STUDIO, '__dist__');
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.glb': 'model/gltf-binary', '.gltf': 'model/gltf+json',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.svg': 'image/svg+xml',
  '.fbx': 'application/octet-stream', '.obj': 'text/plain; charset=utf-8', '.md': 'text/markdown; charset=utf-8'
};

// 代码分割：三维与分屏（three / GLTFLoader）被拆成 /chunks/*，首屏只拉 2D 所需的 /app.js。
const BUILD_OPTIONS = {
  entryPoints: {app: APP_ENTRY},
  outdir: DIST,
  bundle: true, splitting: true, write: false, format: 'esm',
  chunkNames: 'chunks/[name]-[hash]',
  target: ['es2022'], jsxFactory: 'h', jsxFragment: 'Fragment', loader: {'.jsx': 'jsx'},
  define: {'process.env.NODE_ENV': '"production"'}, logLevel: 'silent'
};

// 把一次构建的全部产物放进内存：键统一成 URL 路径（'/app.js'、'/chunks/xxx.js'）。
function bundleFiles(result) {
  const files = new Map();
  for (const file of result.outputFiles || []) {
    const rel = path.relative(DIST, file.path).split(path.sep).join('/');
    files.set(`/${rel}`, file.text);
  }
  return files;
}

// 开发态热更新：增量重编前端包 + 样式变更即时生效，构建成功后经 StreamHub 通知浏览器 reload。
async function startWatcher(streams, onBundle) {
  let css = fs.readFileSync(STYLES, 'utf8');
  const ctx = await esbuildContext({
    ...BUILD_OPTIONS,
    plugins: [{
      name: 'studio-reload',
      setup(builder) {
        builder.onEnd(result => {
          if (result.errors.length || !result.outputFiles?.length) return;
          onBundle(bundleFiles(result));
          streams.broadcastReload();
        });
      }
    }]
  });
  await ctx.rebuild();
  await ctx.watch();

  let cssTimer = null;
  const stylesWatcher = fs.watch(STYLES, () => {
    if (cssTimer) return;
    cssTimer = setTimeout(() => {
      cssTimer = null;
      css = fs.readFileSync(STYLES, 'utf8');
      streams.broadcastReload();
    }, 60);
  });

  return {
    styles: () => css,
    close: async () => {
      if (cssTimer) clearTimeout(cssTimer);
      stylesWatcher.close();
      await ctx.dispose();
    }
  };
}

let assets = new Map();

export async function startStudio({project, port = 0, host = '127.0.0.1', watch = false} = {}) {
  const defaultProject = project ? path.resolve(project) : '';
  const shell = fs.readFileSync(path.join(STUDIO, 'index.html'), 'utf8');
  const streams = createStreamHub();
  assets = new Map();

  const appsWatcher = watch ? await startWatcher(streams, (files) => { assets = files; }) : null;
  if (!appsWatcher) assets = bundleFiles(await esbuildBuild(BUILD_OPTIONS));

  await initPlugins({
    projectDir: defaultProject ? path.dirname(defaultProject) : undefined,
    enabled: pluginsEnabled(process.env.SPACE_PLUGINS)
  });

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, `http://${req.headers.host || host}`);
      const p = url.pathname;

      if (req.method === 'GET' && p === '/api/stream') return streams.handleStream(req, res, url);
      if (handleReadModel(req, res, url)) return;
      if (await handleReadGeometry(req, res, url)) return;

      if (req.method === 'GET' && (p === '/' || p === '/index.html')) {
        const html = shell.replace('<!--BOOT-->', `<script>window.__STUDIO_PROJECT__=${JSON.stringify(defaultProject)}</script>`);
        return send(res, 200, html, MIME['.html']);
      }
      // 主入口 /app.js 与按需加载的 /chunks/*.js 都从当前内存构建产物直出。
      if (req.method === 'GET' && (p === '/app.js' || p.startsWith('/chunks/'))) {
        const js = assets.get(p);
        if (!js) return send(res, 404, JSON.stringify({error: 'not found'}));
        return send(res, 200, js, MIME['.js']);
      }
      if (req.method === 'GET' && p === '/styles.css') {
        return send(res, 200, appsWatcher ? appsWatcher.styles() : fs.readFileSync(STYLES, 'utf8'), MIME['.css']);
      }

      // 内置 CC0 家具三维资产只读静态接口（供 Stage3DView 按单件 assetId 异步加载与缓存）。
      if (req.method === 'GET' && p.startsWith('/api/assets/furniture/')) {
        const fileName = decodeURIComponent(p.slice('/api/assets/furniture/'.length));
        if (!/^[a-z0-9._-]+\.(glb|json)$/i.test(fileName)) return send(res, 400, JSON.stringify({error: '非法的家具资产文件名'}));
        const abs = path.join(ROOT, 'src', 'furniture', 'assets', fileName);
        if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) return send(res, 404, JSON.stringify({error: '家具资产不存在'}));
        const type = MIME[path.extname(abs).toLowerCase()] || 'application/octet-stream';
        res.writeHead(200, {'content-type': type, 'cache-control': 'public, max-age=3600'});
        return fs.createReadStream(abs).pipe(res);
      }

      if (req.method === 'GET' && p === '/api/capabilities') {
        return send(res, 200, JSON.stringify({stages: STAGES, capabilities: listCapabilities(), planned: listPlanned(), plugins: pluginSummary()}));
      }

      if (req.method === 'GET' && p === '/api/project') {
        const file = url.searchParams.get('project') || url.searchParams.get('path');
        if (!file) return send(res, 400, JSON.stringify({error: '缺少 path'}));
        return send(res, 200, JSON.stringify(projectOverview(file)));
      }

      if (req.method === 'GET' && p === '/api/file') {
        const projectDir = url.searchParams.get('project');
        const rel = url.searchParams.get('path');
        if (!projectDir || !rel) return send(res, 400, JSON.stringify({error: '缺少 project 或 path'}));
        const abs = resolveInside(path.dirname(path.resolve(projectDir)), rel);
        if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) return send(res, 404, JSON.stringify({error: '文件不存在'}));
        const type = MIME[path.extname(abs).toLowerCase()] || 'application/octet-stream';
        res.writeHead(200, {'content-type': type, 'cache-control': 'no-store'});
        return fs.createReadStream(abs).pipe(res);
      }

      // 唯一写入口：所有改动都经已注册能力落地，失败透传结构化 code / details / logs。
      if (req.method === 'POST' && p === '/api/run') {
        const body = await readJsonBody(req);
        if (!body.project || !body.capability) return send(res, 400, JSON.stringify({error: '缺少 project 或 capability'}));
        try {
          const result = await runCapability({project: body.project, capability: body.capability, params: body.params || {}});
          return send(res, 200, JSON.stringify({ok: true, ...result}));
        } catch (e) {
          return send(res, 200, JSON.stringify({ok: false, code: e.code || 'E_EXEC_PROCESS', error: e.message, message: e.message, ...(e.details ? {details: e.details} : {}), logs: e.logs || []}));
        }
      }

      return send(res, 404, JSON.stringify({error: 'not found'}));
    } catch (e) {
      return send(res, 500, JSON.stringify({error: e.message}));
    }
  });

  await new Promise((resolve) => server.listen(port, host, resolve));
  const actualPort = server.address().port;
  return {
    url: `http://${host}:${actualPort}/`,
    port: actualPort,
    close: async () => {
      streams.closeAll();
      if (appsWatcher) await appsWatcher.close();
      await new Promise((resolve) => {
        server.close(resolve);
        if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
      });
    }
  };
}
