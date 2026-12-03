// 共享 2D 视口宿主（canvas2d）：容器测量、双层 canvas、毫米标尺与交互叠层插槽。
// 只搭“架子”，不画图、不取数：绘制与交互状态机仍由调用方（plan2d/Plan2DView 等）驱动。
// 层级固定为：L0 底图画布 → L1 主图面画布 → children（SVG 叠层与浮动工具条）。
import {h} from 'preact';
import {useEffect, useRef, useState} from 'preact/hooks';
import {PlanRulers, RULER_LEFT_W, RULER_TOP_H} from '../views/shared/rulers.jsx';

const DEFAULT_RECT = {width: 960, height: 640};

// 容器尺寸与 DPR：ResizeObserver 订阅 stage 实际尺寸，变化小于 0.5px 时不触发重渲染。
function useStageMetrics(stageRef, onMetrics) {
  const [metrics, setMetrics] = useState({rect: DEFAULT_RECT, dpr: 1});
  const callback = useRef(onMetrics);
  callback.current = onMetrics;

  useEffect(() => {
    const el = stageRef?.current;
    if (!el) return undefined;
    const measure = () => {
      const next = {width: Math.max(el.clientWidth, 1), height: Math.max(el.clientHeight, 1)};
      setMetrics(prev => {
        const dpr = window.devicePixelRatio || 1;
        const sameRect = Math.abs(prev.rect.width - next.width) < 0.5
          && Math.abs(prev.rect.height - next.height) < 0.5;
        return sameRect && prev.dpr === dpr ? prev : {rect: next, dpr};
      });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [stageRef]);

  useEffect(() => {
    callback.current?.(metrics);
  }, [metrics]);

  return metrics;
}

// 双层画布始终与容器的物理像素对齐；尺寸变化会清空画布，由调用方的绘制 effect 再补画。
function useCanvasSizing(baseRef, layerRef, rect, dpr) {
  useEffect(() => {
    const width = Math.max(1, Math.round(rect.width * dpr));
    const height = Math.max(1, Math.round(rect.height * dpr));
    for (const ref of [baseRef, layerRef]) {
      const canvas = ref?.current;
      if (!canvas) continue;
      if (canvas.width !== width) canvas.width = width;
      if (canvas.height !== height) canvas.height = height;
    }
  }, [baseRef, layerRef, rect.width, rect.height, dpr]);
}

export function PlanCanvas({
  view = null,
  compact = false,
  cursor = 'default',
  stageRef = null,
  baseRef = null,
  layerRef = null,
  onMetrics,
  onEnter,
  onLeave,
  onWheel,
  onPointerDown,
  onPointerMove,
  onPointerUp,
  onDoubleClick,
  children = null
}) {
  const {rect, dpr} = useStageMetrics(stageRef, onMetrics);
  useCanvasSizing(baseRef, layerRef, rect, dpr);

  const offset = compact
    ? 'left:0;top:0;'
    : `left:${RULER_LEFT_W}px;top:${RULER_TOP_H}px;`;

  return (
    <div data-testid="plan2d-view"
      style="position:relative;width:100%;height:100%;overflow:hidden;background:#f6f4ee;font-family:inherit"
      onPointerEnter={onEnter}
      onPointerLeave={onLeave}
      onWheel={onWheel}
      onContextMenu={(event) => event.preventDefault()}>

      <PlanRulers view={view} rect={rect} compact={compact}
        mmPerPx={view ? view.w / Math.max(rect.width, 1) : null} />

      <div ref={stageRef} data-testid="plan2d-stage" tabindex="0"
        style={`position:absolute;${offset}right:0;bottom:0;touch-action:none;outline:none;cursor:${cursor}`}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onDblClick={onDoubleClick}>

        <canvas ref={baseRef} aria-hidden="true"
          style="position:absolute;inset:0;width:100%;height:100%;opacity:0;pointer-events:none" />
        <canvas ref={layerRef} data-testid="plan2d-canvas"
          style="position:absolute;inset:0;width:100%;height:100%" />

        {children}
      </div>
    </div>
  );
}

export default PlanCanvas;
