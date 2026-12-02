// 标注画布的操作面：顶栏（数据集/楼层/操作者/保存）、左侧工具栏、内联浮层与底部状态栏。
// 只做展示与事件上报，不持有业务状态。
import {h} from 'preact';
import {scaleLabel} from './camera.js';
import {Layers} from './layers.jsx';
import {Properties} from './properties.jsx';
import {QueuePanel} from './queue.jsx';
import {TOOLS, toolHint} from './shortcuts.js';
import {kindLabel} from '../../../contracts/components.mjs';

export function CanvasToolbar({
  datasets = [], dataset = '', onDataset = null,
  floors = [], floorId = '', onFloor = null,
  hasDataset = false,
  thickness = 200, onThickness = null,
  actor = '', onActor = null,
  note = '', onNote = null,
  draftCount = 0, busy = false,
  onUndo = null, onRedo = null,
  onZoomIn = null, onZoomOut = null, onFit = null, onSave = null
}) {
  return (
    <div class="canvas-top" key="top">
      <label class="meta">数据集
        <select value={dataset} onChange={e => onDataset?.(e.target.value)}>
          {datasets.length ? datasets.map(id => <option key={id} value={id}>{id}</option>) : <option value="">（无）</option>}
        </select>
      </label>
      <label class="meta">楼层
        <select value={floorId} onChange={e => onFloor?.(e.target.value)}>
          {floors.length
            ? floors.map(f => <option key={f.id} value={f.id}>{f.name || f.id}</option>)
            : <option value="">（无模型）</option>}
        </select>
      </label>
      {hasDataset && (
        <label class="meta">墙厚 mm
          <input type="number" min="1" max="1000" value={thickness} style="width:72px" onInput={e => onThickness?.(Number(e.target.value))} />
        </label>
      )}
      {hasDataset && (
        <label class="meta">操作者
          <input value={actor} onInput={e => onActor?.(e.target.value)} placeholder="你的名字" style="width:90px" data-testid="canvas-actor" />
        </label>
      )}
      {hasDataset && (
        <label class="meta">依据
          <input value={note} onInput={e => onNote?.(e.target.value)} placeholder="图纸位置 / 测量（可选）" style="width:170px" />
        </label>
      )}
      <div class="canvas-top-actions">
        {hasDataset && <button title="撤销 Ctrl+Z" onClick={onUndo}>↶</button>}
        {hasDataset && <button title="重做 Ctrl+Shift+Z" onClick={onRedo}>↷</button>}
        <button title="缩小" onClick={onZoomOut}>−</button>
        <button title="放大" onClick={onZoomIn}>＋</button>
        <button onClick={onFit}>全图</button>
        {hasDataset
          ? <button class="primary" disabled={busy} onClick={onSave} data-testid="canvas-save">保存{draftCount ? ` ${draftCount} 项` : ''}</button>
          : <span class="meta">只读浏览</span>}
      </div>
    </div>
  );
}

export function ToolRail({hasDataset = false, tool = 'select', onSelectTool = null}) {
  return (
    <div class="tool-rail" key="rail">
      {!hasDataset && <p class="rail-hint meta">只读<br />浏览</p>}
      {hasDataset && TOOLS.map(t => (
        <button key={t.id} class={tool === t.id ? 'active' : ''} title={`${t.key} · ${t.hint}`} onClick={() => onSelectTool?.(t.id)}>
          <span class="tool-key">{t.key}</span>
          <span>{t.name}</span>
        </button>
      ))}
    </div>
  );
}

export function ReadonlyBanner() {
  return (
    <div key="readonly" class="banner warn" data-testid="canvas-readonly">
      只读浏览：还没有数据集。可以看图纸、底图，并在「属性」里给图元指派类别；补画与标记要先运行 <code>space dataset build</code>。
    </div>
  );
}

export function CanvasNotice({error = '', message = '', onDismiss = null}) {
  return (
    <div key="message" class={`banner ${error ? 'err' : 'ok'}`} data-testid="canvas-message">
      {error || message}
      <button class="link" onClick={onDismiss}>×</button>
    </div>
  );
}

export function MarkForm({components, guess = '', note = '', basis = '', busy = false, onNote = null, onBasis = null, onSave = null, onCancel = null}) {
  return (
    <div class="canvas-inline-form" data-testid="mark-form">
      <span>标记 <code>{kindLabel(components, guess) || '待确认'}</code></span>
      <input autoFocus value={note} onInput={e => onNote?.(e.target.value)} placeholder="这里是什么？例如：右上角疑似门连窗" />
      <input value={basis} onInput={e => onBasis?.(e.target.value)} placeholder="依据（图纸位置）" />
      <button class="primary" disabled={busy} onClick={onSave}>存为待办</button>
      <button onClick={onCancel}>取消</button>
    </div>
  );
}

// 键入长度：Enter 交给上层换算，Escape 直接收起。
export function LengthForm({value = '', onInput = null, onCommit = null, onCancel = null}) {
  return (
    <div class="canvas-inline-form" data-testid="length-form">
      <span>长度 mm</span>
      <input autoFocus value={value} onInput={e => onInput?.(e.target.value)}
        onKeyDown={e => {
          if (e.key === 'Enter') onCommit?.(value);
          if (e.key === 'Escape') onCancel?.();
        }} />
      <span class="meta">Enter 确认 · 支持 3.6m / 360cm</span>
    </div>
  );
}

