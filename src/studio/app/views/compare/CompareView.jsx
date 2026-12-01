// 设计工作台：两稿比选。
// 上半区双平面（左侧/右侧共享同一份相机状态，平移缩放零延迟同屏），下半区是结构化得失对照表。
// 两个平面都由外部通过 renderPlan2D 插槽注入，本文件不直接引用 views/plan2d。
import {h, Fragment} from 'preact';
import {useCallback, useState} from 'preact/hooks';

const meter = (mm) => {
  if (!Number.isFinite(mm)) return '—';
  return `${(mm / 1000).toFixed(2)} m`;
};

const squared = (m2) => {
  if (!Number.isFinite(m2)) return '—';
  return `${m2.toFixed(2)} ㎡`;
};

function deltaText(value, format) {
  if (!Number.isFinite(value) || Math.abs(value) < 1e-6) return '没变';
  const sign = value > 0 ? '+' : '−';
  return `${sign}${format(Math.abs(value))}`;
}

function deltaColor(value) {
  if (!Number.isFinite(value) || Math.abs(value) < 1e-6) return '#6b7783';
  return value > 0 ? '#1a6b3c' : '#a33a2c';
}

function groupPoints(payloadDiff, group) {
  return (payloadDiff ?? []).filter((item) => item.group === group);
}

function changeSummary(payloadDiff) {
  const rows = [];
  const push = (group, label) => {
    const items = groupPoints(payloadDiff, group);
    if (!items.length) return;
    const added = items.filter((item) => item.change === 'added').length;
    const removed = items.filter((item) => item.change === 'removed').length;
    const modified = items.filter((item) => item.change === 'modified').length;
    const parts = [];
    if (added) parts.push(`新增 ${added} 处`);
    if (removed) parts.push(`取消 ${removed} 处`);
    if (modified) parts.push(`调整 ${modified} 处`);
    rows.push({label, text: parts.join('，') || '有调整'});
  };
  push('wall', '墙体拆改');
  push('opening', '门窗洞口');
  push('addition', '新砌与新增');
  push('room', '房间名称与用途');
  push('furniture', '家具摆放');
  return rows;
}

