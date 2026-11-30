// 底图与 CAD 图元画在 canvas 上：五万图元不能变成 DOM 节点。
// 构件、草稿、标记、手柄、浮标都在 SVG 叠加层，见 overlay.jsx。
import {toScreen} from './camera.js';
import {pointToSegment} from '../../../domain/geometry.mjs';
import {underlayPlacement} from '../../../domain/underlay.mjs';

const ENTITY_COLOR = '#6f7d77';
const UNASSIGNED_COLOR = '#6f7d77';
const IGNORED_COLOR = '#d9dedb';

function colorOf(entity, components) {
  const a = components?.assignments?.[entity.id];
  if (!a) return UNASSIGNED_COLOR;
  if (a.kind === 'ignored') return IGNORED_COLOR;
  return components?.kinds?.[a.kind]?.color || ENTITY_COLOR;
}

function gridStep(view) {
  const target = view.w / 10;
  const steps = [100, 200, 500, 1000, 2000, 5000, 10000, 20000, 50000];
  return steps.find(s => s >= target) || 50000;
}

export function drawScene(canvas, {view, dpr, underlay, entities, components, layers, truncated = false, highlightKind = null}) {
  const rect = {width: canvas.clientWidth || 1, height: canvas.clientHeight || 1};
  const ctx = canvas.getContext('2d');
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  // 网格：缩放太小时不画，免得糊成一片
  if (view.w < 80_000) {
    const step = gridStep(view);
    ctx.strokeStyle = '#f2f5f3';
    ctx.lineWidth = 1;
    ctx.beginPath();
    const x0 = Math.ceil(view.x / step) * step;
    const x1 = view.x + view.w;
    for (let x = x0; x <= x1; x += step) {
      const [sx] = toScreen([x, view.y], view, rect);
      ctx.moveTo(Math.round(sx * dpr) + 0.5, 0);
      ctx.lineTo(Math.round(sx * dpr) + 0.5, canvas.height);
    }
    const y0 = Math.ceil(view.y / step) * step;
    const y1 = view.y + view.h;
    for (let y = y0; y <= y1; y += step) {
      const [, sy] = toScreen([view.x, y], view, rect);
      ctx.moveTo(0, Math.round(sy * dpr) + 0.5);
      ctx.lineTo(canvas.width, Math.round(sy * dpr) + 0.5);
    }
    ctx.stroke();
  }

  // 底图：按 mmPerPx / origin / rotationDeg 摆位，y 轴翻转在 domain 里算好
  if (layers?.underlay && underlay?.image && underlay?.meta) {
    const img = underlay.image;
    const placement = underlayPlacement(underlay.meta, {width: img.naturalWidth, height: img.naturalHeight});
    if (placement) {
      const [c0, c1, , c3] = placement.corners;
      const sx = rect.width / view.w;
      const sy = rect.height / view.h;
      const a = (c1[0] - c0[0]) / img.naturalWidth * sx;
      const b = -(c1[1] - c0[1]) / img.naturalWidth * sy;
      const c = (c3[0] - c0[0]) / img.naturalHeight * sx;
      const d = -(c3[1] - c0[1]) / img.naturalHeight * sy;
      const [ex, ey] = toScreen(c0, view, rect);
      ctx.save();
      ctx.globalAlpha = underlay.opacity ?? 0.35;
      ctx.setTransform(dpr * a, dpr * b, dpr * c, dpr * d, dpr * ex, dpr * ey);
      ctx.drawImage(img, 0, 0);
      ctx.restore();
    }
  }

  if (!layers?.entities || !entities?.length) return;

  // 图元：按类别颜色分组，一条 path 画完同色线，减少状态切换
  const groups = new Map();
  // 只有缩到很远的整图概览才用包围盒代替折线；几十米尺度上 2–5k 条线完全可以画。
  const lod = view.w > 60_000;
  const kindOf = (e) => components?.assignments?.[e.id]?.kind || 'unassigned';
  const isDim = (e) => (highlightKind ? kindOf(e) !== highlightKind : false);
  const byId = new Map();
  for (const e of entities) {
    if (e.minx != null && (e.maxx < view.x || e.minx > view.x + view.w || e.maxy < view.y || e.miny > view.y + view.h)) continue;
    const color = colorOf(e, components);
    const key = `${color}|${isDim(e) ? 'dim' : 'on'}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(e);
    byId.set(e.id, e);
  }

  ctx.save();
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  const lineWidth = Math.max(1.15, Math.min(2.4, 1600 / view.w));
  for (const [key, list] of groups) {
    const [color, mode] = key.split('|');
    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    ctx.globalAlpha = mode === 'dim' ? 0.12 : 1;
    ctx.lineWidth = mode === 'on' && highlightKind ? lineWidth + 0.5 : lineWidth;
    ctx.beginPath();
    for (const e of list) {
      if (lod || !e.points?.length) {
        if (e.minx == null) continue;
        const [x0, y0] = toScreen([e.minx, e.miny], view, rect);
        const [x1, y1] = toScreen([e.maxx, e.maxy], view, rect);
        ctx.rect(x0, y0, Math.max(x1 - x0, 0.6), Math.max(y1 - y0, 0.6));
        continue;
      }
      let first = true;
      for (const p of e.points) {
        const [sx, sy] = toScreen(p, view, rect);
        if (first) { ctx.moveTo(sx, sy); first = false; } else ctx.lineTo(sx, sy);
      }
    }
    ctx.stroke();
  }
  ctx.globalAlpha = 1;

  // 文字：放大到能看清时再画
  if (view.w < 20_000) {
    ctx.fillStyle = '#7c8a84';
    ctx.font = '11px system-ui, sans-serif';
    ctx.textBaseline = 'middle';
    for (const e of byId.values()) {
      if (!e.text || !e.at) continue;
      const [sx, sy] = toScreen(e.at, view, rect);
      ctx.fillText(e.text, sx, sy);
    }
  }
  ctx.restore();

  // 只在真正需要时提示被截断，避免每次刷新都重排布局
  if (truncated) {
    ctx.save();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = 'rgba(0,0,0,.55)';
    ctx.fillRect(8, rect.height - 30, 260, 22);
    ctx.fillStyle = '#fff';
    ctx.font = '12px system-ui, sans-serif';
    ctx.fillText('图元较多，已截断；放大查看完整折线', 16, rect.height - 15);
    ctx.restore();
  }
}

// 画布上的图元命中测试：CANVAS 层没有 DOM，只能按几何算。
export function pickEntity(entities, point, radiusMm) {
  let best = null;
  for (const e of entities || []) {
    let d = Infinity;
    if (e.points?.length > 1) {
      for (let i = 1; i < e.points.length; i++) {
        const hit = pointToSegment(point, e.points[i - 1], e.points[i]);
        if (hit.distance < d) d = hit.distance;
      }
    } else if (e.minx != null) {
      const dx = Math.max(e.minx - point[0], 0, point[0] - e.maxx);
      const dy = Math.max(e.miny - point[1], 0, point[1] - e.maxy);
      d = Math.hypot(dx, dy);
    }
    if (d <= radiusMm && (!best || d < best.distance)) best = {entity: e, distance: d};
  }
  return best?.entity || null;
}
