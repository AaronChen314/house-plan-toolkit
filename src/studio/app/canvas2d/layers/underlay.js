// 共享栅格底图层：栅格底图（扫描件 / 导出的 PNG）按 mmPerPx + origin + rotationDeg 摆到毫米坐标系里。
// 仿射矩阵只在 domain/underlay.mjs 算一次，两个画布层都调这里，不再各写一套 Canvas 变换。
// 纯函数：只吃调用方传入的 canvas / 2D 上下文，不创建 DOM、不发网络请求。
import {underlayAffine, underlayPlacement} from '../../../../domain/underlay.mjs';
import {rectOfCanvas} from '../camera.js';

const DEFAULT_OPACITY = 0.35;

function imageSizeOf(image) {
  return {width: image?.naturalWidth || image?.width || 0, height: image?.naturalHeight || image?.height || 0};
}

// 底图在视野里的仿射矩阵；缺元数据、摆位退化或视图缺失时返回 null。
export function underlayMatrixOf({image = null, meta = null, view = null, rect = null} = {}) {
  if (!view || !rect || !image || !meta) return null;
  const size = imageSizeOf(image);
  const placement = underlayPlacement(meta, size);
  if (!placement) return null;
  return underlayAffine(placement, {...size, view, rect});
}

// 在已有上下文上叠加底图（不清屏、不改调用方的绘制状态）。
// requireMatrix=true 时矩阵算不出来就跳过绘制（专用底图层的语义）。
export function drawUnderlayImage(ctx, {view, rect, dpr = 1, image = null, meta = null, opacity = DEFAULT_OPACITY, requireMatrix = false} = {}) {
  if (!ctx || !view || !rect || !image || !meta) return false;
  const m = underlayMatrixOf({image, meta, view, rect});
  if (requireMatrix && !m) return false;
  ctx.save();
  ctx.globalAlpha = Number.isFinite(opacity) ? opacity : DEFAULT_OPACITY;
  if (m) ctx.setTransform(dpr * m.a, dpr * m.b, dpr * m.c, dpr * m.d, dpr * m.e, dpr * m.f);
  ctx.drawImage(image, 0, 0);
  ctx.restore();
  return true;
}

// 独立底图 canvas 层（L0）：先清空整层，再按矩阵摆位；没有底图时返回 false 让宿主隐藏该层。
export function drawUnderlayLayer(canvas, {view, dpr = 1, image = null, meta = null, opacity = DEFAULT_OPACITY} = {}) {
  const ctx = canvas?.getContext ? canvas.getContext('2d') : null;
  if (!ctx) return false;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  return drawUnderlayImage(ctx, {view, rect: rectOfCanvas(canvas), dpr, image, meta, opacity, requireMatrix: true});
}
