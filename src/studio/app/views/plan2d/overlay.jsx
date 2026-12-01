// 2D 平面的交互与态势叠加层：悬停光带、选中高亮、置信度角标、问题红环、机位视锥、CLI 脉冲与框选。
// 这一层只表达「状态」，不参与拾取：整层 pointer-events 穿透，点选一律由视口用几何命中算法算，
// 因此门扇开启弧永远不会挡住门洞所在的墙段。唯一的例外是机位图标（要能被点中）。
import {h, Fragment} from 'preact';
import {polylineBounds} from '../../../../domain/geometry.mjs';
import {kindLabel} from '../../core/copy.js';
import {
  isPoint2,
  itemBounds,
  itemRing,
  polygonOf,
  polygonListOf,
  wallRing,
  wallVisualStyle,
  wallActionOf,
  roomAreaM2,
  isNewFurniture
} from './draw.js';

const ACCENT = '#1d6fa5';
const HOVER_ACCENT = '#2e8fd1';
const ERROR = '#c0392e';
const AMBER = '#d97706';
const PULSE = '#14b8a6';
const MONO = 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
const SANS = '"PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", system-ui, sans-serif';

const ringPoints = (ring) => (ring || []).map(p => `${p[0]},${p[1]}`).join(' ');

const textEm = (text) => [...String(text ?? '')].reduce(
  (sum, ch) => sum + (/[\u3400-\u9fff]/.test(ch) ? 1 : 0.56),
  0
);

// 「ground:H8」这类定位串统一取最后一段句柄，问题红环才能落到具体构件上。
function handleOf(object) {
  const text = String(object ?? '');
  if (!text) return '';
  const tail = text.includes(':') ? text.slice(text.lastIndexOf(':') + 1) : text;
  return tail.trim();
}

function findById(floor, kind, id) {
  const target = String(id ?? '');
  const list = kind === 'wall'
    ? [...(floor?.walls || []), ...(floor?.columns || [])]
    : kind === 'door' ? (floor?.doors || [])
      : kind === 'window' ? (floor?.windowOpenings || floor?.windows || [])
        : kind === 'furniture' ? (floor?.furniture || [])
          : kind === 'room' ? (floor?.rooms || [])
            : (floor?.cameras || []);
  return list.find(item => String(item?.handle ?? item?.id ?? '') === target) || null;
}

function wallLengthMm(wall) {
  if (isPoint2(wall?.a) && isPoint2(wall?.b)) return Math.hypot(wall.b[0] - wall.a[0], wall.b[1] - wall.a[1]);
  const ring = wallRing(wall);
  if (!ring || ring.length < 2) return null;
  let best = 0;
  for (let i = 0; i < ring.length; i += 1) {
    const a = ring[i];
    const b = ring[(i + 1) % ring.length];
    best = Math.max(best, Math.hypot(b[0] - a[0], b[1] - a[1]));
  }
  return best;
}

function doorWidthMm(door) {
  if (Number.isFinite(door?.widthMm)) return door.widthMm;
  if (isPoint2(door?.hinge) && isPoint2(door?.closedEnd)) {
    return Math.hypot(door.closedEnd[0] - door.hinge[0], door.closedEnd[1] - door.hinge[1]);
  }
  return null;
}

function windowWidthMm(win) {
  if (Number.isFinite(win?.widthMm)) return win.widthMm;
  const box = win?.footprint ? polylineBounds(polygonOf(win.footprint)?.outer) : null;
  if (!box) return null;
  return Math.max(box[2] - box[0], box[3] - box[1]);
}

const round10 = (value) => Math.round(value / 10) * 10;

