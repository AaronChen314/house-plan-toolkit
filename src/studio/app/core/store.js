// 设计工作台：四档状态机（route / remote / draft / runtime + ui）与 Follow CLI 冲突隔离。
// 纯派生选择器全部在 ./selectors.js，这里只做状态归约，并重导出选择器保持调用方零改动。
import {normalizeDesignPayload} from '../../../contracts/design-payload.mjs';
import {defaultRoute, parseHash} from './route.js';
import {savedPayloadOf} from './selectors.js';
import {
  createDraft,
  applyDraftChange,
  undoDraft,
  redoDraft,
  isDraftDirty,
  checkDraftConflict
} from './draft.js';

const MAX_JOBS = 50;
const MAX_EVENTS = 100;
const MAX_PREVIEWS = 20;

const VERSION_WRITE_OPS = new Set([
  'design.patch',
  'design.version',
  'design.rebase',
  'design.create',
  'design.fork'
]);

export function createInitialState(initialRoute = defaultRoute()) {
  const route = typeof initialRoute === 'string'
    ? parseHash(initialRoute)
    : {...defaultRoute(), ...(initialRoute || {})};

  return {
    route,
    remote: {
      project: null,
      designs: null,
      design: null,
      model: null,
      baseModel: null,
      rightModel: null,
      rightError: null,
      diff: null,
      needsRefresh: false,
      loading: false,
      error: null
    },
    draft: null,
    runtime: {
      connected: false,
      followCli: true,
      lock: {locked: false, pid: null, at: null},
      latestEventSeq: 0,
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

function parseStoreEvent(event) {
  const rel = String(event?.path ?? '').replace(/\\/g, '/');
  let scheme = event?.scheme ?? null;
  let versionSeq = Number.isInteger(event?.versionSeq) ? event.versionSeq : null;
  let datasetId = event?.datasetId ?? null;

  const verMatch = rel.match(/^data\/designs\/([^/]+)\/versions\/(\d+)\.json$/);
  if (verMatch) {
    scheme = scheme || verMatch[1];
    versionSeq = versionSeq ?? Number(verMatch[2]);
  } else {
    const designMatch = rel.match(/^data\/designs\/([^/]+)\/design\.json$/);
    if (designMatch) scheme = scheme || designMatch[1];
  }

  const dsMatch = rel.match(/^data\/datasets\/([^/]+)\/(dataset|model)\.json$/);
  if (dsMatch) datasetId = datasetId || dsMatch[1];

  const rawHandles = [
    ...(Array.isArray(event?.handles) ? event.handles : []),
    ...(typeof event?.handle === 'string' ? [event.handle] : [])
  ];
  const handles = [...new Set(rawHandles.filter(h => typeof h === 'string' && h.trim().length > 0))];

  const op = String(event?.op ?? '');
  const isVersionWrite = Boolean(versionSeq) || VERSION_WRITE_OPS.has(op);
  const isDatasetChange = Boolean(datasetId) || op.startsWith('annotation.') || op.startsWith('dataset.');
  const isDataEvent = event?.mode === 'data' || isVersionWrite || isDatasetChange || rel.startsWith('data/');

  return {scheme, versionSeq, datasetId, handles, isVersionWrite, isDatasetChange, isDataEvent};
}

export function studioReducer(state = createInitialState(), action = {}) {
  if (!action || typeof action.type !== 'string') return state;

  switch (action.type) {
    case 'route/change': {
      const nextRoute = typeof action.hash === 'string'
        ? parseHash(action.hash)
        : (action.route ? {...action.route} : state.route);
      return {...state, route: nextRoute};
    }

    case 'remote/projectLoaded': {
      return {
        ...state,
        remote: {...state.remote, project: action.data ?? null, error: null}
      };
    }

    case 'remote/designsLoaded': {
      return {...state, remote: {...state.remote, designs: action.data ?? null, needsRefresh: false, error: null}};
    }

    case 'remote/designLoaded': {
      const designData = action.data ?? null;
      let upstreamNotice = state.runtime.upstreamNotice;
      if (state.draft && isDraftDirty(state.draft, savedPayloadOf(state)) && designData?.baseHash) {
        const check = checkDraftConflict(state.draft, designData.baseHash);
        if (check.conflict && !upstreamNotice) {
          upstreamNotice = {
            kind: 'conflict',
            event: null,
            changedFields: check.changedFields,
            scheme: designData?.design?.scheme ?? state.draft.scheme,
            seq: designData?.version?.seq ?? null
          };
        }
      }
      return {
        ...state,
        remote: {...state.remote, design: designData, needsRefresh: false, error: null},
        runtime: upstreamNotice === state.runtime.upstreamNotice ? state.runtime : {...state.runtime, upstreamNotice}
      };
    }

    case 'remote/modelLoaded': {
      const modelData = action.data ?? null;
      const baseModel = action.baseModel !== undefined
        ? action.baseModel
        : (modelData?.baseModel !== undefined ? modelData.baseModel : state.remote.baseModel);
      return {...state, remote: {...state.remote, model: modelData, baseModel, needsRefresh: false, error: null}};
    }

    case 'remote/baseModelLoaded': {
      return {
        ...state,
        remote: {...state.remote, baseModel: action.data ?? null}
      };
    }

    case 'remote/diffLoaded': {
      return {
        ...state,
        remote: {...state.remote, diff: action.data ?? null}
      };
    }

    // 对比右侧：由内核层控制器统一拉取，视口只做纯受控渲染；切离对比时传 data: null 清空。
    case 'remote/rightModelLoaded': {
      return {...state, remote: {...state.remote, rightModel: action.data ?? null, rightError: action.error ?? null}};
    }

    case 'remote/error': {
      return {
        ...state,
        remote: {...state.remote, error: action.error ?? null, loading: false}
      };
    }

    case 'draft/enter': {
      const designData = state.remote.design;
      const scheme = action.scheme ?? designData?.design?.scheme ?? state.route.scheme ?? null;
      const parentSeq = action.parentSeq
        ?? designData?.version?.seq
        ?? (typeof state.route.seq === 'number' ? state.route.seq : null);
      const datasetId = action.datasetId
        ?? designData?.version?.dataset
        ?? designData?.design?.dataset
        ?? state.remote.model?.datasetId
        ?? null;
      const baseHash = action.baseHash ?? designData?.baseHash ?? {};
      const initialPayload = action.initialPayload !== undefined
        ? action.initialPayload
        : (designData?.version?.payload ?? null);

      return {
        ...state,
        draft: createDraft({scheme, parentSeq, datasetId, baseHash, initialPayload}),
        runtime: {
          ...state.runtime,
          upstreamNotice: state.runtime.upstreamNotice?.kind === 'conflict' ? null : state.runtime.upstreamNotice
        }
      };
    }

    case 'draft/mutate': {
      if (!state.draft) return state;
      const nextDraft = applyDraftChange(state.draft, action.mutator ?? action.payload);
      if (nextDraft === state.draft) return state;
      return {...state, draft: nextDraft};
    }

    case 'draft/undo': {
      if (!state.draft) return state;
      const nextDraft = undoDraft(state.draft);
      if (nextDraft === state.draft) return state;
      return {...state, draft: nextDraft};
    }

    case 'draft/redo': {
      if (!state.draft) return state;
      const nextDraft = redoDraft(state.draft);
      if (nextDraft === state.draft) return state;
      return {...state, draft: nextDraft};
    }

    case 'draft/discard': {
      return {
        ...state,
        draft: null,
        runtime: {...state.runtime, upstreamNotice: state.runtime.upstreamNotice?.kind === 'conflict' ? null : state.runtime.upstreamNotice}
      };
    }

    case 'draft/rebaseToLatest': {
      if (!state.draft) return state;
      const latest = action.design ?? state.remote.design;
      const nextBaseHash = action.baseHash ?? latest?.baseHash ?? state.draft.baseHash;
      const nextParentSeq = action.parentSeq ?? latest?.version?.seq ?? state.draft.parentSeq;
      const nextDatasetId = action.datasetId
        ?? latest?.version?.dataset
        ?? latest?.design?.dataset
        ?? state.draft.datasetId;
      const nextInitial = action.initialPayload !== undefined
        ? normalizeDesignPayload(action.initialPayload)
        : (latest?.version && 'payload' in latest.version
          ? normalizeDesignPayload(latest.version.payload)
          : state.draft.initialPayload);
      const nextPayload = action.payload !== undefined
        ? normalizeDesignPayload(action.payload)
        : state.draft.payload;

      return {
        ...state,
        draft: {
          ...state.draft,
          parentSeq: nextParentSeq,
          datasetId: nextDatasetId,
          baseHash: {
            datasetHash: nextBaseHash?.datasetHash ?? null,
            modelHash: nextBaseHash?.modelHash ?? null,
            payloadHash: nextBaseHash?.payloadHash ?? null
          },
          initialPayload: structuredClone(nextInitial),
          payload: structuredClone(nextPayload)
        },
        runtime: {
          ...state.runtime,
          upstreamNotice: null
        }
      };
    }

    case 'runtime/hello': {
      const hello = action.data ?? {};
      return {
        ...state,
        runtime: {
          ...state.runtime,
          connected: true,
          latestEventSeq: Math.max(state.runtime.latestEventSeq, Number(hello.latestEventSeq) || 0),
          lock: hello.lock ? {
            locked: Boolean(hello.lock.locked),
            pid: hello.lock.pid ?? null,
            at: hello.lock.at ?? null
          } : state.runtime.lock
        }
      };
    }

    case 'runtime/connected': {
      return {...state, runtime: {...state.runtime, connected: Boolean(action.connected)}};
    }

    case 'runtime/followToggle': {
      const nextFollow = action.value !== undefined ? Boolean(action.value) : !state.runtime.followCli;
      return {...state, runtime: {...state.runtime, followCli: nextFollow}};
    }

    case 'runtime/lockChanged': {
      const lock = action.lock ?? null;
      const nextLock = {locked: Boolean(lock?.locked), pid: lock?.pid ?? null, at: lock?.at ?? null};
      return {...state, runtime: {...state.runtime, lock: nextLock}};
    }

    case 'runtime/jobFrame': {
      const frame = action.frame;
      if (!frame || typeof frame !== 'object') return state;
      const jobs = [...state.runtime.jobs, frame].slice(-MAX_JOBS);
      let activeJob = state.runtime.activeJob;
      if (frame.state === 'running' || frame.state === 'queued') {
        activeJob = frame;
      } else if (
        (frame.state === 'done' || frame.state === 'failed' || frame.state === 'cancelled')
        && (!activeJob || !frame.jobId || activeJob.jobId === frame.jobId)
      ) {
        activeJob = null;
      }

      let previews = state.runtime.previews;
      if (frame.preview && typeof frame.preview === 'object') {
        previews = [
          ...previews,
          {
            jobId: frame.jobId ?? null,
            capability: frame.capability ?? null,
            title: frame.title ?? null,
            ...frame.preview,
            at: frame.at ?? null
          }
        ].slice(-MAX_PREVIEWS);
      }

      return {
        ...state,
        runtime: {...state.runtime, activeJob, jobs, previews}
      };
    }

    case 'runtime/storeEvent': {
      const event = action.event;
      if (!event || typeof event !== 'object') return state;
      const parsed = parseStoreEvent(event);
      const events = [...state.runtime.events, event].slice(-MAX_EVENTS);
      const latestEventSeq = Math.max(state.runtime.latestEventSeq, Number(event.seq) || 0);

      // 硬性规则 1：本地草稿有未提交改动时，绝不覆盖、不清空 draft、不强切路由，写入 upstreamNotice 保护草稿。
      const dirtyDraft = state.draft !== null && isDraftDirty(state.draft, savedPayloadOf(state));
      if (dirtyDraft && parsed.isDataEvent) {
        return {
          ...state,
          remote: {...state.remote, needsRefresh: true},
          runtime: {
            ...state.runtime,
            latestEventSeq,
            events,
            upstreamNotice: {
              kind: 'conflict',
              event,
              scheme: parsed.scheme ?? state.draft.scheme,
              seq: parsed.versionSeq ?? null,
              datasetId: parsed.datasetId ?? null
            }
          }
        };
      }

      // 硬性规则 2：无未提交草稿时，followCli=true 自动推进到最新稿并填充 pulseHandles；
      // followCli=false 时仅标记 needsRefresh，不切走当前查看的历史稿。
      let nextRoute = state.route;
      let nextPulseHandles = state.runtime.pulseHandles;
      let nextNotice = state.runtime.upstreamNotice;

      if (state.runtime.followCli) {
        if (parsed.isVersionWrite && parsed.versionSeq !== null) {
          const targetScheme = parsed.scheme || state.route.scheme;
          if (targetScheme && (state.route.workMode === 'design' || !state.route.scheme)) {
            nextRoute = {
              ...state.route,
              workMode: 'design',
              scheme: targetScheme,
              seq: parsed.versionSeq,
              modality: state.route.modality || 'plan2d',
              floor: state.route.floor ?? null
            };
          }
        }
        if (parsed.handles.length) {
          nextPulseHandles = [...new Set([...parsed.handles])];
        }
      } else if (parsed.isVersionWrite && parsed.versionSeq !== null) {
        nextNotice = {
          kind: 'newVersion',
          event,
          scheme: parsed.scheme ?? state.route.scheme,
          seq: parsed.versionSeq
        };
      }

      return {
        ...state,
        route: nextRoute,
        remote: {...state.remote, needsRefresh: true},
        runtime: {
          ...state.runtime,
          latestEventSeq,
          events,
          pulseHandles: nextPulseHandles,
          upstreamNotice: nextNotice
        }
      };
    }

    case 'runtime/clearNotice': {
      return {...state, runtime: {...state.runtime, upstreamNotice: null}};
    }

    case 'runtime/clearPulse': {
      return {...state, runtime: {...state.runtime, pulseHandles: []}};
    }

    case 'ui/select': {
      return {...state, ui: {...state.ui, selection: action.selection ?? null}};
    }

    case 'ui/setTool': {
      return {...state, ui: {...state.ui, tool: action.tool || 'select'}};
    }

    case 'ui/setInspectorTab': {
      return {...state, ui: {...state.ui, inspectorTab: action.tab || 'overview'}};
    }

    case 'ui/togglePanel': {
      const key = action.panel === 'left'
        ? 'leftCollapsed'
        : (action.panel === 'right' ? 'rightCollapsed' : (action.panel === 'dock' ? 'dockExpanded' : null));
      if (!key) return state;
      const value = action.value !== undefined ? Boolean(action.value) : !state.ui[key];
      return {...state, ui: {...state.ui, [key]: value}};
    }

    case 'ui/setLayers': {
      return {...state, ui: {...state.ui, layers: {...state.ui.layers, ...(action.layers || {})}}};
    }

    case 'ui/setStage3dOptions': {
      return {...state, ui: {...state.ui, stage3dOptions: {...state.ui.stage3dOptions, ...(action.options || {})}}};
    }

    case 'ui/setCursor': {
      return {...state, ui: {...state.ui, cursorMm: action.pointMm ?? null}};
    }

    default:
      return state;
  }
}

export function createStudioStore(initialState = createInitialState()) {
  let state = initialState;
  const listeners = new Set();

  return {
    getState() {
      return state;
    },
    dispatch(action) {
      const next = studioReducer(state, action);
      if (next !== state) {
        state = next;
        for (const listener of [...listeners]) {
          listener(state, action);
        }
      }
      return state;
    },
    subscribe(listener) {
      if (typeof listener !== 'function') return () => {};
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    }
  };
}

// ---------- 重导出：纯派生选择器已拆到 ./selectors.js，调用方 import 路径不变 ----------

export {
  selectActiveScheme, selectActiveVersion, selectNewerSurveyDataset, selectNextStep, selectViewData,
  selectVisibleMerge, selectVisibleModel, selectWorkingMerge, selectWorkingModel, selectWorkingPayload, selectors
} from './selectors.js';
