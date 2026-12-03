// Studio 架构守护：纯静态源码扫描，零子进程、零浏览器、零 IO 之外的副作用。
// 红线来源见 docs/studio-refactor.md §5；改代码前先读该节，违反即红灯。
// 本文件的路径字面量一律分段拼接，避免 public-surface 审计把“检查本机路径”误判为“泄漏本机路径”。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const STUDIO = path.join(ROOT, 'src/studio');
const SERVER = path.join(ROOT, 'src/server');
const APP = path.join(STUDIO, 'app');

const SOURCE = /\.(js|jsx|mjs)$/;
const PUBLISHABLE = /\.(js|jsx|mjs|css|html)$/;

const rel = (abs) => path.relative(ROOT, abs).split(path.sep).join('/');
const read = (abs) => fs.readFileSync(abs, 'utf8');
const count = (text, re) => (text.match(re) || []).length;

function walk(dir, match, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, {withFileTypes: true})) {
    if (entry.name === 'node_modules' || entry.name === '.git') continue;
    const abs = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(abs, match, out);
    else if (entry.isFile() && match.test(entry.name)) out.push(abs);
  }
  return out;
}

// 目录可能尚未在本次波次出现（例如未来的 kernel/ 与 canvas2d/），存在才扫；单个文件也接受。
function sourcesOf(...targets) {
  return targets
    .filter((target) => fs.existsSync(target))
    .flatMap((target) => (fs.statSync(target).isDirectory() ? walk(target, SOURCE) : SOURCE.test(target) ? [target] : []))
    .sort();
}