// 悬停浮标的文字：自然名称 + 尺寸 + 承重性质（大白话，不出现工程缩写）。
export function hoverFacts(floor, hover) {
  if (!hover || !floor) return null;
  const item = findById(floor, hover.kind, hover.id);
  if (!item) return null;
  const kind = hover.kind;
  const name = String(item.label || item.name || item.id || `${kindLabel(kind)} ${hover.id}`);

  if (kind === 'wall' || kind === 'column') {
    const style = wallVisualStyle(item);
    const length = wallLengthMm(item);
    const thickness = Number.isFinite(item.thicknessMm) ? item.thicknessMm : null;
    const size = length
      ? `${Math.round(length)} mm${thickness ? ` × ${Math.round(thickness)} mm` : ''}`
      : (thickness ? `厚 ${Math.round(thickness)} mm` : '');
    return {name, size, note: style.title, tone: style.key === 'demolish' ? 'error' : 'plain'};
  }
  if (kind === 'door') {
    const width = doorWidthMm(item);
    return {name, size: width ? `净宽 ${Math.round(width)} mm` : '', note: wallActionOf(item) === 'new' ? '本稿新开洞口' : '原图洞口'};
  }
  if (kind === 'window') {
    const width = windowWidthMm(item);
    return {name, size: width ? `洞宽 ${Math.round(width)} mm` : '', note: wallActionOf(item) === 'new' ? '本稿新开窗洞' : '原图窗洞'};
  }
  if (kind === 'room') {
    return {name, size: `${roomAreaM2(item).toFixed(1)} m² 净面积`, note: String(item.use || '').trim() ? '已命名用途' : '用途待定'};
  }
  if (kind === 'furniture') {
    const box = itemBounds(item);
    const width = box ? round10(box[2] - box[0]) : null;
    const depth = box ? round10(box[3] - box[1]) : null;
    return {
      name,
      size: width && depth ? `${width} × ${depth} mm` : '',
      note: isNewFurniture(item) ? '本稿新增，可拖拽微调' : '原图家具'
    };
  }
  if (kind === 'camera') {
    return {name, size: '固定机位', note: '点一下可在三维里看这个视角'};
  }
  return {name, size: '', note: ''};
}

// 拾取代理：几何式拾取不依赖 DOM，但每个构件仍需要确定性的 data-pick 属性，
// 便于自动化核对「图上的这个对象」与「数据里的这个句柄」一一对应。整层穿透、不接事件。
const PICK_PROXY_LIMIT = 1200;

function PickProxies({floor}) {
  if (!floor) return null;
  const groups = [
    ['wall', floor.walls || []],
    ['column', floor.columns || []],
    ['door', floor.doors || []],
    ['window', floor.windowOpenings || floor.windows || []],
    ['furniture', floor.furniture || []],
    ['room', floor.rooms || []]
  ];
  const total = groups.reduce((sum, [, list]) => sum + list.length, 0);
  if (!total || total > PICK_PROXY_LIMIT) return null;

  return (
    <g data-testid="plan2d-pick-proxies" pointer-events="none">
      {groups.map(([kind, list]) => list.map(item => {
        const id = String(item?.handle ?? item?.id ?? '');
        if (!id) return null;
        const key = `${kind}:${id}`;
        if (kind === 'door') {
          if (!isPoint2(item.hinge) || !isPoint2(item.closedEnd)) return null;
          return <line key={key} data-pick={key} x1={item.hinge[0]} y1={item.hinge[1]}
            x2={item.closedEnd[0]} y2={item.closedEnd[1]} stroke="none" fill="none" />;
        }
        if (kind === 'camera') return null;
        const ring = itemRing(item) || wallRing(item);
        if (ring) {
          return <polygon key={key} data-pick={key} points={ringPoints(ring)} fill="none" stroke="none" />;
        }
        const box = itemBounds(item);
        if (!box) return null;
        return <rect key={key} data-pick={key} x={box[0]} y={box[1]}
          width={Math.max(box[2] - box[0], 1)} height={Math.max(box[3] - box[1], 1)} fill="none" stroke="none" />;
      }))}
    </g>
  );
}

