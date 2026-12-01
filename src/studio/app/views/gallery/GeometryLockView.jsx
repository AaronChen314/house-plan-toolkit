// 设计工作台：「几何锁」核验器。
// 固定机位白模底图与效果图上下叠放，用左右拉帘与叠透两种方式核对门窗墙位有没有被生图模型改掉。
// 没有效果图产物时如实说明并给出出图指引，绝不显示假通过。
import {h, Fragment} from 'preact';
import {useMemo, useState} from 'preact/hooks';

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

function imageOf(candidate) {
  if (!candidate) return null;
  if (typeof candidate === 'string') return {src: candidate, label: ''};
  if (!candidate.src && !candidate.url) return null;
  return {src: candidate.src ?? candidate.url, label: candidate.label ?? candidate.title ?? ''};
}

export function GeometryLockView(props) {
  const {
    baseImage = null,
    styleImage = null,
    baseLabel = '固定机位白模底图',
    styleLabel = '效果图',
    renders = null,
    cameraLabel = '',
    emptyHint = '',
    onOpenGallery = null
  } = props;

  const base = useMemo(() => imageOf(baseImage), [baseImage]);
  const styled = useMemo(() => imageOf(styleImage ?? (Array.isArray(renders) ? renders[0] : null)), [styleImage, renders]);

  const [split, setSplit] = useState(50);
  const [opacity, setOpacity] = useState(55);
  const [mode, setMode] = useState('curtain');

  if (!base || !styled) {
    const missingBase = !base;
    return (
      <div class="geometry-lock-view" style={{display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0, background: '#fff'}}>
        <div style={{padding: '6px 10px', borderBottom: '1px solid #e3e8ec', fontSize: '13px', fontWeight: 600, color: '#243039'}}>效果图与白模对不对得上</div>
        <div style={{padding: '20px', fontSize: '13px', lineHeight: 1.95, color: '#4a5560', maxWidth: '620px'}}>
          <strong style={{display: 'block', marginBottom: '8px', color: '#243039', fontSize: '14px'}}>
            {missingBase ? '这一稿还没有固定机位的白模底图' : '这一稿还没有效果图'}
          </strong>
          <p style={{margin: '0 0 8px'}}>
            {missingBase
              ? '核验效果图之前，要先把这一稿的固定机位白模底图定下来，效果图和底图必须用同一个机位，才能一眼看出墙和门窗有没有被挪动。'
              : '效果图要另外用出图工具生成，出完之后把图放进项目目录，这里就能把效果图和固定机位白模叠在一起，用拉帘或半透明叠透来比对墙线、门窗洞口和家具外廓。'}
          </p>
          <p style={{margin: '0 0 8px'}}>
            在终端按下面的顺序做，图生成后回到这里点「刷新」即可：
          </p>
          <pre style={{margin: '0 0 10px', padding: '10px 12px', background: '#f6f8f9', border: '1px solid #e3e8ec', borderRadius: '8px', fontSize: '12px', lineHeight: 1.8, overflowX: 'auto'}}>
{`space program check --project <项目> --scheme <方案> --seq <稿次>
space doc render --project <项目> --scheme <方案> --seq <稿次>
space render colorplan --project <项目> --scheme <方案> --seq <稿次>`}
          </pre>
          <p style={{margin: '0 0 8px', color: '#6b7783', fontSize: '12px'}}>
            效果图用同一套机位参数出图，出图链在「平面转三维」那套流程里，机位建议直接沿用方案里保存的室内视角。
          </p>
          {emptyHint && <p style={{margin: '0 0 8px', color: '#6b7783', fontSize: '12px'}}>{emptyHint}</p>}
          <div style={{display: 'flex', gap: '8px', flexWrap: 'wrap'}}>
            <button type="button" onClick={() => (typeof onOpenGallery === 'function' ? onOpenGallery() : window.location.reload())} style={pill(true)}>刷新看看</button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div class="geometry-lock-view" style={{display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0, background: '#fff'}}>
      <div style={{display: 'flex', alignItems: 'center', gap: '8px', padding: '6px 10px', borderBottom: '1px solid #e3e8ec', flexWrap: 'wrap'}}>
        <strong style={{fontSize: '13px', color: '#243039'}}>效果图与白模对不对得上</strong>
        <button type="button" onClick={() => setMode('curtain')} style={pill(mode === 'curtain')}>左右拉帘</button>
        <button type="button" onClick={() => setMode('onion')} style={pill(mode === 'onion')}>半透明叠透</button>
        {cameraLabel && <span style={{fontSize: '12px', color: '#6b7783'}}>机位：{cameraLabel}</span>}
      </div>

      {/* 标题放在被裁切图层之外，左侧左对齐、右侧右对齐，clip-path 裁不到文字。 */}
      <div style={{display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: '12px', padding: '6px 12px', fontSize: '12px', color: '#3c4650'}}>
        <span style={{textAlign: 'left', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap'}}>{base.label || baseLabel}</span>
        <span style={{textAlign: 'right', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap'}}>{styled.label || styleLabel}</span>
      </div>

      <div style={{flex: 1, minHeight: 0, position: 'relative', background: '#eef1f3', overflow: 'hidden'}}>
        <img src={base.src} alt={base.label || baseLabel} draggable={false} style={{position: 'absolute', inset: 0, width: '100%', height: '100%', objectFit: 'contain', userSelect: 'none'}} />
        <img
          src={styled.src}
          alt={styled.label || styleLabel}
          draggable={false}
          style={{
            position: 'absolute',
            inset: 0,
            width: '100%',
            height: '100%',
            objectFit: 'contain',
            userSelect: 'none',
            ...(mode === 'curtain'
              ? {clipPath: `inset(0 0 0 ${clamp(split, 0, 100)}%)`, opacity: 1}
              : {clipPath: 'none', opacity: clamp(opacity, 0, 100) / 100})
          }}
        />
        {mode === 'curtain' && (
          <div style={{position: 'absolute', top: 0, bottom: 0, left: `${clamp(split, 0, 100)}%`, width: '1px', background: 'rgba(47,143,216,.85)', pointerEvents: 'none'}} />
        )}
      </div>

      <div style={{display: 'flex', alignItems: 'center', gap: '10px', padding: '8px 12px', borderTop: '1px solid #e3e8ec', flexWrap: 'wrap'}}>
        {mode === 'curtain' ? (
          <Fragment>
            <span style={{fontSize: '12px', color: '#4a5560', whiteSpace: 'nowrap'}}>拉帘位置</span>
            <input type="range" min="0" max="100" value={split} onInput={(event) => setSplit(Number(event.currentTarget.value))} style={{flex: 1, minWidth: '160px'}} />
            <span style={{fontSize: '12px', color: '#6b7783', width: '42px', textAlign: 'right'}}>{split}%</span>
          </Fragment>
        ) : (
          <Fragment>
            <span style={{fontSize: '12px', color: '#4a5560', whiteSpace: 'nowrap'}}>效果图浓度</span>
            <input type="range" min="0" max="100" value={opacity} onInput={(event) => setOpacity(Number(event.currentTarget.value))} style={{flex: 1, minWidth: '160px'}} />
            <span style={{fontSize: '12px', color: '#6b7783', width: '42px', textAlign: 'right'}}>{opacity}%</span>
          </Fragment>
        )}
      </div>
    </div>
  );
}

function pill(active) {
  return {
    border: `1px solid ${active ? '#2f8fd8' : '#cfd6db'}`,
    background: active ? '#e8f4fd' : '#fff',
    color: '#243039',
    borderRadius: '999px',
    padding: '3px 11px',
    fontSize: '12px',
    cursor: 'pointer'
  };
}

export default GeometryLockView;
