// 共享视图相机底座：模型毫米 ↔ 屏幕像素。所有视口（2D 精密制图与标注画布）的坐标换算只在这里发生。
// 约定：模型 x 向右、y 向下（与 cad-source 的 read.py 一致：x=CAD.x、y=-CAD.y）；
// 屏幕与 SVG 也是 y 向下，所以两者之间不需要翻转。

export function toScreen([x, y], view, rect) {
  return [
    (x - view.x) / view.w * rect.width,
    (y - view.y) / view.h * rect.height
  ];
}

export function toModel([sx, sy], view, rect) {
  return [
    view.x + (sx / rect.width) * view.w,
    view.y + (sy / rect.height) * view.h
  ];
}

export function viewBoxOf(view) {
  return `${view.x} ${view.y} ${view.w} ${view.h}`;
}

export function fitBox(box, rect, pad = 0.06) {
  const [minx, miny, maxx, maxy] = box || [0, 0, 1000, 1000];
  const w = Math.max(maxx - minx, 1000);
  const h = Math.max(maxy - miny, 1000);
  const aspect = rect?.width && rect?.height ? rect.width / rect.height : 1.6;
  let vw = w * (1 + pad * 2);
  let vh = h * (1 + pad * 2);
  if (vw / vh > aspect) vh = vw / aspect;
  else vw = vh * aspect;
  return {x: (minx + maxx) / 2 - vw / 2, y: (miny + maxy) / 2 - vh / 2, w: vw, h: vh};
}

export function zoomAt(view, factor, screen, rect, {minW = 100, maxW = 5_000_000} = {}) {
  const w = Math.max(minW, Math.min(maxW, view.w * factor));
  const h = view.h * (w / view.w);
  const anchor = toModel(screen, view, rect);
  const fx = (screen[0] / rect.width);
  const fy = (screen[1] / rect.height);
  return {x: anchor[0] - fx * w, y: anchor[1] - fy * h, w, h};
}

// 容器尺寸变化时按中心缩放：保持图纸在视野中央，不能只改 w/h（那会把内容往左上角拽）。
export function scaleAround(view, k) {
  const cx = view.x + view.w / 2;
  const cy = view.y + view.h / 2;
  const w = view.w * k;
  const h = view.h * k;
  return {x: cx - w / 2, y: cy - h / 2, w, h};
}

export function panBy(view, dxScreen, dyScreen, rect) {
  return {
    ...view,
    x: view.x - dxScreen / rect.width * view.w,
    y: view.y - dyScreen / rect.height * view.h
  };
}

// 以毫米/像素表示缩放，用于状态栏显示（1:50 之类由 mm/px 换算意义不大，直接给 mm/px）。
export function scaleLabel(view, rect) {
  const mmPerPx = view.w / Math.max(rect.width, 1);
  return `${mmPerPx.toFixed(mmPerPx < 10 ? 1 : 0)} mm/px`;
}

// ---------- 坐标与包围盒的基本守卫：所有图层共用一份，别再各写一套 ----------

export const isPoint2 = (p) => Array.isArray(p) && p.length >= 2 && Number.isFinite(p[0]) && Number.isFinite(p[1]);
export const isBounds4 = (b) => Array.isArray(b) && b.length === 4 && b.every(Number.isFinite);

// 画布的 CSS 像素尺寸：优先 clientWidth/Height，退到位图尺寸，至少 1px。
export const rectOfCanvas = (canvas) => ({
  width: Math.max(canvas?.clientWidth || canvas?.width || 1, 1),
  height: Math.max(canvas?.clientHeight || canvas?.height || 1, 1)
});
