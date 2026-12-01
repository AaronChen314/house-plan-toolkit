// 设计工作台：图纸与彩平图画廊。
// 只读：图纸一律按 output/ 下的确定性 SVG 预览；缺图或过期时给出大白话提示与一键补图。
import {h, Fragment} from 'preact';
import {useEffect, useMemo, useRef, useState} from 'preact/hooks';
import {KIND_LAYERS, LAYERS} from '../../../../contracts/documents.mjs';
import {fileUrl, runAction} from '../../core/transport.js';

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
  const hostRef = useRef(null);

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
    setLoading(true);
    setError('');
    fetch(fileUrl(projectPath, activeFile))
      .then(async (response) => {
        if (!response.ok) throw new Error('图纸还没生成或已被移动');
        return response.text();
      })
      .then((text) => {
        if (cancelled) return;
        setSvg(sanitizeSvg(text));
      })
      .catch((err) => {
        if (cancelled) return;
        setSvg('');
        setError(err.message || '图纸打不开');
      })
      .finally(() => {
        if (cancelled) return;
        setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [projectPath, activeFile]);

  // 图层开关：直接改注入 SVG 里 <g data-layer> 的可见性，不重新出图。
  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    for (const group of host.querySelectorAll('[data-layer]')) {
      const id = group.getAttribute('data-layer');
      group.style.display = hiddenLayers.has(id) ? 'none' : '';
    }
  }, [svg, hiddenLayers]);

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
        {activeFile && (
          <a href={projectPath ? fileUrl(projectPath, activeFile) : '#'} target="_blank" rel="noreferrer" style={{marginLeft: 'auto', fontSize: '12px', color: '#2f6d9e'}}>新窗口打开原图</a>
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

      <div style={{flex: 1, minHeight: 0, position: 'relative', overflow: 'auto', background: '#f7f9fa'}}>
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

export default SheetViewer;
