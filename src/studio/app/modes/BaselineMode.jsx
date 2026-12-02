// 设计工作台：原始房况模式——把标注画布、待核房况清单与几何索引收在同一个舞台里。
// 这里的修正属于「房子客观长什么样」，会同步给所有设计方案；方案设计视图绝不直接改房况。
import {h, Fragment} from 'preact';
import {useState, useEffect, useRef} from 'preact/hooks';
import {CanvasPanel} from '../canvas/editor.jsx';
import {getJson, runAction, fileUrl} from '../core/transport.js';

const SUBVIEWS = [
  {id: 'canvas', label: '标注画布', testid: 'canvas-nav'},
  {id: 'confirm', label: '待核房况清单', testid: 'confirm-nav'},
  {id: 'index', label: '几何索引', testid: 'index-nav'}
];

function datasetsOf(project, state) {
  const fromDesigns = (state?.remote?.designs?.datasets || []).map(item => item.id);
  if (fromDesigns.length) return fromDesigns;
  const files = project?.files || [];
  return files
    .map(rel => /^data\/datasets\/([^/]+)\/dataset\.json$/.exec(rel))
    .filter(Boolean)
    .map(match => match[1])
    .sort();
}

export function BaselineMode({projectPath = '', project = null, state, actions, busy = ''}) {
  const subview = state.route?.subview || 'canvas';
  const datasets = datasetsOf(project, state);
  const dataset = state.route?.dataset || datasets[0] || null;

  const entryState = (datasets.length ? state.remote?.designs?.datasets : []) || [];
  const current = entryState.find(item => item?.id === dataset) || null;

  return (
    <section class="stage-col">
      <div class="stage-bar">
        <div class="stage-bar-left">
          <strong class="stage-title">核对原始房况</strong>
          <div class="base-tabs" role="tablist">
            {SUBVIEWS.map(item => (
              <button
                key={item.id}
                type="button"
                role="tab"
                class={`mod-tab ${subview === item.id ? 'on' : ''}`}
                data-testid={item.testid}
                aria-selected={subview === item.id}
                onClick={() => actions.navigate({workMode: 'baseline', dataset, subview: item.id})}
              >
                {item.label}
              </button>
            ))}
          </div>
        </div>
        <div class="stage-bar-right">
          {datasets.length > 1 && (
            <select
              class="chip-ctrl"
              value={dataset || ''}
              onChange={(e) => actions.navigate({
                workMode: 'baseline',
                dataset: e.currentTarget.value,
                subview
              })}
              aria-label="选择房况底图"
            >
              {datasets.map((id, index) => (
                <option key={id} value={id}>
                  房况底图 {index + 1}{index === 0 ? '（初版竣工图）' : '（现场复测）'}
                </option>
              ))}
            </select>
          )}
          <span class={`tag ${current?.status === 'confirmed' ? 'confirmed' : 'draft'}`}>
            {current?.pendingConfirmations ? `${current.pendingConfirmations} 项待确认` : '尺寸与结构已核对'}
          </span>
        </div>
      </div>

      <div class="baseline-body">
        {subview === 'canvas' && (
          <div class="baseline-canvas">
            {project ? (
              <CanvasPanel
                projectPath={projectPath}
                project={project}
                activeDataset={dataset || ''}
                onDatasetChange={(next) => actions.navigate({workMode: 'baseline', dataset: next, subview: 'canvas'})}
              />
            ) : (
              <div class="stage-placeholder" data-testid="canvas-empty">
                <div class="placeholder-title">还没有打开项目</div>
                <div class="placeholder-desc">打开一个项目后，这里会显示标注画布。</div>
              </div>
            )}
          </div>
        )}
        {subview === 'confirm' && (
          <SurveyChecklist projectPath={projectPath} dataset={dataset} busy={busy} />
        )}
        {subview === 'index' && <GeometryIndex projectPath={projectPath} />}
      </div>
    </section>
  );
}

