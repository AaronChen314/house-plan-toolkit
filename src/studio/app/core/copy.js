// 设计工作台：界面去术语化大白话映射字典（纯函数，零环境依赖）。
// 所有面向设计师展示的状态、阶段、结构属性、风险与错误指引统一经过本模块转换；
// 底层双轨与工程术语（dataset / d1 / stale / superseded / rebase / uses / G1–G4 / 轨道一）
// 严禁直接暴露到主界面文案中。

const MODE_LABELS = {
  baseline: '原始房况',
  design: '方案设计',
  deliver: '出图交付'
};

const MODALITY_LABELS = {
  plan2d: '平面',
  stage3d: '三维',
  split: '二三维',
  compare: '对比',
  sheets: '图纸·效果图'
};

const STATUS_LABELS = {
  draft: '推敲中',
  confirmed: '已定稿',
  stale: '底图有变·待核对',
  superseded: '历史旧稿'
};

const DATASET_STATUS_LABELS = {
  draft: '待核实',
  confirmed: '已核实',
  stale: '待重新核对',
  superseded: '历史底图'
};

const STRUCTURE_LABELS = {
  'load-bearing': '承重墙（严禁拆改）',
  exterior: '建筑外墙（不可拆）',
  partition: '非承重隔墙（可拆改）',
  new: '本方案新砌隔墙',
  unknown: '待现场核实是否承重'
};

const RISK_LABELS = {
  structural: '隔墙拆砌与门洞',
  configurable: '家具与房间调整',
  presentation: '视角与表现调整',
  services: '管线与设备调整',
  none: '未做拆改'
};

const KIND_LABELS = {
  wall: '墙体',
  column: '柱体',
  door: '门洞',
  window: '窗洞',
  opening: '门窗洞口',
  addition: '新增构件',
  room: '房间',
  furniture: '家具',
  camera: '室内视角'
};

const ERROR_GUIDANCE_MAP = {
  E_STORE_CONFLICT: {
    title: '方案已有最新更新',
    detail: '终端或外部已写入最新稿次，为保护当前未保存的调整，本次未直接覆盖。',
    actionLabel: '对照并合并到最新稿',
    actionKind: 'merge-latest'
  },
  E_STORE_BUSY: {
    title: '终端正在写入项目文件',
    detail: '当前有后台命令正在更新项目数据，请稍等片刻后重试提交。',
    actionLabel: '重试提交',
    actionKind: 'retry'
  },
  E_DATA_RULE: {
    title: '未通过拆改与空间校验',
    detail: '当前方案包含不可拆除的承重结构、缺少改造说明或尚未满足出图条件，请先按检查提示修正。',
    actionLabel: '定位问题位置',
    actionKind: 'locate-issue'
  },
  E_DATA_CONFIRM_REQUIRED: {
    title: '关联房况尚未核实确认',
    detail: '涉及拆改的墙体承重属性或关键尺寸仍处于待核实状态，请先在原始房况中逐项确认。',
    actionLabel: '去核对原始房况',
    actionKind: 'go-baseline'
  },
  E_DATA_REFERENCE: {
    title: '缺少前置图纸或房况资料',
    detail: '当前步骤依赖的原始房况、图元索引或前置稿次尚不存在，请先补齐后再继续。',
    actionLabel: '查看终端补齐命令',
    actionKind: 'copy-command'
  },
  E_EXEC_DEPENDENCY: {
    title: '本机缺少所需转换或渲染工具',
    detail: '当前步骤需要本机安装配套工具，请在终端运行环境自检查看具体安装指引。',
    actionLabel: '复制环境自检命令',
    actionKind: 'check-env'
  },
  E_EXEC_NOT_IMPLEMENTED: {
    title: '该功能暂未开放',
    detail: '当前版本尚未开放此项图种能力，后续版本支持后即可直接启用。',
    actionLabel: '知道了',
    actionKind: 'dismiss'
  }
};

export function modeLabel(mode) {
  return MODE_LABELS[mode] || MODE_LABELS.design;
}

export function modalityLabel(mod) {
  return MODALITY_LABELS[mod] || MODALITY_LABELS.plan2d;
}

export function statusLabel(status) {
  return STATUS_LABELS[status] || STATUS_LABELS.draft;
}

export function datasetStatusLabel(status) {
  return DATASET_STATUS_LABELS[status] || DATASET_STATUS_LABELS.draft;
}

export function actorLabel(actor) {
  const value = typeof actor === 'string' ? actor.trim() : '';
  if (value === 'agent' || value.startsWith('agent:')) return 'AI 生成';
  if (value === 'cli') return '终端命令';
  return '设计师';
}

