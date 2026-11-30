// L1 领域：底图比例与位置校准。纯函数，不读图片、不碰 DOM。
// 坐标约定：模型平面 x 向右、y 向下（cad-source 的 read.py 就是 x=CAD.x、y=-CAD.y），
// 图片也是 y 向下，所以像素 → 模型不需要翻 y。
// underlay.origin 是「图片左上角」在模型里的坐标（y 向下坐标里的最小值一侧）。

const round = (v) => Math.round(v * 1000) / 1000;

function rotate([x, y], rot) {
  if (rot === 90) return [y, -x];
  if (rot === 180) return [-x, -y];
  if (rot === 270) return [-y, x];
  return [x, y];
}

const isPoint = (p) => Array.isArray(p) && p.length === 2 && p.every(Number.isFinite);

// 像素 → 模型毫米。y 同为向下，直接平移；heightPx 只为兼容旧调用保留，不参与计算。
export function pixelToModel(underlay, [px, py], heightPx = null) {
  const k = Number(underlay?.mmPerPx) || 0;
  const rot = Number(underlay?.rotationDeg) || 0;
  const origin = underlay?.origin || [0, 0];
  const [rx, ry] = rotate([px * k, py * k], rot);
  return [round(origin[0] + rx), round(origin[1] + ry)];
}

// 模型 → 像素（校准界面画两个校准点用）。
export function modelToPixel(underlay, [mx, my]) {
  const k = Number(underlay?.mmPerPx) || 1;
  const rot = Number(underlay?.rotationDeg) || 0;
  const origin = underlay?.origin || [0, 0];
  const inv = rot === 90 ? (p) => [-p[1], p[0]] : rot === 180 ? (p) => [-p[0], -p[1]] : rot === 270 ? (p) => [p[1], -p[0]] : (p) => p;
  const [ux, uy] = inv([mx - origin[0], my - origin[1]]);
  return [round(ux / k), round(uy / k)];
}

// 两种校准模式：
//   只标比例：给两个像素点 + 实际距离，原点不动；
//   标比例+位置：再给一个锚点（像素点与它对应的模型毫米坐标），解出原点。
export function calibrateByTwoPoints({a, b, distanceMm, rotationDeg = 0, anchorPixel = null, anchorModel = null} = {}) {
  if (!isPoint(a) || !isPoint(b)) throw new Error('需要两个像素点');
  const pixelDistance = Math.hypot(b[0] - a[0], b[1] - a[1]);
  if (!(pixelDistance > 0)) throw new Error('两个校准点重合');
  if (!(Number(distanceMm) > 0)) throw new Error('实际距离必须是正数');
  const rot = Number(rotationDeg) || 0;
  if (![0, 90, 180, 270].includes(rot)) throw new Error('旋转只支持 0/90/180/270');
  const mmPerPx = Number(distanceMm) / pixelDistance;
  let origin = null;
  if (isPoint(anchorPixel) && isPoint(anchorModel)) {
    // 先按未平移算出锚点相对原点的偏移，再反推原点。
    const draft = {mmPerPx, origin: [0, 0], rotationDeg: rot};
    const [ox, oy] = pixelToModel(draft, anchorPixel);
    origin = [round(anchorModel[0] - ox), round(anchorModel[1] - oy)];
  }
  return {
    mmPerPx: round(mmPerPx),
    origin,
    rotationDeg: rot,
    pixelDistance: round(pixelDistance),
    mode: origin ? 'scale+origin' : 'scale'
  };
}

// 底图在模型坐标系里的四角（按图片的 左上、右上、右下、左下 顺序）。
// 画布用它对图片做仿射变换，不依赖任何渲染细节。
export function underlayPlacement(underlay, {width, height}) {
  if (!underlay || !(Number(underlay.mmPerPx) > 0) || !(width > 0) || !(height > 0)) return null;
  const corners = [[0, 0], [width, 0], [width, height], [0, height]]
    .map(([px, py]) => pixelToModel(underlay, [px, py], height));
  return {corners, widthMm: round(width * Number(underlay.mmPerPx)), heightMm: round(height * Number(underlay.mmPerPx))};
}
