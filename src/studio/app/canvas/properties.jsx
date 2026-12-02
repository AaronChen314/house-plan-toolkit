// 属性面板：选中对象的尺寸、来源与可执行动作。
// 只有草稿能改数值；已提交的构件通过"转为草稿编辑"改（保存时按 replaceHandle 替换）。
import {h, Fragment} from 'preact';
import {useEffect, useState} from 'preact/hooks';
import {kindColor, kindLabel, kindOrder} from '../../../contracts/components.mjs';
import {wallCenterline} from '../../../domain/snapping.mjs';

const fmt = (v) => (Number.isFinite(v) ? Math.round(v * 10) / 10 : '—');

export function Properties({selection, draft, marks, model, selectedEntity, components, busy, onUpdateDraft, onDelete, onConvertToDraft, onAssignEntity, onMarkResolve}) {
  const sel = (selection || [])[0];
  const [kind, setKind] = useState('');
  const [basis, setBasis] = useState('');
  // 换选中对象时必须清掉上一条的类别与依据，否则会把上一件的输入串到下一件上。
  const selKey = sel ? (sel.type === 'entity' ? `entity:${selectedEntity?.id || sel.id}` : `${sel.type}:${sel.id}`) : '';
  useEffect(() => { setKind(''); setBasis(''); }, [selKey]);

  if (!sel) {
    return (
      <div class="canvas-hint">
        <p>点选画布上的构件、图元或标记查看详情。</p>
        <p class="meta">画墙 `W` · 门 `D` · 窗 `C` · 标记 `N` · 判无效 `X`</p>
      </div>
    );
  }

  if (sel.type === 'draft') {
    const item = (draft || []).find(d => d.id === sel.id);
    if (!item) return <div class="canvas-hint">草稿已提交。</div>;
    const patch = (p) => onUpdateDraft(item.id, p);
    return (
      <div class="canvas-props" data-testid="draft-props">
        <h4>{labelOfKind(item.kind)}{item.replaceHandle ? '（编辑已提交构件）' : ''}</h4>
        <div class="prop-grid">
          {item.kind === 'wall' && <>
            <span>墙厚</span><input type="number" min="1" max="1000" value={item.thicknessMm} onInput={e => patch({thicknessMm: Number(e.target.value)})} />
            <span>长度</span><b>{fmt(Math.hypot(item.to[0] - item.from[0], item.to[1] - item.from[1]))} mm</b>
            <span>角度</span><b>{fmt(Math.atan2(item.to[1] - item.from[1], item.to[0] - item.from[0]) * 180 / Math.PI)}°</b>
          </>}
          {item.kind === 'column' && <>
            <span>顶点</span><b>{(item.ring || []).length} 个</b>
            <span>面积</span><b>{fmt(areaOf(item.ring))} m²</b>
          </>}
          {item.kind === 'door' && <>
            <span>门洞宽</span><b>{fmt(Math.hypot(item.to[0] - item.from[0], item.to[1] - item.from[1]))} mm</b>
            <span>门高</span><input type="number" min="600" max="4000" value={item.heightMm} onInput={e => patch({heightMm: Number(e.target.value)})} />
            <span>门型</span>
            <select value={item.doorType || 'swing'} onChange={e => patch({doorType: e.target.value})}>
              <option value="swing">平开门</option><option value="sliding">推拉门</option><option value="double">双扇门</option>
            </select>
            {(item.doorType || 'swing') !== 'sliding' && <>
              <span>开向</span>
              <select value={item.openDirection} onChange={e => patch({openDirection: e.target.value})}>
                <option value="in">内开</option><option value="out">外开</option>
              </select>
              <span>铰链</span>
              <select value={item.hinge} onChange={e => patch({hinge: e.target.value})}>
                <option value="left">起点侧</option><option value="right">终点侧</option>
              </select>
            </>}
          </>}
          {item.kind === 'window' && <>
            <span>窗宽</span><b>{fmt(Math.hypot(item.to[0] - item.from[0], item.to[1] - item.from[1]))} mm</b>
            <span>窗台高</span><input type="number" min="0" max="6000" value={item.sillMm} onInput={e => patch({sillMm: Number(e.target.value)})} />
            <span>窗顶高</span><input type="number" min="0" max="6000" value={item.headMm} onInput={e => patch({headMm: Number(e.target.value)})} />
          </>}
        </div>
        {item.replaceHandle && <p class="meta">保存时替换 <code>{item.replaceHandle}</code>，不会新增一条。</p>}
        <button class="danger" disabled={busy} onClick={() => onDelete([sel])}>删除草稿</button>
      </div>
    );
  }

  if (sel.type === 'model') {
    const entity = findModelEntity(model, sel.id);
    if (!entity) return <div class="canvas-hint">构件已不存在。</div>;
    const center = entity.kind === 'wall' ? wallCenterline(entity.ring || []) : null;
    return (
      <div class="canvas-props" data-testid="model-props">
        <h4>{labelOfKind(entity.kind)} <code>{sel.id}</code></h4>
        <div class="prop-grid">
          {center && <><span>长度</span><b>{fmt(Math.hypot(center.to[0] - center.from[0], center.to[1] - center.from[1]))} mm</b></>}
          {entity.kind === 'door' && <>
            <span>门洞宽</span><b>{fmt(Math.hypot(entity.closedEnd[0] - entity.hinge[0], entity.closedEnd[1] - entity.hinge[1]))} mm</b>
            <span>门型</span><b>{{swing: '平开门', sliding: '推拉门', double: '双扇门'}[entity.doorType || 'swing']}</b>
          </>}
          <span>来源</span><b>{entity.provenance || '未标记'}</b>
          {Number.isFinite(entity.confidence) && <><span>置信度</span><b>{entity.confidence}</b></>}
          {entity.basis && <><span>依据</span><b>{entity.basis}</b></>}
        </div>
        <div class="prop-actions">
          {entity.kind === 'wall' && <button disabled={busy} onClick={() => onConvertToDraft(entity)}>转为草稿编辑</button>}
          <button disabled={busy} onClick={() => onDelete([sel])}>{entity.provenance === 'manual' ? '删除' : '判为无效'}</button>
        </div>
      </div>
    );
  }

  if (sel.type === 'mark') {
    const mark = (marks || []).find(m => m.id === sel.id);
    if (!mark) return <div class="canvas-hint">标记已处理。</div>;
    return (
      <div class="canvas-props" data-testid="mark-props">
        <h4>标记 <code>{mark.id}</code></h4>
        <p>{mark.note}</p>
        <p class="meta">依据：{mark.basis} · {mark.createdBy} · {String(mark.createdAt).replace('T', ' ').slice(0, 16)}</p>
        <label class="prop-field">处理依据
          <input value={basis} onInput={e => setBasis(e.target.value)} placeholder="现场实测 / 图纸位置" />
        </label>
        <div class="prop-actions">
          <button disabled={busy || !basis} onClick={() => onMarkResolve(mark, {action: 'trace', basis})}>已补画</button>
          <button disabled={busy || !basis} onClick={() => onMarkResolve(mark, {action: 'dismiss', basis})}>忽略</button>
        </div>
        <p class="meta">忽略只用于"确认不是构件"，会保留记录。</p>
      </div>
    );
  }

  if (sel.type === 'entity' && selectedEntity) {
    const assignment = components?.assignments?.[selectedEntity.id];
    const kinds = kindOrder(components || {});
    const entityIds = (selection || []).filter(s => s.type === 'entity').map(s => s.id);
    const many = entityIds.length > 1;
    // 下拉里显示的默认值是“已指派类别”，按钮也按同一个值判断，避免“看着有值却点不了”。
    const effectiveKind = kind || assignment?.kind || '';
    return (
      <div class="canvas-props" data-testid="entity-props">
        <h4>图元 <code>{selectedEntity.id || selectedEntity.handle}</code>{many ? ` 等 ${entityIds.length} 个` : ''}</h4>
        <p class="meta">图层 {selectedEntity.layer || '—'} · 类型 {selectedEntity.type || '—'}</p>
        <p class="meta">当前：<b>{assignment ? kindLabel(components, assignment.kind) : '未标注'}</b>{assignment?.basis ? `（依据 ${assignment.basis}）` : ''}</p>
        {kinds.length === 0 && <p class="meta warn-text">项目还没有构件类别：先建立 data/cad/components.json 的 kinds。</p>}
        <label class="prop-field">指派为
          <select value={effectiveKind} onChange={e => setKind(e.target.value)}>
            <option value="">选择类别…</option>
            {kinds.map(k => <option key={k} value={k}>{kindLabel(components, k)}</option>)}
          </select>
        </label>
        <label class="prop-field">依据
          <input value={basis} onInput={e => setBasis(e.target.value)} placeholder="CAD handle / 图纸位置" />
        </label>
        <div class="prop-actions">
          <button disabled={busy || !effectiveKind || !basis} title={!effectiveKind ? '先选一个类别' : !basis ? '先写依据' : ''}
            onClick={() => onAssignEntity(entityIds, effectiveKind, basis)}>指派{many ? ` ${entityIds.length} 个` : ''}</button>
          <button disabled={busy || !basis || kinds.length === 0} title={kinds.length === 0 ? '项目还没有构件类别' : !basis ? '先写依据' : ''}
            onClick={() => onAssignEntity(entityIds, 'ignored', basis)}>忽略</button>
        </div>
        {(!effectiveKind || !basis) && (
          <p class="meta">{!effectiveKind ? '选一个类别' : '写依据'}后才能指派；忽略只用于“确认不是构件”，同样要写依据。</p>
        )}
        <span class="kind-dot" style={`background:${kindColor(components, assignment?.kind || kind, '#c2cbc6')}`} />
      </div>
    );
  }

  return <div class="canvas-hint">未识别的选择。</div>;
}

function labelOfKind(kind) {
  return {wall: '墙', column: '柱', door: '门', window: '窗'}[kind] || kind;
}

function areaOf(ring = []) {
  let area2 = 0;
  for (let i = 0; i < ring.length; i++) {
    const [x1, y1] = ring[i];
    const [x2, y2] = ring[(i + 1) % ring.length];
    area2 += x1 * y2 - x2 * y1;
  }
  return Math.abs(area2 / 2) / 1e6;
}

function findModelEntity(model, id) {
  for (const f of model?.floors || []) {
    for (const w of f.walls || []) if ((w.handle || w.id) === id) return {kind: 'wall', ...w, handle: w.handle || w.id, ring: w.polygon?.outer};
    for (const c of f.columns || []) if ((c.handle || c.id) === id) return {kind: 'column', ...c, handle: c.handle || c.id, ring: c.polygon?.outer};
    for (const d of f.doors || []) if (d.id === id) return {kind: 'door', ...d};
    for (const w of f.windowOpenings || []) if (w.id === id) return {kind: 'window', ...w, ring: w.footprint?.outer};
  }
  return null;
}