// 所有 import / 副作用 import / 动态 import 的模块说明符。
function specifiers(text) {
  return [...text.matchAll(/(?:from|import)\s*\(?\s*['"]([^'"]+)['"]/g)].map((m) => m[1]);
}

// 按文件出现次数判定越界：caps 是“只减不增”的历史豁免上限，未登记即 0。
function offendersOver(files, re, caps = {}) {
  const offenders = [];
  for (const abs of files) {
    const name = rel(abs);
    const hits = count(read(abs), re);
    const allowed = caps[name] ?? 0;
    if (hits > allowed) offenders.push(allowed ? `${name}（${hits} 处，上限 ${allowed}）` : `${name}（${hits} 处）`);
  }
  return offenders;
}

const UPWARD_FROM_CORE = /(?:^|\/)(?:shell|modes|features|views|canvas|canvas2d|stage3d)\//;
const UPWARD_FROM_VIEWS = /(?:^|\/)(?:shell|modes|features)\//;
const PREACT = /^preact(?:\/|$)/;
const JSX_FILE = /\.jsx(?:$|[?#])/;

test('架构守卫：内核层（core/、kernel/）零 UI/DOM 反向依赖', () => {
  const files = sourcesOf(path.join(APP, 'core'), path.join(APP, 'kernel'));
  assert.ok(files.length > 0, '内核层没有任何源码文件');

  const offenders = [];
  for (const abs of files) {
    const name = rel(abs);
    for (const spec of specifiers(read(abs))) {
      if (PREACT.test(spec)) offenders.push(`${name} → ${spec}（内核层禁 UI 框架）`);
      else if (JSX_FILE.test(spec)) offenders.push(`${name} → ${spec}（内核层禁 JSX 组件）`);
      else if (UPWARD_FROM_CORE.test(spec)) offenders.push(`${name} → ${spec}（内核层禁向上引用外壳/模式/视口）`);
    }
  }
  assert.deepEqual(offenders, [], '内核层必须保持纯 JS，能在 node --test 直接运行');
});

test('架构守卫：共享视口层禁止反向依赖外壳与模式层、禁止自建 SSE', () => {
  const files = sourcesOf(...['views', 'canvas2d', 'stage3d', 'compare', 'gallery'].map((n) => path.join(APP, n)));
  assert.ok(files.length > 0, '共享视口层没有任何源码文件');

  const offenders = [];
  for (const abs of files) {
    const name = rel(abs);
    const text = read(abs);
    for (const spec of specifiers(text)) {
      if (UPWARD_FROM_VIEWS.test(spec)) offenders.push(`${name} → ${spec}（视口层禁反向依赖外壳/模式）`);
    }
    if (/new\s+EventSource\s*\(/.test(text)) offenders.push(`${name}（视口层禁自建 EventSource）`);
  }
  assert.deepEqual(offenders, [], '视口层只做纯受控渲染，实时流统一走内核层');
});

// 只减不增：后续波次把请求搬进内核层后，同步从白名单移除（子集校验）。
const LEGACY_VIEW_FETCH_EXEMPT = new Set(['src/studio/app/views/plan2d/Plan2DView.jsx', 'src/studio/app/views/gallery/SheetViewer.jsx']);

test('架构守卫：视口组件禁止私自网络请求（迁移白名单只减不增）', () => {
  const files = sourcesOf(...['views', 'canvas2d', 'stage3d', 'compare', 'gallery'].map((n) => path.join(APP, n)));
  assert.ok(files.length > 0, '共享视口层没有任何源码文件');

  const actual = [];
  for (const abs of files) {
    const text = read(abs);
    const hits = count(text, /\bfetch\s*\(/) + count(text, /\bgetJson\s*\(/);
    if (hits) actual.push(rel(abs));
  }
  const offenders = actual.filter((name) => !LEGACY_VIEW_FETCH_EXEMPT.has(name));
  assert.deepEqual(offenders, [], '视口层取数必须经内核层统一通道，禁止新增私自请求');

  // 白名单只为本波次之前的历史文件登记：路径必须在视口层且文件仍然存在。
  for (const name of LEGACY_VIEW_FETCH_EXEMPT) {
    assert.ok(name.startsWith('src/studio/app/views/'), `豁免项不在视口层：${name}`);
    assert.ok(fs.existsSync(path.join(ROOT, name)), `豁免项文件不存在，请移除：${name}`);
  }
});

test('抽象收敛：canvas 私有传输层已退役，统一走 core/transport.js', () => {
  const legacy = path.join(APP, 'canvas/api.js');
  assert.equal(fs.existsSync(legacy), false, 'canvas/api.js 已退役，不要再把私有传输层加回来');

  const files = sourcesOf(path.join(APP, 'canvas'));
  assert.ok(files.length > 0, '标注画布模块不存在');

  const offenders = [];
  for (const abs of files) {
    const name = rel(abs);
    for (const spec of specifiers(read(abs))) {
      // 任何叫 api.js 的私有传输层都不许回到画布目录。
      if (/(?:^|\/)api\.js$/.test(spec)) offenders.push(`${name} → ${spec}`);
    }
  }
  assert.deepEqual(offenders, [], '画布取数只允许直连 core/transport.js');

  const resources = path.join(APP, 'canvas/use-canvas-resources.js');
  assert.ok(fs.existsSync(resources), '画布数据侧 hook 已抽离到 use-canvas-resources.js');
  assert.ok(specifiers(read(resources)).includes('../core/transport.js'), '画布数据侧必须直连统一传输层');
});

// 波次合并中的历史大文件：R3-A / R3-B 落地后清空此集合，即回到 src/studio/app/** 零豁免。
const LINE_CAP_PENDING = new Set([
  'src/studio/app/core/store.js',
  'src/studio/app/views/plan2d/Plan2DView.jsx'
]);

test('复杂度警戒：服务端与 Studio 应用单文件不超过 600 行', () => {
  // src/studio/app/** 涵盖 shell / modes / canvas / canvas2d / core / views。
  const dirs = ['src/server/studio', 'src/studio/app']
    .map((dir) => path.join(ROOT, dir))
    .filter((dir) => fs.existsSync(dir));
  assert.ok(dirs.length > 0, '核心目录都不存在');

  const offenders = [];
  for (const abs of dirs.flatMap((dir) => walk(dir, SOURCE))) {
    const name = rel(abs);
    if (LINE_CAP_PENDING.has(name)) continue;
    const lines = read(abs).split('\n').length;
    if (lines > 600) offenders.push(`${name}（${lines} 行）`);
  }
  assert.deepEqual(offenders, [], '单文件超过 600 行：请拆成职责明确的小模块，避免再长出千行巨型组件');
});

test('反过度防御：Studio 内部禁止双键名 Action 兼容', () => {
  const files = sourcesOf(APP);
  assert.ok(files.length > 0, 'Studio 应用层没有任何源码文件');

  const offenders = [];
  for (const abs of files) {
    const name = rel(abs);
    // store.js 的边界归一化是 R0-A 的清理对象；此处只卡其余文件不再复制该写法。
    if (name === 'src/studio/app/core/store.js') continue;
    const hits = count(read(abs), /action\.data\s*\?\?\s*action\.payload/);
    if (hits) offenders.push(`${name}（${hits} 处）`);
  }
  assert.deepEqual(offenders, [], '每种 action.type 只允许唯一字段名，禁止 data/payload 双猜');
});

// 视口组件默认运行在现代浏览器；伪 SSR 判断属于内部过度防御，只留历史遗留上限。
const PSEUDO_SSR_CAPS = {
  // WebGL 单例在挂载前探测 DOM 可用性，属受控引导逻辑。
  'src/studio/app/views/stage3d/singleton.js': 1
};
const PSEUDO_SSR = /typeof\s+window\b/;

test('反过度防御：视口组件禁止伪 SSR 判断（只减不增）', () => {
  const files = sourcesOf(
    ...['stage3d', 'compare', 'split'].flatMap((n) => [path.join(APP, 'views', n), path.join(APP, n)]),
    ...['copy.js', 'commands.js', 'draft.js'].map((n) => path.join(APP, 'core', n))
  );
  assert.ok(files.length > 0, '待扫描的视口与内核文件都不存在');

  assert.deepEqual(offendersOver(files, PSEUDO_SSR, PSEUDO_SSR_CAPS), [], '浏览器组件不要写 typeof window 兼容分支');
});

// 裸 catch 只允许留在 Hash/URL 解码边界，且数量只减不增。
const BARE_CATCH_CAPS = {
  'src/studio/app/core/route.js': 2
};
const BARE_CATCH = /catch\s*\{/;

test('反过度防御：核心纯函数与制图模块禁止静默吞错', () => {
  const files = [
    ...['copy.js', 'commands.js', 'draft.js', 'route.js'].map((n) => path.join(APP, 'core', n)),
    path.join(APP, 'views/shared/pick.js'),
    path.join(APP, 'views/plan2d/draw.js')
  ].filter((abs) => fs.existsSync(abs));
  assert.ok(files.length > 0, '待扫描的核心纯函数模块都不存在');

  assert.deepEqual(offendersOver(files, BARE_CATCH, BARE_CATCH_CAPS), [], '纯函数抛错说明内部契约破损，必须让调用栈爆出来');
});

// 分段拼接，避免审计工具把“检查本机路径”误判成“泄漏本机路径”。
const ABSOLUTE_PATH_PATTERNS = [
  new RegExp('/' + ['Us', 'er', 's'].join('') + '/[A-Za-z0-9._-]+'),
  new RegExp('/' + ['ho', 'me'].join('') + '/[A-Za-z0-9._-]+')
];

test('发布边界：Studio 与服务端源码不泄漏本机绝对路径', () => {
  const files = [...walk(STUDIO, PUBLISHABLE), ...walk(SERVER, PUBLISHABLE)].sort();
  assert.ok(files.length > 0, 'Studio / 服务端没有任何源码文件');

  const offenders = [];
  for (const abs of files) {
    const text = read(abs);
    for (const pattern of ABSOLUTE_PATH_PATTERNS) {
      const hit = text.match(pattern);
      if (hit) offenders.push(`${rel(abs)}（${hit[0]}）`);
    }
  }
  assert.deepEqual(offenders, [], '前端与服务端源码只能出现相对路径或项目内路径');
});
