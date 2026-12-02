// SVG 叠加层：构件、草稿、标记、手柄、吸附点、尺寸浮标。
// 用 viewBox 翻转（y 取负）与模型坐标对齐；所有可点对象都在这里，canvas 只负责"量大"的底图与图元。
import {h, Fragment} from 'preact';
import {viewBoxOf} from './camera.js';
import {doorFromWall, wallPolygon, windowFootprint} from '../../../domain/tracing.mjs';
import {wallCenterline} from '../../../domain/snapping.mjs';

const S = (p) => [p[0], p[1]];
const ringPoints = (ring = []) => ring.map(p => S(p).join(',')).join(' ');

const COLORS = {wall: '#3f4a44', column: '#75857b', door: '#b06a3f', window: '#4b8b99'};
const isPt = (p) => Array.isArray(p) && p.length === 2 && p.every(Number.isFinite);

// 门的画法：平开画扇线 + 虚线开启弧；推拉画两段错位扇；双扇画两扇。
// 返回 {leafs, arc, hit}，不给 hit 就会点不到门（曾经用两条细线，几乎无法命中）。
function doorMarks(d, sw, hitW) {
  const hinge = d.hinge, closed = d.closedEnd;
  if (!isPt(hinge) || !isPt(closed)) return null;
  const w = Math.hypot(closed[0] - hinge[0], closed[1] - hinge[1]);
  if (!(w > 0)) return null;
  const ux = (closed[0] - hinge[0]) / w, uy = (closed[1] - hinge[1]) / w;
  const nx = -uy, ny = ux;
  const band = Math.max(hitW, w * 0.3);
  const hit = <line x1={hinge[0]} y1={hinge[1]} x2={closed[0]} y2={closed[1]} stroke="transparent" stroke-width={band} />;

  if (d.doorType === 'sliding' || !isPt(d.openEnd)) {
    const t = Math.max(w * 0.05, sw * 1.6);
    const half = w * 0.56;
    const at = (sx, off) => [hinge[0] + ux * sx + nx * off, hinge[1] + uy * sx + ny * off];
    const a1 = at(0, t / 2), a2 = at(half, t / 2);
    const b1 = at(w - half, -t / 2), b2 = at(w, -t / 2);
    return {
      hit,
      arc: null,
      leafs: [
        <line x1={a1[0]} y1={a1[1]} x2={a2[0]} y2={a2[1]} stroke={COLORS.door} stroke-width={sw * 1.2} />,
        <line x1={b1[0]} y1={b1[1]} x2={b2[0]} y2={b2[1]} stroke={COLORS.door} stroke-width={sw * 1.2} />
      ]
    };
  }

  const open = d.openEnd;
  const leaf = Math.hypot(open[0] - hinge[0], open[1] - hinge[1]) || w;
  const cross = (closed[0] - hinge[0]) * (open[1] - hinge[1]) - (closed[1] - hinge[1]) * (open[0] - hinge[0]);
  const sweep = cross > 0 ? 1 : 0;
  const side = cross > 0 ? 1 : -1;
  const arc = `M ${closed[0]} ${closed[1]} A ${leaf} ${leaf} 0 0 ${sweep} ${open[0]} ${open[1]}`;
  const hitSector = <path d={`M ${hinge[0]} ${hinge[1]} L ${closed[0]} ${closed[1]} A ${leaf} ${leaf} 0 0 ${sweep} ${open[0]} ${open[1]} Z`}
    fill="transparent" stroke="none" />;
  const leafs = [
    <line x1={hinge[0]} y1={hinge[1]} x2={open[0]} y2={open[1]} stroke={COLORS.door} stroke-width={sw * 1.4} />,
    <line x1={hinge[0]} y1={hinge[1]} x2={closed[0]} y2={closed[1]} stroke={COLORS.door} stroke-width={sw * 1.8} />
  ];
  let arc2 = null;
  if (d.doorType === 'double') {
    const open2 = [closed[0] + nx * leaf * side, closed[1] + ny * leaf * side];
    const from2 = [closed[0] - ux * leaf, closed[1] - uy * leaf];
    leafs.push(<line x1={closed[0]} y1={closed[1]} x2={open2[0]} y2={open2[1]} stroke={COLORS.door} stroke-width={sw * 1.4} />);
    arc2 = `M ${from2[0]} ${from2[1]} A ${leaf} ${leaf} 0 0 ${sweep} ${open2[0]} ${open2[1]}`;
  }
  return {hit: [hit, hitSector], leafs, arc, arc2};
}
const provenanceDash = (p, sw) => (p === 'ai' ? `${sw * 4} ${sw * 3}` : p === 'cadvec' ? `${sw * 2} ${sw * 2}` : undefined);