function HoverShape({floor, hover, px}) {
  const item = findById(floor, hover.kind, hover.id);
  if (!item) return null;

  if (hover.kind === 'room') {
    const poly = polygonOf(item.polygon) || polygonOf(item.ring);
    if (!poly) return null;
    return (
      <g>
        <polygon points={ringPoints(poly.outer)} fill="rgba(46,143,209,0.10)" stroke={HOVER_ACCENT} stroke-width={px(1.4)} />
        {(poly.holes || []).map((hole, index) => (
          <polygon key={`h-${index}`} points={ringPoints(hole)} fill="none" stroke={HOVER_ACCENT} stroke-width={px(1)} />
        ))}
      </g>
    );
  }

  if (hover.kind === 'furniture') {
    const polys = polygonListOf(item.footprint);
    const box = itemBounds(item);
    if (polys.length) {
      return (
        <g>
          {polys.map((poly, index) => (
            <polygon key={`f-${index}`} points={ringPoints(poly.outer)} fill="rgba(46,143,209,0.14)"
              stroke={HOVER_ACCENT} stroke-width={px(1.6)} />
          ))}
        </g>
      );
    }
    if (!box) return null;
    return (
      <rect x={box[0]} y={box[1]} width={box[2] - box[0]} height={box[3] - box[1]}
        fill="rgba(46,143,209,0.14)" stroke={HOVER_ACCENT} stroke-width={px(1.6)} />
    );
  }

  if (hover.kind === 'door') {
    if (!isPoint2(item.hinge) || !isPoint2(item.closedEnd)) return null;
    return (
      <line x1={item.hinge[0]} y1={item.hinge[1]} x2={item.closedEnd[0]} y2={item.closedEnd[1]}
        fill="none" stroke={HOVER_ACCENT} stroke-width={px(7)} stroke-linecap="round" opacity="0.45" />
    );
  }

  if (hover.kind === 'window') {
    const poly = polygonOf(item.footprint) || polygonOf(item.polygon);
    if (poly) {
      return <polygon points={ringPoints(poly.outer)} fill="rgba(46,143,209,0.16)" stroke={HOVER_ACCENT} stroke-width={px(1.6)} />;
    }
    if (isPoint2(item.a) && isPoint2(item.b)) {
      return <line x1={item.a[0]} y1={item.a[1]} x2={item.b[0]} y2={item.b[1]} stroke={HOVER_ACCENT} stroke-width={px(7)} opacity="0.45" />;
    }
    return null;
  }

  const ring = itemRing(item) || wallRing(item);
  if (ring) {
    return <polygon points={ringPoints(ring)} fill="rgba(46,143,209,0.22)" stroke={HOVER_ACCENT} stroke-width={px(1.4)} />;
  }
  if (isPoint2(item.a) && isPoint2(item.b)) {
    return <line x1={item.a[0]} y1={item.a[1]} x2={item.b[0]} y2={item.b[1]} stroke={HOVER_ACCENT} stroke-width={px(6)} />;
  }
  return null;
}

function SelectionShape({floor, selection, px}) {
  const item = findById(floor, selection.kind, selection.id);
  if (!item) return null;

  if (selection.kind === 'room') {
    const poly = polygonOf(item.polygon) || polygonOf(item.ring);
    if (!poly) return null;
    return <polygon points={ringPoints(poly.outer)} fill="none" stroke={ACCENT} stroke-width={px(2.2)} />;
  }
  if (selection.kind === 'door') {
    if (!isPoint2(item.hinge) || !isPoint2(item.closedEnd)) return null;
    return (
      <g>
        <line x1={item.hinge[0]} y1={item.hinge[1]} x2={item.closedEnd[0]} y2={item.closedEnd[1]}
          stroke={ACCENT} stroke-width={px(6)} stroke-linecap="round" opacity="0.4" fill="none" />
        <circle cx={item.hinge[0]} cy={item.hinge[1]} r={px(3)} fill="#fff" stroke={ACCENT} stroke-width={px(1.6)} />
      </g>
    );
  }
  const box = itemBounds(item);
  if (!box) return null;
  const pad = px(2);
  return (
    <g>
      <rect x={box[0] - pad} y={box[1] - pad} width={box[2] - box[0] + pad * 2} height={box[3] - box[1] + pad * 2}
        fill="none" stroke={ACCENT} stroke-width={px(2)} stroke-dasharray="none" />
      {[[box[0], box[1]], [box[2], box[1]], [box[2], box[3]], [box[0], box[3]]].map(([x, y], index) => (
        <rect key={`handle-${index}`} x={x - px(3)} y={y - px(3)} width={px(6)} height={px(6)}
          fill="#fbfaf6" stroke={ACCENT} stroke-width={px(1.2)} />
      ))}
    </g>
  );
}