// 右侧检视抽屉：属性 / 未识别 / 图层三页签。挂进全局右栏或原地渲染都由 editor 决定。
export function CanvasDrawer({
  drawer = 'queue', onDrawer = null, hasDataset = false,
  queue = null, queueLoading = false, queueError = '', components = null,
  model = null, marks = [], draft = [], selection = [], selectedEntity = null, busy = false, geometry = null,
  layers = {}, onLayer = null, opacity = 0.35, onOpacity = null, filters = {}, onFilters = null,
  hiddenKinds = [], onToggleKind = null, onShowAllKinds = null, onHideAllKinds = null, onKindHover = null,
  hasUnderlay = false, onAlignUnderlay = null,
  onUpdateDraft = null, onDelete = null, onConvertToDraft = null, onAssign = null, onResolveMark = null,
  onLocate = null, onSelectModel = null, onInvalidModel = null
}) {
  return (
    <div class="canvas-drawer" key="drawer">
      <div class="drawer-tabs">
        <button class={drawer === 'properties' ? 'active' : ''} onClick={() => onDrawer?.('properties')}>属性</button>
        <button class={drawer === 'queue' ? 'active' : ''} onClick={() => onDrawer?.('queue')}>{hasDataset ? `未识别 ${queue?.counts?.total || 0}` : '未识别'}</button>
        <button class={drawer === 'layers' ? 'active' : ''} onClick={() => onDrawer?.('layers')}>图层</button>
      </div>
      <div class="drawer-body">
        {drawer === 'properties' && (
          <Properties
            selection={selection} draft={draft} marks={marks} model={model} selectedEntity={selectedEntity} components={components} busy={busy}
            onUpdateDraft={onUpdateDraft}
            onDelete={onDelete}
            onConvertToDraft={onConvertToDraft}
            onAssignEntity={onAssign}
            onMarkResolve={onResolveMark}
          />
        )}
        {drawer === 'queue' && !hasDataset && (
          <p class="canvas-hint">还没有数据集。未识别清单要先运行 <code>space dataset build</code>；现在可以点图元，在「属性」里指派类别。</p>
        )}
        {drawer === 'queue' && hasDataset && (
          <QueuePanel
            queue={queue} loading={queueLoading} error={queueError} components={components} busy={busy}
            onLocate={onLocate}
            onAssign={onAssign}
            onSelectModel={onSelectModel}
            onInvalidModel={onInvalidModel}
            onResolveMark={onResolveMark}
            onDismissMark={(mark, basis) => onResolveMark?.(mark, {action: 'dismiss', basis})}
          />
        )}
        {drawer === 'layers' && (
          <Layers layers={layers} setLayer={onLayer}
            opacity={opacity} setOpacity={onOpacity} geometry={geometry} components={components} filters={filters} setFilters={onFilters}
            hasUnderlay={hasUnderlay} onAlignUnderlay={onAlignUnderlay}
            hiddenKinds={hiddenKinds}
            onToggleKind={onToggleKind}
            onShowAllKinds={onShowAllKinds}
            onHideAllKinds={onHideAllKinds}
            onKindHover={onKindHover} />
        )}
      </div>
    </div>
  );
}

export function CanvasStatusBar({
  underlayMismatch = false, tool = 'select', snap = null, mousePoint = null,
  draft = [], hasDataset = false, queue = null, view = null, size = null
}) {
  const toolInfo = TOOLS.find(t => t.id === tool);
  const draftDirty = draft.length > 0;
  return (
    <div class="canvas-status" key="status" data-testid="canvas-status">
      {underlayMismatch && (
        <span style={{color: '#b45309', fontWeight: 600}} data-testid="underlay-mismatch">
          底图坐标与图纸范围不重合，建议重新栅格化或在图层里对齐底图
        </span>
      )}
      <span>{toolInfo?.name} · {toolHint(tool)}</span>
      {snap && <span>吸附：{snap.type}</span>}
      {mousePoint && <span>{Math.round(mousePoint[0])}, {Math.round(mousePoint[1])} mm</span>}
      {draftInputLabel(draft)}
      {hasDataset
        ? <span class={draftDirty ? 'dirty' : ''} data-testid="canvas-draft">草稿 {draft.length}{draftDirty ? ' 未保存' : ''}</span>
        : <span>只读浏览 · 无数据集</span>}
      <span>未处理 {queue?.counts?.total || 0}</span>
      {view && <span>{scaleLabel(view, size)}</span>}
    </div>
  );
}

function draftInputLabel(draft) {
  const counts = draft.reduce((acc, d) => ({...acc, [d.kind]: (acc[d.kind] || 0) + 1}), {});
  const parts = Object.entries(counts).map(([k, n]) => `${labelOf(k)}${n}`);
  return parts.length ? <span>{parts.join(' · ')}</span> : null;
}

function labelOf(kind) {
  return {wall: '墙', column: '柱', door: '门', window: '窗', invalid: '无效', remove: '删除'}[kind] || kind;
}
