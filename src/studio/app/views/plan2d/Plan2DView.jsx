// 2D 精密制图平面视口：相机受控同步、图层合成与点选/框选/新砌墙/拖拽家具交互状态机。
// 宿主骨架走 canvas2d/PlanCanvas，外部图层取数走 use-plan-layers，浮动工具条走 PlanToolbar；
// 数据全部从 props 来（标准 ViewportProps），改动一律经 onMutatePayload 写本地草稿，这里不发写请求。
import {h} from 'preact';
import {useCallback, useEffect, useMemo, useRef, useState} from 'preact/hooks';
import {fitBox, panBy, toModel, zoomAt} from '../../canvas/camera.js';
import {boxSelectPlan, cycleCandidate, hitTestPlan} from '../shared/pick.js';
import {PlanCanvas} from '../../canvas2d/PlanCanvas.jsx';
import {PlanOverlay} from './overlay.jsx';
import {PlanToolbar} from './PlanToolbar.jsx';
import {usePlanExternalLayers} from './use-plan-layers.js';
import {
  DEFAULT_DEMOLISH_BASIS, drawPlanLayer, drawUnderlayLayer, floorBoundsOf, itemBounds, layoutRoomLabels,
  resolveFloorModel, wallActionOf, wallVisualStyle, withFurnitureAddition, withFurnitureBounds,
  withWallAction, withWallAddition, withWallDemolitions
} from './draw.js';

// 摆家具的预设尺度：都是常见成品尺寸，点一下就落位，再拖拽微调。
export const FURNITURE_PRESETS = [
  {id: 'island', label: '岛台', width: 1800, depth: 900, heightMm: 900},
  {id: 'sofa', label: '沙发', width: 2200, depth: 900, heightMm: 800},
  {id: 'bed', label: '双人床', width: 1800, depth: 2000, heightMm: 500},
  {id: 'table', label: '餐桌', width: 1400, depth: 800, heightMm: 750},
  {id: 'wardrobe', label: '衣柜', width: 1800, depth: 600, heightMm: 2400},
  {id: 'desk', label: '书桌', width: 1400, depth: 600, heightMm: 750}
];

const MIN_VIEW_W = 1200;
const MAX_VIEW_W = 300000;
const SNAP_MM = 50;
const snapToGrid = (value) => Math.round(Number(value || 0) / SNAP_MM) * SNAP_MM;

// 两点正交吸附：先定主轴，另一端只沿这条轴移动，墙面不会画出斜口。
export function constrainOrtho(start, point) {
  const dx = point[0] - start[0];
  const dy = point[1] - start[1];
  if (Math.abs(dx) >= Math.abs(dy)) return [snapToGrid(point[0]), snapToGrid(start[1])];
  return [snapToGrid(start[0]), snapToGrid(point[1])];
}

