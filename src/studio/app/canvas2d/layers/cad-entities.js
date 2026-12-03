// 共享 CAD 图元层：视口原始折线、LOD 包围盒降级与文字标注，以及各图层共用的 Canvas 路径原语。
// 纯函数：只吃调用方传入的 2D 上下文与投影函数，不创建 DOM、不发网络请求。
import {polylineBounds} from '../../../../domain/geometry.mjs';

export const CAD_LINE = 'rgba(122,136,129,0.55)';
export const CAD_LINE_LOD = 'rgba(122,136,129,0.32)';

// ---------- 共用路径原语：环 / 多边形（含洞口）/ 斜线填充 ----------

export function ringPath(ctx, ring, project) {
  if (!ring || ring.length < 3) return false;
  ctx.beginPath();
  ring.forEach((p, index) => {
    const [sx, sy] = project(p);
    if (index === 0) ctx.moveTo(sx, sy);
    else ctx.lineTo(sx, sy);
  });
  ctx.closePath();
  return true;
}

export function polygonPath(ctx, poly, project) {
  if (!ringPath(ctx, poly.outer, project)) return false;
  for (const hole of poly.holes || []) {
    hole.forEach((p, index) => {
      const [sx, sy] = project(p);
      if (index === 0) ctx.moveTo(sx, sy);
      else ctx.lineTo(sx, sy);
    });
    ctx.closePath();
  }
  return true;
}

export function fillHatch(ctx, poly, project, color, spacing = 9) {
  if (!polygonPath(ctx, poly, project)) return;
  ctx.save();
  ctx.clip();
  const box = polylineBounds(poly.outer);
  if (box) {
    const [x0, y0] = project([box[0], box[1]]);
    const [x1, y1] = project([box[2], box[3]]);
    ctx.strokeStyle = color;
    ctx.lineWidth = 1;
    ctx.setLineDash([]);
    ctx.beginPath();
    for (let x = x0 - (y1 - y0); x < x1; x += spacing) {
      ctx.moveTo(x, y0);
      ctx.lineTo(x + (y1 - y0), y1);
    }
    ctx.stroke();
  }
  ctx.restore();
}

// ---------- CAD 原始图元（可选背景参考层） ----------

// 只在图层打开时按可见包围盒取回来；节点太多就退成细框，避免几万条折线拖着画。
export function drawCadRows(ctx, {rows, project}) {
  if (!Array.isArray(rows) || !rows.length) return {lod: false, nodes: 0};
  let nodes = 0;
  for (const row of rows) nodes += Array.isArray(row?.points) ? row.points.length : 0;

  if (nodes > 6000) {
    ctx.strokeStyle = CAD_LINE_LOD;
    ctx.lineWidth = 1;
    ctx.setLineDash([]);
    ctx.beginPath();
    for (const row of rows) {
      if (!Number.isFinite(row?.minx)) continue;
      const [x0, y0] = project([row.minx, row.miny]);
      const [x1, y1] = project([row.maxx, row.maxy]);
      ctx.rect(Math.min(x0, x1), Math.min(y0, y1), Math.abs(x1 - x0), Math.abs(y1 - y0));
    }
    ctx.stroke();
    return {lod: true, nodes};
  }

  ctx.strokeStyle = CAD_LINE;
  ctx.lineWidth = 1;
  ctx.setLineDash([]);
  ctx.beginPath();
  for (const row of rows) {
    const points = Array.isArray(row?.points) ? row.points : [];
    if (!points.length) continue;
    points.forEach((p, index) => {
      const [sx, sy] = project(p);
      if (index === 0) ctx.moveTo(sx, sy);
      else ctx.lineTo(sx, sy);
    });
  }
  ctx.stroke();
  return {lod: false, nodes};
}

// CAD 文字标注：屏幕字号固定不随缩放变形，由调用方决定放大到什么时候才画。
export function drawCadTexts(ctx, {rows, project} = {}) {
  if (!Array.isArray(rows) || !rows.length) return 0;
  let drawn = 0;
  ctx.fillStyle = '#7c8a84';
  ctx.font = '11px system-ui, sans-serif';
  ctx.textBaseline = 'middle';
  for (const row of rows) {
    if (!row?.text || !row?.at) continue;
    const [sx, sy] = project(row.at);
    ctx.fillText(row.text, sx, sy);
    drawn += 1;
  }
  return drawn;
}
