// 毫米标尺与图面角标：顶部 / 左侧自适应刻度、右下比例尺、右上指北针。
// 刻度步长与文字格式都在 plan2d/draw.js 里算好（纯函数、可单测），这里只负责摆放。
// compact 模式下收起两条标尺带，只留比例尺与指北针，给窄视口让出空间。
// 样式全部内联：视口要能独立挂载，不依赖宿主样式表里的类名。
import {h, Fragment} from 'preact';
import {rulerTicks, formatRulerLabel} from '../plan2d/draw.js';
import {scaleLabel} from '../../canvas/camera.js';

const RULER_BG = '#ebe7dc';
const RULER_LINE = '#c9c2b1';
const RULER_INK = '#656156';
const RULER_STRONG = '#8a8474';
const MONO = 'ui-monospace, SFMono-Regular, Menlo, monospace';

export const RULER_TOP_H = 22;
export const RULER_LEFT_W = 30;

const SCALE_BAR_LENGTHS = [500, 1000, 2000, 5000, 10000, 20000, 50000, 100000];

export function scaleBarFor(mmPerPx) {
  for (const mm of SCALE_BAR_LENGTHS) {
    const px = mm / mmPerPx;
    if (px >= 56) return {mm, px: Math.round(px)};
  }
  const last = SCALE_BAR_LENGTHS[SCALE_BAR_LENGTHS.length - 1];
  return {mm: last, px: Math.round(last / mmPerPx)};
}

export function PlanRulers({view, rect, compact = false, mmPerPx = null} = {}) {
  if (!view || !rect || !(rect.width > 0)) return null;

  const density = Number.isFinite(mmPerPx) ? mmPerPx : view.w / Math.max(rect.width, 1);
  const top = rulerTicks({view, rect, axis: 'x', minPx: 84});
  const left = rulerTicks({view, rect, axis: 'y', minPx: 62});
  const bar = scaleBarFor(density);
  const proportion = scaleLabel(view, rect);
  const offTop = compact ? 0 : RULER_TOP_H;
  const offLeft = compact ? 0 : RULER_LEFT_W;

  return (
    <div data-testid="plan2d-rulers" aria-hidden="true" style="position:absolute;inset:0;pointer-events:none;z-index:3">
      {!compact && (
        <Fragment>
          <div style={`position:absolute;left:0;top:0;width:${RULER_LEFT_W}px;height:${RULER_TOP_H}px;background:${RULER_BG};border-right:1px solid ${RULER_LINE};border-bottom:1px solid ${RULER_LINE}`} />
          <svg width="100%" height={RULER_TOP_H} preserveAspectRatio="none"
            style={`position:absolute;left:${RULER_LEFT_W}px;top:0;width:calc(100% - ${RULER_LEFT_W}px)`}>
            <rect x="0" y="0" width="100%" height={RULER_TOP_H} fill={RULER_BG} />
            <line x1="0" y1={RULER_TOP_H - 0.5} x2="100%" y2={RULER_TOP_H - 0.5} stroke={RULER_LINE} stroke-width="1" />
            {top.ticks.map(tick => (
              <g key={`tx-${tick.mm}`}>
                <line x1={tick.pos} y1={RULER_TOP_H - 10} x2={tick.pos} y2={RULER_TOP_H - 0.5}
                  stroke={RULER_STRONG} stroke-width="1" />
                <text x={tick.pos + 4} y={RULER_TOP_H - 12} font-size="9.5" font-family={MONO}
                  fill={RULER_INK} style="font-variant-numeric:tabular-nums">{tick.label}</text>
              </g>
            ))}
          </svg>

          <svg width={RULER_LEFT_W} height="100%" preserveAspectRatio="none"
            style={`position:absolute;left:0;top:${RULER_TOP_H}px;height:calc(100% - ${RULER_TOP_H}px)`}>
            <rect x="0" y="0" width={RULER_LEFT_W} height="100%" fill={RULER_BG} />
            <line x1={RULER_LEFT_W - 0.5} y1="0" x2={RULER_LEFT_W - 0.5} y2="100%" stroke={RULER_LINE} stroke-width="1" />
            {left.ticks.map(tick => (
              <g key={`ty-${tick.mm}`}>
                <line x1={RULER_LEFT_W - 10} y1={tick.pos} x2={RULER_LEFT_W - 0.5} y2={tick.pos}
                  stroke={RULER_STRONG} stroke-width="1" />
                <text x={RULER_LEFT_W - 12} y={tick.pos - 3} text-anchor="end" font-size="9"
                  font-family={MONO} fill={RULER_INK} style="font-variant-numeric:tabular-nums">{tick.label}</text>
              </g>
            ))}
          </svg>
        </Fragment>
      )}

      <div data-testid="plan2d-scalebar"
        style={`position:absolute;right:${offLeft ? 14 : 8}px;bottom:${offTop ? 14 : 8}px;display:flex;align-items:center;gap:6px;padding:3px 8px;background:rgba(251,250,246,0.88);border:1px solid #d5d0c2;border-radius:3px`}>
        <svg width={bar.px + 4} height="14" aria-hidden="true">
          <line x1="1" y1="9" x2={bar.px + 1} y2="9" stroke="#3f4a55" stroke-width="1.2" />
          <line x1="1" y1="4" x2="1" y2="14" stroke="#3f4a55" stroke-width="1.2" />
          <line x1={bar.px + 1} y1="4" x2={bar.px + 1} y2="14" stroke="#3f4a55" stroke-width="1.2" />
          <line x1="1" y1="9" x2={bar.px / 2 + 1} y2="9" stroke="#3f4a55" stroke-width="3" />
        </svg>
        <span style={`font:600 10.5px ${MONO};color:#3f4a55;font-variant-numeric:tabular-nums`}>{formatRulerLabel(bar.mm)}</span>
        <span style={`font:500 9.5px ${MONO};color:#7c786c;font-variant-numeric:tabular-nums`}>{proportion}</span>
      </div>

      <div data-testid="plan2d-north" title="图纸上方为北"
        style={`position:absolute;right:${offLeft ? 16 : 10}px;top:${offTop + 12}px;display:flex;align-items:center;justify-content:center;width:26px;height:34px`}>
        <svg width="26" height="34" aria-hidden="true">
          <circle cx="13" cy="13" r="11" fill="#fbfaf6" stroke="#b9b2a2" stroke-width="1" />
          <polygon points="13,4 17,17 13,14 9,17" fill="#22303e" />
          <text x="13" y="32" text-anchor="middle" font-size="9" font-family={MONO} fill="#656156">N</text>
        </svg>
      </div>
    </div>
  );
}

export default PlanRulers;