function ConfidenceBadges({floor, confidence, px}) {
  const badges = [];
  const confidenceOf = (id) => {
    const entry = confidence?.[String(id)];
    if (Number.isFinite(entry?.confidence)) return entry.confidence;
    if (Number.isFinite(entry)) return entry;
    return null;
  };
  const push = (kind, item) => {
    const id = item?.handle ?? item?.id;
    if (!id) return;
    const value = confidenceOf(id);
    // 没有置信度数据不等于置信度低：只有真的给出了分数才画琥珀角标。
    if (!Number.isFinite(value) || value >= 0.8) return;
    const box = itemBounds(item) || (isPoint2(item?.hinge) ? polylineBounds([item.hinge, item.closedEnd, item.openEnd].filter(isPoint2)) : null);
    if (!box) return;
    badges.push({key: `${kind}:${id}`, x: (box[0] + box[2]) / 2, y: box[1], value});
  };
  for (const wall of floor?.walls || []) push('wall', wall);
  for (const column of floor?.columns || []) push('column', column);
  for (const door of floor?.doors || []) push('door', door);
  for (const win of floor?.windowOpenings || floor?.windows || []) push('window', win);
  for (const item of floor?.furniture || []) push('furniture', item);
  if (!badges.length) return null;
  const r = px(7.5);
  return (
    <g data-testid="plan2d-confidence">
      {badges.map(badge => (
        <g key={badge.key} pointer-events="none">
          <circle cx={badge.x} cy={badge.y} r={r} fill="#fef4df" stroke={AMBER} stroke-width={px(1.2)} />
          <text x={badge.x} y={badge.y + px(3.2)} text-anchor="middle" font-size={px(10)} font-weight="700"
            font-family={SANS} fill="#b45309">?</text>
        </g>
      ))}
    </g>
  );
}

function issueListOf(issues) {
  if (Array.isArray(issues)) return issues;
  if (Array.isArray(issues?.issues)) return issues.issues;
  return [];
}

function IssueRings({floor, issues, px}) {
  const errorHandles = new Set();
  for (const issue of issueListOf(issues)) {
    if (String(issue?.severity || '') !== 'error') continue;
    const handle = handleOf(issue?.object ?? issue?.handle ?? issue?.target);
    if (handle) errorHandles.add(handle);
  }
  if (!errorHandles.size) return null;

  const rings = [];
  const push = (kind, item) => {
    const id = String(item?.handle ?? item?.id ?? '');
    if (!id || !errorHandles.has(id)) return;
    const box = itemBounds(item);
    if (!box) return;
    rings.push({key: `${kind}:${id}`, box});
  };
  for (const wall of floor?.walls || []) push('wall', wall);
  for (const column of floor?.columns || []) push('column', column);
  for (const door of floor?.doors || []) push('door', door);
  for (const win of floor?.windowOpenings || floor?.windows || []) push('window', win);
  for (const item of floor?.furniture || []) push('furniture', item);
  for (const room of floor?.rooms || []) push('room', room);
  if (!rings.length) return null;

  const stroke = px(1.8);
  return (
    <g data-testid="plan2d-issues">
      {rings.map(ring => (
        <rect key={ring.key} x={ring.box[0]} y={ring.box[1]}
          width={Math.max(ring.box[2] - ring.box[0], px(6))} height={Math.max(ring.box[3] - ring.box[1], px(6))}
          fill="none" stroke={ERROR} stroke-width={stroke} rx={px(2)} pointer-events="none" opacity="0.92" />
      ))}
    </g>
  );
}

function cameraAnchorOf(cam) {
  if (isPoint2(cam?.anchor)) return cam.anchor;
  if (isPoint2(cam?.position)) return [cam.position[0], cam.position[1]];
  if (isPoint2(cam?.target)) return [cam.target[0], cam.target[1]];
  return null;
}

function CameraMarkers({cameras, px, selection, onCameraSelect}) {
  if (!Array.isArray(cameras) || !cameras.length) return null;
  return (
    <g data-testid="plan2d-cameras">
      {cameras.map(cam => {
        const anchor = cameraAnchorOf(cam);
        if (!anchor) return null;
        const id = String(cam.id ?? '');
        const active = selection?.kind === 'camera' && String(selection.id) === id;
        const azimuth = Number.isFinite(cam.azimuthDeg) ? cam.azimuthDeg : 0;
        const rad = azimuth * Math.PI / 180;
        const reach = px(52);
        const dir = [Math.sin(rad), -Math.cos(rad)];
        const target = [anchor[0] + dir[0] * reach, anchor[1] + dir[1] * reach];
        const normal = [-dir[1], dir[0]];
        const spread = px(20);
        const color = active ? '#0d9488' : ACCENT;
        return (
          <g key={id} data-pick={`camera:${id}`} style="pointer-events:auto;cursor:pointer"
            onPointerDown={(event) => { event.stopPropagation(); onCameraSelect?.(id, cam); }}>
            <polygon
              points={`${anchor[0]},${anchor[1]} ${target[0] + normal[0] * spread},${target[1] + normal[1] * spread} ${target[0] - normal[0] * spread},${target[1] - normal[1] * spread}`}
              fill={active ? 'rgba(13,148,136,0.22)' : 'rgba(29,111,165,0.14)'}
              stroke={color} stroke-width={px(1.1)} stroke-dasharray={`${px(4)} ${px(3)}`} />
            <circle cx={anchor[0]} cy={anchor[1]} r={px(5.5)} fill={color} stroke="#fbfaf6" stroke-width={px(1.4)} />
            <text x={anchor[0]} y={anchor[1] + px(17)} text-anchor="middle" font-size={px(10)}
              font-family={SANS} fill="#1e293b" style="paint-order:stroke;stroke:rgba(246,244,238,0.9);stroke-width:3px">
              {String(cam.label || id)}
            </text>
          </g>
        );
      })}
    </g>
  );
}

