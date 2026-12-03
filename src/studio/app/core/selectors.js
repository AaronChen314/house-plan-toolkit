// 设计工作台：纯派生选择器（方案/版本选择、可见模型、复测底图检测、大白话下一步建议）。
// 纯 JS 零 DOM：只读 state，不 dispatch、不发请求、不碰任何浏览器 API，可在 node --test 直接跑。
import {mergeDesign} from '../../../domain/design.mjs';
import {isDraftDirty} from './draft.js';

// 当前已保存的 payload：服务端最新版本优先，其次草稿进入时的初始快照。reducer 与 selectNextStep 共用。
export function savedPayloadOf(state) {
  if (state.remote?.design?.version && 'payload' in state.remote.design.version) {
    return state.remote.design.version.payload;
  }
  return state.draft ? state.draft.initialPayload : null;
}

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

// 聚合出口：外壳与各模式可以按组取用，单测也直接对这里断言。
export const selectors = {
  selectActiveScheme,
  selectActiveVersion,
  selectNewerSurveyDataset,
  selectNextStep,
  selectViewData,
  selectVisibleMerge,
  selectVisibleModel,
  selectWorkingMerge,
  selectWorkingModel,
  selectWorkingPayload
};
