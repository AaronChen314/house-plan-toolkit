// 未识别清单：三条来源合在一处，每条都能定位、指派、判无效或忽略。
// 批量指派必须填依据；数值确认仍走「确认清单」，不在这里一键通过。
import {h} from 'preact';
import {useState} from 'preact/hooks';
import {kindLabel, kindOrder} from '../../../contracts/components.mjs';

export function QueuePanel({queue, loading, error, components, busy, onLocate, onAssign, onSelectModel, onInvalidModel, onResolveMark, onDismissMark}) {
  const [selected, setSelected] = useState([]);
  const [kind, setKind] = useState('');
  const [basis, setBasis] = useState('');
  const [markBasis, setMarkBasis] = useState('');

  const items = queue?.items || [];
  const counts = queue?.counts || {unassigned: 0, lowConfidence: 0, marks: 0, total: 0};
  const unassigned = items.filter(i => i.source === 'unassigned');
  const low = items.filter(i => i.source === 'lowConfidence');
  const marks = items.filter(i => i.source === 'mark');
  const kinds = kindOrder(components || {});

  const toggle = (handles) => {
    setSelected(prev => {
      const allIn = handles.every(h => prev.includes(h));
      return allIn ? prev.filter(h => !handles.includes(h)) : [...new Set([...prev, ...handles])];
    });
  };

  const assign = async () => {
    if (!selected.length || !kind) return;
    if (!basis.trim()) return;
    await onAssign(selected, kind, basis.trim());
    setSelected([]);
  };

  return (
    <div class="queue-panel" data-testid="queue-panel">
      <div class="queue-counts">
        <span class="chip" data-testid="queue-unassigned">未标注 {counts.unassigned}</span>
        <span class="chip">低置信 {counts.lowConfidence}</span>
        <span class="chip">待确认 {counts.marks}</span>
      </div>
      {loading && <p class="meta">读取中…</p>}
      {error && <div class="banner err">{error}</div>}
      {queue?.available === false && <div class="banner warn">{queue.reason}</div>}

      {!loading && !items.length && <div class="banner ok" data-testid="queue-clear">未处理 0 处：这张图上的内容都有下文了。</div>}

      {!!unassigned.length && (
        <section>
          <h5>未标注图元（按区域）</h5>
          {unassigned.map(item => (
            <div class="queue-row" key={item.id}>
              <input type="checkbox" checked={(item.handles || []).every(h => selected.includes(h))} onChange={() => toggle(item.handles || [])} />
              <div class="queue-main">
                <div><b>{item.count}</b> 个图元 {item.layers?.length ? `· ${item.layers.join(' / ')}` : ''}</div>
                <div class="meta">{(item.handles || []).slice(0, 4).join(', ')}{(item.handles || []).length > 4 ? ' …' : ''}</div>
              </div>
              <button onClick={() => onLocate(item)}>定位</button>
            </div>
          ))}
          <div class="queue-batch">
            <label class="meta">指派为
              <select value={kind} onChange={e => setKind(e.target.value)}>
                <option value="">选择类别…</option>
                {kinds.map(k => <option key={k} value={k}>{kindLabel(components, k)}</option>)}
                <option value="ignored">忽略（不建模）</option>
              </select>
            </label>
            <input value={basis} onInput={e => setBasis(e.target.value)} placeholder="依据：CAD 图元 / 图纸位置" />
            <button class="primary" disabled={busy || !selected.length || !kind || !basis.trim()} onClick={assign}>
              指派 {selected.length || ''}
            </button>
          </div>
          {kinds.length === 0 && <p class="meta warn-text">项目还没有构件类别（data/cad/components.json 的 kinds），只能先忽略。</p>}
        </section>
      )}

      {!!low.length && (
        <section>
          <h5>低置信（构件或 AI 提议）</h5>
          {low.map(item => (
            <div class="queue-row" key={item.id}>
              <div class="queue-main">
                <div>{item.kind === 'wall' ? '墙' : item.kind === 'door' ? '门' : item.kind === 'window' ? '窗' : '柱'} <code>{item.handles?.[0]}</code></div>
                <div class="meta">{item.reason}</div>
              </div>
              <button onClick={() => onLocate(item)}>定位</button>
              <button onClick={() => onSelectModel(item.handles?.[0])}>选中</button>
              <button disabled={busy} onClick={() => onInvalidModel(item.handles?.[0])}>判无效</button>
            </div>
          ))}
        </section>
      )}

      {!!marks.length && (
        <section>
          <h5>待确认标记</h5>
          <div class="queue-batch">
            <input value={markBasis} onInput={e => setMarkBasis(e.target.value)} placeholder="处理依据：现场实测 / 图纸位置" />
          </div>
          {marks.map(item => {
            const mark = (queue?.marks || []).find(m => m.id === item.markId);
            return (
              <div class="queue-row" key={item.id}>
                <div class="queue-main">
                  <div><code>{item.markId}</code> {mark?.note || item.note || ''}</div>
                  <div class="meta">依据：{mark?.basis || '—'}</div>
                </div>
                <button onClick={() => onLocate(item)}>定位</button>
                <button disabled={busy || !markBasis.trim()} onClick={() => onResolveMark({id: item.markId}, {action: 'trace', basis: markBasis.trim()})}>已补画</button>
                <button disabled={busy || !markBasis.trim()} onClick={() => onDismissMark({id: item.markId}, markBasis.trim())}>忽略</button>
              </div>
            );
          })}
          <p class="meta">忽略只用于"确认不是构件"，会保留记录；"已补画"请先把构件画进草稿并保存。</p>
        </section>
      )}
    </div>
  );
}
