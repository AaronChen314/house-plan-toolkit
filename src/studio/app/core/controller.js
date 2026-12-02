// 设计工作台：纯 JS 控制器（路由驱动预取 + 全部写动作编排）。
// 零 Preact / JSX / DOM 渲染依赖：读走 core/transport.js 只读端点，写 100% 经 POST /api/run。
import {getJson, runAction as postAction} from './transport.js';
import {formatHash, parseHash, defaultRoute} from './route.js';
import {resolveCommand} from './commands.js';
import {selectActiveScheme, selectActiveVersion} from './store.js';
const NOOP = () => {};

export function latestSeqOf(scheme) {
  const list = Array.isArray(scheme?.versions) ? scheme.versions : [];
  return list.reduce((best, item) => (Number.isInteger(Number(item?.seq)) && Number(item.seq) > best ? Number(item.seq) : best), 0);
}

export function nextSchemeId(schemes) {
  const used = new Set((schemes || []).map(item => item?.scheme));
  for (let i = 0; i < 26; i += 1) {
    const id = `scheme-${String.fromCharCode(97 + i)}`;
    if (!used.has(id)) return id;
  }
  return `scheme-${Date.now().toString(36)}`;
}

// 显式深链（#/design/... 或 #/deliver/...）：有它时首屏不改道。
function explicitRouteFromLocation() {
  const location = globalThis.location;
  return location && typeof location.hash === 'string' ? parseHash(location.hash || '') : null;
}