function modelShapes(model, floorId) {
  const floor = (model?.floors || []).find(f => f.id === floorId) || model?.floors?.[0];
  if (!floor) return {walls: [], columns: [], doors: [], windows: []};
  return {
    walls: (floor.walls || []).filter(w => w.polygon?.outer).map(w => ({id: w.handle || w.id, ring: w.polygon.outer, provenance: w.provenance, confidence: w.confidence})),
    columns: (floor.columns || []).filter(c => c.polygon?.outer).map(c => ({id: c.handle || c.id, ring: c.polygon.outer, provenance: c.provenance})),
    doors: (floor.doors || []).map(d => ({id: d.id, doorType: d.doorType, hinge: d.hinge, closedEnd: d.closedEnd, openEnd: d.openEnd, slideMm: d.slideMm, provenance: d.provenance, confidence: d.confidence})),
    windows: (floor.windowOpenings || []).filter(w => w.footprint?.outer).map(w => ({id: w.id, ring: w.footprint.outer, provenance: w.provenance, confidence: w.confidence}))
  };
}

// 只有「选择 / 判无效」工具才把点击当成选中；画墙、放门等工具要让事件落到 stage 上，
// 否则点在已有构件上就画不了东西。
export function Overlay({
  view, floorId, model, components, layers, draft, marks, selection, hover, snap, rubber, box, tool,
  selectedEntity, onPickModel, onPickDraft, onPickMark, onHandleDown, onMarkHover
}) {
  const pickable = tool === 'select' || tool === 'invalid';
  const pick = (handler) => (e) => { if (!pickable) return; e.stopPropagation(); handler(); };
  const sw = Math.max(view.w / 700, 1.2);
  const shapes = modelShapes(model, floorId);
  const sel = new Set((selection || []).map(s => `${s.type}:${s.id}`));
  const isSel = (type, id) => sel.has(`${type}:${id}`);
  const handleR = view.w / 220;

  const lengthLabel = (a, b) => Math.hypot(b[0] - a[0], b[1] - a[1]);

  return (
    <svg class="canvas-svg" data-testid="canvas-svg" viewBox={viewBoxOf(view)} preserveAspectRatio="none">
      {layers?.model && (
        <g class="model-layer">
          {shapes.columns.map(c => (
            <polygon key={c.id} data-testid={`model-column-${c.id}`} points={ringPoints(c.ring)} fill={COLORS.column} fill-opacity="0.18"
              stroke={COLORS.column} stroke-width={sw} stroke-dasharray={provenanceDash(c.provenance, sw)}
              onPointerDown={e => pick(() => onPickModel?.({type: 'model', id: c.id, kind: 'column'}))(e)} />
          ))}
          {shapes.walls.map(w => (
            <g key={w.id}>
              <polygon data-testid={`model-wall-${w.id}`} points={ringPoints(w.ring)} fill={COLORS.wall} fill-opacity="0.16"
                stroke={COLORS.wall} stroke-width={isSel('model', w.id) ? sw * 2.4 : sw}
                stroke-dasharray={provenanceDash(w.provenance, sw)}
                onPointerDown={e => pick(() => onPickModel?.({type: 'model', id: w.id, kind: 'wall'}))(e)} />
              {Number.isFinite(w.confidence) && w.confidence < 0.8 && (
                <circle cx={w.ring[0][0]} cy={w.ring[0][1]} r={handleR * 0.7} fill="#dc2626" fill-opacity="0.85" pointer-events="none" />
              )}
            </g>
          ))}
          {shapes.windows.map(w => (
            <polygon key={w.id} data-testid={`model-window-${w.id}`} points={ringPoints(w.ring)} fill={COLORS.window} fill-opacity="0.25"
              stroke={COLORS.window} stroke-width={sw} stroke-dasharray={provenanceDash(w.provenance, sw)}
              onPointerDown={e => pick(() => onPickModel?.({type: 'model', id: w.id, kind: 'window'}))(e)} />
          ))}
          {shapes.doors.map(d => {
            const m = doorMarks(d, sw, Math.max(view.w / 150, sw * 7));
            if (!m) return null;
            return (
              <g key={d.id} data-testid={`model-door-${d.id}`} style="cursor:pointer"
                onPointerDown={e => pick(() => onPickModel?.({type: 'model', id: d.id, kind: 'door'}))(e)}>
                {m.hit}
                {m.leafs}
                {m.arc && <path d={m.arc} fill="none" stroke={COLORS.door} stroke-opacity="0.55" stroke-width={sw} stroke-dasharray={`${sw * 2} ${sw * 2}`} pointer-events="none" />}
                {m.arc2 && <path d={m.arc2} fill="none" stroke={COLORS.door} stroke-opacity="0.55" stroke-width={sw} stroke-dasharray={`${sw * 2} ${sw * 2}`} pointer-events="none" />}
              </g>
            );
          })}
        </g>
      )}

      {layers?.marks && (
        <g class="mark-layer">
          {(marks || []).map(m => m.status === 'open' && m.shape?.ring?.length >= 3 && (
            <g key={m.id} onPointerDown={e => pick(() => onPickMark?.(m))(e)} onPointerEnter={() => onMarkHover?.(m)}
              style="cursor:pointer">
              <polygon points={ringPoints(m.shape.ring)} fill="#f4b942" fill-opacity={isSel('mark', m.id) ? 0.22 : 0.1}
                stroke="#b8860b" stroke-width={isSel('mark', m.id) ? sw * 1.8 : sw} stroke-dasharray={`${sw * 5} ${sw * 4}`} />
              <text x={m.shape.ring[0][0]} y={m.shape.ring[0][1] - sw * 2} font-size={sw * 9} fill="#8a6508" pointer-events="none">{m.id}</text>
            </g>
          ))}
        </g>
      )}

      {layers?.draft && (
        <g class="draft-layer">
          {(draft || []).map(d => {
            if (d.kind === 'wall') {
              const ring = ringOfWall(d);
              return (
                <g key={d.id} onPointerDown={e => pick(() => onPickDraft?.(d))(e)} style="cursor:pointer">
                  <polygon points={ringPoints(ring)} fill="#1a5fb4" fill-opacity="0.16" stroke="#1a5fb4" stroke-width={sw} stroke-dasharray={`${sw * 3} ${sw * 2}`} />
                  <Endpoints draft={d} sw={sw} handleR={handleR} isSel={isSel('draft', d.id)} onHandleDown={onHandleDown} />
                </g>
              );
            }
            if (d.kind === 'column') {
              return (
                <g key={d.id} onPointerDown={e => pick(() => onPickDraft?.(d))(e)} style="cursor:pointer">
                  <polygon points={ringPoints(d.ring)} fill="#6f4bd8" fill-opacity="0.16" stroke="#6f4bd8" stroke-width={sw} stroke-dasharray={`${sw * 3} ${sw * 2}`} />
                  {isSel('draft', d.id) && (d.ring || []).map((p, i) => (
                    <circle key={i} cx={p[0]} cy={p[1]} r={handleR} fill="#fff" stroke="#6f4bd8" stroke-width={sw}
                      onPointerDown={e => { e.stopPropagation(); onHandleDown?.(d, {kind: 'vertex', index: i}); }} />
                  ))}
                </g>
              );
            }
            if (d.kind === 'door' || d.kind === 'window') {
              const geometry = d.kind === 'door' ? safe(() => doorFromWall(d)) : null;
              const ring = d.kind === 'window' ? safe(() => windowFootprint(d).outer) : null;
              return (
                <g key={d.id} onPointerDown={e => pick(() => onPickDraft?.(d))(e)} style="cursor:pointer">
                  {ring && <polygon points={ringPoints(ring)} fill="#0e7490" fill-opacity="0.2" stroke="#0e7490" stroke-width={sw} />}
                  {geometry && (() => {
                    const m = doorMarks({...geometry, doorType: d.doorType || 'swing'}, sw, Math.max(view.w / 150, sw * 7));
                    if (!m) return null;
                    return <>
                      {m.hit}
                      {m.leafs.map((el, i) => <g key={i} stroke-dasharray={`${sw * 2} ${sw * 2}`}>{el}</g>)}
                      {m.arc && <path d={m.arc} fill="none" stroke="#b06a3f" stroke-opacity="0.5" stroke-width={sw} stroke-dasharray={`${sw * 2} ${sw * 2}`} pointer-events="none" />}
                      {m.arc2 && <path d={m.arc2} fill="none" stroke="#b06a3f" stroke-opacity="0.5" stroke-width={sw} stroke-dasharray={`${sw * 2} ${sw * 2}`} pointer-events="none" />}
                    </>;
                  })()}
                  <Endpoints draft={d} sw={sw} handleR={handleR} isSel={isSel('draft', d.id)} onHandleDown={onHandleDown} />
                </g>
              );
            }
            return null;
          })}
        </g>
      )}

      {selectedEntity?.points?.length > 1 && (
        <polyline points={selectedEntity.points.map(p => S(p).join(',')).join(' ')} fill="none"
          stroke="#1a5fb4" stroke-width={sw * 2} stroke-dasharray={`${sw * 4} ${sw * 2}`} pointer-events="none" />
      )}

      {rubber && <Rubber rubber={rubber} sw={sw} />}

      {snap && (
        <g pointer-events="none">
          <circle cx={snap.point[0]} cy={snap.point[1]} r={handleR} fill="none" stroke="#0f766e" stroke-width={sw * 1.4} />
          <text x={snap.point[0] + handleR * 1.4} y={snap.point[1] - handleR} font-size={sw * 8} fill="#0f766e">{snap.type}</text>
        </g>
      )}

      {box && (
        <rect x={Math.min(box.from[0], box.to[0])} y={Math.min(box.from[1], box.to[1])}
          width={Math.abs(box.to[0] - box.from[0])} height={Math.abs(box.to[1] - box.from[1])}
          fill="#1a5fb4" fill-opacity="0.08" stroke="#1a5fb4" stroke-width={sw} stroke-dasharray={`${sw * 3} ${sw * 2}`} pointer-events="none" />
      )}

      {hover?.kind === 'mark' && hover.label && (
        <text x={hover.at[0]} y={hover.at[1]} font-size={sw * 9} fill="#8a6508" pointer-events="none">{hover.label}</text>
      )}
      {rubber?.kind === 'wall' && rubber.to && lengthLabel(rubber.from, rubber.to) >= 1 && (
        <text x={(rubber.from[0] + rubber.to[0]) / 2} y={(rubber.from[1] + rubber.to[1]) / 2 - handleR * 2}
          font-size={sw * 10} fill="#1a5fb4" text-anchor="middle" pointer-events="none">
          {Math.round(lengthLabel(rubber.from, rubber.to))}mm
        </text>
      )}
      {rubber?.kind === 'opening' && (
        <text x={(rubber.from[0] + rubber.to[0]) / 2} y={(rubber.from[1] + rubber.to[1]) / 2 - handleR}
          font-size={sw * 10} fill="#b06a3f" text-anchor="middle" pointer-events="none">
          {Math.round(lengthLabel(rubber.from, rubber.to))}mm
        </text>
      )}
    </svg>
  );
}

