// 设计工作台：四档状态机（route / remote / draft / runtime + ui）、Follow CLI 冲突隔离与纯函数 Selectors。
import {normalizeDesignPayload} from '../../../contracts/design-payload.mjs';
import {mergeDesign} from '../../../domain/design.mjs';
import {defaultRoute, parseHash} from './route.js';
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

function savedPayloadOf(state) {
  if (state.remote?.design?.version && 'payload' in state.remote.design.version) {
    return state.remote.design.version.payload;
  }
  return state.draft ? state.draft.initialPayload : null;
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
      return {
        ...state,
        remote: {
          ...state.remote,
          designs: action.data ?? null,
          needsRefresh: false,
          error: null
        }
      };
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
        remote: {
          ...state.remote,
          design: designData,
          needsRefresh: false,
          error: null
        },
        runtime: upstreamNotice === state.runtime.upstreamNotice
          ? state.runtime
          : {...state.runtime, upstreamNotice}
      };
    }

    case 'remote/modelLoaded': {
      const modelData = action.data ?? null;
      const baseModel = action.baseModel !== undefined
        ? action.baseModel
        : (modelData?.baseModel !== undefined ? modelData.baseModel : state.remote.baseModel);
      return {
        ...state,
        remote: {
          ...state.remote,
          model: modelData,
          baseModel,
          needsRefresh: false,
          error: null
        }
      };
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
      return {
        ...state,
        remote: {
          ...state.remote,
          rightModel: action.data ?? null,
          rightError: action.error ?? null
        }
      };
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
        runtime: {
          ...state.runtime,
          upstreamNotice: state.runtime.upstreamNotice?.kind === 'conflict' ? null : state.runtime.upstreamNotice
        }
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
      return {
        ...state,
        runtime: {...state.runtime, connected: Boolean(action.connected)}
      };
    }

    case 'runtime/followToggle': {
      const nextFollow = action.value !== undefined ? Boolean(action.value) : !state.runtime.followCli;
      return {
        ...state,
        runtime: {...state.runtime, followCli: nextFollow}
      };
    }

    case 'runtime/lockChanged': {
      const lock = action.lock ?? null;
      return {
        ...state,
        runtime: {
          ...state.runtime,
          lock: {
            locked: Boolean(lock?.locked),
            pid: lock?.pid ?? null,
            at: lock?.at ?? null
          }
        }
      };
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
      return {
        ...state,
        ui: {...state.ui, stage3dOptions: {...state.ui.stage3dOptions, ...(action.options || {})}}
      };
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

// ---------- 纯函数 Selectors ----------

export function selectActiveScheme(state) {
  const schemes = Array.isArray(state?.remote?.designs?.schemes) ? state.remote.designs.schemes : [];
  const wanted = state?.route?.scheme ?? state?.draft?.scheme ?? state?.remote?.design?.design?.scheme ?? null;
  if (wanted) {
    const hit = schemes.find(item => item?.scheme === wanted);
    if (hit) return hit;
  }
  if (!wanted && schemes.length) return schemes[0];
  return state?.remote?.design?.design ?? null;
}

export function selectActiveVersion(state) {
  const scheme = selectActiveScheme(state);
  const versions = Array.isArray(scheme?.versions) ? scheme.versions : [];
  const wantedSeq = state?.route?.seq;
  const loaded = state?.remote?.design?.version ?? null;

  let found = null;
  if (versions.length) {
    if (typeof wantedSeq === 'number') {
      found = versions.find(v => v?.seq === wantedSeq) || null;
    } else {
      found = versions.reduce((best, cur) => (!best || (cur?.seq ?? 0) > (best?.seq ?? 0) ? cur : best), null);
    }
  }

  if (loaded) {
    const sameScheme = !scheme?.scheme || !loaded.scheme || loaded.scheme === scheme.scheme;
    const sameSeq = typeof wantedSeq !== 'number' || loaded.seq === wantedSeq;
    if (sameScheme && sameSeq) {
      return found ? {...found, ...loaded} : loaded;
    }
  }
  return found;
}

// 视口当前该画哪份模型 / 哪份合并结果：草稿优先，其次服务端快照。
export function selectVisibleModel(state) {
  const baseModel = state?.remote?.baseModel || null;
  if (baseModel) return selectWorkingModel(state) || baseModel;
  return state?.remote?.model?.model || state?.remote?.model || null;
}

export function selectVisibleMerge(state) {
  if (state?.draft) return selectWorkingMerge(state);
  return state?.remote?.design?.merge ?? null;
}

// 外壳与各模式共用的派生视图数据：方案 / 稿次 / 底图 / 草稿改动量一次算齐。
export function selectViewData(state) {
  const scheme = selectActiveScheme(state);
  const version = selectActiveVersion(state);
  const versions = Array.isArray(scheme?.versions) ? scheme.versions : [];
  const latestSeq = versions.reduce((best, item) => {
    const seq = Number(item?.seq);
    return Number.isInteger(seq) && seq > best ? seq : best;
  }, 0) || (version?.seq ?? 0);
  const draft = state?.draft || null;
  const route = state?.route || {};
  return {
    scheme,
    schemeId: scheme?.scheme ?? route.scheme ?? null,
    schemes: Array.isArray(state?.remote?.designs?.schemes) ? state.remote.designs.schemes : [],
    datasets: Array.isArray(state?.remote?.designs?.datasets) ? state.remote.designs.datasets : [],
    version,
    seq: Number.isInteger(route.seq) ? route.seq : (version?.seq ?? latestSeq),
    status: version?.status ?? 'draft',
    latestSeq,
    nextSeq: latestSeq + 1,
    datasetId: scheme?.dataset
      ?? state?.remote?.design?.design?.dataset
      ?? state?.remote?.design?.version?.dataset
      ?? null,
    editing: Boolean(draft),
    dirty: Boolean(draft) && isDraftDirty(draft, state?.remote?.design?.version?.payload ?? null),
    changeCount: Array.isArray(draft?.undoStack) ? draft.undoStack.length : 0,
    canUndo: (draft?.undoStack?.length ?? 0) > 0,
    canRedo: (draft?.redoStack?.length ?? 0) > 0,
    lock: state?.runtime?.lock ?? {locked: false},
    follow: state?.runtime?.followCli !== false
  };
}

export function selectWorkingPayload(state) {
  if (state?.draft) return state.draft.payload;
  return state?.remote?.design?.version?.payload ?? null;
}

function extractBaseModel(state) {
  if (state?.remote?.baseModel) return state.remote.baseModel;
  const raw = state?.remote?.model;
  if (!raw || typeof raw !== 'object') return null;
  if (raw.baseModel && typeof raw.baseModel === 'object') return raw.baseModel;
  if (Array.isArray(raw.floors)) return raw;
  if (raw.floor && typeof raw.floor === 'object') {
    return {
      schema: raw.schema || 'space-model/v1',
      floors: [raw.floor],
      ...(raw.defaults ? {defaults: raw.defaults} : {}),
      ...(raw.view ? {view: raw.view} : {})
    };
  }
  return null;
}

export function selectWorkingMerge(state) {
  const baseModel = extractBaseModel(state);
  if (!baseModel) return null;
  if (state?.draft) {
    return mergeDesign(baseModel, state.draft.payload);
  }
  const payload = state?.remote?.design?.version?.payload ?? null;
  if (state?.remote?.baseModel && payload) {
    return mergeDesign(baseModel, payload);
  }
  return {
    model: baseModel,
    applied: state?.remote?.design?.merge?.applied ?? [],
    rejected: state?.remote?.design?.merge?.rejected ?? [],
    summary: state?.remote?.design?.merge?.summary ?? '未做拆改',
    risk: state?.remote?.design?.merge?.risk ?? 'none'
  };
}

export function selectWorkingModel(state) {
  if (!state?.draft) {
    if (state?.remote?.baseModel && state?.remote?.design?.version?.payload) {
      return mergeDesign(state.remote.baseModel, state.remote.design.version.payload).model;
    }
    return state?.remote?.model ?? null;
  }
  const baseModel = extractBaseModel(state);
  if (!baseModel) return null;
  return mergeDesign(baseModel, state.draft.payload).model;
}

function datasetRank(ds, index) {
  const ts = Date.parse(ds?.createdAt || '');
  if (Number.isFinite(ts)) return {hasTime: 1, ts, num: 0, index};
  const numMatch = String(ds?.id || '').match(/(\d+)$/);
  return {hasTime: 0, ts: 0, num: numMatch ? Number(numMatch[1]) : 0, index};
}

function compareDatasetOrder(a, b) {
  if (a.hasTime && b.hasTime && a.ts !== b.ts) return a.ts - b.ts;
  if (a.num !== b.num) return a.num - b.num;
  return a.index - b.index;
}

export function selectNewerSurveyDataset(state) {
  const datasets = Array.isArray(state?.remote?.designs?.datasets) ? state.remote.designs.datasets : [];
  if (datasets.length < 2) return null;

  const activeScheme = selectActiveScheme(state);
  const currentId = activeScheme?.dataset
    ?? state?.remote?.design?.design?.dataset
    ?? state?.remote?.design?.version?.dataset
    ?? null;
  if (!currentId) return null;

  const currentIdx = datasets.findIndex(item => item?.id === currentId);
  if (currentIdx < 0) return null;
  const currentRank = datasetRank(datasets[currentIdx], currentIdx);

  let newest = null;
  let newestRank = currentRank;
  for (let i = 0; i < datasets.length; i += 1) {
    const item = datasets[i];
    if (!item || item.id === currentId) continue;
    const rank = datasetRank(item, i);
    if (compareDatasetOrder(rank, newestRank) > 0) {
      newest = item;
      newestRank = rank;
    }
  }
  return newest;
}

export function selectNextStep(state) {
  const notice = state?.runtime?.upstreamNotice;
  if (notice?.kind === 'conflict') {
    return {
      tone: 'warn',
      label: '外部有新改动',
      title: '终端刚更新了最新稿',
      desc: '当前手头仍有未保存的调整，可以先核对变化并将你的修改合并到最新稿。',
      actionLabel: '合并到最新稿',
      actionId: 'draft.rebaseToLatest'
    };
  }

  if (state?.draft && isDraftDirty(state.draft, savedPayloadOf(state))) {
    return {
      tone: 'info',
      label: '推敲中',
      title: '当前有未保存的方案调整',
      desc: '确认拆改位置与说明无误后，存为新一稿以便留档、检查和出图。',
      actionLabel: '存为新一稿',
      actionId: 'design.commit'
    };
  }

  const activeVersion = selectActiveVersion(state);
  if (activeVersion?.status === 'stale') {
    return {
      tone: 'warn',
      label: '底图有变·待核对',
      title: '原始房况已更新，请复核本稿',
      desc: '关联墙体的承重属性或实测尺寸发生了变化，请检查拆改项后重新确认。',
      actionLabel: '查看待核对项',
      actionId: 'inspector.checks'
    };
  }

  const checks = state?.remote?.design?.checks;
  if (checks && checks.passed === false) {
    return {
      tone: 'danger',
      label: '待处理问题',
      title: '发现未通过校验的拆改项',
      desc: '请先处理标红的结构安全或净宽冲突问题，再继续定稿与出图。',
      actionLabel: '定位问题位置',
      actionId: 'inspector.checks'
    };
  }

  const newerSurvey = selectNewerSurveyDataset(state);
  if (newerSurvey) {
    return {
      tone: 'info',
      label: '发现新复测图',
      title: '有更新的现场复测底图可用',
      desc: '可以把当前方案一键套用到最新实测尺寸，核对差异后生成新一稿。',
      actionLabel: '套用最新实测尺寸',
      actionId: 'design.openRebase'
    };
  }

  const gate = state?.remote?.design?.gate;
  if (activeVersion?.status === 'draft') {
    return {
      tone: 'ready',
      label: '可定稿',
      title: '空间校验已通过，可以设为定稿',
      desc: '设为定稿后即可生成正式拆改施工图、彩平图与对外交付包。',
      actionLabel: '设为定稿',
      actionId: 'design.confirm'
    };
  }

  if (activeVersion?.status === 'confirmed') {
    if (gate?.deliverable) {
      return {
        tone: 'success',
        label: '可交付',
        title: '方案已定稿且配套图纸齐全',
        desc: '所有检查项与图纸都已就绪，可直接导出离线交付包或单网页快照。',
        actionLabel: '前往出图交付',
        actionId: 'route.deliver'
      };
    }
    return {
      tone: 'info',
      label: '待补齐图纸',
      title: '方案已定稿，去生成配套图纸',
      desc: '生成或刷新最新的拆改施工图与彩平图后，即可打包对外交付。',
      actionLabel: '去出图交付',
      actionId: 'route.deliver'
    };
  }

  if (state?.route?.workMode === 'baseline') {
    return {
      tone: 'info',
      label: '核对原始房况',
      title: '先核实原始房况与墙体承重',
      desc: '补齐未识别构件并逐项确认承重性质，确认完成后即可进入方案设计。',
      actionLabel: '去方案设计',
      actionId: 'route.design'
    };
  }

  return {
    tone: 'info',
    label: '开始设计',
    title: '创建第一套设计方案',
    desc: '基于已核实的原始房况底图新建方案，开始推演墙体拆改与家具布局。',
    actionLabel: '新建设计方案',
    actionId: 'design.create'
  };
}

export const selectors = {
  selectActiveScheme,
  selectActiveVersion,
  selectWorkingPayload,
  selectWorkingMerge,
  selectWorkingModel,
  selectNewerSurveyDataset,
  selectNextStep
};
