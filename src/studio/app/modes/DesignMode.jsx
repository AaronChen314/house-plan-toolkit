// 设计工作台：方案设计模式——单行不折行的舞台顶条、全宽并发通知条、多模态视口插槽与精调胶囊。
// 与视口组件零耦合：中央区域只调用外部传入的 renderViewport(viewportProps)，
// 外壳绝不 import views/plan2d 或 views/stage3d。
import {h, Fragment} from 'preact';
import {useState, useMemo} from 'preact/hooks';
import {modalityLabel, statusLabel, versionLabel} from '../core/copy.js';

const MODALITIES = ['plan2d', 'stage3d', 'split', 'compare', 'sheets'];

const TOOLS = [
  {id: 'select', label: '点选查看'},
  {id: 'demolish', label: '点墙拆 / 留'},
  {id: 'newwall', label: '+ 新砌隔墙'},
  {id: 'furniture', label: '+ 摆放岛台'}
];

function plainNotice(notice) {
  if (notice?.kind === 'conflict') {
    return `AI 或终端刚提交了${Number.isInteger(notice.seq) ? versionLabel(notice.seq) : '新稿'}，你手头的修改已完整保留，没有被覆盖。`;
  }
  if (notice?.kind === 'newVersion') {
    return `终端刚生成了${Number.isInteger(notice.seq) ? versionLabel(notice.seq) : '新稿'}，当前正在查看历史稿。`;
  }
  return '';
}

