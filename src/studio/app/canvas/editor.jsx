// 标注画布：一个视图里完成补画、指派、标记与判无效。
// 坐标只在 camera.js 里换算；几何规则一律调 domain（吸附、门窗、墙环），不在这里重写。
import {h} from 'preact';
import {createPortal} from 'preact/compat';
import {useEffect, useMemo, useRef, useState} from 'preact/hooks';
import {fitBox, panBy, scaleLabel, toModel, zoomAt} from './camera.js';
import {fileUrl, getJson, runAction} from '../core/transport.js';
import {drawScene, pickEntity} from './render-canvas.js';
import {Overlay, wallToDraft} from './overlay.jsx';
import {Properties} from './properties.jsx';
import {QueuePanel} from './queue.jsx';
import {Layers} from './layers.jsx';
import {TOOLS, isTypingTarget, toolForKey, toolHint} from './shortcuts.js';
import {nearestWall, parseLengthMm, snapCandidates, pickSnap, constrainOrtho, applyLength, wallCenterline} from '../../../domain/snapping.mjs';
import {underlayOverlapsBox, underlayPlacement} from '../../../domain/underlay.mjs';
import {kindLabel} from '../../../contracts/components.mjs';

const ACTOR_KEY = 'space.canvas.actor.v1';
const DRAFT_SCHEMA = 'space-canvas-draft/v1';
// 取数统一走 core/transport.js，这里只留本画布专用的两个薄封装。
function loadJson(project, rel) {
  return getJson(fileUrl(project, rel));
}

// box: [minx, miny, maxx, maxy]；不传只取摘要（总数与范围）。
function loadGeometry(project, box, {limit = 3000, signal, source = 'output/cad/source.json'} = {}) {
  if (!source) return Promise.resolve({available: false, reason: '还没有图元索引：先跑 cad.inspect', rows: [], total: 0, bounds: null});
  const params = new URLSearchParams({project, path: source});
  if (box) params.set('box', box.map((v) => Math.round(v)).join(','));
  params.set('limit', String(limit));
  return getJson(`/api/geometry?${params}`, {signal});
}

const dist = (a, b) => Math.hypot(b[0] - a[0], b[1] - a[1]);

function datasetsOf(files = []) {
  return files.map(f => /^data\/datasets\/([^/]+)\/dataset\.json$/.exec(f)).filter(Boolean).map(m => m[1]);
}

function modelBounds(model, floorId) {
  const floor = (model?.floors || []).find(f => f.id === floorId) || model?.floors?.[0];
  if (!floor) return null;
  let box = null;
  const add = (p) => {
    if (!Array.isArray(p) || !Number.isFinite(p[0]) || !Number.isFinite(p[1])) return;
    box = box ? [Math.min(box[0], p[0]), Math.min(box[1], p[1]), Math.max(box[2], p[0]), Math.max(box[3], p[1])] : [p[0], p[1], p[0], p[1]];
  };
  for (const key of ['slab', 'walls', 'columns', 'outdoor']) for (const poly of floor[key] || []) for (const p of poly.outer || []) add(p);
  for (const w of floor.windowOpenings || []) for (const p of w.footprint?.outer || []) add(p);
  for (const d of floor.doors || []) for (const p of [d.hinge, d.closedEnd, d.openEnd]) add(p);
  return box;
}

function unionBox(a, b) {
  if (!a) return b || null;
  if (!b) return a;
  return [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])];
}

