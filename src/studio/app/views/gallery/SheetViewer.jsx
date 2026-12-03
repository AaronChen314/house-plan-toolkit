// 设计工作台：图纸与彩平图画廊。
// 只读：图纸一律按 output/ 下的确定性 SVG 预览；缺图或过期时给出大白话提示与一键补图。
import {h, Fragment} from 'preact';
import {useEffect, useMemo, useRef, useState} from 'preact/hooks';
import {KIND_LAYERS, LAYERS} from '../../../../contracts/documents.mjs';
import {fileUrl, getText, runAction} from '../../core/transport.js';

const SVG_PATHS = /\.svg$/i;

// 图层中文名沿用图层登记表，界面永远只看中文名，不出现图层 id。
const layerName = (id) => LAYERS[id]?.name ?? id;

function kindOf(rel) {
  const parts = String(rel).split('/');
  if (parts[0] === 'output' && parts[1] === 'doc' && parts[2]) return parts[2];
  if (parts[0] === 'output' && parts[1] === 'render' && parts[2]) return parts[2];
  return '';
}

const KIND_TITLE = {
  'wall-demolition': '拆改图',
  colorplan: '彩平图',
  mep: '水电图',
  furniture: '定制家具图'
};

function titleOf(rel) {
  const kind = kindOf(rel);
  if (KIND_TITLE[kind]) return KIND_TITLE[kind];
  const name = String(rel).split('/').pop() ?? rel;
  return name.replace(/\.svg$/i, '');
}

function sheetListOf(props) {
  if (Array.isArray(props.sheets) && props.sheets.length) {
    return props.sheets
      .map((sheet) => (typeof sheet === 'string' ? {file: sheet} : sheet))
      .filter((sheet) => sheet && sheet.file)
      .map((sheet) => ({
        file: sheet.file,
        kind: sheet.kind ?? kindOf(sheet.file),
        title: sheet.title ?? titleOf(sheet.file),
        stale: sheet.stale === true,
        updatedAt: sheet.updatedAt ?? null
      }));
  }
  const files = props.project?.files ?? props.files ?? [];
  return (Array.isArray(files) ? files : [])
    .filter((rel) => typeof rel === 'string' && SVG_PATHS.test(rel) && (rel.startsWith('output/doc/') || rel.startsWith('output/render/')))
    .sort()
    .map((rel) => ({file: rel, kind: kindOf(rel), title: titleOf(rel), stale: false, updatedAt: null}));
}

function sanitizeSvg(text) {
  return String(text)
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/\son[a-z]+\s*=\s*"[^"]*"/gi, '')
    .replace(/\son[a-z]+\s*=\s*'[^']*'/gi, '');
}