function PulseRings({floor, pulseHandles, px}) {
  const ids = (Array.isArray(pulseHandles) ? pulseHandles : []).map(String).filter(Boolean);
  if (!ids.length || !floor) return null;
  const marks = [];
  const push = (kind, item) => {
    const id = String(item?.handle ?? item?.id ?? '');
    if (!ids.includes(id)) return;
    const box = itemBounds(item);
    if (!box) return;
    marks.push({key: `${kind}:${id}`, box});
  };
  for (const wall of floor?.walls || []) push('wall', wall);
  for (const column of floor?.columns || []) push('column', column);
  for (const door of floor?.doors || []) push('door', door);
  for (const win of floor?.windowOpenings || floor?.windows || []) push('window', win);
  for (const item of floor?.furniture || []) push('furniture', item);
  if (!marks.length) return null;

  return (
    <g data-testid="plan2d-pulse">
      {marks.map(mark => {
        const pad = px(7);
        return (
          <rect key={mark.key} x={mark.box[0] - pad} y={mark.box[1] - pad}
            width={mark.box[2] - mark.box[0] + pad * 2} height={mark.box[3] - mark.box[1] + pad * 2}
            fill="none" stroke={PULSE} stroke-width={px(2)} rx={px(4)} pointer-events="none">
            <animate attributeName="opacity" values="0.95;0.15;0.95" dur="2s" repeatCount="indefinite" />
          </rect>
        );
      })}
    </g>
  );
}

// 浮标提示：避开视口右/上边界，文字与底色一起算宽度，长名称也不会溢出。
function HoverTip({hover, facts, view, rect, px}) {
  if (!hover || !facts || !isPoint2(hover.pointMm)) return null;
  const [mx, my] = hover.pointMm;
  const fontMm = px(11.5);
  const lines = [facts.name, facts.size, facts.note].filter(text => String(text || '').trim());
  const widthEm = Math.max(...lines.map(textEm), 6);
  const padMm = px(7);
  const widthMm = widthEm * fontMm + padMm * 2;
  const lineH = fontMm * 1.55;
  const heightMm = lines.length * lineH + padMm * 1.2;
  const offset = px(14);
  const flipX = (mx + offset + widthMm) > (view.x + view.w);
  const flipY = (my - offset - heightMm) < view.y;
  const x = flipX ? mx - offset - widthMm : mx + offset;
  const y = flipY ? my + offset : my - offset - heightMm;

  return (
    <g data-testid="plan2d-tooltip" pointer-events="none">
      <rect x={x} y={y} width={widthMm} height={heightMm} rx={px(3)}
        fill="rgba(24,32,42,0.92)" stroke="rgba(255,255,255,0.18)" stroke-width={px(0.8)} />
      {lines.map((text, index) => (
        <text key={`line-${index}`} x={x + padMm} y={y + padMm * 0.7 + lineH * (index + 0.72)}
          font-size={index === 0 ? fontMm : fontMm * 0.88}
          font-family={index === 1 ? MONO : SANS}
          font-weight={index === 0 ? '600' : '400'}
          fill={index === 0 ? '#f3f6f8' : index === 1 ? '#c6d4de' : '#a9b8c3'}>
          {text}
        </text>
      ))}
    </g>
  );
}