function Pane({title, side, children, hint}) {
  return (
    <div style={{flex: '1 1 50%', minWidth: 0, minHeight: 0, display: 'flex', flexDirection: 'column', borderRight: side === 'left' ? '1px solid #e3e8ec' : 'none'}}>
      <div style={{display: 'flex', alignItems: 'baseline', gap: '6px', padding: '4px 10px', fontSize: '12px', color: '#6b7783'}}>
        <strong style={{color: '#243039', fontSize: '12px', whiteSpace: 'nowrap'}}>{title}</strong>
        {hint && <span style={{whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis'}}>{hint}</span>}
      </div>
      <div style={{flex: 1, minHeight: 0, position: 'relative', overflow: 'hidden'}}>{children}</div>
    </div>
  );
}

export function CompareView(props) {
  const {
    renderPlan2D = null,
    diff = null,
    style = 'side',
    left = null,
    right = null,
    externalCamera: cameraProp = null,
    onCameraChange = null
  } = props;
  // 只保存平面自己报回来的相机框（{x, y, w, h}，毫米），不猜它的结构。
  const [camera, setCamera] = useState(() => cameraProp ?? null);
  const [mode, setMode] = useState(style === 'overlay' ? 'overlay' : 'side');

  // 同一个相机对象分给两侧：任何一侧拖动，另一侧同一帧跟着变，零延迟。
  // 两侧的「自适应全图」都会回报一次相机；数值没变时必须原地返回同一个对象，
  // 否则 useState 每次拿到新引用 → 重渲染 → 再对齐，会互相推着死循环。
  const sharedCamera = camera;
  const updateCamera = useCallback((next) => {
    if (!next) return;
    if (typeof onCameraChange === 'function') onCameraChange(next);
    setCamera((prev) => {
      if (prev && sameView(prev, next)) return prev;
      return next;
    });
  }, [onCameraChange]);

  const planProps = {externalCamera: sharedCamera, camera: sharedCamera, onCameraChange: updateCamera, compact: true};
  const slot = typeof renderPlan2D === 'function' ? renderPlan2D : null;

  const metrics = diff?.metricsDiff ?? null;
  const rooms = Array.isArray(metrics?.areaByRoom) ? metrics.areaByRoom : [];
  const changes = changeSummary(diff?.payloadDiff);

  const leftLabel = left?.label ?? left?.scheme ?? '左侧这一稿';
  const rightLabel = right?.label ?? right?.scheme ?? '右侧这一稿';

  const cell = {borderBottom: '1px solid #eef1f3', padding: '4px 8px', fontSize: '12px', color: '#3c4650', textAlign: 'right', whiteSpace: 'nowrap'};
  const headCell = {...cell, position: 'sticky', top: 0, background: '#f6f8f9', fontWeight: 600, color: '#243039', zIndex: 1};
  const firstCell = {...cell, textAlign: 'left', whiteSpace: 'nowrap', color: '#243039'};

  // 左右两侧各自的数据必须一起透传下去，否则两边会画同一份模型。
  const sideSlot = (title, side, hint) => (
    <Pane title={title} side={side} hint={hint}>
      {slot ? slot({...props, ...(side === 'right' ? right : left), side, editing: false, ...planProps}) : (
        <div style={{padding: '16px', fontSize: '12px', lineHeight: 1.8, color: '#5a6570'}}>这一侧平面还没接上，先确认两稿都已加载。</div>
      )}
    </Pane>
  );

  return (
    <div class="compare-view" style={{display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0}}>
      <div class="compare-bar" style={{display: 'flex', alignItems: 'center', gap: '8px', padding: '6px 10px', borderBottom: '1px solid #e3e8ec', flexWrap: 'wrap'}}>
        <strong style={{fontSize: '13px', color: '#243039'}}>两稿放在一起看</strong>
        <button type="button" onClick={() => setMode('side')} style={pill(mode === 'side')}>左右并排</button>
        <button type="button" onClick={() => setMode('overlay')} style={pill(mode === 'overlay')}>叠在一起看</button>
        <span style={{fontSize: '12px', color: '#6b7783'}}>
          {mode === 'side' ? '拖着左边放大平移，右边会同步跟着走。' : '两稿叠在同一张图上，错位的地方会自己显出来。'}
        </span>
      </div>

      <div class="compare-views" style={{flex: '1 1 auto', minHeight: 0, display: 'flex', flexDirection: 'row', alignItems: 'stretch'}}>
        {mode === 'side' ? (
          <Fragment>
            {sideSlot(leftLabel, 'left', left?.summary)}
            {sideSlot(rightLabel, 'right', right?.summary)}
          </Fragment>
        ) : (
          <div style={{position: 'relative', flex: 1, minWidth: 0, minHeight: 0}}>
            <div style={{position: 'absolute', inset: 0}}>
              {slot ? slot({...props, ...left, side: 'left', editing: false, ...planProps}) : (
                <div style={{padding: '16px', fontSize: '12px', color: '#5a6570'}}>这一侧的平面还没接上。</div>
              )}
            </div>
            <div style={{position: 'absolute', inset: 0, pointerEvents: 'none', mixBlendMode: 'difference', opacity: 0.9}} aria-hidden="true">
              {slot ? slot({...props, ...right, side: 'right', editing: false, ...planProps}) : null}
            </div>
            <div style={{position: 'absolute', left: '10px', bottom: '8px', background: 'rgba(255,255,255,.9)', border: '1px solid #dde3e8', borderRadius: '8px', padding: '4px 9px', fontSize: '11px', color: '#4a5560'}}>
              叠图：底色是左稿，叠上去的是右稿，重合处发灰、错位处发亮。
            </div>
          </div>
        )}
      </div>

      <div class="compare-table" style={{height: '185px', flex: '0 0 auto', overflow: 'auto', borderTop: '1px solid #e3e8ec', background: '#fff'}}>
        {!metrics ? (
          <div style={{padding: '14px 16px', fontSize: '12px', lineHeight: 1.9, color: '#5a6570'}}>
            还没拿到两稿的对照结果。在上方各选一稿之后，这里会列出每个房间的面积变化、拆掉的墙和新砌墙的长度、以及改动要点。
          </div>
        ) : (
          <table style={{borderCollapse: 'collapse', width: '100%', minWidth: '420px'}}>
            <thead>
              <tr>
                <th style={headCell}>对比项</th>
                <th style={headCell}>{leftLabel}</th>
                <th style={headCell}>{rightLabel}</th>
                <th style={headCell}>变化</th>
              </tr>
            </thead>
            <tbody>
              {rooms.map((room) => (
                <tr key={`${room.floor ?? ''}-${room.id ?? room.name}`}>
                  <th style={firstCell}>{room.name || room.id || '房间'}</th>
                  <td style={cell}>{squared(room.leftM2)}</td>
                  <td style={cell}>{squared(room.rightM2)}</td>
                  <td style={{...cell, color: deltaColor(room.deltaMm2)}}>{deltaText(room.deltaMm2, (value) => squared(value / 1000000))}</td>
                </tr>
              ))}
              <tr>
                <th style={firstCell}>拆掉的墙</th>
                <td style={cell}>{meter(metrics.demolishMm?.left)}</td>
                <td style={cell}>{meter(metrics.demolishMm?.right)}</td>
                <td style={{...cell, color: deltaColor(metrics.demolishMm?.delta)}}>{deltaText(metrics.demolishMm?.delta, meter)}</td>
              </tr>
              <tr>
                <th style={firstCell}>新砌的墙</th>
                <td style={cell}>{meter(metrics.newWallMm?.left)}</td>
                <td style={cell}>{meter(metrics.newWallMm?.right)}</td>
                <td style={{...cell, color: deltaColor(metrics.newWallMm?.delta)}}>{deltaText(metrics.newWallMm?.delta, meter)}</td>
              </tr>
              <tr>
                <th style={firstCell}>家具件数</th>
                <td style={cell}>{metrics.furnitureCount?.left ?? '—'}</td>
                <td style={cell}>{metrics.furnitureCount?.right ?? '—'}</td>
                <td style={{...cell, color: deltaColor(metrics.furnitureCount?.delta)}}>{deltaText(metrics.furnitureCount?.delta, (value) => `${value} 件`)}</td>
              </tr>
              {changes.map((row) => (
                <tr key={row.label}>
                  <th style={firstCell}>{row.label}</th>
                  <td style={{...cell, textAlign: 'left'}} colSpan={3}>{row.text}</td>
                </tr>
              ))}
              {!rooms.length && !changes.length && (
                <tr>
                  <th style={firstCell}>改动要点</th>
                  <td style={{...cell, textAlign: 'left'}} colSpan={3}>两稿之间没有实质差异。</td>
                </tr>
              )}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}

function sameView(a, b) {
  if (!a || !b) return false;
  const near = (x, y) => Math.abs(Number(x) - Number(y)) < 0.5;
  return near(a.x, b.x) && near(a.y, b.y) && near(a.w, b.w) && near(a.h, b.h);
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

export default CompareView;