export function SheetViewer(props) {
  const {
    project = null,
    projectPath = '',
    sheets = null,
    scheme = '',
    seq = null,
    onGenerated = null
  } = props;

  const list = useMemo(() => sheetListOf({...props, sheets, project}), [props.sheets, project]);
  const [activeFile, setActiveFile] = useState(() => list[0]?.file ?? '');
  const [svg, setSvg] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [hiddenLayers, setHiddenLayers] = useState(() => new Set());
  const [running, setRunning] = useState('');
  const [zoom, setZoom] = useState(1);
  const [viewOverride, setViewOverride] = useState(null);
  const hostRef = useRef(null);
  const origViewBoxRef = useRef(null);

  useEffect(() => {
    if (!list.length) return;
    if (!list.some((sheet) => sheet.file === activeFile)) setActiveFile(list[0].file);
  }, [list, activeFile]);

  const active = list.find((sheet) => sheet.file === activeFile) ?? null;
  const layers = activeFile && active ? (KIND_LAYERS[kindOf(activeFile)] ?? []) : [];

  useEffect(() => {
    if (!projectPath || !activeFile) {
      setSvg('');
      return undefined;
    }
    let cancelled = false;
    const controller = new AbortController();
    setLoading(true);
    setError('');
    getText(fileUrl(projectPath, activeFile), {signal: controller.signal})
      .then((text) => {
        if (cancelled) return;
        setSvg(sanitizeSvg(text));
        setZoom(1);
        setViewOverride(null);
        origViewBoxRef.current = null;
      })
      .catch((err) => {
        if (cancelled || err?.name === 'AbortError') return;
        setSvg('');
        setError(err?.status === 404 ? '图纸还没生成或已被移动' : (err?.message || '图纸打不开'));
      })
      .finally(() => {
        if (cancelled) return;
        setLoading(false);
      });
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [projectPath, activeFile]);

  // 图层开关 + 建筑主体适配 viewBox：直接操作注入 SVG，不重新出图。
  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    for (const group of host.querySelectorAll('[data-layer]')) {
      const id = group.getAttribute('data-layer');
      group.style.display = hiddenLayers.has(id) ? 'none' : '';
    }
    const svgEl = host.querySelector('svg');
    if (svgEl) {
      if (!origViewBoxRef.current) origViewBoxRef.current = svgEl.getAttribute('viewBox') || '';
      if (viewOverride) svgEl.setAttribute('viewBox', viewOverride);
      else if (origViewBoxRef.current) svgEl.setAttribute('viewBox', origViewBoxRef.current);
      svgEl.style.width = `${Math.round(zoom * 100)}%`;
      svgEl.style.height = `${Math.round(zoom * 100)}%`;
      svgEl.style.maxWidth = 'none';
      svgEl.style.maxHeight = 'none';
    }
  }, [svg, hiddenLayers, zoom, viewOverride]);

  const fitBuilding = () => {
    const svgEl = hostRef.current?.querySelector('svg');
    if (!svgEl) return;
    const targets = svgEl.querySelectorAll('[data-layer="wall-existing"], [data-layer="wall-demolish"], [data-layer="wall-new"], [data-layer="walls"], [data-layer="slab"], [data-layer="furniture"]');
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const el of targets) {
      if (typeof el.getBBox !== 'function') continue;
      try {
        const b = el.getBBox();
        if (!(b.width > 0 || b.height > 0)) continue;
        minX = Math.min(minX, b.x);
        minY = Math.min(minY, b.y);
        maxX = Math.max(maxX, b.x + b.width);
        maxY = Math.max(maxY, b.y + b.height);
      } catch {}
    }
    if (!Number.isFinite(minX)) return;
    const w = maxX - minX;
    const h = maxY - minY;
    const pad = Math.max(w, h) * 0.08;
    setViewOverride(`${(minX - pad).toFixed(2)} ${(minY - pad).toFixed(2)} ${(w + pad * 2).toFixed(2)} ${(h + pad * 2).toFixed(2)}`);
    setZoom(1);
  };

  const resetView = () => {
    setViewOverride(null);
    setZoom(1);
  };

  const onWheel = (event) => {
    if (!svg) return;
    event.preventDefault();
    const factor = event.deltaY > 0 ? 0.88 : 1.14;
    setZoom(z => Math.max(0.5, Math.min(6, Math.round(z * factor * 100) / 100)));
  };

  const generate = async () => {
    if (running) return;
    if (!projectPath) {
      setError('先打开一个项目，才能生成图纸');
      return;
    }
    if (!scheme || !seq) {
      setError('先在左上角选定一稿方案，再生成图纸');
      return;
    }
    setRunning('正在生成最新图纸…');
    try {
      await runAction(projectPath, 'doc.wall-demolition', {scheme, seq});
      setRunning('最新拆改图已生成');
      if (typeof onGenerated === 'function') onGenerated();
    } catch (err) {
      setRunning('');
      setError(`图纸没能生成：${err.message}`);
    }
  };

  const stale = Boolean(active?.stale);
  const missing = !activeFile && !list.length;

  return (
    <div class="sheet-viewer" style={{display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0, background: '#fff'}}>
      <div class="sheet-bar" style={{display: 'flex', alignItems: 'center', gap: '8px', padding: '6px 10px', borderBottom: '1px solid #e3e8ec', flexWrap: 'wrap'}}>
        <strong style={{fontSize: '13px', color: '#243039'}}>图纸</strong>
        <div style={{display: 'flex', gap: '4px', flexWrap: 'wrap'}}>
          {list.map((sheet) => (
            <button
              key={sheet.file}
              type="button"
              onClick={() => setActiveFile(sheet.file)}
              style={{
                border: `1px solid ${sheet.file === activeFile ? '#2f8fd8' : '#cfd6db'}`,
                background: sheet.file === activeFile ? '#e8f4fd' : '#fff',
                color: '#243039',
                borderRadius: '999px',
                padding: '3px 11px',
                fontSize: '12px',
                cursor: 'pointer'
              }}
            >{sheet.title}</button>
          ))}
        </div>
        {svg && (
          <div style={{display: 'inline-flex', gap: '4px', alignItems: 'center', marginLeft: 'auto'}}>
            <button type="button" onClick={() => setZoom(z => Math.max(0.5, Math.round((z - 0.25) * 100) / 100))} style={toolPill(false)} title="缩小">−</button>
            <button type="button" onClick={resetView} style={toolPill(false)} title="恢复整页">{Math.round(zoom * 100)}%</button>
            <button type="button" onClick={() => setZoom(z => Math.min(6, Math.round((z + 0.25) * 100) / 100))} style={toolPill(false)} title="放大">+</button>
            <button type="button" onClick={fitBuilding} style={toolPill(Boolean(viewOverride))} title="聚焦建筑主体，去掉图框大留白">适配建筑主体</button>
          </div>
        )}
        {activeFile && (
          <a href={projectPath ? fileUrl(projectPath, activeFile) : '#'} target="_blank" rel="noreferrer" style={{marginLeft: svg ? '6px' : 'auto', fontSize: '12px', color: '#2f6d9e'}}>新窗口打开原图</a>
        )}
      </div>

      {stale && (
        <div style={{padding: '6px 10px', background: '#fff6e5', borderBottom: '1px solid #f0dcb4', fontSize: '12px', color: '#7a5410'}}>
          这张图是按旧底图出的，和现在的方案对不上了。重新生成一次再核对。
          <button type="button" onClick={generate} style={ctaStyle}>一键生成最新图纸</button>
        </div>
      )}

      {layers.length > 0 && (
        <div style={{display: 'flex', gap: '6px', alignItems: 'center', padding: '6px 10px', borderBottom: '1px solid #eef1f3', flexWrap: 'wrap'}}>
          <span style={{fontSize: '12px', color: '#6b7783'}}>显示哪几层：</span>
          {layers.map((id) => {
            const hidden = hiddenLayers.has(id);
            return (
              <button
                key={id}
                type="button"
                onClick={() => {
                  setHiddenLayers((current) => {
                    const next = new Set(current);
                    if (next.has(id)) next.delete(id);
                    else next.add(id);
                    return next;
                  });
                }}
                aria-pressed={!hidden}
                style={{
                  border: `1px solid ${hidden ? '#d7dde2' : '#2f8fd8'}`,
                  background: hidden ? '#fff' : '#e8f4fd',
                  color: hidden ? '#8b959e' : '#243039',
                  borderRadius: '999px',
                  padding: '2px 10px',
                  fontSize: '11px',
                  cursor: 'pointer'
                }}
              >{layerName(id)}</button>
            );
          })}
        </div>
      )}

      <div style={{flex: 1, minHeight: 0, position: 'relative', overflow: 'auto', background: '#f7f9fa'}} onWheel={onWheel}>
        {svg && (
          <div ref={hostRef} class="sheet-canvas" style={{width: '100%', height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center'}} dangerouslySetInnerHTML={{__html: svg}} />
        )}
        {!svg && (
          <div style={{padding: '22px', fontSize: '13px', lineHeight: 1.9, color: '#5a6570', maxWidth: '520px'}}>
            {missing || error || loading
              ? (
                <Fragment>
                  <strong style={{display: 'block', color: '#243039', marginBottom: '6px' }}>
                    {loading ? '正在打开图纸…' : missing ? '这一稿还没有图纸' : '这张图暂时打不开'}
                  </strong>
                  <span>
                    {missing
                      ? '图纸要按确定的方案版本出一次才会生成。选好方案后点下面这个按钮，生成完就能在这里按图层逐层核对。'
                      : (error || '稍等一下再试。')}
                  </span>
                  <div style={{marginTop: '12px', display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                    <button type="button" onClick={generate} style={ctaStyle}>一键生成最新图纸</button>
                    {scheme && seq && <span style={{fontSize: '12px', color: '#6b7783'}}>当前稿：{scheme} 第 {seq} 稿</span>}
                  </div>
                  {running && <div style={{marginTop: '8px', fontSize: '12px', color: '#2f6d9e'}}>{running}</div>}
                </Fragment>
              )
              : '先从上面选一张图。'}
          </div>
        )}
      </div>
    </div>
  );
}

const ctaStyle = {
  border: '1px solid #2f8fd8',
  background: '#2f8fd8',
  color: '#fff',
  borderRadius: '999px',
  padding: '4px 13px',
  fontSize: '12px',
  cursor: 'pointer',
  marginLeft: '8px'
};

const toolPill = (active) => ({
  border: `1px solid ${active ? '#2f8fd8' : '#cfd6db'}`,
  background: active ? '#e8f4fd' : '#fff',
  color: '#243039',
  borderRadius: '999px',
  padding: '2px 9px',
  fontSize: '11.5px',
  cursor: 'pointer'
});

export default SheetViewer;