// 待核房况清单：一次只确认一项，必须写依据；判为无效也走同一条能力。
function SurveyChecklist({projectPath = '', dataset = null, busy = ''}) {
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

// 几何索引：只读视口取数，首屏不请求整包图元。
function GeometryIndex({projectPath = ''}) {
  const [stat, setStat] = useState(null);
  const [error, setError] = useState('');
  const [rows, setRows] = useState([]);
  const [nextOffset, setNextOffset] = useState(null);
  const [total, setTotal] = useState(null);
  const [busy, setBusy] = useState(false);
  const [loaded, setLoaded] = useState(0);
  const [view, setView] = useState(null);
  const drag = useRef(null);
  const queryId = useRef(0);

  const boundsView = (bounds) => {
    const box = Array.isArray(bounds) && bounds.length === 4 ? bounds : [0, 0, 1000, 1000];
    const pad = Math.max((box[2] - box[0]) * 0.02, 100);
    return {
      x: box[0] - pad,
      y: box[1] - pad,
      w: Math.max(box[2] - box[0] + pad * 2, 200),
      h: Math.max(box[3] - box[1] + pad * 2, 200)
    };
  };

  useEffect(() => {
    let dead = false;
    if (!projectPath) return undefined;
    setStat(null);
    setError('');
    setRows([]);
    setView(null);
    setTotal(null);
    setLoaded(0);
    getJson(`/api/index?project=${encodeURIComponent(projectPath)}`)
      .then((data) => {
        if (dead) return;
        setStat(data);
        if (data?.present && data?.bounds) setView(boundsView(data.bounds));
      })
      .catch(e => { if (!dead) setError(e?.message || '索引读取失败'); });
    return () => { dead = true; };
  }, [projectPath]);

  const fetchPage = async (viewport, offset, {replace = false, count = false} = {}) => {
    if (!viewport) return;
    const id = ++queryId.current;
    setBusy(true);
    setError('');
    try {
      const box = [viewport.x, viewport.y, viewport.x + viewport.w, viewport.y + viewport.h]
        .map(value => value.toFixed(1))
        .join(',');
      const data = await getJson(`/api/entities?project=${encodeURIComponent(projectPath)}&box=${box}&limit=2000&offset=${offset}${count ? '&count=1' : ''}`);
      if (id !== queryId.current) return;
      if (!data?.available) {
        setError(data?.reason || '几何索引不可用');
        return;
      }
      setRows(prev => (replace ? data.rows : prev.concat(data.rows)));
      setLoaded(prev => (replace ? data.rows.length : prev + data.rows.length));
      setNextOffset(data.nextOffset);
      if (count) setTotal(data.total);
      else if (replace) setTotal(null);
    } catch (e) {
      if (id === queryId.current) setError(e?.message || '图元读取失败');
    } finally {
      if (id === queryId.current) setBusy(false);
    }
  };

  useEffect(() => {
    if (!view || !stat?.present) return;
    fetchPage(view, 0, {replace: true});
  }, [view?.x, view?.y, view?.w, view?.h, stat?.present]);

  const zoom = (event) => {
    event.preventDefault();
    if (!view) return;
    const factor = event.deltaY > 0 ? 1.2 : 1 / 1.2;
    const rect = event.currentTarget.getBoundingClientRect();
    const fx = (event.clientX - rect.left) / rect.width;
    const fy = (event.clientY - rect.top) / rect.height;
    const mx = view.x + fx * view.w;
    const my = view.y + (1 - fy) * view.h;
    const w = view.w * factor;
    const h = view.h * factor;
    setView({x: mx - fx * w, y: my - (1 - fy) * h, w, h});
  };

  const startDrag = (event) => {
    drag.current = {x: event.clientX, y: event.clientY, view};
    try { event.currentTarget.setPointerCapture(event.pointerId); } catch {}
  };

  const moveDrag = (event) => {
    if (!drag.current || !drag.current.view) return;
    const rect = event.currentTarget.getBoundingClientRect();
    const dx = (event.clientX - drag.current.x) / rect.width * drag.current.view.w;
    const dy = (event.clientY - drag.current.y) / rect.height * drag.current.view.h;
    setView({...drag.current.view, x: drag.current.view.x - dx, y: drag.current.view.y - dy});
  };

  if (error && !stat) {
    return (
      <div class="panel-block" data-testid="index-panel">
        <div class="sec-title"><span>几何索引</span></div>
        <div class="inline-error">{error}</div>
      </div>
    );
  }
  if (!stat) {
    return (
      <div class="panel-block" data-testid="index-panel">
        <div class="sec-title"><span>几何索引</span></div>
        <div class="sec-text muted">正在读取索引…</div>
      </div>
    );
  }
  if (!stat.available) {
    return (
      <div class="panel-block" data-testid="index-panel">
        <div class="sec-title"><span>几何索引</span></div>
        <div class="inline-warn" data-testid="index-unavailable">
          {stat.reason || '当前运行环境不支持本地几何索引'}。其余功能不受影响。
        </div>
      </div>
    );
  }
  if (!stat.present) {
    return (
      <div class="panel-block" data-testid="index-panel">
        <div class="sec-title"><span>几何索引</span></div>
        <div class="inline-warn" data-testid="index-missing">
          还没有建立几何索引，在终端建立后即可在这里按视口取数。
        </div>
      </div>
    );
  }
  if (!stat.entities) {
    return (
      <div class="panel-block" data-testid="index-panel">
        <div class="sec-title"><span>几何索引</span></div>
        <div class="inline-warn" data-testid="index-empty">
          索引已建立，但里面还没有图元。重新整理一次房况底图后即可出现。
        </div>
      </div>
    );
  }

  const viewport = view || boundsView(stat.bounds);
  const stroke = Math.max(viewport.w / 1200, 1);

  return (
    <div class="panel-block" data-testid="index-panel">
      <div class="sec-title">
        <span>几何索引</span>
        <span class="sec-meta" data-testid="index-meta">
          {Number(stat.entities).toLocaleString()} 个图元 · {stat.layers} 个图层 · {(Number(stat.bytes || 0) / 1048576).toFixed(1)} MB · 视口内已加载 {loaded}{total != null ? ` / 共 ${total}` : ''}
        </span>
      </div>

      <div class="confirm-toolbar">
        <button class="btn sm" type="button" onClick={() => stat.bounds && setView(boundsView(stat.bounds))}>全图</button>
        <button class="btn sm" type="button" onClick={() => fetchPage(viewport, 0, {replace: true, count: true})}>统计总数</button>
        <button
          class="btn sm"
          type="button"
          disabled={busy || nextOffset == null}
          onClick={() => fetchPage(viewport, nextOffset)}
        >
          {nextOffset == null ? '本视口已全部加载' : '继续加载一页'}
        </button>
        <span class="sec-text muted">拖动平移、滚轮缩放，只在可见范围内取数。</span>
      </div>

      {error && <div class="inline-error">{error}</div>}

      <div class="index-stage">
        <svg
          data-testid="index-viewport"
          viewBox={`${viewport.x} ${-(viewport.y + viewport.h)} ${viewport.w} ${viewport.h}`}
          onWheel={zoom}
          onPointerDown={startDrag}
          onPointerMove={moveDrag}
          onPointerUp={() => { drag.current = null; }}
        >
          {rows.map((row, index) => (
            <rect
              key={`${row.handle || index}-${index}`}
              x={row.minx}
              y={-row.maxy}
              width={Math.max(row.maxx - row.minx, stroke)}
              height={Math.max(row.maxy - row.miny, stroke)}
              fill="none"
              stroke="#7d8f86"
              stroke-width={stroke}
            />
          ))}
        </svg>
      </div>
    </div>
  );
}

export default BaselineMode;