export function PlanOverlay({
  view, rect, floor = null, layers = {}, selection = null, hover = null, confidence = null,
  issues = [], pulseHandles = [], boxRect = null, ghostRect = null, candidates = null, tool = 'select',
  cameras: camerasProp = null, hint = null, onCameraSelect
} = {}) {
  if (!view || !rect || !(rect.width > 0)) return null;
  const px = (value) => value * (view.w / rect.width);
  const cameras = Array.isArray(camerasProp) && camerasProp.length
    ? camerasProp
    : (Array.isArray(floor?.cameras) ? floor.cameras : []);
  const showCameras = layers?.cameras !== false && cameras.length > 0;
  const facts = hoverFacts(floor, hover);
  const hintText = hint || (candidates && candidates.total > 1 ? `候选 ${candidates.index + 1}/${candidates.total} · 再点一下切换` : null);

  return (
    <svg data-testid="plan2d-overlay" viewBox={`${view.x} ${view.y} ${view.w} ${view.h}`}
      preserveAspectRatio="none"
      style="position:absolute;inset:0;width:100%;height:100%;pointer-events:none">
      <g>
        <PickProxies floor={floor} />

        {/* 悬停光带：只做视觉预亮，不接事件 */}
        {hover && (
          <g data-testid="plan2d-hover" data-pick={`${hover.kind}:${hover.id}`}>
            <HoverShape floor={floor} hover={hover} px={px} />
          </g>
        )}

        {/* 选中高亮与端点手柄：任何尺度的构件都有确定的可测锚点 */}
        {selection && selection.kind && selection.id && (
          <g data-testid="plan2d-selected" data-pick={`${selection.kind}:${selection.id}`}>
            <SelectionShape floor={floor} selection={selection} px={px} />
          </g>
        )}

        <ConfidenceBadges floor={floor} confidence={confidence} px={px} />
        <IssueRings floor={floor} issues={issues} px={px} />
        {showCameras && (
          <CameraMarkers cameras={cameras} px={px} selection={selection} onCameraSelect={onCameraSelect} />
        )}
        <PulseRings floor={floor} pulseHandles={pulseHandles} px={px} />

        {ghostRect && (
          <rect data-testid="plan2d-ghost"
            x={ghostRect[0]} y={ghostRect[1]}
            width={Math.max(ghostRect[2] - ghostRect[0], px(2))} height={Math.max(ghostRect[3] - ghostRect[1], px(2))}
            fill="rgba(29,111,165,0.16)" stroke={ACCENT} stroke-width={px(1.4)}
            stroke-dasharray={`${px(6)} ${px(4)}`} pointer-events="none" />
        )}

        {boxRect && (
          <rect data-testid="plan2d-boxselect"
            x={Math.min(boxRect[0], boxRect[2])} y={Math.min(boxRect[1], boxRect[3])}
            width={Math.abs(boxRect[2] - boxRect[0])} height={Math.abs(boxRect[3] - boxRect[1])}
            fill={boxRect[2] >= boxRect[0] ? 'rgba(46,143,209,0.10)' : 'rgba(20,150,120,0.10)'}
            stroke={boxRect[2] >= boxRect[0] ? ACCENT : '#12996f'}
            stroke-width={px(1.2)}
            stroke-dasharray={boxRect[2] >= boxRect[0] ? 'none' : `${px(6)} ${px(4)}`}
            pointer-events="none" />
        )}

        <HoverTip hover={hover} facts={facts} view={view} rect={rect} px={px} />
      </g>

      {hintText && (
        <g pointer-events="none">
          <rect x={view.x + view.w - px(180)} y={view.y + px(10)} width={px(170)} height={px(20)} rx={px(3)}
            fill="rgba(24,32,42,0.82)" />
          <text x={view.x + view.w - px(172)} y={view.y + px(23.5)} font-size={px(10.5)} font-family={SANS} fill="#e9eef2">
            {hintText}
          </text>
        </g>
      )}

      {tool !== 'select' && !hintText && (
        <g pointer-events="none">
          <rect x={view.x + view.w - px(150)} y={view.y + px(10)} width={px(140)} height={px(20)} rx={px(3)}
            fill="rgba(24,32,42,0.72)" />
          <text x={view.x + view.w - px(142)} y={view.y + px(23.5)} font-size={px(10.5)} font-family={SANS} fill="#e9eef2">
            {tool === 'demolish' ? '点墙体切换拆除 / 保留' : tool === 'newwall' ? '点两下定出新隔墙' : '点一下放置家具'}
          </text>
        </g>
      )}
    </svg>
  );
}

export default PlanOverlay;