function rectRing([a, b]) {
  const x0 = Math.min(a[0], b[0]), x1 = Math.max(a[0], b[0]);
  const y0 = Math.min(a[1], b[1]), y1 = Math.max(a[1], b[1]);
  return [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
}

function projectOnWall(host, p) {
  const {from, to} = host;
  const dx = to[0] - from[0], dy = to[1] - from[1];
  const len2 = dx * dx + dy * dy;
  if (!len2) return [from[0], from[1]];
  const t = Math.max(0, Math.min(1, ((p[0] - from[0]) * dx + (p[1] - from[1]) * dy) / len2));
  return [Math.round((from[0] + t * dx) * 10) / 10, Math.round((from[1] + t * dy) * 10) / 10];
}

export function CanvasPanel({projectPath, project, activeDataset = '', onDatasetChange = null}) {
  const files = project?.files || [];
  const datasets = datasetsOf(files);
  const [dataset, setDataset] = useState(datasets[0] || '');
  const [model, setModel] = useState(null);
  const [floor, setFloor] = useState('');
  const [components, setComponents] = useState(null);
  const [marks, setMarks] = useState([]);
  const [queue, setQueue] = useState(null);
  const [queueLoading, setQueueLoading] = useState(false);
  const [queueError, setQueueError] = useState('');
  const [tool, setTool] = useState('select');
  const [view, setView] = useState(null);
  const [draft, setDraft] = useState([]);
  const [selection, setSelection] = useState([]);
  const [hover, setHover] = useState(null);
  const [snap, setSnap] = useState(null);
  const [rubber, setRubber] = useState(null);
  const [box, setBox] = useState(null);
  const [layers, setLayers] = useState({underlay: true, entities: true, model: true, draft: true, marks: true});
  const [opacity, setOpacity] = useState(0.35);
  const [filters, setFilters] = useState({unassignedOnly: false});
  const [geometry, setGeometry] = useState(null);
  const [underlay, setUnderlay] = useState({meta: null, image: null});
  const [underlayShift, setUnderlayShift] = useState({dx: 0, dy: 0});
  const [hiddenKinds, setHiddenKinds] = useState([]);
  const [highlightKind, setHighlightKind] = useState(null);
  const [actor, setActor] = useState(() => (typeof localStorage !== 'undefined' && localStorage.getItem(ACTOR_KEY)) || '');
  const [note, setNote] = useState('');
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [drawer, setDrawer] = useState('queue');
  const [markInput, setMarkInput] = useState(null);
  const [markNote, setMarkNote] = useState('');
  const [markBasis, setMarkBasis] = useState('');
  const [markGuess, setMarkGuess] = useState('');
  const [rubberInput, setRubberInput] = useState(null);
  const [thickness, setThickness] = useState(200);
  const [mousePoint, setMousePoint] = useState(null);
  const [drawerHost, setDrawerHost] = useState(null);
  const syncedDatasetRef = useRef('');

  const stageRef = useRef(null);
  const canvasRef = useRef(null);
  const sizeRef = useRef({width: 800, height: 520});
  const dragRef = useRef(null);
  const rubberRef = useRef(null);
  const boxRef = useRef(null);
  const pastRef = useRef([]);
  const futureRef = useRef([]);
  const draftKeyRef = useRef('');
  const idRef = useRef(0);
  const geometryAbort = useRef(null);
  const spaceRef = useRef(false);

  const hasDataset = datasets.length > 0;
  // 老项目的图元索引可能在 output/cad/source/source.json：从项目文件里挑一个。
  const sourceRel = useMemo(() => {
    const list = files || [];
    return list.find(f => f === 'output/cad/source.json')
      || list.find(f => /^output\/.*source\.json$/.test(f))
      || '';
  }, [files.join(',')]);
  const floorId = floor || model?.floors?.[0]?.id || '';
  const floorObj = (model?.floors || []).find(f => f.id === floorId) || model?.floors?.[0] || null;
  const snapRadiusMm = view ? 10 * view.w / Math.max(sizeRef.current.width, 1) : 200;
  const contentBox = useMemo(() => unionBox(modelBounds(model, floorId), geometry?.bounds), [model, floorId, geometry]);
  const contentW = contentBox ? contentBox[2] - contentBox[0] : 0;
  const lost = !!(view && contentBox && (view.x > contentBox[2] || view.x + view.w < contentBox[0]
    || view.y > contentBox[3] || view.y + view.h < contentBox[1] || view.w > contentW * 2.5));

  useEffect(() => {
    if (!datasets.length) return;
    if (!dataset || !datasets.includes(dataset)) setDataset(datasets[0]);
  }, [datasets.join(',')]);

  // 外层 BaselineMode 的底图路由是唯一真相：路由里的 dataset 变了，画布内部状态跟上。
  // 只在 activeDataset 本身变化时同步，画布内下拉框选的值不会被下一次渲染抹掉。
  useEffect(() => {
    if (!activeDataset || activeDataset === syncedDatasetRef.current) return;
    syncedDatasetRef.current = activeDataset;
    if (datasets.includes(activeDataset)) setDataset(activeDataset);
  }, [activeDataset, datasets.join(',')]);

  // 模型与构件类别
  useEffect(() => {
    if (!dataset) { setModel(null); return; }
    let dead = false;
    loadJson(projectPath, `data/datasets/${dataset}/model.json`).then(m => {
      if (dead) return;
      setModel(m);
      setFloor(m?.floors?.[0]?.id || '');
      setView(null);
    }).catch(e => !dead && setError(e.message));
    return () => { dead = true; };
  }, [dataset, projectPath]);

  // 构件类别与标注跟数据集无关：没有数据集也能看图元、指派类别。
  useEffect(() => {
    let dead = false;
    loadJson(projectPath, 'data/cad/components.json')
      .then(c => !dead && setComponents(c || {kinds: {}, assignments: {}}))
      .catch(() => !dead && setComponents({kinds: {}, assignments: {}}));
    return () => { dead = true; };
  }, [projectPath]);

  useEffect(() => {
    if (!files.includes('output/cad/underlay.json')) { setUnderlay({meta: null, image: null}); return; }
    let dead = false;
    loadJson(projectPath, 'output/cad/underlay.json').then(meta => {
      if (dead || !meta?.file) return;
      const img = new window.Image();
      img.onload = () => !dead && setUnderlay({meta, image: img});
      img.onerror = () => !dead && setUnderlay({meta: null, image: null});
      img.src = fileUrl(projectPath, meta.file);
    }).catch(() => !dead && setUnderlay({meta: null, image: null}));
    return () => { dead = true; };
  }, [projectPath, files.join(',')]);

  useEffect(() => { setUnderlayShift({dx: 0, dy: 0}); }, [underlay.meta?.file]);

  // 五区工作台里，右栏 InspectorPane 提供全局唯一的检视插槽；插槽会随右栏折叠出现/消失，
  // 所以跟着 DOM 同步，画布自己只负责把抽屉挂过去。
  useEffect(() => {
    const sync = () => {
      const host = document.getElementById('studio-baseline-inspector-slot');
      setDrawerHost(prev => (prev === host ? prev : host));
    };
    sync();
    const observer = new MutationObserver(sync);
    observer.observe(document.body, {childList: true, subtree: true});
    return () => observer.disconnect();
  }, []);

  // 首次进入：用模型 + 图元范围拟合视图
  useEffect(() => {
    if (view) return;
    let dead = false;
    const measure = () => {
      const rect = stageRef.current?.getBoundingClientRect();
      if (rect && rect.width >= 120 && rect.height >= 120) sizeRef.current = {width: rect.width, height: rect.height};
      return sizeRef.current;
    };
    loadGeometry(projectPath, null, {source: sourceRel}).then(g => {
      if (dead) return;
      const box = unionBox(modelBounds(model, floorId), g.bounds) || [0, 0, 10000, 10000];
      setView(fitBox(box, measure()));
    }).catch(() => !dead && setView(fitBox(modelBounds(model, floorId) || [0, 0, 10000, 10000], measure())));
    return () => { dead = true; };
  }, [model, view, floorId, projectPath, sourceRel]);

  // 视口取数：缩放/平移后补拉当前范围的折线
  useEffect(() => {
    if (!view) return;
    const timer = setTimeout(() => {
      geometryAbort.current?.abort();
      const ac = new AbortController();
      geometryAbort.current = ac;
      loadGeometry(projectPath, [view.x, view.y, view.x + view.w, view.y + view.h], {signal: ac.signal, source: sourceRel})
        .then(g => setGeometry(g))
        .catch(e => { if (e.name !== 'AbortError') setQueueError(e.message); });
    }, 120);
    return () => clearTimeout(timer);
  }, [view?.x, view?.y, view?.w, view?.h, projectPath, sourceRel]);

  // 画布尺寸变化：重算视图比例，不改变中心
  useEffect(() => {
    const el = stageRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => {
      const rect = el.getBoundingClientRect();
      const w = Math.max(rect.width, 1);
      const h = Math.max(rect.height, 1);
      // 布局切换时容器会短暂塌缩到 0/1px：既不能拿它算视图，也不能写进 sizeRef，
      // 否则下一次重绘会把画布缩成 1px。
      if (w < 120 || h < 120) return;
      const prev = sizeRef.current;
      sizeRef.current = {width: w, height: h};
      // 窗口大小变化时保持 mm/像素不变：能看到更多/更少，但不缩放图纸本身。
      setView(v => {
        if (!v) return v;
        const mmPerPx = v.w / prev.width;
        const w2 = mmPerPx * w;
        const h2 = mmPerPx * h;
        const cx = v.x + v.w / 2;
        const cy = v.y + v.h / 2;
        return {x: cx - w2 / 2, y: cy - h2 / 2, w: w2, h: h2};
      });
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // 草稿：按 项目 + 数据集 + 楼层 存本地，刷新不丢
  useEffect(() => {
    if (!dataset || !floorId) return;
    const key = `${projectPath}|${dataset}|${floorId}`;
    if (draftKeyRef.current === key) return;
    draftKeyRef.current = key;
    try {
      const raw = localStorage.getItem(draftStorageKey());
      const saved = raw ? JSON.parse(raw) : null;
      setDraft(saved?.schema === DRAFT_SCHEMA && Array.isArray(saved.items) ? saved.items.map(normalizeDraft).filter(Boolean) : []);
      pastRef.current = [];
      futureRef.current = [];
    } catch { setDraft([]); }
  }, [dataset, floorId, projectPath]);

  useEffect(() => {
    if (!dataset || !floorId) return;
    const timer = setTimeout(() => {
      try {
        localStorage.setItem(draftStorageKey(), JSON.stringify({schema: DRAFT_SCHEMA, savedAt: new Date().toISOString(), items: draft, view}));
      } catch {}
    }, 300);
    return () => clearTimeout(timer);
  }, [draft, view, dataset, floorId, projectPath]);

  function draftStorageKey() {
    return `space.canvas.draft.v1:${project?.project?.id || 'project'}:${dataset}:${floorId}`;
  }

  // 队列与标记
  useEffect(() => {
    if (!dataset) { setQueue(null); setMarks([]); return; }
    refreshQueue();
  }, [dataset, projectPath]);

  async function refreshQueue() {
    if (!dataset) return;
    setQueueLoading(true); setQueueError('');
    try {
      const r = await runAction(projectPath, 'annotation.queue', {dataset, floor: floorId || undefined});
      setQueue(r.data);
      setMarks(r.data?.marks || []);
    } catch (e) { setQueueError(e.message); }
    finally { setQueueLoading(false); }
  }

  async function reloadModel() {
    const m = await loadJson(projectPath, `data/datasets/${dataset}/model.json`);
    if (m) { setModel(m); if (!m.floors?.some(f => f.id === floorId)) setFloor(m.floors?.[0]?.id || ''); }
  }

  async function reloadComponents() {
    const c = await loadJson(projectPath, 'data/cad/components.json');
    setComponents(c || {kinds: {}, assignments: {}});
  }

  // ---------- 草稿操作（快照撤销） ----------
  function commitDraft(updater) {
    setDraft(prev => {
      pastRef.current = [...pastRef.current.slice(-49), prev];
      futureRef.current = [];
      return typeof updater === 'function' ? updater(prev) : updater;
    });
  }
  function undo() {
    setDraft(prev => {
      const past = pastRef.current;
      if (!past.length) return prev;
      futureRef.current = [prev, ...futureRef.current.slice(0, 49)];
      const last = past[past.length - 1];
      pastRef.current = past.slice(0, -1);
      return last;
    });
  }
  function redo() {
    setDraft(prev => {
      const future = futureRef.current;
      if (!future.length) return prev;
      pastRef.current = [...pastRef.current.slice(-49), prev];
      const next = future[0];
      futureRef.current = future.slice(1);
      return next;
    });
  }
  function pushItem(item) {
    commitDraft(prev => [...prev, {...item, id: item.id || `d${++idRef.current}`}]);
  }
  function updateDraftItem(id, patch) {
    commitDraft(prev => prev.map(d => (d.id === id ? {...d, ...patch} : d)));
  }

  // 指针事件在一个渲染帧里可能连发多次（双击、快速连点），state 还没更新完就又被读到。
  // 交互态因此同时存一份 ref：事件处理器只信 ref，渲染只信 state。
  function setRubberBoth(next) {
    const value = typeof next === 'function' ? next(rubberRef.current) : next;
    rubberRef.current = value;
    setRubber(value);
  }
  function setBoxBoth(next) {
    const value = typeof next === 'function' ? next(boxRef.current) : next;
    boxRef.current = value;
    setBox(value);
  }

  // ---------- 吸附 ----------
  const placedUnderlay = useMemo(() => {
    if (!underlay.meta) return underlay;
    return {
      ...underlay,
      meta: {
        ...underlay.meta,
        origin: [(underlay.meta.origin?.[0] || 0) + underlayShift.dx, (underlay.meta.origin?.[1] || 0) + underlayShift.dy]
      }
    };
  }, [underlay, underlayShift]);

  const underlayMismatch = useMemo(() => {
    if (!layers.underlay || !placedUnderlay.meta || !placedUnderlay.image || !contentBox) return false;
    return !underlayOverlapsBox(
      placedUnderlay.meta,
      {width: placedUnderlay.image.naturalWidth, height: placedUnderlay.image.naturalHeight},
      contentBox
    );
  }, [layers.underlay, placedUnderlay, contentBox]);

  function alignUnderlay() {
    if (!underlay.meta || !underlay.image) { setError('还没有底图：先运行 cad.raster'); return; }
    if (!contentBox) { setError('还没有图元范围可对齐'); return; }
    const placement = underlayPlacement(underlay.meta, {width: underlay.image.naturalWidth, height: underlay.image.naturalHeight});
    if (!placement) return;
    const xs = placement.corners.map(c => c[0]);
    const ys = placement.corners.map(c => c[1]);
    const cx = (Math.min(...xs) + Math.max(...xs)) / 2;
    const cy = (Math.min(...ys) + Math.max(...ys)) / 2;
    const gx = (contentBox[0] + contentBox[2]) / 2;
    const gy = (contentBox[1] + contentBox[3]) / 2;
    setUnderlayShift(prev => ({dx: prev.dx + gx - cx, dy: prev.dy + gy - cy}));
    setMessage('底图已按图元范围对齐（只影响显示，不改项目数据）');
  }

  const visibleRows = useMemo(() => {
    const hidden = new Set(hiddenKinds);
    return (geometry?.rows || []).filter(e => {
      const kind = components?.assignments?.[e.id]?.kind || 'unassigned';
      if (hidden.has(kind)) return false;
      if (filters.unassignedOnly && kind !== 'unassigned') return false;
      return true;
    });
  }, [geometry?.rows, components, hiddenKinds, filters.unassignedOnly]);

  const snapEntities = useMemo(() => {
    const out = [];
    for (const e of visibleRows) out.push({id: e.id, handle: e.handle, kind: 'entity', points: e.points || []});
    for (const w of floorObj?.walls || []) {
      const center = wallCenterlineSafe(w);
      if (center) out.push({id: w.handle, handle: w.handle, kind: 'wall', points: [center.from, center.to]});
    }
    for (const d of draft) {
      if (d.from && d.to) out.push({id: d.id, handle: null, kind: 'draft', points: [d.from, d.to]});
      if (d.ring) out.push({id: d.id, handle: null, kind: 'draft', points: d.ring});
    }
    return out;
  }, [visibleRows, floorObj?.walls, draft]);

  function snapped(p, {shift = false, alt = false} = {}) {
    if (alt) return {point: p, snap: null};
    const candidates = snapCandidates({entities: snapEntities, point: p, radiusMm: snapRadiusMm, lastPoint: rubber?.from || null, gridMm: 0});
    const best = pickSnap(candidates);
    if (!best) return {point: p, snap: null};
    const point = shift ? constrainOrtho(rubber?.from || p, best.point) : best.point;
    return {point, snap: best};
  }

  function rectOf() {
    return stageRef.current?.getBoundingClientRect() || {width: sizeRef.current.width, height: sizeRef.current.height, left: 0, top: 0};
  }
  function modelPoint(e) {
    const r = rectOf();
    return toModel([e.clientX - r.left, e.clientY - r.top], view, r);
  }

  // ---------- 指针 ----------
  function onPointerDown(e) {
    if (!view) return;
    if (e.button === 1 || e.button === 2 || spaceRef.current) {
      dragRef.current = {type: 'pan', start: [e.clientX, e.clientY], view};
      e.currentTarget.setPointerCapture?.(e.pointerId);
      return;
    }
    const p = modelPoint(e);
    if (tool === 'select') {
      dragRef.current = {type: 'box'};
      setBoxBoth({from: p, to: p});
      return;
    }
    if (tool === 'invalid') {
      const hit = pickEntity(visibleRows, p, snapRadiusMm * 1.5);
      if (hit) { setSelection([{type: 'entity', id: hit.id}]); setMessage('图元请用右侧「指派 / 忽略」处理；判无效只作用于模型构件。'); }
      return;
    }
    if (tool === 'wall') {
      const {point} = snapped(p, {shift: e.shiftKey, alt: e.altKey});
      const rb = rubberRef.current;
      if (!rb || rb.kind !== 'wall') {
        setRubberBoth({kind: 'wall', from: point, to: point, thicknessMm: thickness});
      } else {
        if (dist(rb.from, point) >= 1) {
          pushItem({kind: 'wall', from: rb.from, to: point, thicknessMm: rb.thicknessMm});
          setRubberBoth({kind: 'wall', from: point, to: point, thicknessMm: rb.thicknessMm});
        }
      }
      return;
    }
    if (tool === 'rect' || tool === 'mark') {
      const {point} = snapped(p, {shift: e.shiftKey, alt: e.altKey});
      setRubberBoth({kind: tool, from: point, to: point});
      return;
    }
    if (tool === 'polygon') {
      const {point} = snapped(p, {shift: e.shiftKey, alt: e.altKey});
      const poly = rubberRef.current;
      if (!poly || poly.kind !== 'polygon') setRubberBoth({kind: 'polygon', points: [point], to: point});
      else setRubberBoth({...poly, points: [...poly.points, point], to: point});
      return;
    }
    if (tool === 'door' || tool === 'window') {
      const host = nearestWall(floorObj, p, snapRadiusMm * 1.6);
      if (!host) { setMessage('先靠近一段墙再放门 / 窗'); return; }
      const from = projectOnWall(host, p);
      setRubberBoth({kind: 'opening', mode: tool, host, from, to: from, thicknessMm: host.thicknessMm});
    }
  }

  function onPointerMove(e) {
    if (!view) return;
    const drag = dragRef.current;
    if (drag?.type === 'pan') {
      const r = rectOf();
      setView(panBy(drag.view, e.clientX - drag.start[0], e.clientY - drag.start[1], r));
      return;
    }
    const p = modelPoint(e);
    const {point, snap: best} = snapped(p, {shift: e.shiftKey, alt: e.altKey});
    setSnap(best ? {...best, point} : null);
    if (drag?.type === 'box') { setBoxBoth(b => (b ? {...b, to: p} : b)); return; }
    setMousePoint(p);
    const rb = rubberRef.current;
    if (!rb) return;
    if (rb.kind === 'opening') {
      setRubberBoth({...rb, to: projectOnWall(rb.host, p)});
      return;
    }
    setRubberBoth({...rb, to: point});
  }

  function onPointerUp() {
    const drag = dragRef.current;
    dragRef.current = null;
    if (drag?.type === 'pan') return;
    if (boxRef.current) {
      finishBox(boxRef.current);
      setBoxBoth(null);
      return;
    }
    const rb = rubberRef.current;
    if (!rb) return;
    if (rb.kind === 'rect') {
      const [a, b] = [rubber.from, rubber.to];
      if (Math.abs(b[0] - a[0]) >= 1 && Math.abs(b[1] - a[1]) >= 1) {
        const item = {kind: 'column', ring: rectRing([a, b]), id: `d${++idRef.current}`};
        pushItem(item);
        setSelection([{type: 'draft', id: item.id}]);
        setDrawer('properties');
      }
      setRubberBoth(null);
      return;
    }
    if (rb.kind === 'opening') {
      commitOpening(rb);
      setRubberBoth(null);
      return;
    }
    if (rb.kind === 'mark') {
      const ring = rectRing([rb.from, rb.to]);
      if (Math.abs(rb.to[0] - rb.from[0]) < 1 || Math.abs(rb.to[1] - rb.from[1]) < 1) {
        setRubberBoth(null);
        setMessage('标记范围太小：拖一个框住看不懂的地方');
        return;
      }
      setMarkInput({ring});
      setDrawer('properties');
      setRubberBoth(null);
    }
  }

  function finishBox(sel) {
    // 单击（框几乎为零）按最近的线命中，不要用包围盒相交——复杂平面会把整片墙选中。
    const dx = Math.abs(sel.to[0] - sel.from[0]);
    const dy = Math.abs(sel.to[1] - sel.from[1]);
    if (dx < snapRadiusMm && dy < snapRadiusMm) {
      const hit = pickEntity(visibleRows, sel.from, snapRadiusMm * 1.2);
      if (hit) {
        setSelection([{type: 'entity', id: hit.id}]);
        setDrawer('properties');
      } else {
        setSelection([]);
      }
      return;
    }
    const [x0, y0, x1, y1] = [Math.min(sel.from[0], sel.to[0]), Math.min(sel.from[1], sel.to[1]), Math.max(sel.from[0], sel.to[0]), Math.max(sel.from[1], sel.to[1])];
    const picked = [];
    for (const e of visibleRows) {
      if (e.minx == null) continue;
      if (e.maxx >= x0 && e.minx <= x1 && e.maxy >= y0 && e.miny <= y1) picked.push({type: 'entity', id: e.id});
    }
    for (const w of floorObj?.walls || []) {
      const ring = w.polygon?.outer || [];
      if (ring.some(p => p[0] >= x0 && p[0] <= x1 && p[1] >= y0 && p[1] <= y1)) picked.push({type: 'model', id: w.handle});
    }
    setSelection(picked.slice(0, 200));
    if (picked.length) setDrawer('properties');
  }

  function commitOpening(o) {
    const width = dist(o.from, o.to);
    let [from, to] = [o.from, o.to];
    if (width < 300) {
      const mid = o.from;
      const ux = (o.host.to[0] - o.host.from[0]) / Math.max(dist(o.host.from, o.host.to), 1);
      const uy = (o.host.to[1] - o.host.from[1]) / Math.max(dist(o.host.from, o.host.to), 1);
      const half = (o.mode === 'door' ? 900 : 1500) / 2;
      from = [mid[0] - ux * half, mid[1] - uy * half];
      to = [mid[0] + ux * half, mid[1] + uy * half];
    }
    const item = o.mode === 'door'
      ? {kind: 'door', doorType: 'swing', from, to, thicknessMm: o.thicknessMm || thickness, heightMm: 2100, hinge: 'left', openDirection: 'in', host: o.host.wall?.handle}
      : {kind: 'window', from, to, thicknessMm: o.thicknessMm, sillMm: 900, headMm: 2100, host: o.host.wall?.handle};
    item.id = `d${++idRef.current}`;
    pushItem(item);
    setSelection([{type: 'draft', id: item.id}]);
    setDrawer('properties');
  }

  // 拖动端点 / 顶点：一个 pointermove 周期内只更新草稿，不写盘
  function onHandleDown(item, spec) {
    const move = (ev) => {
      const p = modelPoint(ev);
      const {point} = snapped(p, {shift: ev.shiftKey, alt: ev.altKey});
      if (spec.kind === 'end') updateDraftItem(item.id, {[spec.key]: point});
      else if (spec.kind === 'vertex') updateDraftItem(item.id, {ring: item.ring.map((v, i) => (i === spec.index ? point : v))});
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  }

  // ---------- 键盘 ----------
  useEffect(() => {
    const down = (e) => {
      if (e.key === ' ' && !isTypingTarget(e.target)) spaceRef.current = true;
      if (isTypingTarget(e.target)) return;
      handleKey(e);
    };
    const up = (e) => { if (e.key === ' ') spaceRef.current = false; };
    window.addEventListener('keydown', down);
    window.addEventListener('keyup', up);
    return () => { window.removeEventListener('keydown', down); window.removeEventListener('keyup', up); };
  }, [tool, rubber, selection, draft, markInput, actor, note]);

  function handleKey(e) {
    const mod = e.metaKey || e.ctrlKey;
    if (mod && e.key.toLowerCase() === 's') { e.preventDefault(); save(); return; }
    if (mod && e.key.toLowerCase() === 'z') { e.preventDefault(); e.shiftKey ? redo() : undo(); return; }
    if (mod && e.key.toLowerCase() === 'y') { e.preventDefault(); redo(); return; }
    if (e.key === 'Escape') {
      e.preventDefault();
      if (markInput) { setMarkInput(null); return; }
      if (rubber) { setRubberBoth(null); return; }
      if (selection.length) { setSelection([]); return; }
      if (tool !== 'select') setTool('select');
      return;
    }
    if (e.key === 'Enter') {
      if (markInput) { e.preventDefault(); saveMark(); return; }
      if (rubberRef.current?.kind === 'wall') { setRubberBoth(null); return; }
      if (rubberRef.current?.kind === 'polygon') { closePolygon(); return; }
      return;
    }
    if (e.key === 'Delete' || e.key === 'Backspace') {
      if (isTypingTarget(e.target)) return;
      if (selection.length) {
        e.preventDefault();
        // 只选到 CAD 图元时不能删：图元是只读事实，要改就「判为无效 / 忽略」。
        const onlyEntities = selection.every(s => s.type === 'entity');
        if (onlyEntities) setError('CAD 原图元不可删除，可在右侧点「忽略」把它排除；要改构件请先指派类别。');
        else deleteSelection();
      }
      return;
    }
    if (e.key === 'F' && !mod) { fitAll(); return; }
    if (e.key === '1' && !mod) { fitAll(); return; }
    if (e.key === 'Tab' && rubberRef.current) { e.preventDefault(); setRubberInput(''); return; }
    if (/^[0-9.]$/.test(e.key) && rubberRef.current) { setRubberInput((rubberInput || '') + e.key); return; }
    const t = toolForKey(e.key);
    if (t && !mod) { setTool(t); setRubberBoth(null); setRubberInput(null); }
  }

  function closePolygon() {
    const rb = rubberRef.current;
    if (!rb || rb.kind !== 'polygon') return;
    const ring = [...rb.points];
    if (ring.length >= 3) pushItem({kind: 'column', ring});
    setRubberBoth(null);
  }

  function fitAll() {
    const box = unionBox(modelBounds(model, floorId), geometry?.bounds) || [0, 0, 10000, 10000];
    setView(fitBox(box, rectOf()));
  }

  function deleteSelection() {
    const draftIds = selection.filter(s => s.type === 'draft').map(s => s.id);
    const modelIds = selection.filter(s => s.type === 'model').map(s => s.id);
    if (draftIds.length) commitDraft(prev => prev.filter(d => !draftIds.includes(d.id)));
    const extra = [];
    for (const id of modelIds) {
      const entity = findModel(id);
      if (!entity) continue;
      if (entity.provenance === 'manual') extra.push({kind: 'remove', handle: id, reason: '画错了 / 已不存在'});
      else extra.push({kind: 'invalid', handle: id, reason: '识别错误 / 图上不存在'});
    }
    if (extra.length) commitDraft(prev => [...prev, ...extra.map(x => ({...x, id: `d${++idRef.current}`}))]);
    setSelection([]);
  }

  function findModel(id) {
    for (const f of model?.floors || []) {
      for (const w of f.walls || []) if ((w.handle || w.id) === id) return {kind: 'wall', ...w, provenance: w.provenance};
      for (const c of f.columns || []) if ((c.handle || c.id) === id) return {kind: 'column', ...c, provenance: c.provenance};
      for (const d of f.doors || []) if (d.id === id) return {kind: 'door', ...d};
      for (const w of f.windowOpenings || []) if (w.id === id) return {kind: 'window', ...w};
    }
    return null;
  }

  // ---------- 保存 ----------
  function toTraceItem(d, basisText) {
    const common = basisText ? {basis: basisText} : {};
    switch (d.kind) {
      case 'wall': return {kind: 'wall', from: d.from, to: d.to, thicknessMm: Number(d.thicknessMm) || 200, ...(d.replaceHandle ? {replaceHandle: d.replaceHandle} : {}), ...common};
      case 'column': return {kind: 'column', polygon: d.ring, ...(d.replaceHandle ? {replaceHandle: d.replaceHandle} : {}), ...common};
      case 'door': return {kind: 'door', doorType: d.doorType || 'swing', from: d.from, to: d.to, thicknessMm: Number(d.thicknessMm) || 200, heightMm: Number(d.heightMm) || 2100, ...(d.doorType === 'sliding' ? {} : {hinge: d.hinge || 'left', openDirection: d.openDirection || 'in'}), ...(d.replaceHandle ? {replaceHandle: d.replaceHandle} : {}), ...common};
      case 'window': return {kind: 'window', from: d.from, to: d.to, thicknessMm: Number(d.thicknessMm) || 200, sillMm: Number(d.sillMm) || 900, headMm: Number(d.headMm) || 2100, ...(d.replaceHandle ? {replaceHandle: d.replaceHandle} : {}), ...common};
      case 'invalid': return {kind: 'invalid', handle: d.handle, reason: d.reason || '人工判为无效'};
      case 'remove': return {kind: 'remove', handle: d.handle, reason: d.reason || '人工删除'};
      default: return null;
    }
  }

  async function save() {
    if (!dataset) { setError('还没有数据集：先运行 space dataset build'); return; }
    if (!draft.length) { setMessage('没有草稿可保存'); return; }
    if (!actor.trim()) { setError('先填操作者：人工改动要能追溯'); return; }
    setBusy(true); setError(''); setMessage('');
    try {
      localStorage.setItem(ACTOR_KEY, actor.trim());
      const items = draft.map(d => toTraceItem(d, note.trim())).filter(Boolean);
      const r = await runAction(projectPath, 'annotation.trace', {dataset, floor: floorId, items, actor: actor.trim(), note: note.trim()});
      setMessage(r.summary);
      setDraft([]); pastRef.current = []; futureRef.current = [];
      setSelection([]); setRubberBoth(null);
      await reloadModel();
      await refreshQueue();
    } catch (e) {
      setError(e.code === 'E_STORE_CONFLICT' ? '保存冲突：文件已被外部修改，草稿已保留。可重新载入后再保存。' : e.message);
    } finally { setBusy(false); }
  }

  async function saveMark() {
    if (!markInput) return;
    if (!dataset) { setError('还没有数据集：先运行 space dataset build'); return; }
    if (!actor.trim()) { setError('先填操作者'); return; }
    const text = (markNote || '').trim();
    if (!text) { setError('写一句"这里是什么"再保存'); return; }
    setBusy(true); setError('');
    try {
      const r = await runAction(projectPath, 'annotation.mark', {
        dataset, action: 'add',
        marks: [{floor: floorId, shape: {kind: 'rect', ring: markInput.ring}, note: text, guess: markGuess ? {kind: markGuess, label: ''} : null}],
        actor: actor.trim(), basis: (markBasis || '').trim() || text
      });
      setMessage(r.summary);
      setMarkInput(null); setMarkNote(''); setMarkBasis(''); setMarkGuess('');
      setDrawer('queue');
      await refreshQueue();
    } catch (e) { setError(e.message); }
    finally { setBusy(false); }
  }

  // ---------- 队列动作 ----------
  async function assignEntities(ids, kind, basis) {
    setBusy(true); setError('');
    try {
      const assignments = Object.fromEntries(ids.map(id => [id, kind]));
      const r = await runAction(projectPath, 'annotation.assign', {dataset, assignments, basis, actor: actor.trim() || 'studio'});
      setMessage(r.summary);
      await reloadComponents();
      await refreshQueue();
    } catch (e) { setError(e.message); }
    finally { setBusy(false); }
  }

  async function resolveMark(mark, {action, basis}) {
    setBusy(true); setError('');
    try {
      const targets = [];
      const r = await runAction(projectPath, 'annotation.mark', {
        dataset, action: action === 'dismiss' ? 'dismiss' : 'resolve', marks: [{id: mark.id, action, targets, note: action === 'dismiss' ? basis : ''}], actor: actor.trim() || 'studio', basis
      });
      setMessage(r.summary);
      await refreshQueue();
      await reloadModel();
    } catch (e) { setError(e.message); }
    finally { setBusy(false); }
  }

  function locate(item) {
    if (!item.bbox) return;
    setView(fitBox(item.bbox, rectOf(), 0.45));
    if (item.handles?.length) setHover({kind: item.source, at: [item.bbox[0], item.bbox[3]], label: item.handles[0]});
  }

  // ---------- 渲染 ----------
  useEffect(() => {
    if (!view || !canvasRef.current) return;
    const canvas = canvasRef.current;
    canvas.dataset.draws = String((Number(canvas.dataset.draws) || 0) + 1);
    canvas.dataset.size = `${sizeRef.current.width}x${sizeRef.current.height}`;
    if (sizeRef.current.width < 120 || sizeRef.current.height < 120) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(sizeRef.current.width * dpr);
    canvas.height = Math.round(sizeRef.current.height * dpr);
    canvas.style.width = `${sizeRef.current.width}px`;
    canvas.style.height = `${sizeRef.current.height}px`;
    drawScene(canvas, {
      view, dpr, underlay: placedUnderlay, entities: visibleRows, components, layers,
      truncated: geometry?.truncated, highlightKind
    });
  }, [view, geometry, components, placedUnderlay, layers, visibleRows, highlightKind]);

  useEffect(() => () => geometryAbort.current?.abort(), []);

  const selectedEntity = useMemo(() => {
    const sel = selection.find(s => s.type === 'entity');
    return sel ? (geometry?.rows || []).find(e => e.id === sel.id) || null : null;
  }, [selection, geometry]);

  const toolInfo = TOOLS.find(t => t.id === tool);
  const draftDirty = draft.length > 0;

  const drawerElement = (
        <div class="canvas-drawer" key="drawer">
          <div class="drawer-tabs">
            <button class={drawer === 'properties' ? 'active' : ''} onClick={() => setDrawer('properties')}>属性</button>
            <button class={drawer === 'queue' ? 'active' : ''} onClick={() => setDrawer('queue')}>{hasDataset ? `未识别 ${queue?.counts?.total || 0}` : '未识别'}</button>
            <button class={drawer === 'layers' ? 'active' : ''} onClick={() => setDrawer('layers')}>图层</button>
          </div>
          <div class="drawer-body">
            {drawer === 'properties' && (
              <Properties
                selection={selection} draft={draft} marks={marks} model={model} selectedEntity={selectedEntity} components={components} busy={busy}
                onUpdateDraft={updateDraftItem}
                onDelete={deleteSelection}
                onConvertToDraft={(entity) => {
                  const draftWall = wallToDraft(entity);
                  if (!draftWall) { setError('这面墙没有可用的中心线，无法编辑'); return; }
                  commitDraft(prev => [...prev, {...draftWall, id: `d${++idRef.current}`}]);
                  setSelection([]);
                  setMessage('已转成草稿：改完保存会替换原构件。');
                }}
                onAssignEntity={assignEntities}
                onMarkResolve={resolveMark}
              />
            )}
            {drawer === 'queue' && !hasDataset && (
              <p class="canvas-hint">还没有数据集。未识别清单要先运行 <code>space dataset build</code>；现在可以点图元，在「属性」里指派类别。</p>
            )}
            {drawer === 'queue' && hasDataset && (
              <QueuePanel
                queue={queue} loading={queueLoading} error={queueError} components={components} busy={busy}
                onLocate={locate}
                onAssign={assignEntities}
                onSelectModel={(id) => { setSelection([{type: 'model', id}]); setDrawer('properties'); }}
                onInvalidModel={(id) => { commitDraft(prev => [...prev, {id: `d${++idRef.current}`, kind: 'invalid', handle: id, reason: '置信度低 / 核对后无效'}]); setMessage('已加入草稿：判为无效'); }}
                onResolveMark={(mark, opts) => resolveMark(mark, opts)}
                onDismissMark={(mark, basis) => resolveMark(mark, {action: 'dismiss', basis})}
              />
            )}
            {drawer === 'layers' && (
              <Layers layers={layers} setLayer={(k, v) => setLayers(prev => ({...prev, [k]: v}))}
                opacity={opacity} setOpacity={setOpacity} geometry={geometry} components={components} filters={filters} setFilters={setFilters}
                hasUnderlay={!!underlay.meta} onAlignUnderlay={alignUnderlay}
                hiddenKinds={hiddenKinds}
                onToggleKind={(k) => setHiddenKinds(prev => (prev.includes(k) ? prev.filter(x => x !== k) : [...prev, k]))}
                onShowAllKinds={() => setHiddenKinds([])}
                onHideAllKinds={(kinds) => setHiddenKinds(kinds)}
                onKindHover={setHighlightKind} />
            )}
          </div>
        </div>
  );

  return (
    <div class="panel canvas-panel" data-testid="canvas-panel">
      <div class="canvas-top" key="top">
        <label class="meta">数据集
          <select value={dataset} onChange={e => { const next = e.target.value; setDataset(next); onDatasetChange?.(next); }}>
            {datasets.length ? datasets.map(id => <option key={id} value={id}>{id}</option>) : <option value="">（无）</option>}
          </select>
        </label>
        <label class="meta">楼层
          <select value={floorId} onChange={e => setFloor(e.target.value)}>
            {model?.floors?.length
              ? model.floors.map(f => <option key={f.id} value={f.id}>{f.name || f.id}</option>)
              : <option value="">（无模型）</option>}
          </select>
        </label>
        {hasDataset && (
          <label class="meta">墙厚 mm
            <input type="number" min="1" max="1000" value={thickness} style="width:72px" onInput={e => setThickness(Number(e.target.value))} />
          </label>
        )}
        {hasDataset && (
          <label class="meta">操作者
            <input value={actor} onInput={e => setActor(e.target.value)} placeholder="你的名字" style="width:90px" data-testid="canvas-actor" />
          </label>
        )}
        {hasDataset && (
          <label class="meta">依据
            <input value={note} onInput={e => setNote(e.target.value)} placeholder="图纸位置 / 测量（可选）" style="width:170px" />
          </label>
        )}
        <div class="canvas-top-actions">
          {hasDataset && <button title="撤销 Ctrl+Z" onClick={undo}>↶</button>}
          {hasDataset && <button title="重做 Ctrl+Shift+Z" onClick={redo}>↷</button>}
          <button title="缩小" onClick={() => setView(v => (v ? zoomAt(v, 1.25, [rectOf().width / 2, rectOf().height / 2], rectOf(), {maxW: Math.max(20000, contentW * 4 || 1_000_000)}) : v))}>−</button>
          <button title="放大" onClick={() => setView(v => (v ? zoomAt(v, 0.8, [rectOf().width / 2, rectOf().height / 2], rectOf()) : v))}>＋</button>
          <button onClick={fitAll}>全图</button>
          {hasDataset
            ? <button class="primary" disabled={busy} onClick={save} data-testid="canvas-save">保存{draft.length ? ` ${draft.length} 项` : ''}</button>
            : <span class="meta">只读浏览</span>}
        </div>
      </div>

      {!hasDataset && (
        <div key="readonly" class="banner warn" data-testid="canvas-readonly">
          只读浏览：还没有数据集。可以看图纸、底图，并在「属性」里给图元指派类别；补画与标记要先运行 <code>space dataset build</code>。
        </div>
      )}
      {(message || error) && (
        <div key="message" class={`banner ${error ? 'err' : 'ok'}`} data-testid="canvas-message">
          {error || message}
          <button class="link" onClick={() => { setError(''); setMessage(''); }}>×</button>
        </div>
      )}

      <div class={drawerHost ? 'canvas-body drawer-external' : 'canvas-body'} key="body">
        <div class="tool-rail" key="rail">
          {!hasDataset && <p class="rail-hint meta">只读<br />浏览</p>}
          {hasDataset && TOOLS.map(t => (
            <button key={t.id} class={tool === t.id ? 'active' : ''} title={`${t.key} · ${t.hint}`} onClick={() => { setTool(t.id); setRubberBoth(null); setRubberInput(null); }}>
              <span class="tool-key">{t.key}</span>
              <span>{t.name}</span>
            </button>
          ))}
        </div>

        <div class="canvas-stage" key="stage" ref={stageRef} data-testid="canvas-stage"
          onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp}
          onPointerLeave={() => { setSnap(null); dragRef.current = null; }}
          onWheel={e => {
            e.preventDefault();
            const r = rectOf();
            const point = [e.clientX - r.left, e.clientY - r.top];
            // 触控板的 deltaY 可以很大：按指数缩放并夹住单次步长，避免一下冲到几百倍。
            const delta = Math.max(-80, Math.min(80, e.deltaY));
            const factor = Math.exp(delta * 0.001);
            const maxW = Math.max(20000, contentW * 4 || 1_000_000);
            setView(v => (v ? zoomAt(v, factor, point, r, {minW: 50, maxW}) : v));
          }}
          onDblClick={() => { if (tool === 'polygon') closePolygon(); else if (tool === 'wall') setRubberBoth(null); else fitAll(); }}
          onContextMenu={e => e.preventDefault()}
          style={tool === 'select' ? undefined : 'cursor:crosshair'}>
          <canvas key="base" ref={canvasRef} class="canvas-base" />
          {view && (
            <Overlay
              view={view} floorId={floorId} model={model} components={components} tool={tool}
              layers={{...layers, draft: layers.draft !== false}}
              draft={draft} marks={marks} selection={selection} hover={hover} snap={snap} rubber={rubber} box={box}
              selectedEntity={selectedEntity}
              onPickModel={(sel) => { if (tool === 'invalid') { commitDraft(prev => [...prev, {id: `d${++idRef.current}`, kind: 'invalid', handle: sel.id, reason: '识别错误 / 图上不存在'}]); setMessage('已加入草稿：判为无效'); return; } setSelection([sel]); setDrawer('properties'); }}
              onPickDraft={(d) => { setSelection([{type: 'draft', id: d.id}]); setDrawer('properties'); }}
              onPickMark={(m) => { setSelection([{type: 'mark', id: m.id}]); setDrawer('properties'); }}
              onHandleDown={onHandleDown}
              onMarkHover={(m) => setHover({kind: 'mark', at: m.shape.ring[0], label: m.note})}
            />
          )}
          {!geometry?.available && geometry?.reason && (
            <div class="canvas-overlay-hint">{geometry.reason}</div>
          )}
          {lost && (
            <button class="canvas-locate" data-testid="canvas-locate" onClick={fitAll}>图纸不在视野内 · 回到全图</button>
          )}
          {markInput && (
            <div class="canvas-inline-form" data-testid="mark-form">
              <span>标记 <code>{kindLabel(components, markGuess) || '待确认'}</code></span>
              <input autoFocus value={markNote} onInput={e => setMarkNote(e.target.value)} placeholder="这里是什么？例如：右上角疑似门连窗" />
              <input value={markBasis} onInput={e => setMarkBasis(e.target.value)} placeholder="依据（图纸位置）" />
              <button class="primary" disabled={busy} onClick={saveMark}>存为待办</button>
              <button onClick={() => { setMarkInput(null); setMarkNote(''); setMarkBasis(''); }}>取消</button>
            </div>
          )}
          {rubberInput !== null && (
            <div class="canvas-inline-form" data-testid="length-form">
              <span>长度 mm</span>
              <input autoFocus value={rubberInput} onInput={e => setRubberInput(e.target.value)}
                onKeyDown={e => {
                  if (e.key === 'Enter') {
                    const mm = parseLengthMm(rubberInput);
                    const rb = rubberRef.current;
                    if (mm && rb) {
                      if (rb.kind === 'wall') {
                        const to = applyLength(rb.from, rb.to, Math.abs(mm));
                        pushItem({kind: 'wall', from: rb.from, to, thicknessMm: rb.thicknessMm});
                        setRubberBoth({kind: 'wall', from: to, to, thicknessMm: rb.thicknessMm});
                      } else if (rb.kind === 'opening') {
                        const len = dist(rb.host.from, rb.host.to) || 1;
                        const ux = (rb.host.to[0] - rb.host.from[0]) / len;
                        const uy = (rb.host.to[1] - rb.host.from[1]) / len;
                        setRubberBoth({...rb, to: [rb.from[0] + ux * Math.abs(mm), rb.from[1] + uy * Math.abs(mm)]});
                      }
                    }
                    setRubberInput(null);
                  }
                  if (e.key === 'Escape') setRubberInput(null);
                }} />
              <span class="meta">Enter 确认 · 支持 3.6m / 360cm</span>
            </div>
          )}
        </div>

        {drawerHost ? createPortal(drawerElement, drawerHost) : drawerElement}
      </div>

      <div class="canvas-status" key="status" data-testid="canvas-status">
        {underlayMismatch && (
          <span style={{color: '#b45309', fontWeight: 600}} data-testid="underlay-mismatch">
            底图坐标与图纸范围不重合，建议重新栅格化或在图层里对齐底图
          </span>
        )}
        <span>{toolInfo?.name} · {toolHint(tool)}</span>
        {snap && <span>吸附：{snap.type}</span>}
        {mousePoint && <span>{Math.round(mousePoint[0])}, {Math.round(mousePoint[1])} mm</span>}
        {draftInputLabel(draft)}
        {hasDataset
          ? <span class={draftDirty ? 'dirty' : ''} data-testid="canvas-draft">草稿 {draft.length}{draftDirty ? ' 未保存' : ''}</span>
          : <span>只读浏览 · 无数据集</span>}
        <span>未处理 {queue?.counts?.total || 0}</span>
        {view && <span>{scaleLabel(view, sizeRef.current)}</span>}
      </div>
    </div>
  );
}

function draftInputLabel(draft) {
  const counts = draft.reduce((acc, d) => ({...acc, [d.kind]: (acc[d.kind] || 0) + 1}), {});
  const parts = Object.entries(counts).map(([k, n]) => `${labelOf(k)}${n}`);
  return parts.length ? <span>{parts.join(' · ')}</span> : null;
}

function labelOf(kind) {
  return {wall: '墙', column: '柱', door: '门', window: '窗', invalid: '无效', remove: '删除'}[kind] || kind;
}

function normalizeDraft(item) {
  if (!item || typeof item !== 'object') return null;
  if (item.kind === 'column' && !Array.isArray(item.ring) && Array.isArray(item.polygon)) return {...item, ring: item.polygon};
  return item;
}

function wallCenterlineSafe(wall) {
  try {
    const ring = wall.polygon?.outer || [];
    if (ring.length < 4) return null;
    return wallCenterline(ring);
  } catch { return null; }
}
