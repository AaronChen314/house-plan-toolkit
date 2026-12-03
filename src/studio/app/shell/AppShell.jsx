// 设计工作台：五区光桌外壳（顶栏 / 左轨 / 中央舞台 / 右检视器 / 底部协同坞）。
// 只做「订阅状态 + 五区布局」：取数与写动作全部由 core/controller.js 编排，外壳不直接 fetch。

import {h, Fragment} from 'preact';
import {useState, useEffect, useMemo, useRef, useCallback} from 'preact/hooks';
import {runAction as postAction} from '../core/transport.js';
import {createStudioController, latestSeqOf} from '../core/controller.js';
import {
  createInitialState,
  selectNewerSurveyDataset,
  selectViewData,
  selectVisibleMerge,
  selectVisibleModel
} from '../core/store.js';
import {TopModeBar} from './TopModeBar.jsx';
import {LineageRail} from './LineageRail.jsx';
import {InspectorPane} from './InspectorPane.jsx';
import {CliDock} from './CliDock.jsx';
import {RebaseModal} from './RebaseModal.jsx';
import {describeDatasetLabel} from '../core/copy.js';
import {BaselineMode} from '../modes/BaselineMode.jsx';
import {DesignMode} from '../modes/DesignMode.jsx';
import {DeliverMode} from '../modes/DeliverMode.jsx';

const NOOP = () => {};

// 受控 state 优先；只传 store 时按订阅刷新，保证两种接线方式都可用。
function useStudioState(store, providedState, providedDispatch) {
  const [snapshot, setSnapshot] = useState(() => providedState ?? (typeof store?.getState === 'function' ? store.getState() : null));

  useEffect(() => {
    if (!store || typeof store.subscribe !== 'function') return undefined;
    setSnapshot(store.getState());
    return store.subscribe(next => setSnapshot(next));
  }, [store]);

  const state = providedState ?? snapshot ?? createInitialState();
  // dispatch 必须是稳定引用：加载类 effect 把它列进依赖，换来换去会变成取数死循环。
  const dispatch = useMemo(
    () => providedDispatch
      ?? (typeof store?.dispatch === 'function' ? (action => store.dispatch(action)) : NOOP),
    [providedDispatch, store]
  );

  return {state, dispatch};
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

  const stateRef = useRef(state);
  stateRef.current = state;
  const projectRef = useRef(project);
  projectRef.current = project;

  const readState = useCallback(() => (typeof store?.getState === 'function' ? store.getState() : stateRef.current), [store]);

  const notify = useCallback((text) => {
    setToast(String(text || ''));
    if (toastTimer.current) clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(null), 3600);
  }, []);

  useEffect(() => () => {
    if (toastTimer.current) clearTimeout(toastTimer.current);
  }, []);

  // 控制器只认 getState / dispatch，受控用法与 store 用法共用同一条通道。
  const controllerStore = useMemo(() => store || {getState: () => readState(), dispatch}, [store, readState, dispatch]);
  const controller = useMemo(() => createStudioController({
    projectPath,
    store: controllerStore,
    runActionImpl: runAction,
    onBusy: setBusy,
    onError: setError,
    onNotify: notify
  }), [projectPath, controllerStore, runAction, notify]);

  // 首屏与路由驱动取数：控制器内部按 scheme:seq 缓存，重复导航不会重复拉取。
  useEffect(() => {
    if (!autoLoad || !projectPath) return undefined;
    let dead = false;
    controller.syncRoute({initialProject: projectRef.current})
      .catch(e => { if (!dead) setError(e?.message || '项目数据读取失败'); });
    return () => { dead = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoLoad, projectPath, controller, state.route?.workMode, state.route?.scheme, state.route?.seq,
    state.route?.dataset, state.route?.modality, state.route?.rightScheme, state.route?.rightSeq]);

  // SSE 写完盘后 main.jsx 递增 reloadSignal：强制重取一次快照（有脏草稿时外层不递增）。
  const lastReload = useRef(reloadSignal);
  useEffect(() => {
    if (reloadSignal === lastReload.current) return;
    lastReload.current = reloadSignal;
    if (!projectPath) return;
    controller.syncRoute({initialProject: projectRef.current, force: true})
      .catch(e => setError(e?.message || '刷新失败'));
  }, [reloadSignal, projectPath, controller]);

  // 深链与浏览器前进后退：外壳只做转发。
  useEffect(() => {
    if (!window.addEventListener) return undefined;
    const onHash = () => dispatch({type: 'route/change', hash: window.location.hash});
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, [dispatch]);

  // ---------- 派生视图数据 ----------

  const view = useMemo(() => selectViewData(state), [state]);

  const model = useMemo(() => selectVisibleModel(state), [state]);
  const merge = useMemo(() => selectVisibleMerge(state), [state]);

  const confidence = state.remote?.model?.confidence ?? {};
  const issues = state.remote?.design?.checks?.issues ?? [];
  const floors = Array.isArray(state.remote?.model?.floors) ? state.remote.model.floors : [];
  const activeFloor = state.route?.floor
    || floors[0]?.id
    || (Array.isArray(model?.floors) ? model.floors[0]?.id : null)
    || null;

  // ---------- 动作表（分区组件只调用意图，不拼参数） ----------

  const openRebase = (toDataset) => {
    const target = toDataset || selectNewerSurveyDataset(readState())?.id || null;
    if (!target) {
      setError('还没有更新的复测底图可用');
      return;
    }
    setRebaseTarget(target);
  };

  const actions = {
    navigate: controller.navigate,
    setMode: controller.setMode,
    setModality: (modality) => controller.navigate(
      modality === 'sheets' ? {workMode: 'design', modality: 'sheets'} : {modality}
    ),
    setFloor: (floor) => controller.navigate({floor: floor || null}),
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
      controller.navigate({workMode: 'design', modality: 'sheets'});
    },
    goVersion: (scheme, seq) => controller.navigate({workMode: 'design', scheme, seq, modality: 'plan2d'}),
    goScheme: (scheme) => {
      const target = (readState()?.remote?.designs?.schemes || []).find(item => item?.scheme === scheme);
      const seq = latestSeqOf(target);
      if (seq) controller.navigate({workMode: 'design', scheme, seq, modality: 'plan2d'});
    },
    enterEdit: controller.enterEdit,
    mutate: controller.mutate,
    undo: () => dispatch({type: 'draft/undo'}),
    redo: () => dispatch({type: 'draft/redo'}),
    discardDraft: () => {
      dispatch({type: 'draft/discard'});
      notify('已放弃本次微调');
    },
    commitDraft: controller.commitDraft,
    confirmVersion: controller.confirmVersion,
    createScheme: controller.createScheme,
    forkScheme: controller.forkScheme,
    checkNow: controller.checkNow,
    runCommand: controller.runCommand,
    perform: controller.perform,
    refresh: () => controller.refresh().catch(e => setError(e?.message || '刷新失败')),
    openRebase,
    closeRebase: () => setRebaseTarget(null),
    rebaseDraftToLatest: controller.rebaseDraftToLatest,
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
              await controller.refresh({workMode: 'design', scheme, seq: Number.isInteger(seq) ? seq : null});
            } catch (e) {
              setError(e?.message || '刷新方案数据失败');
            }
            if (Number.isInteger(seq)) controller.navigate({workMode: 'design', scheme, seq, modality: 'plan2d'});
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

// 底图大白话名称统一由 core/copy.js 提供，这里保持兼容导出。
export {describeDatasetLabel};

export default AppShell;