export function DesignMode({
  projectPath = '',
  project = null,
  state,
  view,
  model,
  merge,
  issues,
  floors = [],
  confidence = {},
  activeFloor = null,
  actions,
  busy = '',
  renderViewport = null,
  galleryTab = 'sheet',
  onGalleryTab = () => {}
}) {
  const [staleDismissed, setStaleDismissed] = useState(false);
  const [compareStyle, setCompareStyle] = useState('side');
  const modality = state.route?.modality || 'plan2d';
  const layers = state.ui?.layers || {grid: true, clearance: false, cameras: true, cadRaw: false, underlay: false};
  const stage3dOptions = state.ui?.stage3dOptions || {cutLow: true, exploded: false, ghostDemolish: true, activeCam: null};
  const notice = state.runtime?.upstreamNotice || null;
  const editing = Boolean(state.draft);
  const tool = state.ui?.tool || 'select';
  const staleVersion = view.status === 'stale';
  const noticeText = plainNotice(notice);
  const showStaleNotice = !noticeText && staleVersion && !staleDismissed;

  // 对比对象：同方案跨版、跨方案都列出来，文案只说「方案 A · 第 2 稿」。
  const compareTargets = useMemo(() => {
    const out = [];
    for (const scheme of view.schemes || []) {
      for (const version of scheme.versions || []) {
        if (scheme.scheme === view.schemeId && version.seq === view.seq) continue;
        out.push({scheme: scheme.scheme, seq: version.seq});
      }
    }
    return out;
  }, [view.schemes, view.schemeId, view.seq]);

  const compareKey = state.route?.rightScheme && state.route?.rightSeq
    ? `${state.route.rightScheme}:${state.route.rightSeq}`
    : (compareTargets[0] ? `${compareTargets[0].scheme}:${compareTargets[0].seq}` : '');
  const compareTarget = compareTargets.find(item => `${item.scheme}:${item.seq}` === compareKey) || null;

  const viewportProps = {
    projectPath,
    project,
    modality,
    scheme: view.schemeId,
    seq: view.version?.seq ?? view.seq,
    floor: activeFloor,
    layers,
    stage3dOptions,
    compareOptions: {
      targetScheme: compareTarget?.scheme ?? null,
      targetSeq: compareTarget?.seq ?? null,
      style: compareStyle,
      compareData: state.remote?.diff || null
    },
    galleryOptions: {tab: galleryTab, sheetLayers: {}},
    model,
    merge,
    confidence,
    issues,
    outputs: state.remote?.design?.outputs || [],
    selection: state.ui?.selection || null,
    editing,
    tool,
    pulseHandles: state.runtime?.pulseHandles || [],
    onSelect: actions.select,
    onMutatePayload: actions.mutate,
    onCursorMove: actions.setCursor,
    onCameraSelect: (camera) => actions.select({kind: 'camera', id: camera?.id ?? camera})
  };

  const toggleLayer = (key) => actions.setLayers({[key]: !layers?.[key]});
  const toggle3d = (key) => actions.setStage3d({[key]: !stage3dOptions?.[key]});

  return (
    <section class="stage-col">
      <div class="stage-bar" data-testid="stage-bar">
        <div class="stage-bar-left">
          <div class="mod-tabs" role="tablist" aria-label="视图切换">
            {MODALITIES.map(item => (
              <button
                key={item}
                type="button"
                role="tab"
                class={`mod-tab ${modality === item ? 'on' : ''}`}
                data-testid={`modality-${item}`}
                aria-selected={modality === item}
                onClick={() => actions.setModality(item)}
              >
                {modalityLabel(item)}
              </button>
            ))}
          </div>
        </div>

        <div class="stage-bar-right">
          {(modality === 'plan2d' || modality === 'split') && (
            <Fragment>
              {/* 过道流线图层尚未在 2D 平面中实现绘制，暂先注释掉避免无效开关
              <button
                type="button"
                class={`chip-ctrl ${layers?.clearance ? 'on' : ''}`}
                onClick={() => toggleLayer('clearance')}
              >
                过道流线
              </button>
              */}
              <button
                type="button"
                class={`chip-ctrl ${layers?.cameras ? 'on' : ''}`}
                onClick={() => toggleLayer('cameras')}
              >
                相机位置
              </button>
            </Fragment>
          )}

          {/* 3D 剖低 / 分层 / 已拆虚影按钮与 Stage3DView 内部工具栏重复且会被内部状态覆盖，统一由 Stage3DView 自身工具栏控制
          {(modality === 'stage3d' || modality === 'split') && (
            <Fragment>
              <button
                type="button"
                class={`chip-ctrl ${stage3dOptions?.cutLow ? 'on' : ''}`}
                onClick={() => toggle3d('cutLow')}
              >
                剖低墙体
              </button>
              <button
                type="button"
                class={`chip-ctrl ${stage3dOptions?.exploded ? 'on' : ''}`}
                onClick={() => toggle3d('exploded')}
              >
                分层拉开
              </button>
              <button
                type="button"
                class={`chip-ctrl ${stage3dOptions?.ghostDemolish ? 'on' : ''}`}
                onClick={() => toggle3d('ghostDemolish')}
              >
                已拆虚影
              </button>
            </Fragment>
          )}
          */}

          {modality === 'sheets' && (
            <Fragment>
              <button
                type="button"
                class={`chip-ctrl ${galleryTab === 'sheet' ? 'on' : ''}`}
                onClick={() => onGalleryTab('sheet')}
              >
                拆改施工图
              </button>
              <button
                type="button"
                class={`chip-ctrl ${galleryTab === 'colorplan' ? 'on' : ''}`}
                onClick={() => onGalleryTab('colorplan')}
              >
                彩色平面图
              </button>
              {/* 室内效果图渲染能力（render.interior）尚未实现，效果图比对入口暂先注释
              <button
                type="button"
                class={`chip-ctrl ${galleryTab === 'geolock' ? 'on' : ''}`}
                onClick={() => onGalleryTab('geolock')}
              >
                效果图比对
              </button>
              */}
            </Fragment>
          )}

          {modality === 'compare' && compareTargets.length > 0 && (
            <Fragment>
              <select
                class="chip-ctrl"
                value={compareKey}
                aria-label="选择对比稿次"
                onChange={(e) => {
                  const [scheme, seq] = String(e.currentTarget.value).split(':');
                  actions.navigate({rightScheme: scheme, rightSeq: Number(seq)});
                }}
              >
                {compareTargets.map(item => (
                  <option key={`${item.scheme}:${item.seq}`} value={`${item.scheme}:${item.seq}`}>
                    对比：{schemeLabel(view.schemes, item.scheme)} · {versionLabel(item.seq)}
                  </option>
                ))}
              </select>
              {/* 与 CompareView 内部「左右并排 / 叠在一起看」按钮重复且未双向同步，统一保留 CompareView 内按钮
              <button
                type="button"
                class={`chip-ctrl ${compareStyle === 'side' ? 'on' : ''}`}
                onClick={() => setCompareStyle('side')}
              >
                左右并排
              </button>
              <button
                type="button"
                class={`chip-ctrl ${compareStyle === 'overlay' ? 'on' : ''}`}
                onClick={() => setCompareStyle('overlay')}
              >
                叠图看差异
              </button>
              */}
            </Fragment>
          )}

          {floors.length > 1 && (
            <select
              class="chip-ctrl"
              value={activeFloor || ''}
              onChange={(e) => actions.setFloor(e.currentTarget.value || null)}
              aria-label="选择楼层"
            >
              {floors.map(floor => (
                <option key={floor.id} value={floor.id}>{floor.name || floor.id}</option>
              ))}
            </select>
          )}

          <span class={`tag ${view.status}`} data-testid="stage-version-tag">{statusLabel(view.status)}</span>
        </div>
      </div>

      {(noticeText || showStaleNotice) && (
        <div class="stage-notice" role="status">
          <span class="notice-text">
            {noticeText || '原始房况刚更新（墙体承重或实测尺寸有变化），本稿的部分拆改需要复核。'}
          </span>
          <div class="notice-actions">
            {notice?.kind === 'conflict' && (
              <button class="btn xs primary" type="button" onClick={actions.rebaseDraftToLatest}>
                把我的修改合并到最新稿
              </button>
            )}
            {notice?.kind === 'newVersion' && Number.isInteger(notice.seq) && (
              <button
                class="btn xs primary"
                type="button"
                onClick={() => actions.goVersion(notice.scheme || view.schemeId, notice.seq)}
              >
                切到最新稿
              </button>
            )}
            {showStaleNotice && (
              <button class="btn xs primary" type="button" onClick={() => actions.setTab('checks')}>
                查看待核对项
              </button>
            )}
            <button
              class="btn xs"
              type="button"
              onClick={() => {
                if (notice) actions.clearNotice();
                else setStaleDismissed(true);
              }}
            >
              知道了
            </button>
          </div>
        </div>
      )}

      <div class="stage-viewport">
        {editing && (modality === 'plan2d' || modality === 'split') && (
          <div class="floating-tools" role="toolbar" aria-label="微调工具">
            {TOOLS.map(item => (
              <button
                key={item.id}
                type="button"
                class={tool === item.id ? 'on' : ''}
                onClick={() => actions.setTool(item.id)}
              >
                {item.label}
              </button>
            ))}
          </div>
        )}

        {renderViewport ? (
          renderViewport(viewportProps)
        ) : (
          <div class="stage-placeholder" data-testid="stage-placeholder">
            <div class="placeholder-title">{modalityLabel(modality)}视图</div>
            <div class="placeholder-desc">
              中央舞台已就位，具体视图组件接入后会直接渲染在这里。
            </div>
          </div>
        )}

        {modality === 'plan2d' && (
          <div class="legend-strip">
            <span><i class="lg-swatch heavy" />承重墙</span>
            <span><i class="lg-swatch light" />非承重隔墙</span>
            <span><i class="lg-swatch danger" />计划拆除</span>
            <span><i class="lg-swatch accent" />新砌 / 新添家具</span>
            <span><i class="lg-swatch draft" />待现场核实</span>
          </div>
        )}

        {editing && (
          <div class="draft-bar" role="status">
            <span>已改 {view.changeCount} 处（未存新稿）</span>
            <button class="btn dark xs" type="button" disabled={!view.canUndo} onClick={actions.undo}>
              撤销上一步
            </button>
            <button class="btn dark xs" type="button" onClick={actions.discardDraft}>
              放弃修改
            </button>
            <button
              class="btn primary xs"
              type="button"
              disabled={Boolean(busy)}
              onClick={() => actions.commitDraft()}
            >
              存为第 {view.nextSeq} 稿
            </button>
          </div>
        )}
      </div>
    </section>
  );
}

function schemeLabel(schemes, schemeId) {
  const list = Array.isArray(schemes) ? schemes : [];
  const index = list.findIndex(item => item?.scheme === schemeId);
  return index < 0 ? '另一方案' : `方案 ${String.fromCharCode(65 + index)}`;
}

export default DesignMode;
