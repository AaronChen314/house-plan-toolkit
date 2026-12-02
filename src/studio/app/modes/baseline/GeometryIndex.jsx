// 几何索引：只读视口取数，首屏不请求整包图元。
import {h} from 'preact';
import {useState, useEffect, useRef} from 'preact/hooks';
import {getJson} from '../../core/transport.js';

export function GeometryIndex({projectPath = ''}) {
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
