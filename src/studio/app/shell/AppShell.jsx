// 设计工作台：五区光桌外壳（顶栏 / 左轨 / 中央舞台 / 右检视器 / 底部协同坞）。
//
// 本组件只做编排，不直接画几何、不写项目文件：
//   读：GET /api/project、/api/designs、/api/design、/api/model（均为只读聚合端点）；
//   写：一律经 transport.runAction → POST /api/run 调已注册能力。
//
// 外部接线约定（Wave 3 总装时使用）：
//   <AppShell projectPath={...} project={...} store={studioStore} renderViewport={fn} />
// 也可以直接传 state + dispatch（受控用法）。renderViewport(viewportProps) 是中央舞台插槽，
// 外壳绝不 import views/plan2d 或 views/stage3d，确保与视口组件零耦合。
import {h, Fragment} from 'preact';
import {useState, useEffect, useMemo, useRef, useCallback} from 'preact/hooks';
import {getJson, runAction as postAction} from '../core/transport.js';
import {formatHash, parseHash, defaultRoute} from '../core/route.js';
import {isDraftDirty} from '../core/draft.js';
import {resolveCommand} from '../core/commands.js';
import {
  selectActiveScheme,
  selectActiveVersion,
  selectNewerSurveyDataset,
  selectWorkingMerge,
  selectWorkingModel
} from '../core/store.js';
import {TopModeBar} from './TopModeBar.jsx';
import {LineageRail} from './LineageRail.jsx';
import {InspectorPane} from './InspectorPane.jsx';
import {CliDock} from './CliDock.jsx';
import {RebaseModal} from './RebaseModal.jsx';
import {BaselineMode} from '../modes/BaselineMode.jsx';
import {DesignMode} from '../modes/DesignMode.jsx';
import {DeliverMode} from '../modes/DeliverMode.jsx';

const NOOP = () => {};

function latestSeqOf(scheme) {
  const versions = Array.isArray(scheme?.versions) ? scheme.versions : [];
  return versions.reduce((best, item) => {
    const seq = Number(item?.seq);
    return Number.isInteger(seq) && seq > best ? seq : best;
  }, 0);
}

function nextSchemeId(schemes) {
  const used = new Set((schemes || []).map(item => item?.scheme));
  for (let i = 0; i < 26; i += 1) {
    const id = `scheme-${String.fromCharCode(97 + i)}`;
    if (!used.has(id)) return id;
  }
  return `scheme-${Date.now().toString(36)}`;
}

// 受控 state 优先；只传 store 时按订阅刷新，保证两种接线方式都可用。
function useStudioState(store, providedState, providedDispatch) {
  const [snapshot, setSnapshot] = useState(() => (
    providedState ?? (typeof store?.getState === 'function' ? store.getState() : null)
  ));

  useEffect(() => {
    if (!store || typeof store.subscribe !== 'function') return undefined;
    setSnapshot(store.getState());
    return store.subscribe(next => setSnapshot(next));
  }, [store]);

  const state = providedState ?? snapshot ?? defaultState();
  // dispatch 必须是稳定引用：外壳里的加载类 effect 把它列进依赖，
  // 每次渲染都换新函数会让「取数 → 派发 → 重渲染 → 再取数」变成死循环。
  const dispatch = useMemo(
    () => providedDispatch
      ?? (typeof store?.dispatch === 'function' ? (action => store.dispatch(action)) : NOOP),
    [providedDispatch, store]
  );

  return {state, dispatch};
}

function defaultState() {
  return {
    route: defaultRoute(),
    remote: {project: null, designs: null, design: null, model: null, baseModel: null, diff: null, error: null},
    draft: null,
    runtime: {
      connected: false,
      followCli: true,
      lock: {locked: false},
      activeJob: null,
      jobs: [],
      events: [],
      previews: [],
      pulseHandles: [],
      upstreamNotice: null
    },
    ui: {
      selection: null,
      tool: 'select',
      inspectorTab: 'overview',
      leftCollapsed: false,
      rightCollapsed: false,
      dockExpanded: false,
      cursorMm: null,
      layers: {grid: true, clearance: false, cameras: true, cadRaw: false, underlay: false},
      stage3dOptions: {cutLow: true, exploded: false, ghostDemolish: true, activeCam: null}
    }
  };
}