// store 须提供 getState / dispatch；所有读写都经它，控制器自身不持有状态。
export function createStudioController({
  projectPath = '',
  store,
  getJsonImpl = getJson,
  runActionImpl = postAction,
  onBusy = NOOP,
  onError = NOOP,
  onNotify = NOOP
} = {}) {
  if (!store || typeof store.getState !== 'function' || typeof store.dispatch !== 'function') {
    throw new TypeError('createStudioController 需要带 getState / dispatch 的 store');
  }
  const readState = () => store.getState();
  const dispatch = action => store.dispatch(action);
  // 路由驱动取数键：命中即不再请求，force 时整体失效。
  const keys = {overview: '', designs: '', design: '', model: '', diff: '', landed: ''};
  // 同类请求递增序号：慢请求回来时若已被新路由取代，直接丢弃结果。
  const tokens = {overview: 0, designs: 0, design: 0, model: 0, diff: 0, right: 0};
  let compareActive = false;
  const invalidate = () => Object.keys(keys).forEach((name) => { keys[name] = ''; });

  // ---------- 只读取数 ----------
  const scoped = (params) => new URLSearchParams({project: projectPath, ...params}).toString();
  async function guarded(kind, url, apply) {
    const token = ++tokens[kind];
    const data = await getJsonImpl(url);
    if (tokens[kind] === token) apply(data);
    return data;
  }
  const loadProject = () => guarded('overview', `/api/project?path=${encodeURIComponent(projectPath)}`,
    data => dispatch({type: 'remote/projectLoaded', data}));
  const loadDesigns = () => guarded('designs', `/api/designs?project=${encodeURIComponent(projectPath)}`,
    data => dispatch({type: 'remote/designsLoaded', data}));
  const loadDesign = (scheme, seq) => guarded('design',
    `/api/design?${scoped({scheme, ...(Number.isInteger(seq) ? {seq: String(seq)} : {})})}`,
    data => dispatch({type: 'remote/designLoaded', data}));
  function loadModel({scheme, seq, floor, dataset}) {
    const query = scoped({
      ...(scheme ? {scheme} : dataset ? {dataset} : {}),
      ...(Number.isInteger(seq) ? {seq: String(seq)} : {}), ...(floor ? {floor} : {})
    });
    return guarded('model', `/api/model?${query}`,
      data => dispatch({type: 'remote/modelLoaded', data, baseModel: data?.model ?? null}));
  }
  // 对比右侧模型：失败只落 rightError，不打断左侧视口。
  async function loadRightModel(scheme, seq) {
    const token = ++tokens.right;
    try {
      const data = await getJsonImpl(`/api/model?${scoped({scheme, seq: String(seq)})}`);
      if (tokens.right === token) dispatch({type: 'remote/rightModelLoaded', data: data?.model ?? null});
    } catch (error) {
      if (tokens.right === token) dispatch({type: 'remote/rightModelLoaded', data: null, error: error?.message || '对比稿读取失败'});
    }
  }
  // 差异失败只表示这一对稿次暂无可比数据，界面按空态渲染。
  async function loadDiff(left, right) {
    const token = ++tokens.diff;
    try {
      const data = await getJsonImpl(`/api/diff?${scoped({left, right})}`);
      if (tokens.diff === token) dispatch({type: 'remote/diffLoaded', data});
    } catch {
      if (tokens.diff === token) dispatch({type: 'remote/diffLoaded', data: null});
    }
  }

  // ---------- 导航与通用写操作 ----------
  function navigate(patch, {replace = false} = {}) {
    const next = {...(readState().route || defaultRoute()), ...patch};
    dispatch({type: 'route/change', route: next});
    const location = globalThis.location;
    if (!location) return next;
    const complete = next.workMode === 'baseline' ? Boolean(next.dataset) : Boolean(next.scheme && next.seq);
    const hash = complete ? formatHash(next) : '';
    if (!hash || hash === '#/design' || location.hash === hash) return next;
    if (replace && globalThis.history?.replaceState) globalThis.history.replaceState(null, '', hash);
    else location.hash = hash;
    return next;
  }
  function setMode(mode) {
    const current = readState();
    const route = current.route || defaultRoute();
    const schemes = current.remote?.designs?.schemes || [];
    const active = schemes.find(item => item?.scheme === route.scheme) || schemes[0] || null;
    if (mode === 'baseline') {
      const datasets = current.remote?.designs?.datasets || [];
      const dataset = route.dataset || active?.dataset || datasets[0]?.id || null;
      navigate({workMode: 'baseline', dataset, subview: route.subview || 'canvas'});
      return;
    }
    const seq = Number.isInteger(route.seq) ? route.seq : latestSeqOf(active);
    if (!active || !seq) { onError('还没有设计方案，先在原始房况里核对房况后新建方案'); setMode('baseline'); return; }
    navigate({workMode: mode, scheme: active.scheme, seq, modality: route.modality || 'plan2d'});
  }
  async function perform(capability, params, {label = '', done = '', silent = false} = {}) {
    if (!projectPath) return null;
    onBusy(label || capability);
    onError('');
    try {
      const result = await runActionImpl(projectPath, capability, params);
      if (!silent) onNotify(done || result?.summary || '已完成');
      return result;
    } catch (error) {
      onError(error?.message || '操作未能完成');
      return null;
    } finally { onBusy(''); }
  }
  async function runCommand(actionId, ctx = {}, options = {}) {
    const resolved = resolveCommand(actionId, ctx);
    return resolved ? perform(resolved.capability, resolved.params, {label: options.label || resolved.label, done: options.done}) : null;
  }
  async function refresh(routeOverride = null) {
    if (!projectPath) return null;
    // 概览只影响文件清单，缺了也不该挡住方案刷新。
    await loadProject().catch(() => null);
    const designs = await loadDesigns();
    const route = routeOverride || readState().route || defaultRoute();
    if (route.workMode === 'baseline') return designs;
    const active = (designs?.schemes || []).find(item => item?.scheme === route.scheme) || designs?.schemes?.[0];
    const seq = Number.isInteger(route.seq) ? route.seq : latestSeqOf(active);
    if (!active || !seq) return designs;
    await loadDesign(active.scheme, seq);
    await loadModel({scheme: active.scheme, seq});
    return designs;
  }
  // 写操作收尾：快照重取失败只提示，路由跳转与提示语按需执行。
  async function finish(result, {refreshRoute = null, go = null, message = '', refreshError = '刷新方案数据失败'} = {}) {
    if (!result) return null;
    if (refreshRoute) {
      try { await refresh(refreshRoute); } catch (error) { onError(error?.message || refreshError); }
    }
    if (go) navigate(go);
    if (message) onNotify(message);
    return result;
  }
  function currentTarget() {
    const current = readState();
    return {
      state: current,
      scheme: current.route?.scheme ?? selectActiveScheme(current)?.scheme ?? null,
      seq: selectActiveVersion(current)?.seq ?? current.route?.seq ?? null
    };
  }
  // 当前稿上的两参动作（定稿 / 复检）：目标不完整时直接不写。
  async function writeTarget(actionId, {label, message = '', refreshError = '刷新方案数据失败'}) {
    const {state, scheme, seq} = currentTarget();
    if (!scheme || !Number.isInteger(seq)) return null;
    const result = await perform(actionId, {scheme, seq}, {label});
    return finish(result, {refreshRoute: {workMode: state.route?.workMode || 'design', scheme, seq}, message, refreshError});
  }
  // 新建 / 复制方案后的统一收尾：刷新第 1 稿并跳到方案设计。
  async function created(result, scheme, message) {
    const route = {workMode: 'design', scheme, seq: 1};
    return finish(result, {refreshRoute: route, go: {...route, modality: 'plan2d'}, message});
  }
  function ensureDraftPayload() {
    const s = readState();
    const v = selectActiveVersion(s);
    return {
      scheme: v?.scheme ?? s.route?.scheme ?? null,
      parentSeq: v?.seq ?? (Number.isInteger(s.route?.seq) ? s.route.seq : null),
      datasetId: v?.dataset ?? s.remote?.design?.design?.dataset ?? null,
      baseHash: s.remote?.design?.baseHash ?? {},
      initialPayload: v?.payload ?? null
    };
  }
  function enterEdit() {
    const current = readState();
    if (!current.draft) dispatch({type: 'draft/enter', ...ensureDraftPayload()});
    const modality = (current.route || defaultRoute()).modality;
    if (modality && modality !== 'plan2d' && modality !== 'split') navigate({modality: 'plan2d'});
    onNotify('已进入微调状态，改完后点「存为新稿」即可留档');
  }
  function mutate(mutator) {
    const current = readState();
    if (current.draft) return dispatch({type: 'draft/mutate', mutator});
    dispatch({type: 'draft/enter', ...ensureDraftPayload()});
    // 先让草稿落地一次，再把这一笔改动叠上去（reducer 只在有草稿时应用改动）。
    queueMicrotask(() => dispatch({type: 'draft/mutate', mutator}));
  }
  async function commitDraft(note) {
    const current = readState();
    const draft = current.draft;
    const scheme = draft?.scheme ?? selectActiveVersion(current)?.scheme ?? current.route?.scheme;
    if (!draft || !scheme) return null;
    const result = await runCommand('design.patch', {
      scheme, payload: draft.payload, parentSeq: draft.parentSeq,
      baseDatasetHash: draft.baseHash?.datasetHash, basePayloadHash: draft.baseHash?.payloadHash, note
    }, {label: '存为新一稿'});
    if (!result) return null;
    const seq = result.data?.seq;
    dispatch({type: 'draft/discard'});
    if (Number.isInteger(seq)) navigate({workMode: 'design', scheme, seq, modality: current.route?.modality || 'plan2d'});
    await finish(result, {refreshRoute: {workMode: 'design', scheme, seq: Number.isInteger(seq) ? seq : current.route?.seq}});
    const suffix = result.data?.status === 'confirmed' ? '已定稿' : '推敲中';
    onNotify(result.data?.unchanged ? '内容没有变化，未生成新稿' : `已存为第 ${seq ?? '新'} 稿（${suffix}）`);
    return result;
  }
  const confirmVersion = () => writeTarget('design.confirm', {label: '设为定稿', message: '已设为定稿，可以生成正式图纸与交付包'});
  const checkNow = () => writeTarget('program.check', {label: '运行空间校验', refreshError: '刷新检查结果失败'});
  async function createScheme() {
    const current = readState();
    const datasets = current.remote?.designs?.datasets || [];
    const dataset = current.route?.dataset || datasets.find(item => item?.status === 'confirmed')?.id || datasets[0]?.id;
    if (!dataset) { onError('还没有可用的原始房况底图，请先在原始房况模式核对房况'); return null; }
    const scheme = nextSchemeId(current.remote?.designs?.schemes || []);
    return created(await perform('design.create', {scheme, dataset}, {label: '新建方案'}), scheme, '已新建方案，可以从原始房况开始推敲');
  }
  async function forkScheme() {
    const {state, scheme, seq} = currentTarget();
    if (!scheme || !Number.isInteger(seq)) return null;
    const next = nextSchemeId(state.remote?.designs?.schemes || []);
    const result = await perform('design.fork', {from: `${scheme}#${seq}`, scheme: next}, {label: '复制新方案'});
    return created(result, next, '已复制为新方案，之后的修改不会影响原方案');
  }
  function rebaseDraftToLatest() {
    const latest = readState().remote?.design;
    dispatch({type: 'draft/rebaseToLatest', design: latest, baseHash: latest?.baseHash});
    onNotify('已把当前改动合并到最新稿');
  }

  // ---------- 首屏落点与路由驱动取数 ----------
  // 首次进项目按原规则算落点：有方案落到最近一稿，没方案落到原始房况，显式深链不改道。
  function landingPatch(designs, explicitRoute) {
    const route = readState().route || defaultRoute();
    const schemes = Array.isArray(designs?.schemes) ? designs.schemes : [];
    const datasets = Array.isArray(designs?.datasets) ? designs.datasets : [];
    const deepLinked = (route.workMode === 'design' || route.workMode === 'deliver') && route.scheme && Number.isInteger(route.seq);
    if (schemes.length) {
      if (deepLinked || (route.workMode === 'baseline' && route.dataset)) return null;
      const active = schemes.find(item => item?.scheme === route.scheme) || schemes[0];
      const seq = Number.isInteger(route.seq) ? route.seq : latestSeqOf(active);
      return seq ? {workMode: 'design', scheme: active.scheme, seq, modality: route.modality || 'plan2d'} : null;
    }
    const explicit = explicitRoute ?? explicitRouteFromLocation();
    const explicitWork = explicit && (explicit.workMode === 'design' || explicit.workMode === 'deliver') && Boolean(explicit.scheme);
    return explicitWork ? null : {workMode: 'baseline', dataset: datasets[0]?.id || '', subview: 'canvas'};
  }
  // 缺目标稿次时给一稿最合理的默认对比对象：同方案上一稿，否则另一方案最近一稿。
  function defaultCompareTarget(designs, route) {
    const schemes = Array.isArray(designs?.schemes) ? designs.schemes : [];
    const versionsOf = (item) => (item?.versions || []).slice().sort((a, b) => Number(b.seq) - Number(a.seq));
    const earlier = versionsOf(schemes.find(item => item?.scheme === route.scheme)).find(version => Number(version?.seq) < route.seq);
    if (earlier) return {rightScheme: route.scheme, rightSeq: earlier.seq};
    const other = schemes.find(item => item?.scheme !== route.scheme);
    const latest = versionsOf(other)[0];
    return other && latest ? {rightScheme: other.scheme, rightSeq: latest.seq} : null;
  }

  async function syncRoute({initialProject = null, explicitRoute = null, force = false} = {}) {
    if (!projectPath) return null;
    if (force) invalidate();
    const wantOverview = force || (initialProject === null && keys.overview !== projectPath);
    const [, designs] = await Promise.all([
      wantOverview ? loadProject().then((data) => { keys.overview = projectPath; return data; })
        : Promise.resolve(readState().remote?.project ?? initialProject),
      force || keys.designs !== projectPath ? loadDesigns().then((data) => { keys.designs = projectPath; return data; })
        : Promise.resolve(readState().remote?.designs)
    ]);
    if (keys.landed !== projectPath) {
      keys.landed = projectPath;
      const patch = landingPatch(designs, explicitRoute);
      if (patch) navigate(patch, {replace: true});
    }
    const route = readState().route || defaultRoute();
    const seq = Number.isInteger(route.seq) ? route.seq : null;
    const key = `${route.scheme}:${route.seq ?? 'latest'}`;
    if ((route.workMode === 'design' || route.workMode === 'deliver') && route.scheme && keys.design !== key) {
      keys.design = key;
      await loadDesign(route.scheme, seq);
    }
    if (route.workMode !== 'baseline' && route.scheme && keys.model !== key) {
      keys.model = key;
      await loadModel({scheme: route.scheme, seq});
    }
    const comparing = route.workMode === 'design' && route.modality === 'compare';
    if (!comparing) {
      if (compareActive) {
        compareActive = false;
        keys.diff = '';
        dispatch({type: 'remote/rightModelLoaded', data: null, error: null});
        dispatch({type: 'remote/diffLoaded', data: null});
      }
      return designs;
    }
    compareActive = true;
    let rightScheme = route.rightScheme ?? null;
    let rightSeq = Number.isInteger(route.rightSeq) ? route.rightSeq : null;
    if ((!rightScheme || !rightSeq) && route.scheme && seq) {
      const target = defaultCompareTarget(designs, route);
      if (target) { navigate(target, {replace: true}); rightScheme = target.rightScheme; rightSeq = target.rightSeq; }
    }
    const pairKey = `${route.scheme}:${seq}->${rightScheme}:${rightSeq}`;
    if (route.scheme && seq && rightScheme && rightSeq && keys.diff !== pairKey) {
      keys.diff = pairKey;
      await Promise.all([
        loadDiff(`${route.scheme}:${seq}`, `${rightScheme}:${rightSeq}`),
        loadRightModel(rightScheme, rightSeq)
      ]);
    }
    return designs;
  }
  return {
    store, readState, dispatch, navigate, setMode, refresh, perform, runCommand, enterEdit, mutate, commitDraft,
    confirmVersion, createScheme, forkScheme, checkNow, rebaseDraftToLatest, syncRoute, invalidate
  };
}
