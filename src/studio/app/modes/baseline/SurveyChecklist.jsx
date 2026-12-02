// 待核房况清单：一次只确认一项，必须写依据；判为无效也走同一条能力。
import {h, Fragment} from 'preact';
import {useState, useEffect} from 'preact/hooks';
import {getJson, runAction, fileUrl} from '../../core/transport.js';

export function SurveyChecklist({projectPath = '', dataset = null, busy = ''}) {
  const [record, setRecord] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [busyKey, setBusyKey] = useState('');
  const [drafts, setDrafts] = useState({});
  const [actor, setActor] = useState(() => {
    try {
      return (typeof localStorage !== 'undefined' && localStorage.getItem('space-studio-actor')) || '';
    } catch {
      return '';
    }
  });

  useEffect(() => {
    let dead = false;
    if (!projectPath || !dataset) return undefined;
    setRecord(null);
    setError('');
    setLoading(true);
    getJson(fileUrl(projectPath, `data/datasets/${dataset}/dataset.json`))
      .then(data => { if (!dead) setRecord(data); })
      .catch(e => { if (!dead) setError(e?.message || '读取房况失败'); })
      .finally(() => { if (!dead) setLoading(false); });
    return () => { dead = true; };
  }, [projectPath, dataset]);

  const reload = async () => {
    if (!projectPath || !dataset) return;
    try {
      const data = await getJson(fileUrl(projectPath, `data/datasets/${dataset}/dataset.json`));
      setRecord(data);
    } catch (e) {
      setError(e?.message || '读取房况失败');
    }
  };

  if (!dataset) {
    return (
      <div class="panel-block" data-testid="confirm-panel">
        <div class="sec-title"><span>待核房况清单</span></div>
        <div class="sec-text muted" data-testid="confirm-empty">
          还没有房况底图：先在终端把图纸整理成房况底图，再回来逐项核对。
        </div>
      </div>
    );
  }

  const confirmations = Array.isArray(record?.confirmations) ? record.confirmations : [];
  const confirmedKeys = new Set(confirmations.map(item => `${item.object}::${item.field}`));
  const assumptions = Array.isArray(record?.assumptions) ? record.assumptions : [];
  const pending = assumptions.filter(item => !confirmedKeys.has(`${item.object}::${item.field}`));
  const setDraft = (key, patch) => setDrafts(prev => ({...prev, [key]: {...(prev[key] || {}), ...patch}}));

  async function confirm(object, field, {invalid = false} = {}) {
    const key = `${object}::${field}`;
    const draft = drafts[key] || {};
    if (!draft.value && !invalid) { setError('请先填确认值'); return; }
    if (!draft.basis || !draft.basis.trim()) { setError('确认必须写依据（图纸位置、说明或测量）'); return; }
    setBusyKey(key);
    setError('');
    try {
      if (actor.trim()) {
        try { localStorage.setItem('space-studio-actor', actor.trim()); } catch {}
      }
      await runAction(projectPath, 'annotation.confirm', {
        dataset,
        object,
        field,
        ...(invalid ? {invalid: true} : {value: draft.value}),
        basis: draft.basis.trim(),
        ...(actor.trim() ? {actor: actor.trim()} : {})
      });
      await reload();
    } catch (e) {
      setError(e?.message || '确认失败');
    } finally {
      setBusyKey('');
    }
  }

  return (
    <div class="panel-block" data-testid="confirm-panel">
      <div class="sec-title">
        <span>待核房况清单</span>
        <span class="sec-meta" data-testid="confirm-status">
          已确认 {confirmations.length} 条 · 待确认 {pending.length} 条
        </span>
      </div>

      <div class="confirm-toolbar">
        <label class="field-label">
          确认人
          <input
            class="field-input"
            type="text"
            value={actor}
            placeholder="可留空"
            onInput={(e) => setActor(e.currentTarget.value)}
          />
        </label>
        <span class="sec-text muted">一次只确认一项，必须写依据；确认记录会随房况一起保存。</span>
      </div>

      {error && <div class="inline-error">{error}</div>}
      {loading && <div class="sec-text muted">正在读取房况…</div>}
      {!loading && !record && !error && <div class="sec-text muted">还没有读到房况数据。</div>}

      {record && pending.length === 0 && (
        <div class="sec-text ok-text">✓ 所有待核项都已确认，可以回到方案设计继续推敲。</div>
      )}

      {pending.length > 0 && (
        <table class="data-tb">
          <thead>
            <tr><th>对象</th><th>待核参数</th><th>预览值</th><th>确认值</th><th>依据（必填）</th><th /></tr>
          </thead>
          <tbody>
            {pending.map(item => {
              const key = `${item.object}::${item.field}`;
              const draft = drafts[key] || {};
              return (
                <tr key={key}>
                  <td class="mono">{item.object}</td>
                  <td>{item.field}</td>
                  <td class="muted">{item.value}{item.basis ? `（${item.basis}）` : ''}</td>
                  <td>
                    <input
                      class="field-input"
                      type="text"
                      value={draft.value ?? ''}
                      placeholder={String(item.value ?? '')}
                      onInput={(e) => setDraft(key, {value: e.currentTarget.value})}
                    />
                  </td>
                  <td>
                    <input
                      class="field-input"
                      type="text"
                      value={draft.basis ?? ''}
                      placeholder="图纸位置 / 说明 / 测量"
                      onInput={(e) => setDraft(key, {basis: e.currentTarget.value})}
                    />
                  </td>
                  <td class="confirm-actions">
                    <button class="btn xs" type="button" disabled={busyKey === key || Boolean(busy)} onClick={() => confirm(item.object, item.field)}>
                      确认
                    </button>
                    <button class="btn xs" type="button" disabled={busyKey === key || Boolean(busy)} onClick={() => confirm(item.object, item.field, {invalid: true})}>
                      判为无效
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}

      {confirmations.length > 0 && (
        <Fragment>
          <div class="sec-title sub"><span>已确认记录</span></div>
          <table class="data-tb">
            <thead>
              <tr><th>对象</th><th>参数</th><th>确认值</th><th>依据</th><th>确认人</th></tr>
            </thead>
            <tbody>
              {confirmations.map((item, index) => (
                <tr key={`${item.object}-${item.field}-${index}`}>
                  <td class="mono">{item.object}</td>
                  <td>{item.field}</td>
                  <td>{item.invalid ? '（判为无效）' : String(item.value ?? '')}</td>
                  <td class="muted">{item.basis}</td>
                  <td class="muted">{item.actor || '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Fragment>
      )}
    </div>
  );
}