export function AppShell({
  projectPath = '',
  project = null,
  state: providedState = null,
  dispatch: providedDispatch = null,
  store = null,
  renderViewport = null,
  autoLoad = true,
  reloadSignal = 0,
  runAction = postAction
}) {
  const {state, dispatch} = useStudioState(store, providedState, providedDispatch);

  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [toast, setToast] = useState(null);
  const [rebaseTarget, setRebaseTarget] = useState(null);
  const [galleryTab, setGalleryTab] = useState('sheet');
  const toastTimer = useRef(null);
  const projectRef = useRef(project);
  projectRef.current = project;

  const stateRef = useRef(state);
  stateRef.current = state;

  // 首屏落点要尊重显式深链：只有没被明确指到 design/deliver 时才自动改道。
  const explicitRouteRef = useRef(null);
  if (explicitRouteRef.current === null) {
    explicitRouteRef.current = typeof window !== 'undefined' && window.location
      ? parseHash(window.location.hash || '')
      : null;
  }

  const readState = useCallback(() => (
    typeof store?.getState === 'function' ? store.getState() : stateRef.current
  ), [store]);

  const notify = useCallback((text) => {
    setToast(String(text || ''));
    if (toastTimer.current) clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(null), 3600);
  }, []);

  useEffect(() => () => {
    if (toastTimer.current) clearTimeout(toastTimer.current);
  }, []);

  // ---------- 只读加载 ----------

  const loadProject = useCallback(async () => {
    const data = await getJson(`/api/project?path=${encodeURIComponent(projectPath)}`);
    dispatch({type: 'remote/projectLoaded', data});
    return data;
  }, [projectPath, dispatch]);

  const loadDesigns = useCallback(async () => {
    const data = await getJson(`/api/designs?project=${encodeURIComponent(projectPath)}`);
    dispatch({type: 'remote/designsLoaded', data});
    return data;
  }, [projectPath, dispatch]);

  const loadDesign = useCallback(async (scheme, seq) => {
    const query = new URLSearchParams({project: projectPath, scheme});
    if (Number.isInteger(seq)) query.set('seq', String(seq));
    const data = await getJson(`/api/design?${query.toString()}`);
    dispatch({type: 'remote/designLoaded', data});
    return data;
  }, [projectPath, dispatch]);

  const loadModel = useCallback(async ({scheme, seq, floor, dataset}) => {
    const query = new URLSearchParams({project: projectPath});
    if (scheme) query.set('scheme', scheme);
    else if (dataset) query.set('dataset', dataset);
    if (Number.isInteger(seq)) query.set('seq', String(seq));
    if (floor) query.set('floor', floor);
    const data = await getJson(`/api/model?${query.toString()}`);
    dispatch({type: 'remote/modelLoaded', data, baseModel: data?.model ?? null});
    return data;
  }, [projectPath, dispatch]);

  const refresh = useCallback(async (routeOverride = null) => {
    if (!projectPath) return null;
    // 项目概览里的文件清单决定图纸/交付清单能不能看到新产物，写操作后一起刷新。
    await loadProject().catch(() => null);
    const designs = await loadDesigns();
    const route = routeOverride || readState()?.route || defaultRoute();
    if (route.workMode === 'baseline') return designs;
    const schemes = designs?.schemes || [];
    const active = schemes.find(item => item?.scheme === route.scheme) || schemes[0] || null;
    if (!active) return designs;
    const seq = Number.isInteger(route.seq) ? route.seq : latestSeqOf(active);
    if (!seq) return designs;
    await loadDesign(active.scheme, seq);
    // 一次取回整份合并模型，楼层切换只在本地选层，避免每次换楼层都重新求整包。
    await loadModel({scheme: active.scheme, seq});
    return designs;
  }, [projectPath, loadProject, loadDesigns, loadDesign, loadModel, readState]);

  // ---------- 首屏加载与自动落点 ----------

  useEffect(() => {
    if (!autoLoad || !projectPath) return undefined;
    let dead = false;
    (async () => {
      try {
        // 概览与谱系树并行拉：首屏只等这两个摘要，不碰任何整包数据。
        const [, designsData] = await Promise.all([
          projectRef.current ? Promise.resolve(projectRef.current) : loadProject(),
          loadDesigns()
        ]);
        if (dead || !designsData) return;
      } catch (e) {
        if (!dead) setError(e?.message || '项目数据读取失败');
      }
    })();
    return () => { dead = true; };
  }, [autoLoad, projectPath, loadProject, loadDesigns]);

  const pickedFor = useRef('');
  const designs = state.remote?.designs;

  useEffect(() => {
    if (!autoLoad || !projectPath || !designs) return;
    if (pickedFor.current === projectPath) return;
    const route = state.route || defaultRoute();
    const schemes = Array.isArray(designs.schemes) ? designs.schemes : [];
    const datasets = Array.isArray(designs.datasets) ? designs.datasets : [];

    if (schemes.length) {
      if (route.workMode === 'baseline' && route.dataset) {
        pickedFor.current = projectPath;
        return;
      }
      // 已经由深链明确指到某一稿（方案设计 / 出图交付）时，不再自动改到最新稿。
      if ((route.workMode === 'design' || route.workMode === 'deliver') && route.scheme && Number.isInteger(route.seq)) {
        pickedFor.current = projectPath;
        return;
      }
      const active = schemes.find(item => item?.scheme === route.scheme) || schemes[0];
      const seq = Number.isInteger(route.seq) ? route.seq : latestSeqOf(active);
      pickedFor.current = projectPath;
      if (!seq) return;
      goRoute({
        workMode: 'design',
        scheme: active.scheme,
        seq,
        modality: route.modality || 'plan2d'
      }, {replace: true});
      return;
    }

    // 没有方案的项目（例如只有 data/model.json 的 two-level、或刚导入 CAD 的项目）一律落在原始房况，
    // 这样标注画布 / 待核房况清单 / 几何索引三个入口首屏就可用；显式深链到 design/deliver 时不改道。
    pickedFor.current = projectPath;
    const explicit = explicitRouteRef.current;
    const explicitWork = explicit && (explicit.workMode === 'design' || explicit.workMode === 'deliver') && Boolean(explicit.scheme);
    if (explicitWork) return;
    goRoute({workMode: 'baseline', dataset: datasets[0]?.id || '', subview: 'canvas'}, {replace: true});
    // goRoute 由下方 useCallback 定义，依赖稳定，这里直接使用。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoLoad, projectPath, designs]);

  const designKey = useRef('');
  useEffect(() => {
    if (!autoLoad || !projectPath) return;
    const route = state.route || defaultRoute();
    if (!route.scheme) return;
    const key = `${route.scheme}:${route.seq ?? 'latest'}`;
    if (designKey.current === key) return;
    designKey.current = key;
    loadDesign(route.scheme, Number.isInteger(route.seq) ? route.seq : null)
      .catch(e => setError(e?.message || '方案数据读取失败'));
  }, [autoLoad, projectPath, state.route?.scheme, state.route?.seq, loadDesign]);

  const modelKey = useRef('');
  useEffect(() => {
    if (!autoLoad || !projectPath) return;
    const route = state.route || defaultRoute();
    if (route.workMode === 'baseline') return;
    if (!route.scheme) return;
    const key = `${route.scheme}:${route.seq ?? 'latest'}`;
    if (modelKey.current === key) return;
    modelKey.current = key;
    loadModel({
      scheme: route.scheme,
      seq: Number.isInteger(route.seq) ? route.seq : null
    }).catch(e => setError(e?.message || '空间模型读取失败'));
  }, [autoLoad, projectPath, state.route?.scheme, state.route?.seq, state.route?.workMode, loadModel]);

  // 进对比模态却没有目标稿次时，先给一个最合理的默认对比对象（同方案上一稿，否则另一方案最近一稿）。
  useEffect(() => {
    const route = state.route || defaultRoute();
    if (route.workMode !== 'design' || route.modality !== 'compare') return;
    if (route.rightScheme && Number.isInteger(route.rightSeq)) return;
    if (!route.scheme || !Number.isInteger(route.seq)) return;
    const schemes = Array.isArray(designs?.schemes) ? designs.schemes : [];
    if (!schemes.length) return;
    const active = schemes.find(item => item?.scheme === route.scheme);
    const earlier = (active?.versions || [])
      .filter(version => Number(version?.seq) < route.seq)
      .sort((a, b) => Number(b.seq) - Number(a.seq))[0];
    if (earlier) {
      goRoute({rightScheme: route.scheme, rightSeq: earlier.seq}, {replace: true});
      return;
    }
    const other = schemes.find(item => item?.scheme !== route.scheme);
    const latest = (other?.versions || [])
      .slice()
      .sort((a, b) => Number(b.seq) - Number(a.seq))[0];
    if (other && latest) goRoute({rightScheme: other.scheme, rightSeq: latest.seq}, {replace: true});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [designs, state.route?.modality, state.route?.scheme, state.route?.seq, state.route?.rightScheme, state.route?.rightSeq]);

  // 对比模态：按目标稿次取一次结构化差异（只读端点），驱动对比表与得失指标。
  const diffKey = useRef('');
  useEffect(() => {
    if (!autoLoad || !projectPath) return;
    const route = state.route || defaultRoute();
    if (route.workMode !== 'design' || route.modality !== 'compare') return;
    if (!route.scheme || !route.seq || !route.rightScheme || !route.rightSeq) return;
    const key = `${route.scheme}:${route.seq}->${route.rightScheme}:${route.rightSeq}`;
    if (diffKey.current === key) return;
    diffKey.current = key;
    const query = new URLSearchParams({
      project: projectPath,
      left: `${route.scheme}:${route.seq}`,
      right: `${route.rightScheme}:${route.rightSeq}`
    });
    getJson(`/api/diff?${query.toString()}`)
      .then(data => dispatch({type: 'remote/diffLoaded', data}))
      .catch(() => dispatch({type: 'remote/diffLoaded', data: null}));
  }, [autoLoad, projectPath, state.route?.workMode, state.route?.modality, state.route?.scheme, state.route?.seq, state.route?.rightScheme, state.route?.rightSeq, dispatch]);

  // 终端写完盘后由外层（main.jsx 的 SSE）递增 reloadSignal：整份快照重取一次。
  // 有未提交草稿时外层不会递增，这里也就不可能冲刷掉用户手头的修改。
  const lastReload = useRef(reloadSignal);
  useEffect(() => {
    if (reloadSignal === lastReload.current) return;
    lastReload.current = reloadSignal;
    if (!projectPath) return;
    refresh().catch(e => setError(e?.message || '刷新失败'));
  }, [reloadSignal, projectPath, refresh]);

  // 深链与浏览器前进后退：外壳只做转发，不认识具体模式语义。
  useEffect(() => {
    if (typeof window === 'undefined' || !window.addEventListener) return undefined;
    const onHash = () => dispatch({type: 'route/change', hash: window.location.hash});
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, [dispatch]);

  // ---------- 导航 ----------

  const goRoute = useCallback((patch, {replace = false} = {}) => {
    const current = readState()?.route || defaultRoute();
    const next = {...current, ...patch};
    dispatch({type: 'route/change', route: next});
    if (typeof window === 'undefined' || !window.location) return;
    const complete = next.workMode === 'baseline'
      ? Boolean(next.dataset)
      : Boolean(next.scheme && next.seq);
    if (!complete) return;
    const hash = formatHash(next);
    if (!hash || hash === '#/design' || window.location.hash === hash) return;
    if (replace && window.history?.replaceState) window.history.replaceState(null, '', hash);
    else window.location.hash = hash;
  }, [dispatch, readState]);

  // ---------- 写操作 ----------

  const perform = useCallback(async (capability, params, {label = '', done = '', silent = false} = {}) => {
    if (!projectPath) return null;
    // 交付包 / 单网页快照的目录名只接受 ASCII kebab-case；界面上的中文名由能力按「方案-稿次」兜底，
    // 这样按钮文案保持大白话，落盘目录仍然可移植。
    let safeParams = params;
    if ((capability === 'bundle.export' || capability === 'deliver.snapshot') && params && params.name !== undefined) {
      if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(String(params.name))) {
        safeParams = {...params};
        delete safeParams.name;
      }
    }
    setBusy(label || capability);
    setError('');
    try {
      const result = await runAction(projectPath, capability, safeParams);
      if (!silent) notify(done || result?.summary || '已完成');
      return result;
    } catch (e) {
      setError(e?.message || '操作未能完成');
      return null;
    } finally {
      setBusy('');
    }
  }, [projectPath, runAction, notify]);

  // ---------- 派生视图数据 ----------

  const view = useMemo(() => {
    const scheme = selectActiveScheme(state);
    const version = selectActiveVersion(state);
    const versions = Array.isArray(scheme?.versions) ? scheme.versions : [];
    const latestSeq = versions.reduce((best, item) => {
      const seq = Number(item?.seq);
      return Number.isInteger(seq) && seq > best ? seq : best;
    }, 0) || (version?.seq ?? 0);
    const savedPayload = state.remote?.design?.version?.payload ?? null;
    const draft = state.draft || null;
    const route = state.route || defaultRoute();
    return {
      scheme,
      schemeId: scheme?.scheme ?? route.scheme ?? null,
      schemes: Array.isArray(state.remote?.designs?.schemes) ? state.remote.designs.schemes : [],
      datasets: Array.isArray(state.remote?.designs?.datasets) ? state.remote.designs.datasets : [],
      version,
      seq: Number.isInteger(route.seq) ? route.seq : (version?.seq ?? latestSeq),
      status: version?.status ?? 'draft',
      latestSeq,
      nextSeq: latestSeq + 1,
      datasetId: scheme?.dataset
        ?? state.remote?.design?.design?.dataset
        ?? state.remote?.design?.version?.dataset
        ?? null,
      editing: Boolean(draft),
      dirty: Boolean(draft) && isDraftDirty(draft, savedPayload),
      changeCount: Array.isArray(draft?.undoStack) ? draft.undoStack.length : 0,
      canUndo: (draft?.undoStack?.length ?? 0) > 0,
      canRedo: (draft?.redoStack?.length ?? 0) > 0,
      lock: state.runtime?.lock ?? {locked: false},
      follow: state.runtime?.followCli !== false
    };
  }, [state]);

  const model = useMemo(() => {
    const baseModel = state.remote?.baseModel || null;
    if (baseModel) {
      try {
        return selectWorkingModel(state) || baseModel;
      } catch {
        return baseModel;
      }
    }
    return state.remote?.model?.model || state.remote?.model || null;
  }, [state]);

  const merge = useMemo(() => {
    if (state.draft) {
      try {
        return selectWorkingMerge(state);
      } catch {
        return null;
      }
    }
    return state.remote?.design?.merge ?? null;
  }, [state]);

  const confidence = state.remote?.model?.confidence ?? {};
  const issues = state.remote?.design?.checks?.issues ?? [];
  const floors = Array.isArray(state.remote?.model?.floors) ? state.remote.model.floors : [];
  const activeFloor = state.route?.floor
    || floors[0]?.id
    || (Array.isArray(model?.floors) ? model.floors[0]?.id : null)
    || null;

  // ---------- 动作表（分区组件只调用意图，不拼参数） ----------

  const ensureDraftPayload = () => {
    const current = readState();
    const version = selectActiveVersion(current);
    return {
      scheme: version?.scheme ?? current.route?.scheme ?? null,
      parentSeq: version?.seq ?? (Number.isInteger(current.route?.seq) ? current.route.seq : null),
      datasetId: version?.dataset ?? current.remote?.design?.design?.dataset ?? null,
      baseHash: current.remote?.design?.baseHash ?? {},
      initialPayload: version?.payload ?? null
    };
  };

  const enterEdit = () => {
    const current = readState();
    if (!current.draft) dispatch({type: 'draft/enter', ...ensureDraftPayload()});
    const route = current.route || defaultRoute();
    if (route.modality && route.modality !== 'plan2d' && route.modality !== 'split') {
      goRoute({modality: 'plan2d'});
    }
    notify('已进入微调状态，改完后点「存为新稿」即可留档');
  };

  const mutate = (mutator) => {
    const current = readState();
    if (current.draft) {
      dispatch({type: 'draft/mutate', mutator});
      return;
    }
    dispatch({type: 'draft/enter', ...ensureDraftPayload()});
    // 先让草稿落地一次，再把这一笔改动叠上去（reducer 只在有草稿时应用改动）。
    queueMicrotask(() => dispatch({type: 'draft/mutate', mutator}));
  };

  const commitDraft = async (note) => {
    const current = readState();
    const draft = current.draft;
    const version = selectActiveVersion(current);
    const scheme = draft?.scheme ?? version?.scheme ?? current.route?.scheme;
    if (!draft || !scheme) return null;
    const result = await perform('design.patch', {
      scheme,
      payload: draft.payload,
      ...(Number.isInteger(draft.parentSeq) ? {parentSeq: draft.parentSeq} : {}),
      ...(draft.baseHash?.datasetHash ? {baseDatasetHash: draft.baseHash.datasetHash} : {}),
      ...(draft.baseHash?.payloadHash ? {basePayloadHash: draft.baseHash.payloadHash} : {}),
      ...(note ? {note} : {})
    }, {label: '存为新一稿'});
    if (!result) return null;
    const seq = result?.data?.seq;
    dispatch({type: 'draft/discard'});
    const status = result?.data?.status || 'draft';
    if (Number.isInteger(seq)) goRoute({workMode: 'design', scheme, seq, modality: current.route?.modality || 'plan2d'});
    try {
      await refresh({workMode: 'design', scheme, seq: Number.isInteger(seq) ? seq : current.route?.seq});
    } catch (e) {
      setError(e?.message || '刷新方案数据失败');
    }
    notify(result?.data?.unchanged ? '内容没有变化，未生成新稿' : `已存为第 ${seq ?? '新'} 稿（${status === 'confirmed' ? '已定稿' : '推敲中'}）`);
    return result;
  };

  const confirmVersion = async () => {
    const current = readState();
    const scheme = current.route?.scheme ?? selectActiveScheme(current)?.scheme;
    const version = selectActiveVersion(current);
    const seq = version?.seq ?? current.route?.seq;
    if (!scheme || !Number.isInteger(seq)) return null;
    const result = await perform('design.confirm', {scheme, seq}, {label: '设为定稿'});
    if (!result) return null;
    try {
      await refresh({workMode: current.route?.workMode || 'design', scheme, seq});
    } catch (e) {
      setError(e?.message || '刷新方案数据失败');
    }
    notify('已设为定稿，可以生成正式图纸与交付包');
    return result;
  };

  const createScheme = async () => {
    const current = readState();
    const designsData = current.remote?.designs;
    const datasets = Array.isArray(designsData?.datasets) ? designsData.datasets : [];
    const dataset = current.route?.dataset
      || datasets.find(item => item?.status === 'confirmed')?.id
      || datasets[0]?.id;
    if (!dataset) {
      setError('还没有可用的原始房况底图，请先在原始房况模式核对房况');
      return null;
    }
    const scheme = nextSchemeId(designsData?.schemes || []);
    const result = await perform('design.create', {scheme, dataset}, {label: '新建方案'});
    if (!result) return null;
    try {
      await refresh({workMode: 'design', scheme, seq: 1});
    } catch (e) {
      setError(e?.message || '刷新方案数据失败');
    }
    goRoute({workMode: 'design', scheme, seq: 1, modality: 'plan2d'});
    notify('已新建方案，可以从原始房况开始推敲');
    return result;
  };

  const forkScheme = async () => {
    const current = readState();
    const scheme = current.route?.scheme ?? selectActiveScheme(current)?.scheme;
    const version = selectActiveVersion(current);
    const seq = version?.seq ?? current.route?.seq;
    if (!scheme || !Number.isInteger(seq)) return null;
    const nextId = nextSchemeId(current.remote?.designs?.schemes || []);
    const result = await perform('design.fork', {
      from: `${scheme}#${seq}`,
      scheme: nextId
    }, {label: '复制新方案'});
    if (!result) return null;
    try {
      await refresh({workMode: 'design', scheme: nextId, seq: 1});
    } catch (e) {
      setError(e?.message || '刷新方案数据失败');
    }
    goRoute({workMode: 'design', scheme: nextId, seq: 1, modality: 'plan2d'});
    notify('已复制为新方案，之后的修改不会影响原方案');
    return result;
  };

  const runCommand = async (actionId, ctx = {}, options = {}) => {
    const resolved = resolveCommand(actionId, ctx);
    if (!resolved) return null;
    return perform(resolved.capability, resolved.params, {label: options.label || resolved.label, done: options.done});
  };

  const setMode = (mode) => {
    const current = readState();
    const route = current.route || defaultRoute();
    const schemes = current.remote?.designs?.schemes || [];
    const datasets = current.remote?.designs?.datasets || [];
    const active = schemes.find(item => item?.scheme === route.scheme) || schemes[0] || null;
    const seq = Number.isInteger(route.seq) ? route.seq : latestSeqOf(active);

    if (mode === 'baseline') {
      const dataset = route.dataset
        || active?.dataset
        || datasets[0]?.id
        || null;
      goRoute({workMode: 'baseline', dataset, subview: route.subview || 'canvas'});
      return;
    }
    if (!active || !seq) {
      setError('还没有设计方案，先在原始房况里核对房况后新建方案');
      setMode('baseline');
      return;
    }
    goRoute({workMode: mode, scheme: active.scheme, seq, modality: route.modality || 'plan2d'});
  };

  const actions = {
    navigate: goRoute,
    setMode,
    setModality: (modality) => {
      if (modality === 'sheets') {
        goRoute({workMode: 'design', modality: 'sheets'});
        return;
      }
      goRoute({modality});
    },
    setFloor: (floor) => goRoute({floor: floor || null}),
    toggleFollow: () => dispatch({type: 'runtime/followToggle'}),
    toggleLeft: () => dispatch({type: 'ui/togglePanel', panel: 'left'}),
    toggleRight: () => dispatch({type: 'ui/togglePanel', panel: 'right'}),
    toggleDock: () => dispatch({type: 'ui/togglePanel', panel: 'dock'}),
    setTab: (tab) => dispatch({type: 'ui/setInspectorTab', tab}),
    setTool: (tool) => dispatch({type: 'ui/setTool', tool}),
    setCursor: (pointMm) => dispatch({type: 'ui/setCursor', pointMm}),
    setLayers: (layers) => dispatch({type: 'ui/setLayers', layers}),
    setStage3d: (options) => dispatch({type: 'ui/setStage3dOptions', options}),
    select: (selection) => dispatch({type: 'ui/select', selection}),
    clearNotice: () => dispatch({type: 'runtime/clearNotice'}),
    setGalleryTab: (tab) => {
      setGalleryTab(tab);
      goRoute({workMode: 'design', modality: 'sheets'});
    },
    goVersion: (scheme, seq) => goRoute({workMode: 'design', scheme, seq, modality: 'plan2d'}),
    goScheme: (scheme) => {
      const target = (readState()?.remote?.designs?.schemes || []).find(item => item?.scheme === scheme);
      const seq = latestSeqOf(target);
      if (seq) goRoute({workMode: 'design', scheme, seq, modality: 'plan2d'});
    },
    enterEdit,
    mutate,
    undo: () => dispatch({type: 'draft/undo'}),
    redo: () => dispatch({type: 'draft/redo'}),
    discardDraft: () => {
      dispatch({type: 'draft/discard'});
      notify('已放弃本次微调');
    },
    commitDraft,
    confirmVersion,
    createScheme,
    forkScheme,
    checkNow: async () => {
      const current = readState();
      const scheme = current.route?.scheme;
      const version = selectActiveVersion(current);
      const seq = version?.seq ?? current.route?.seq;
      const result = await perform('program.check', {
        ...(scheme ? {scheme} : {}),
        ...(Number.isInteger(seq) ? {seq} : {})
      }, {label: '运行空间校验'});
      if (!result) return null;
      try {
        await refresh({workMode: current.route?.workMode || 'design', scheme, seq});
      } catch (e) {
        setError(e?.message || '刷新检查结果失败');
      }
      return result;
    },
    runCommand,
    perform,
    refresh: () => refresh().catch(e => setError(e?.message || '刷新失败')),
    openRebase: (toDataset) => {
      const current = readState();
      const target = toDataset || selectNewerSurveyDataset(current)?.id || null;
      if (!target) {
        setError('还没有更新的复测底图可用');
        return;
      }
      setRebaseTarget(target);
    },
    closeRebase: () => setRebaseTarget(null),
    rebaseDraftToLatest: () => {
      const current = readState();
      const latest = current.remote?.design;
      dispatch({type: 'draft/rebaseToLatest', design: latest, baseHash: latest?.baseHash});
      notify('已把当前改动合并到最新稿');
    },
    dismissError: () => setError('')
  };

  // ---------- 渲染 ----------

  // 项目概览（文件清单 / 目录规范）以远端快照为准：SSE 写完盘后刷新出来的才是最新的。
  const projectData = state.remote?.project || project || null;
  const mode = state.route?.workMode || 'design';
  const workbenchClass = [
    'workbench',
    state.ui?.leftCollapsed ? 'left-shut' : '',
    state.ui?.rightCollapsed ? 'right-shut' : ''
  ].filter(Boolean).join(' ');

  const modeProps = {
    projectPath,
    project: projectData,
    state,
    view,
    model,
    merge,
    issues,
    floors,
    confidence,
    activeFloor,
    actions,
    busy
  };

  return (
    <div class="lt-app">
      <TopModeBar state={state} project={projectData} view={view} actions={actions} busy={busy} />

      <main class={workbenchClass}>
        <LineageRail state={state} project={projectData} view={view} actions={actions} busy={busy} />

        {mode === 'baseline' && <BaselineMode {...modeProps} />}
        {mode === 'design' && (
          <DesignMode
            {...modeProps}
            renderViewport={renderViewport}
            galleryTab={galleryTab}
            onGalleryTab={(tab) => setGalleryTab(tab)}
          />
        )}
        {mode === 'deliver' && <DeliverMode {...modeProps} />}

        <InspectorPane
          state={state}
          project={projectData}
          projectPath={projectPath}
          view={view}
          model={model}
          merge={merge}
          issues={issues}
          actions={actions}
          busy={busy}
        />
      </main>

      <CliDock state={state} projectPath={projectPath} actions={actions} busy={busy} />

      {rebaseTarget && (
        <RebaseModal
          projectPath={projectPath}
          scheme={view.schemeId || view.scheme?.scheme}
          fromSeq={view.version?.seq ?? null}
          toDataset={rebaseTarget}
          datasetLabel={describeDatasetLabel(state.remote?.designs?.datasets, rebaseTarget)}
          runAction={runAction}
          onClose={actions.closeRebase}
          onDone={async (result) => {
            const seq = result?.data?.seq;
            const scheme = result?.data?.scheme || view.schemeId;
            setRebaseTarget(null);
            try {
              await refresh({workMode: 'design', scheme, seq: Number.isInteger(seq) ? seq : null});
            } catch (e) {
              setError(e?.message || '刷新方案数据失败');
            }
            if (Number.isInteger(seq)) goRoute({workMode: 'design', scheme, seq, modality: 'plan2d'});
            notify(Number.isInteger(seq) ? `已套用最新实测尺寸并存为第 ${seq} 稿` : '已套用最新实测尺寸');
          }}
        />
      )}

      {error && (
        <div class="lt-error" role="alert">
          <span>{error}</span>
          <button class="btn xs" onClick={actions.dismissError}>知道了</button>
        </div>
      )}

      {toast && <div class="lt-toast">{toast}</div>}
    </div>
  );
}

// 底图的大白话名称：只用序号与核实状态说话，不露出底层 id。
export function describeDatasetLabel(datasets, datasetId) {
  const list = Array.isArray(datasets) ? datasets : [];
  if (!datasetId) return '原始房况底图';
  const index = list.findIndex(item => item?.id === datasetId);
  if (index < 0) return '原始房况底图';
  if (index === 0) return '初版竣工图';
  const target = list[index];
  if (target?.sourcesCount && index > 0) return '现场复测底图';
  return `第 ${index + 1} 版房况底图`;
}

export default AppShell;