export function Plan2DView({
  projectPath, scheme = null, seq = null, floor = null, layers = {}, model = null,
  confidence = null, issues = [], selection = null, editing = false, tool = 'select',
  pulseHandles = [], compact = false, externalCamera = null, locateRequest = null,
  cameras: camerasProp = null, onCameraChange, onSelect, onMutatePayload, onCursorMove, onCameraSelect
}) {
  const stageRef = useRef(null);
  const baseRef = useRef(null);
  const layerRef = useRef(null);
  const dragRef = useRef(null);
  const pickRef = useRef(null);
  const hitsRef = useRef([]);
  const spaceRef = useRef(false);
  const insideRef = useRef(false);
  const rafRef = useRef(0);
  const fittedRef = useRef('');
  const boxRectRef = useRef(null);
  const ghostRectRef = useRef(null);
  const userMovedRef = useRef(false);
  const [metrics, setMetrics] = useState({rect: {width: 960, height: 640}, dpr: 1});
  const {rect, dpr} = metrics;
  const [internalView, setInternalView] = useState(null);
  const [hover, setHover] = useState(null);
  const [boxRect, setBoxRect] = useState(null);
  const [ghostRect, setGhostRect] = useState(null);
  const [candidateInfo, setCandidateInfo] = useState({index: -1, total: 0});
  const [pendingWall, setPendingWall] = useState(null);
  const [batch, setBatch] = useState(null);
  const [batchBasis, setBatchBasis] = useState('');
  const [note, setNote] = useState(null);
  const [preset, setPreset] = useState('island');
  const controlled = !!(externalCamera && Number.isFinite(externalCamera.w) && externalCamera.w > 0);
  const view = controlled ? externalCamera : internalView;
  // 选中态唯一形状：{kind, id} 或 null（框选多选由工具内部 batch 持有）。
  const selectionTarget = selection && selection.kind ? selection : null;

  const floorModel = useMemo(() => resolveFloorModel(model, floor), [model, floor]);
  const floorId = String(floor || floorModel?.id || '');
  const contentBox = useMemo(() => floorBoundsOf(floorModel), [floorModel]);
  const labelData = useMemo(() => layoutRoomLabels(floorModel), [floorModel]);

  // 机位来源：宿主显式传入优先，其次楼层自带，最后读合并模型的机位清单。
  const cameras = useMemo(() => {
    const list = [
      ...(Array.isArray(camerasProp) ? camerasProp : []),
      ...(Array.isArray(floorModel?.cameras) ? floorModel.cameras : []),
      ...(Array.isArray(model?.cameras) ? model.cameras : [])
    ];
    const seen = new Set();
    return list.filter((cam) => {
      const id = String(cam?.id ?? '');
      if (!id || seen.has(id)) return false;
      seen.add(id);
      return true;
    });
  }, [camerasProp, floorModel, model]);

  const hiddenLayers = useMemo(() => {
    const hidden = new Set();
    if (layers?.cameras === false) hidden.add('camera');
    if (layers?.furniture === false) hidden.add('furniture');
    if (layers?.rooms === false) hidden.add('room');
    if (layers?.walls === false) hidden.add('wall');
    if (layers?.openings === false) ['door', 'window', 'openings'].forEach((k) => hidden.add(k));
    return hidden;
  }, [layers]);

  const applyView = (next) => {
    if (!next) return;
    userMovedRef.current = true;
    setInternalView(next);
    onCameraChange?.(next);
  };
  const setBox = useCallback((next) => { boxRectRef.current = next; setBoxRect(next); }, []);
  const setGhost = useCallback((next) => { ghostRectRef.current = next; setGhostRect(next); }, []);

  // L0 底图与 L1 CAD 图元：取数细节在 use-plan-layers，这里只消费结果。
  const {underlay, cadRows, cadLod} = usePlanExternalLayers({
    projectPath, layers, view, contentBox,
    onWarn: (text) => setNote({tone: 'warn', text})
  });

  // 自适应全图：楼层或项目换了才自动归位，用户自己的平移缩放不会被重置。
  const contentKey = useMemo(() => [
    projectPath || '', scheme || '', seq ?? '', floorId,
    contentBox ? contentBox.map((v) => Math.round(v)).join(',') : ''
  ].join('|'), [projectPath, scheme, seq, floorId, contentBox]);

  const fitView = useCallback(() => {
    if (!contentBox || !rect.width) return;
    const fitted = fitBox(contentBox, rect, 0.06);
    userMovedRef.current = false;
    setInternalView(fitted);
    // 自适应结果也要告诉宿主：双视口对比靠同一个相机引用保持零延迟同步。
    onCameraChange?.(fitted);
  }, [contentBox, rect, onCameraChange]);

  useEffect(() => {
    if (!contentBox || !rect.width) return;
    // 换楼层 / 项目要重新归位；只是窗口变了，不抢回用户调过的视角。
    if (fittedRef.current === contentKey && userMovedRef.current) return;
    fittedRef.current = contentKey;
    fitView();
  }, [contentBox, rect, contentKey, fitView]);

  // 跨模态定位：收到目标包围盒就飞过去并同步选中。
  const locateKey = useMemo(() => (locateRequest ? JSON.stringify(locateRequest) : ''), [locateRequest]);
  useEffect(() => {
    if (!locateRequest) return;
    const box = locateRequest.bounds2d || locateRequest.box;
    if (!Array.isArray(box) || box.length !== 4) return;
    applyView(fitBox(box, rect, 0.5));
    if (locateRequest.kind && locateRequest.id !== undefined) {
      onSelect?.({kind: locateRequest.kind, id: String(locateRequest.id)});
    }
    // 只在定位请求变化时飞一次，窗口尺寸变化不打断用户视线。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [locateKey]);

  // L1 主图面重绘：相机 / 尺寸 / 模型 / 图层变了才画。
  useEffect(() => {
    const canvas = layerRef.current;
    if (!canvas || !view) return;
    drawPlanLayer(canvas, {view, dpr, floor: floorModel, layers, cadRows, labels: labelData, hover});
  }, [view, dpr, rect.width, rect.height, floorModel, labelData, layers, cadRows, hover]);

  useEffect(() => {
    const canvas = baseRef.current;
    if (!canvas || !view) return;
    const drawn = drawUnderlayLayer(canvas, {
      view, dpr,
      image: underlay?.image || null,
      meta: underlay?.meta || null,
      opacity: Number.isFinite(layers?.underlayOpacity) ? layers.underlayOpacity : 0.35
    });
    canvas.style.opacity = drawn ? '1' : '0';
  }, [view, dpr, rect.width, rect.height, underlay, layers?.underlayOpacity]);

  const eventPoint = useCallback((event) => {
    const el = stageRef.current;
    if (!el || !view) return null;
    const box = el.getBoundingClientRect();
    if (!(box.width > 0) || !(box.height > 0)) return null;
    return toModel([event.clientX - box.left, event.clientY - box.top], view, {width: box.width, height: box.height});
  }, [view]);

  const hitsAt = useCallback((pointMm) => {
    const width = stageRef.current?.clientWidth || rect.width;
    const scalePxPerMm = view && view.w > 0 ? width / view.w : 0.05;
    return hitTestPlan({pointMm, scalePxPerMm, floorModel, cameras, hiddenLayers});
  }, [rect.width, view, floorModel, cameras, hiddenLayers]);

  const findWall = useCallback((kind, id) => {
    const pool = kind === 'column' ? (floorModel?.columns || []) : (floorModel?.walls || []);
    return pool.find((item) => String(item?.handle ?? item?.id) === String(id)) || null;
  }, [floorModel]);

  const selectAt = useCallback((pointMm, hits) => {
    hitsRef.current = hits;
    const cycle = cycleCandidate(pickRef.current, hits, Date.now(), {pointMm});
    pickRef.current = cycle;
    setCandidateInfo({index: cycle.index, total: cycle.total});
    if (!cycle.selected) return onSelect?.(null);
    if (cycle.selected.kind === 'camera') return onCameraSelect?.(cycle.selected.id);
    onSelect?.({kind: cycle.selected.kind, id: cycle.selected.id});
  }, [onSelect, onCameraSelect]);

  const mutate = useCallback((updater) => {
    if (typeof onMutatePayload === 'function') onMutatePayload((payload) => updater(payload));
  }, [onMutatePayload]);

  // 只有「微调态 + 拿得到草稿写入回调」才允许改图，查看态一律只读。
  const canEdit = editing && typeof onMutatePayload === 'function';
  const blockedByReadonly = () => setNote({tone: 'warn', text: '当前是查看态：先进入微调再改图'});

  const toggleDemolish = (wall) => {
    const id = String(wall?.handle ?? wall?.id ?? '');
    if (!id) return;
    if (!canEdit) return blockedByReadonly();
    const style = wallVisualStyle(wall);
    const action = wallActionOf(wall);
    const demolished = action === 'demolish';
    if (action === 'new') return setNote({tone: 'warn', text: '这是本稿新砌的隔墙，要取消请在改动清单里撤销这条新增'});
    if (!demolished && !style.removable) {
      return setNote({tone: 'warn', text: `${style.lockReason || '这面墙不能拆'}：承重墙与外墙不可拆除`});
    }
    mutate((payload) => withWallAction(payload, id, demolished ? 'keep' : 'demolish', DEFAULT_DEMOLISH_BASIS));
    setNote({
      tone: demolished ? 'ok' : 'warn',
      text: demolished ? `已恢复保留「${wall.label || id}」` : `已标记拆除「${wall.label || id}」，可在右栏补一句改造说明`
    });
    onSelect?.({kind: 'wall', id});
  };

  const placeFurniture = (pointMm, activeTool) => {
    if (!canEdit) return blockedByReadonly();
    if (!floorId) return setNote({tone: 'warn', text: '还没有确定楼层，先选一层再摆家具'});
    const kindId = activeTool === 'island' ? 'island' : preset;
    const spec = FURNITURE_PRESETS.find((item) => item.id === kindId) || FURNITURE_PRESETS[0];
    const cx = snapToGrid(pointMm[0]);
    const cy = snapToGrid(pointMm[1]);
    const bounds = [cx - spec.width / 2, cy - spec.depth / 2, cx + spec.width / 2, cy + spec.depth / 2];
    mutate((payload) => withFurnitureAddition(payload, {floor: floorId, kind: spec.id, bounds, heightMm: spec.heightMm}));
    setNote({tone: 'ok', text: `已放置${spec.label}，选中后可直接拖动微调`});
  };

  const handleNewWall = (pointMm) => {
    if (!canEdit) return blockedByReadonly();
    if (!floorId) return setNote({tone: 'warn', text: '还没有确定楼层，先选一层再画隔墙'});
    const snapped = [snapToGrid(pointMm[0]), snapToGrid(pointMm[1])];
    if (!pendingWall) {
      setPendingWall(snapped);
      setNote({tone: 'info', text: '再点一下确定另一端，按 Esc 取消'});
      return;
    }
    const end = constrainOrtho(pendingWall, snapped);
    if (Math.hypot(end[0] - pendingWall[0], end[1] - pendingWall[1]) < 100) {
      return setNote({tone: 'warn', text: '这一段太短了，换个位置点第二下'});
    }
    mutate((payload) => withWallAddition(payload, {floor: floorId, a: pendingWall, b: end}));
    setPendingWall(null);
    setNote({tone: 'ok', text: '已新砌一段隔墙（草稿，尚未提交）'});
  };

  const finalizeBox = (from, to) => {
    const result = boxSelectPlan({boxMm: [from[0], from[1], to[0], to[1]], floorModel, hiddenLayers, includeRooms: false});
    const items = result.items || [];
    if (!items.length) return onSelect?.(null);
    onSelect?.({kind: 'multi', id: null, items});
    const removable = items
      .filter((item) => item.kind === 'wall')
      .map((item) => findWall('wall', item.id))
      .filter((wall) => wall && wallVisualStyle(wall).removable);
    if (!removable.length) return setBatch(null);
    setBatch({handles: removable.map((wall) => String(wall.handle ?? wall.id))});
    setBatchBasis('');
  };

  const onPointerDown = (event) => {
    if (!view) return;
    const point = eventPoint(event);
    if (!point) return;
    stageRef.current?.setPointerCapture?.(event.pointerId);
    stageRef.current?.focus?.({preventScroll: true});

    const panGesture = event.button === 1 || (event.button === 0 && (spaceRef.current || event.altKey));
    if (panGesture) {
      dragRef.current = {mode: 'pan', client: [event.clientX, event.clientY], view};
      event.preventDefault();
      return;
    }
    if (event.button !== 0) return;
    if (tool === 'newwall') return handleNewWall(point);
    if (tool === 'furniture' || tool === 'island') return placeFurniture(point, tool);

    const hits = hitsAt(point);
    hitsRef.current = hits;
    if (tool === 'demolish') {
      const hit = hits.find((candidate) => candidate.kind === 'wall' || candidate.kind === 'column');
      if (!hit) return setNote({tone: 'warn', text: '这里没有墙体，点墙面切换拆除 / 保留'});
      const wall = findWall(hit.kind, hit.id);
      if (wall) toggleDemolish(wall);
      return;
    }
    // 点击在松开时才生效：房间面几乎铺满整张图，按下就选中会让框选永远起不来。
    dragRef.current = {mode: 'pick', start: point, hits};
  };

  const onPointerMove = (event) => {
    const point = eventPoint(event);
    if (!point) return;
    onCursorMove?.(point);
    const drag = dragRef.current;
    if (drag?.mode === 'pan') {
      applyView(panBy(drag.view, event.clientX - drag.client[0], event.clientY - drag.client[1], rect));
      return;
    }
    if (drag?.mode === 'box') return setBox([drag.start[0], drag.start[1], point[0], point[1]]);
    if (drag?.mode === 'furniture') {
      const dx = point[0] - drag.start[0];
      const dy = point[1] - drag.start[1];
      return setGhost([snapToGrid(drag.box[0] + dx), snapToGrid(drag.box[1] + dy),
        snapToGrid(drag.box[2] + dx), snapToGrid(drag.box[3] + dy)]);
    }
    if (drag?.mode === 'pick') {
      const mmPerPx = view && view.w > 0 ? view.w / Math.max(rect.width, 1) : 1;
      if (Math.hypot(point[0] - drag.start[0], point[1] - drag.start[1]) / mmPerPx <= 4) return;
      const first = drag.hits?.[0];
      const selectedIsFirst = !!selectionTarget
        && String(selectionTarget.kind) === 'furniture'
        && String(selectionTarget.id) === String(first?.id);
      if (editing && first?.kind === 'furniture' && selectedIsFirst) {
        const item = (floorModel?.furniture || []).find((entry) => String(entry?.id ?? entry?.handle) === String(first.id));
        const itemBox = item ? itemBounds(item) : null;
        if (itemBox) {
          dragRef.current = {mode: 'furniture', id: String(first.id), start: drag.start, box: itemBox};
          setGhost(itemBox);
          return;
        }
      }
      dragRef.current = {mode: 'box', start: drag.start};
      setBox([drag.start[0], drag.start[1], point[0], point[1]]);
      setBatch(null);
      return;
    }
    if (rafRef.current) return;
    rafRef.current = requestAnimationFrame(() => {
      rafRef.current = 0;
      const hits = hitsAt(point);
      hitsRef.current = hits;
      setHover(hits[0] ? {...hits[0], pointMm: point} : null);
    });
  };

  const onPointerUp = () => {
    const drag = dragRef.current;
    dragRef.current = null;
    if (!drag) return;
    if (drag.mode === 'pick') return selectAt(drag.start, drag.hits || []);
    if (drag.mode === 'box') {
      const box = boxRectRef.current;
      setBox(null);
      if (box) finalizeBox([box[0], box[1]], [box[2], box[3]]);
      return;
    }
    if (drag.mode === 'furniture') {
      const ghost = ghostRectRef.current;
      setGhost(null);
      if (ghost) {
        mutate((payload) => withFurnitureBounds(payload, drag.id, ghost));
        setNote({tone: 'ok', text: '已微调家具位置（草稿，尚未提交）'});
      }
    }
  };

  const onWheel = (event) => {
    const el = stageRef.current;
    if (!view || !el) return;
    event.preventDefault();
    const box = el.getBoundingClientRect();
    const screen = [event.clientX - box.left, event.clientY - box.top];
    applyView(zoomAt(view, event.deltaY > 0 ? 1.16 : 1 / 1.16, screen,
      {width: box.width, height: box.height}, {minW: MIN_VIEW_W, maxW: MAX_VIEW_W}));
  };

  // 键盘：空格拖拽平移、F 或双击自适应、Tab 循环候选、Esc 取消。
  useEffect(() => {
    const isTyping = (target) => !!target
      && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable === true);
    const onKeyDown = (event) => {
      if (isTyping(event.target)) return;
      if (!insideRef.current) return;
      if (event.code === 'Space') {
        spaceRef.current = true;
        event.preventDefault();
        return;
      }
      if (event.key === 'f' || event.key === 'F') {
        event.preventDefault();
        return fitView();
      }
      if (event.key === 'Tab' && pickRef.current?.pointMm) {
        event.preventDefault();
        const cycle = cycleCandidate(pickRef.current, hitsRef.current, Date.now(), {
          pointMm: pickRef.current.pointMm, maxMoveMm: 400
        });
        pickRef.current = cycle;
        setCandidateInfo({index: cycle.index, total: cycle.total});
        if (!cycle.selected) return;
        if (cycle.selected.kind === 'camera') onCameraSelect?.(cycle.selected.id);
        else onSelect?.({kind: cycle.selected.kind, id: cycle.selected.id});
        return;
      }
      if (event.key === 'Escape') {
        setPendingWall(null);
        setBatch(null);
        setBox(null);
        setGhost(null);
        setNote(null);
        pickRef.current = null;
      }
    };
    const onKeyUp = (event) => {
      if (event.code === 'Space') spaceRef.current = false;
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
    };
  }, [fitView, onSelect, onCameraSelect, setBox, setGhost]);

  useEffect(() => () => {
    if (rafRef.current) cancelAnimationFrame(rafRef.current);
  }, []);

  const applyBatchDemolish = () => {
    if (!batch?.handles?.length) return;
    mutate((payload) => withWallDemolitions(payload, batch.handles, batchBasis));
    setNote({tone: 'ok', text: `已批量标记 ${batch.handles.length} 面隔墙拆除`});
    setBatch(null);
    setBatchBasis('');
  };

  const cursor = tool === 'select'
    ? 'default'
    : tool === 'demolish' ? 'crosshair'
      : tool === 'newwall' ? 'crosshair' : 'copy';

  return (
    <PlanCanvas view={view} compact={compact} cursor={cursor} stageRef={stageRef} baseRef={baseRef}
      layerRef={layerRef} onMetrics={setMetrics} onEnter={() => { insideRef.current = true; }}
      onLeave={() => { insideRef.current = false; setHover(null); }} onWheel={onWheel}
      onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp}
      onDoubleClick={fitView}>

      <PlanOverlay view={view} rect={rect} floor={floorModel} layers={layers} selection={selectionTarget}
        hover={hover} confidence={confidence} issues={issues} pulseHandles={pulseHandles} cameras={cameras}
        boxRect={boxRect} ghostRect={ghostRect} candidates={candidateInfo} tool={tool}
        hint={pendingWall ? '再点一下确定另一端 · Esc 取消' : null} onCameraSelect={onCameraSelect} />

      {!view && (
        <div style="position:absolute;inset:0;display:flex;align-items:center;justify-content:center;color:#7c786c;font-size:13px">
          这一层还没有可显示的平面数据
        </div>
      )}

      <PlanToolbar editing={editing} tool={tool} preset={preset} presets={FURNITURE_PRESETS}
        batch={batch} batchBasis={batchBasis} note={note} cadLod={cadLod} cadRaw={Boolean(layers?.cadRaw)}
        onPreset={setPreset} onBatchBasis={setBatchBasis} onApplyBatch={applyBatchDemolish}
        onCancelBatch={() => { setBatch(null); setBatchBasis(''); }} />
    </PlanCanvas>
  );
}

export default Plan2DView;
