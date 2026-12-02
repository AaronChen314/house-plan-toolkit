// 2D 精密制图平面视口：图层合成、毫米相机、点选/框选与精调动作。
// 数据全部从 props 来（标准 ViewportProps），改动一律经 onMutatePayload 写本地草稿，
// 这里不发任何写请求；坐标换算只走 canvas/camera.js，几何面积只走 domain/geometry.mjs。
import {h, Fragment} from 'preact';
import {useCallback, useEffect, useMemo, useRef, useState} from 'preact/hooks';
import {fitBox, panBy, toModel, zoomAt} from '../../canvas/camera.js';
import {underlayOverlapsBox} from '../../../../domain/underlay.mjs';
import {fileUrl, getJson} from '../../core/transport.js';
import {boxSelectPlan, cycleCandidate, hitTestPlan} from '../shared/pick.js';
import {PlanRulers, RULER_LEFT_W, RULER_TOP_H} from '../shared/rulers.jsx';
import {
  DEFAULT_DEMOLISH_BASIS,
  drawPlanLayer,
  drawUnderlayLayer,
  floorBoundsOf,
  itemBounds,
  layoutRoomLabels,
  resolveFloorModel,
  wallActionOf,
  wallVisualStyle,
  withFurnitureAddition,
  withFurnitureBounds,
  withWallAction,
  withWallAddition,
  withWallDemolitions
} from './draw.js';
import {PlanOverlay} from './overlay.jsx';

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
  projectPath,
  scheme = null,
  seq = null,
  floor = null,
  layers = {},
  model = null,
  confidence = null,
  issues = [],
  selection = null,
  editing = false,
  tool = 'select',
  pulseHandles = [],
  compact = false,
  externalCamera = null,
  locateRequest = null,
  cameras: camerasProp = null,
  onCameraChange,
  onSelect,
  onMutatePayload,
  onCursorMove,
  onCameraSelect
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

  const [rect, setRect] = useState({width: 960, height: 640});
  const [dpr, setDpr] = useState(1);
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
  const [underlay, setUnderlay] = useState(null);
  const [cadRows, setCadRows] = useState(null);
  const [cadLod, setCadLod] = useState(false);

  const controlled = !!(externalCamera && Number.isFinite(externalCamera.w) && externalCamera.w > 0);
  const view = controlled ? externalCamera : internalView;

  // 选中态两种写法都认：单个 {kind, id}，或多选目标数组 [{kind, id}]。
  const selectionTarget = Array.isArray(selection)
    ? (selection[0] || null)
    : (selection && selection.kind ? selection : null);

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
    return list.filter(cam => {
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
    if (layers?.openings === false) {
      hidden.add('door');
      hidden.add('window');
      hidden.add('openings');
    }
    return hidden;
  }, [layers]);

  const applyView = useCallback((next) => {
    if (!next) return;
    userMovedRef.current = true;
    setInternalView(next);
    onCameraChange?.(next);
  }, [onCameraChange]);

  const setBox = useCallback((next) => {
    boxRectRef.current = next;
    setBoxRect(next);
  }, []);

  const setGhost = useCallback((next) => {
    ghostRectRef.current = next;
    setGhostRect(next);
  }, []);

  // 容器尺寸：ResizeObserver 优先，取不到再退回窗口 resize。
  useEffect(() => {
    const el = stageRef.current;
    if (!el) return undefined;
    const measure = () => {
      const next = {width: Math.max(el.clientWidth, 1), height: Math.max(el.clientHeight, 1)};
      setRect(prev => (
        Math.abs(prev.width - next.width) < 0.5 && Math.abs(prev.height - next.height) < 0.5 ? prev : next
      ));
      setDpr(typeof window !== 'undefined' ? (window.devicePixelRatio || 1) : 1);
    };
    measure();
    if (typeof ResizeObserver === 'function') {
      const ro = new ResizeObserver(measure);
      ro.observe(el);
      return () => ro.disconnect();
    }
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, []);

  // 自适应全图：楼层或项目换了才自动归位，用户自己的平移缩放不会被重置。
  const contentKey = useMemo(() => [
    projectPath || '',
    scheme || '',
    seq ?? '',
    floorId,
    contentBox ? contentBox.map(v => Math.round(v)).join(',') : ''
  ].join('|'), [projectPath, scheme, seq, floorId, contentBox]);

  const fitContent = useCallback(() => {
    if (!contentBox || !rect.width) return;
    const fitted = fitBox(contentBox, rect, 0.06);
    userMovedRef.current = false;
    setInternalView(fitted);
    // 自适应结果也要告诉宿主：双视口对比靠同一个相机引用保持零延迟同步。
    onCameraChange?.(fitted);
  }, [contentBox, rect, onCameraChange]);

  const fitView = useCallback(() => {
    fitContent();
  }, [fitContent]);

  useEffect(() => {
    if (!contentBox || !rect.width) return;
    // 楼层 / 项目换了必须重新归位；只是窗口变了，用户自己调过的视角不抢回去。
    if (fittedRef.current === contentKey && userMovedRef.current) return;
    fittedRef.current = contentKey;
    fitContent();
  }, [contentBox, rect, contentKey, fitContent]);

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

  // L0 底图：默认关闭，打开后才按需取元数据与图片。
  useEffect(() => {
    if (!layers?.underlay || !projectPath) {
      setUnderlay(null);
      return undefined;
    }
    let dead = false;
    (async () => {
      try {
        const meta = await getJson(fileUrl(projectPath, 'output/cad/underlay.json'));
        const spec = meta?.underlay || meta;
        if (!spec || !(Number(spec.mmPerPx) > 0)) return;
        const image = new Image();
        await new Promise((resolve, reject) => {
          image.onload = () => resolve(true);
          image.onerror = () => reject(new Error('底图读取失败'));
          image.src = fileUrl(projectPath, 'output/cad/underlay.png');
        });
        if (!dead) {
          setUnderlay({meta: spec, image});
          if (contentBox && !underlayOverlapsBox(spec, {width: image.naturalWidth || image.width, height: image.naturalHeight || image.height}, contentBox)) {
            setNote({tone: 'warn', text: '底图坐标偏离当前图纸范围，建议重新栅格化或两点校准'});
          }
        }
      } catch {
        if (!dead) setUnderlay(null);
      }
    })();
    return () => { dead = true; };
  }, [layers?.underlay, projectPath]);

  // CAD 图元：只按可见包围盒取，单次上限 5000 条；视图停下 180ms 后才发请求。
  const cadBox = useMemo(() => {
    if (!layers?.cadRaw || !view) return '';
    return [view.x, view.y, view.x + view.w, view.y + view.h].map(value => Math.round(value)).join(',');
  }, [layers?.cadRaw, view]);

  useEffect(() => {
    if (!cadBox || !projectPath) {
      setCadRows(null);
      setCadLod(false);
      return undefined;
    }
    let dead = false;
    const timer = setTimeout(async () => {
      try {
        const url = `/api/geometry?project=${encodeURIComponent(projectPath)}&box=${encodeURIComponent(cadBox)}&limit=5000`;
        const data = await getJson(url);
        if (dead) return;
        const rows = Array.isArray(data?.rows) ? data.rows : [];
        let nodes = 0;
        for (const row of rows) nodes += Array.isArray(row?.points) ? row.points.length : 0;
        setCadRows(rows);
        setCadLod(nodes > 6000);
      } catch {
        if (!dead) {
          setCadRows(null);
          setCadLod(false);
        }
      }
    }, 180);
    return () => { dead = true; clearTimeout(timer); };
  }, [cadBox, projectPath]);

  // L1 空间构件重绘：只在相机、尺寸、模型或图层真的变了才画。
  useEffect(() => {
    const canvas = layerRef.current;
    if (!canvas || !view) return;
    const width = Math.max(1, Math.round(rect.width * dpr));
    const height = Math.max(1, Math.round(rect.height * dpr));
    if (canvas.width !== width) canvas.width = width;
    if (canvas.height !== height) canvas.height = height;
    drawPlanLayer(canvas, {
      view,
      dpr,
      floor: floorModel,
      layers,
      cadRows,
      labels: labelData,
      hover
    });
  }, [view, dpr, rect.width, rect.height, floorModel, labelData, layers, cadRows, hover]);

  useEffect(() => {
    const canvas = baseRef.current;
    if (!canvas || !view) return;
    const width = Math.max(1, Math.round(rect.width * dpr));
    const height = Math.max(1, Math.round(rect.height * dpr));
    if (canvas.width !== width) canvas.width = width;
    if (canvas.height !== height) canvas.height = height;
    const drawn = drawUnderlayLayer(canvas, {
      view,
      dpr,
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
    return toModel([event.clientX - box.left, event.clientY - box.top], view, {
      width: box.width,
      height: box.height
    });
  }, [view]);

  const hitsAt = useCallback((pointMm) => {
    const el = stageRef.current;
    const width = el?.clientWidth || rect.width;
    const scalePxPerMm = view && view.w > 0 ? width / view.w : 0.05;
    return hitTestPlan({pointMm, scalePxPerMm, floorModel, cameras, hiddenLayers});
  }, [rect.width, view, floorModel, cameras, hiddenLayers]);

  const findWall = useCallback((kind, id) => {
    const pool = kind === 'column' ? (floorModel?.columns || []) : (floorModel?.walls || []);
    return pool.find(item => String(item?.handle ?? item?.id) === String(id)) || null;
  }, [floorModel]);

  const selectAt = useCallback((pointMm, hits) => {
    hitsRef.current = hits;
    const cycle = cycleCandidate(pickRef.current, hits, Date.now(), {pointMm});
    pickRef.current = cycle;
    setCandidateInfo({index: cycle.index, total: cycle.total});
    const selected = cycle.selected;
    if (!selected) {
      onSelect?.(null);
      return;
    }
    if (selected.kind === 'camera') {
      onCameraSelect?.(selected.id);
      return;
    }
    onSelect?.({kind: selected.kind, id: selected.id});
  }, [onSelect, onCameraSelect]);

  const mutate = useCallback((updater) => {
    if (typeof onMutatePayload !== 'function') return;
    onMutatePayload(payload => updater(payload));
  }, [onMutatePayload]);

  // 只有「微调态 + 拿得到草稿写入回调」才允许改图，查看态一律只读。
  const canEdit = editing && typeof onMutatePayload === 'function';
  const blockedByReadonly = useCallback(() => {
    setNote({tone: 'warn', text: '当前是查看态：先进入微调再改图'});
  }, []);

  const toggleDemolish = useCallback((wall) => {
    const id = String(wall?.handle ?? wall?.id ?? '');
    if (!id) return;
    if (!canEdit) {
      blockedByReadonly();
      return;
    }
    const style = wallVisualStyle(wall);
    const action = wallActionOf(wall);
    const demolished = action === 'demolish';
    if (action === 'new') {
      setNote({tone: 'warn', text: '这是本稿新砌的隔墙，要取消请在改动清单里撤销这条新增'});
      return;
    }
    if (!demolished && !style.removable) {
      setNote({tone: 'warn', text: `${style.lockReason || '这面墙不能拆'}：承重墙与外墙不可拆除`});
      return;
    }
    mutate(payload => withWallAction(payload, id, demolished ? 'keep' : 'demolish', DEFAULT_DEMOLISH_BASIS));
    setNote({
      tone: demolished ? 'ok' : 'warn',
      text: demolished ? `已恢复保留「${wall.label || id}」` : `已标记拆除「${wall.label || id}」，可在右栏补一句改造说明`
    });
    onSelect?.({kind: 'wall', id});
  }, [mutate, onSelect, canEdit, blockedByReadonly]);

  const placeFurniture = useCallback((pointMm, activeTool) => {
    if (!canEdit) {
      blockedByReadonly();
      return;
    }
    if (!floorId) {
      setNote({tone: 'warn', text: '还没有确定楼层，先选一层再摆家具'});
      return;
    }
    const kindId = activeTool === 'island' ? 'island' : preset;
    const spec = FURNITURE_PRESETS.find(item => item.id === kindId) || FURNITURE_PRESETS[0];
    const cx = snapToGrid(pointMm[0]);
    const cy = snapToGrid(pointMm[1]);
    const bounds = [cx - spec.width / 2, cy - spec.depth / 2, cx + spec.width / 2, cy + spec.depth / 2];
    mutate(payload => withFurnitureAddition(payload, {
      floor: floorId,
      kind: spec.id,
      bounds,
      heightMm: spec.heightMm
    }));
    setNote({tone: 'ok', text: `已放置${spec.label}，选中后可直接拖动微调`});
  }, [floorId, preset, mutate, canEdit, blockedByReadonly]);

  const handleNewWall = useCallback((pointMm) => {
    if (!canEdit) {
      blockedByReadonly();
      return;
    }
    if (!floorId) {
      setNote({tone: 'warn', text: '还没有确定楼层，先选一层再画隔墙'});
      return;
    }
    const snapped = [snapToGrid(pointMm[0]), snapToGrid(pointMm[1])];
    if (!pendingWall) {
      setPendingWall(snapped);
      setNote({tone: 'info', text: '再点一下确定另一端，按 Esc 取消'});
      return;
    }
    const end = constrainOrtho(pendingWall, snapped);
    const length = Math.hypot(end[0] - pendingWall[0], end[1] - pendingWall[1]);
    if (length < 100) {
      setNote({tone: 'warn', text: '这一段太短了，换个位置点第二下'});
      return;
    }
    mutate(payload => withWallAddition(payload, {floor: floorId, a: pendingWall, b: end}));
    setPendingWall(null);
    setNote({tone: 'ok', text: '已新砌一段隔墙（草稿，尚未提交）'});
  }, [floorId, pendingWall, mutate, canEdit, blockedByReadonly]);

  const finalizeBox = useCallback((from, to) => {
    const result = boxSelectPlan({
      boxMm: [from[0], from[1], to[0], to[1]],
      floorModel,
      hiddenLayers,
      includeRooms: false
    });
    const items = result.items || [];
    if (!items.length) {
      onSelect?.(null);
      return;
    }
    onSelect?.({kind: 'multi', id: null, items});
    const removable = items
      .filter(item => item.kind === 'wall')
      .map(item => findWall('wall', item.id))
      .filter(wall => wall && wallVisualStyle(wall).removable);
    if (removable.length) {
      setBatch({handles: removable.map(wall => String(wall.handle ?? wall.id))});
      setBatchBasis('');
    } else {
      setBatch(null);
    }
  }, [floorModel, hiddenLayers, onSelect, findWall]);

  const onPointerDown = useCallback((event) => {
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

    if (tool === 'newwall') {
      handleNewWall(point);
      return;
    }
    if (tool === 'furniture' || tool === 'island') {
      placeFurniture(point, tool);
      return;
    }

    const hits = hitsAt(point);
    hitsRef.current = hits;

    if (tool === 'demolish') {
      const hit = hits.find(candidate => candidate.kind === 'wall' || candidate.kind === 'column');
      if (!hit) {
        setNote({tone: 'warn', text: '这里没有墙体，点墙面切换拆除 / 保留'});
        return;
      }
      const wall = findWall(hit.kind, hit.id);
      if (wall) toggleDemolish(wall);
      return;
    }

    // 点击在松开时才生效：房间面几乎铺满整张图，按下就选中会让框选永远起不来。
    dragRef.current = {mode: 'pick', start: point, hits};
  }, [view, eventPoint, tool, handleNewWall, placeFurniture, hitsAt, findWall, toggleDemolish]);

  const onPointerMove = useCallback((event) => {
    const point = eventPoint(event);
    if (!point) return;
    onCursorMove?.(point);

    const drag = dragRef.current;
    if (drag?.mode === 'pan') {
      applyView(panBy(drag.view, event.clientX - drag.client[0], event.clientY - drag.client[1], rect));
      return;
    }
    if (drag?.mode === 'box') {
      setBox([drag.start[0], drag.start[1], point[0], point[1]]);
      return;
    }
    if (drag?.mode === 'furniture') {
      const dx = point[0] - drag.start[0];
      const dy = point[1] - drag.start[1];
      setGhost([
        snapToGrid(drag.box[0] + dx),
        snapToGrid(drag.box[1] + dy),
        snapToGrid(drag.box[2] + dx),
        snapToGrid(drag.box[3] + dy)
      ]);
      return;
    }
    if (drag?.mode === 'pick') {
      const mmPerPx = view && view.w > 0 ? view.w / Math.max(rect.width, 1) : 1;
      if (Math.hypot(point[0] - drag.start[0], point[1] - drag.start[1]) / mmPerPx <= 4) return;
      const first = drag.hits?.[0];
      const selectedIsFirst = !!selectionTarget
        && String(selectionTarget.kind) === 'furniture'
        && String(selectionTarget.id) === String(first?.id);
      if (editing && first?.kind === 'furniture' && selectedIsFirst) {
        const item = (floorModel?.furniture || [])
          .find(entry => String(entry?.id ?? entry?.handle) === String(first.id));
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
  }, [eventPoint, onCursorMove, applyView, rect, setBox, setGhost, hitsAt, view, editing, floorModel, selectionTarget]);

  const onPointerUp = useCallback(() => {
    const drag = dragRef.current;
    dragRef.current = null;
    if (!drag) return;

    if (drag.mode === 'pick') {
      selectAt(drag.start, drag.hits || []);
      return;
    }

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
        mutate(payload => withFurnitureBounds(payload, drag.id, ghost));
        setNote({tone: 'ok', text: '已微调家具位置（草稿，尚未提交）'});
      }
    }
  }, [selectAt, finalizeBox, setBox, setGhost, mutate]);

  const onWheel = useCallback((event) => {
    const el = stageRef.current;
    if (!view || !el) return;
    event.preventDefault();
    const box = el.getBoundingClientRect();
    const screen = [event.clientX - box.left, event.clientY - box.top];
    const factor = event.deltaY > 0 ? 1.16 : 1 / 1.16;
    applyView(zoomAt(view, factor, screen, {width: box.width, height: box.height}, {
      minW: MIN_VIEW_W,
      maxW: MAX_VIEW_W
    }));
  }, [view, applyView]);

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
        fitView();
        return;
      }
      if (event.key === 'Tab' && pickRef.current?.pointMm) {
        event.preventDefault();
        const cycle = cycleCandidate(pickRef.current, hitsRef.current, Date.now(), {
          pointMm: pickRef.current.pointMm,
          maxMoveMm: 400
        });
        pickRef.current = cycle;
        setCandidateInfo({index: cycle.index, total: cycle.total});
        if (cycle.selected) {
          if (cycle.selected.kind === 'camera') onCameraSelect?.(cycle.selected.id);
          else onSelect?.({kind: cycle.selected.kind, id: cycle.selected.id});
        }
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

  const applyBatchDemolish = useCallback(() => {
    if (!batch?.handles?.length) return;
    mutate(payload => withWallDemolitions(payload, batch.handles, batchBasis));
    setNote({tone: 'ok', text: `已批量标记 ${batch.handles.length} 面隔墙拆除`});
    setBatch(null);
    setBatchBasis('');
  }, [batch, batchBasis, mutate]);

  const cursor = tool === 'select'
    ? (editing ? 'default' : 'default')
    : tool === 'demolish' ? 'crosshair'
      : tool === 'newwall' ? 'crosshair' : 'copy';

  const toolHint = tool === 'demolish'
    ? '点墙面切换拆除 / 保留'
    : tool === 'newwall'
      ? '点两下定出新隔墙'
      : tool === 'furniture' || tool === 'island'
        ? '点一下放家具，放完可拖动'
        : null;

  return (
    <div data-testid="plan2d-view"
      style="position:relative;width:100%;height:100%;overflow:hidden;background:#f6f4ee;font-family:inherit"
      onPointerEnter={() => { insideRef.current = true; }}
      onPointerLeave={() => { insideRef.current = false; setHover(null); }}
      onWheel={onWheel}
      onContextMenu={(event) => event.preventDefault()}>

      <PlanRulers view={view} rect={rect} compact={compact}
        mmPerPx={view ? view.w / Math.max(rect.width, 1) : null} />

      <div ref={stageRef} data-testid="plan2d-stage" tabindex="0"
        style={`position:absolute;left:${compact ? 0 : RULER_LEFT_W}px;top:${compact ? 0 : RULER_TOP_H}px;right:0;bottom:0;touch-action:none;outline:none;cursor:${cursor}`}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onDblClick={fitView}>

        <canvas ref={baseRef} aria-hidden="true"
          style="position:absolute;inset:0;width:100%;height:100%;opacity:0;pointer-events:none" />
        <canvas ref={layerRef} data-testid="plan2d-canvas"
          style="position:absolute;inset:0;width:100%;height:100%" />

        <PlanOverlay
          view={view}
          rect={rect}
          floor={floorModel}
          layers={layers}
          selection={selectionTarget}
          hover={hover}
          confidence={confidence}
          issues={issues}
          pulseHandles={pulseHandles}
          cameras={cameras}
          boxRect={boxRect}
          ghostRect={ghostRect}
          candidates={candidateInfo}
          tool={tool}
          hint={pendingWall ? '再点一下确定另一端 · Esc 取消' : null}
          onCameraSelect={onCameraSelect} />

        {!view && (
          <div style="position:absolute;inset:0;display:flex;align-items:center;justify-content:center;color:#7c786c;font-size:13px">
            这一层还没有可显示的平面数据
          </div>
        )}

        {editing && (
          <div data-testid="plan2d-edit-strip"
            style="position:absolute;left:12px;top:12px;display:flex;align-items:center;gap:8px;padding:6px 10px;background:rgba(251,250,246,0.94);border:1px solid #d5d0c2;border-radius:4px;font-size:11.5px;color:#4c5560">
            <span style="font-weight:600;color:#22303e">微调中</span>
            <span>改动只存在本地草稿</span>
            {(tool === 'furniture' || tool === 'island') && (
              <span style="display:flex;align-items:center;gap:4px">
                {FURNITURE_PRESETS.map(item => (
                  <button key={item.id} type="button"
                    onPointerDown={(event) => event.stopPropagation()}
                    onClick={() => setPreset(item.id)}
                    style={`padding:2px 7px;font-size:11px;border-radius:3px;cursor:pointer;border:1px solid ${preset === item.id ? '#1d6fa5' : '#d5d0c2'};background:${preset === item.id ? 'rgba(29,111,165,0.12)' : '#fff'};color:${preset === item.id ? '#145580' : '#4c5560'}`}>
                    {item.label}
                  </button>
                ))}
              </span>
            )}
            {toolHint && <span style="color:#8a8474">{toolHint}</span>}
          </div>
        )}

        {batch && (
          <div data-testid="plan2d-batch-bar"
            style="position:absolute;left:50%;transform:translateX(-50%);bottom:18px;display:flex;align-items:center;gap:8px;padding:8px 12px;background:rgba(251,250,246,0.97);border:1px solid #cfc7b6;border-radius:5px;box-shadow:0 6px 18px rgba(24,32,42,0.12);font-size:12px;color:#3b4550">
            <span style="font-weight:600;white-space:nowrap">已框选 {batch.handles.length} 面非承重隔墙</span>
            <input type="text" placeholder="统一填一句改造说明" value={batchBasis}
              onPointerDown={(event) => event.stopPropagation()}
              onInput={(event) => setBatchBasis(event.currentTarget.value)}
              style="width:220px;padding:4px 8px;font-size:12px;border:1px solid #d5d0c2;border-radius:3px;background:#fff" />
            <button type="button" onClick={applyBatchDemolish}
              onPointerDown={(event) => event.stopPropagation()}
              style="padding:4px 10px;font-size:12px;border-radius:3px;border:1px solid #c0392e;background:rgba(192,57,46,0.1);color:#9c2d24;cursor:pointer;white-space:nowrap">
              批量标拆除
            </button>
            <button type="button"
              onClick={() => { setBatch(null); setBatchBasis(''); }}
              onPointerDown={(event) => event.stopPropagation()}
              style="padding:4px 10px;font-size:12px;border-radius:3px;border:1px solid #d5d0c2;background:#fff;color:#5b6b7b;cursor:pointer">
              取消
            </button>
          </div>
        )}

        {note && (
          <div data-testid="plan2d-note"
            style={`position:absolute;left:12px;bottom:14px;max-width:320px;padding:6px 10px;border-radius:4px;font-size:11.5px;line-height:1.5;pointer-events:none;background:${note.tone === 'warn' ? 'rgba(192,57,46,0.10)' : note.tone === 'ok' ? 'rgba(29,111,165,0.10)' : 'rgba(24,32,42,0.86)'};border:1px solid ${note.tone === 'warn' ? 'rgba(192,57,46,0.35)' : note.tone === 'ok' ? 'rgba(29,111,165,0.3)' : 'rgba(24,32,42,0.4)'};color:${note.tone === 'warn' ? '#9c2d24' : note.tone === 'ok' ? '#145580' : '#eef2f5'}`}>
            {note.text}
          </div>
        )}

        {cadLod && layers?.cadRaw && (
          <div style={{position: 'absolute', right: '12px', top: '46px', fontSize: '10.5px', color: '#8a8474'}}>
            图元过多，已改用细框概览
          </div>
        )}
      </div>
    </div>
  );
}

export default Plan2DView;
