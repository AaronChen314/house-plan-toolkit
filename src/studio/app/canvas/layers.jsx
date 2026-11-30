// 图层抽屉：控制可见性、底图透明度，以及按构件类别显示/隐藏。
// 「构件核对」的核心能力在这里：图例列出类别、颜色与数量，点一行就隐藏/显示，
// 悬停一行会把同类图元高亮、其余压暗——这样才看得出"已标记的图"和图纸的对应关系。
// 过滤只影响显示与拾取，不影响保存内容。
import {h} from 'preact';
import {kindColor, kindLabel, kindOrder} from '../../../contracts/components.mjs';

const UNASSIGNED = 'unassigned';
const labelOf = (components, k) => (k === UNASSIGNED ? '未标注' : k === 'ignored' ? '忽略（不建模）' : kindLabel(components, k));
const colorOf = (components, k) => (k === UNASSIGNED ? '#6f7d77' : kindColor(components, k, '#c2cbc6'));

export function Layers({
  layers, setLayer, opacity, setOpacity, geometry, components, filters, setFilters,
  hasUnderlay, onAlignUnderlay, hiddenKinds = [], onToggleKind, onShowAllKinds, onHideAllKinds, onKindHover
}) {
  const rows = geometry?.rows || [];
  const counts = {};
  for (const e of rows) {
    const kind = components?.assignments?.[e.id]?.kind || UNASSIGNED;
    counts[kind] = (counts[kind] || 0) + 1;
  }
  const order = kindOrder(components || {});
  const kinds = [
    ...order.filter(k => counts[k]),
    ...Object.keys(counts).filter(k => k !== UNASSIGNED && !order.includes(k)).sort(),
    ...(counts[UNASSIGNED] ? [UNASSIGNED] : [])
  ];
  const hidden = new Set(hiddenKinds);

  return (
    <div class="layer-panel">
      <label class="layer-row"><input type="checkbox" checked={layers.entities} onChange={e => setLayer('entities', e.target.checked)} /> 图元（图纸事实）</label>
      <label class="layer-row"><input type="checkbox" checked={layers.model} onChange={e => setLayer('model', e.target.checked)} /> 构件（模型）</label>
      <label class="layer-row"><input type="checkbox" checked={layers.draft} onChange={e => setLayer('draft', e.target.checked)} /> 草稿</label>
      <label class="layer-row"><input type="checkbox" checked={layers.marks} onChange={e => setLayer('marks', e.target.checked)} /> 标记</label>
      <label class="layer-row"><input type="checkbox" checked={layers.underlay} onChange={e => setLayer('underlay', e.target.checked)} /> 底图</label>
      <label class="layer-row">底图透明度
        <input type="range" min="0" max="1" step="0.05" value={opacity} onInput={e => setOpacity(Number(e.target.value))} />
      </label>
      {hasUnderlay && <button class="layer-align" onClick={onAlignUnderlay}>底图对齐到图元</button>}

      <div class="kind-legend" data-testid="kind-legend">
        <div class="legend-head">
          <span>构件类别</span>
          <span class="legend-actions">
            <button class="legend-reset" onClick={onShowAllKinds} data-testid="kinds-show-all">全显</button>
            <button class="legend-reset" onClick={() => onHideAllKinds?.(kinds)} data-testid="kinds-hide-all">全隐</button>
          </span>
        </div>
        <p class="meta legend-hint">点一行隐藏/显示同类，悬停高亮</p>
        {kinds.length === 0 && <p class="meta">视口内没有图元。</p>}
        {kinds.map(k => (
          <label key={k} class={`legend-row${hidden.has(k) ? ' off' : ''}`} data-kind={k}
            onMouseEnter={() => onKindHover?.(k)} onMouseLeave={() => onKindHover?.(null)}>
            <input type="checkbox" checked={!hidden.has(k)} onChange={() => onToggleKind?.(k)} />
            <i class="kind-dot" style={`background:${colorOf(components, k)}`} />
            <span class="legend-label">{labelOf(components, k)}</span>
            <b>{counts[k]}</b>
          </label>
        ))}
      </div>

      <p class="meta">视口内图元 {rows.length}{geometry?.total != null ? ` / 总数 ${geometry.total}` : ''}</p>
      {geometry?.truncated && <p class="meta warn-text">图元较多，已截断显示；放大后自动补齐。</p>}
    </div>
  );
}

export {UNASSIGNED, colorOf, labelOf};