function Endpoints({draft, sw, handleR, isSel, onHandleDown}) {
  if (!isSel) return null;
  const ends = [['from', draft.from], ['to', draft.to]].filter(([, p]) => p);
  const vertices = draft.kind === 'column' ? [] : [];
  return (
    <g>
      {ends.map(([key, p]) => (
        <circle key={key} cx={p[0]} cy={p[1]} r={handleR} fill="#fff" stroke="#1a5fb4" stroke-width={sw}
          onPointerDown={e => { e.stopPropagation(); onHandleDown?.(draft, {kind: 'end', key}); }} />
      ))}
      {vertices}
    </g>
  );
}

function ringOfWall(draft) {
  try { return wallPolygon(draft.from, draft.to, draft.thicknessMm || 200); } catch { return []; }
}

function safe(fn) {
  try { return fn(); } catch { return null; }
}

function Rubber({rubber, sw}) {
  if (rubber.kind === 'wall') {
    return <line x1={rubber.from[0]} y1={rubber.from[1]} x2={rubber.to[0]} y2={rubber.to[1]}
      stroke="#1a5fb4" stroke-width={Math.max(rubber.thicknessMm || 200, sw)} stroke-opacity="0.35" stroke-linecap="square" pointer-events="none" />;
  }
  if (rubber.kind === 'rect' || rubber.kind === 'mark' || rubber.kind === 'opening') {
    const a = rubber.from, b = rubber.to;
    const color = rubber.kind === 'mark' ? '#b8860b' : rubber.kind === 'opening' ? '#b06a3f' : '#6f4bd8';
    if (rubber.kind === 'opening') {
      return <line x1={a[0]} y1={a[1]} x2={b[0]} y2={b[1]} stroke={color} stroke-width={Math.max(rubber.thicknessMm || 200, sw)} stroke-opacity="0.35" pointer-events="none" />;
    }
    return <rect x={Math.min(a[0], b[0])} y={Math.min(a[1], b[1])} width={Math.abs(b[0] - a[0])} height={Math.abs(b[1] - a[1])}
      fill={color} fill-opacity="0.08" stroke={color} stroke-width={sw} stroke-dasharray={`${sw * 4} ${sw * 3}`} pointer-events="none" />;
  }
  if (rubber.kind === 'polygon') {
    const points = [...(rubber.points || []), rubber.to].filter(Boolean);
    if (points.length < 2) return null;
    return (
      <g pointer-events="none">
        <polyline points={points.map(p => S(p).join(',')).join(' ')} fill="none" stroke="#6f4bd8" stroke-width={sw} stroke-dasharray={`${sw * 3} ${sw * 2}`} />
        <line x1={points.at(-1)[0]} y1={points.at(-1)[1]} x2={points[0][0]} y2={points[0][1]} stroke="#6f4bd8" stroke-width={sw} stroke-opacity="0.5" stroke-dasharray={`${sw * 2} ${sw * 3}`} />
      </g>
    );
  }
  return null;
}

// 导出给状态栏/属性面板用：墙的中心线（编辑已提交构件时转成草稿）
export function wallToDraft(wall) {
  const center = wallCenterline(wall.polygon?.outer || []);
  if (!center) return null;
  return {
    id: `edit-${wall.handle}`,
    kind: 'wall',
    from: center.from,
    to: center.to,
    thicknessMm: Number(wall.thicknessMm) || center.thicknessMm || 200,
    replaceHandle: wall.handle,
    handle: wall.handle
  };
}

export {modelShapes, COLORS};