export function structureLabel(structure) {
  return STRUCTURE_LABELS[structure] || STRUCTURE_LABELS.unknown;
}

export function riskLabel(risk) {
  return RISK_LABELS[risk] || RISK_LABELS.none;
}

export function kindLabel(kind) {
  return KIND_LABELS[kind] || '构件';
}

export function versionLabel(seq) {
  if (seq === 'latest') return '最新稿';
  const n = Number(seq);
  if (Number.isInteger(n) && n > 0) return `第 ${n} 稿`;
  return '当前稿';
}

export function errorGuidance(err) {
  const code = typeof err === 'string'
    ? err
    : (err?.code || err?.error?.code || '');
  const preset = ERROR_GUIDANCE_MAP[code];
  if (preset) return {...preset};
  return {
    title: '操作未能完成',
    detail: '请检查当前方案内容后重试，或展开底部运行记录查看具体原因。',
    actionLabel: '重试',
    actionKind: 'retry'
  };
}

export function plainRebaseSummary({applied = [], rejected = []} = {}) {
  const appliedList = Array.isArray(applied) ? applied : [];
  const rejectedList = Array.isArray(rejected) ? rejected : [];
  const keptCount = appliedList.length;
  const adjustCount = rejectedList.length;

  const headline = adjustCount === 0
    ? '套用最新实测底图后，原方案的全部设计改动均可完整保留'
    : `套用最新实测底图后，有 ${adjustCount} 处改动需要自动调整`;

  const keptText = keptCount > 0
    ? `共有 ${keptCount} 处既有拆改、房间或家具调整可按原方案继续保留。`
    : '当前方案暂未包含可直接延用的拆改或家具调整。';

  const adjustedItems = rejectedList.map((item) => {
    const kind = item?.kind || 'element';
    const target = String(item?.target ?? '').trim();
    const name = kindLabel(kind);
    const subject = target ? `${name}（${target}）` : name;
    return {
      kind,
      target,
      label: name,
      text: `原计划改动的${subject}在新实测底图中已变化，套用后将自动取消该处改动`
    };
  });

  return {headline, keptText, adjustedItems};
}

const DOC_KIND_LABELS = {
  'wall-demolition': '拆改施工图',
  colorplan: '彩色平面图',
  mep: '水电点位图',
  furniture: '定制家具图'
};

// 图纸种类的大白话名称：未知种类统一叫「配套图纸」，不把底层枚举露给设计师。
export function docKindLabel(kind) {
  return DOC_KIND_LABELS[kind] || '配套图纸';
}

// 底图的大白话名称：只用序号与核实状态说话，不露出底层 id。
export function describeDatasetLabel(datasets, datasetId) {
  const list = Array.isArray(datasets) ? datasets : [];
  if (!datasetId) return '原始房况底图';
  const index = list.findIndex(item => item?.id === datasetId);
  if (index < 0) return '原始房况底图';
  if (index === 0) return '初版竣工图';
  if (list[index]?.sourcesCount) return '现场复测底图';
  return `第 ${index + 1} 版房况底图`;
}

const BLOCKER_REASON_TEXT = {
  'version-not-confirmed': '本稿还没设为定稿；定稿后才能打包对外交付',
  'unconfirmed-structure': '有墙体的承重性质还没核实，先到原始房况里逐项确认',
  'invalid-transition': '本稿当前状态不能直接定稿，先处理检查项',
  'design-rejected': '有构件在最新底图里已经变化，需要在最新底图上重新指派',
  'check-error': '方案还有未通过的拆改安全或通行尺寸检查，请先在「检查」里修正'
};

const BLOCKER_CODE_REASON = {
  E_DATA_CONFIRM_REQUIRED: 'unconfirmed-structure',
  'design-rejected': 'design-rejected',
  E_DATA_RULE: 'check-error'
};

const BLOCKER_FALLBACK = '本稿还有未满足的交付前条件，可在「检查」里看具体位置';

// 交付前阻断项的大白话：优先读服务端结构化 reason / code，查表直出，不做正则抠字。
export function blockerLabel(blocker) {
  const reason = blocker?.reason || BLOCKER_CODE_REASON[blocker?.code] || '';
  if (reason === 'doc-stale') return `${docKindLabel(blocker?.docKind)}还没更新到本稿，重新生成一次即可`;
  return BLOCKER_REASON_TEXT[reason] || BLOCKER_FALLBACK;
}
