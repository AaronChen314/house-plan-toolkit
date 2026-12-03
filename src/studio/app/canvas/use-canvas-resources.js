// 标注画布的数据侧：数据集/模型/构件/底图/队列/视口图元与本地草稿，全部收在这一个 hook 里。
// editor.jsx 只保留交互状态机与渲染；这里的写入一律经 core/transport.js（写走 runAction）。
import {useEffect, useMemo, useRef, useState} from 'preact/hooks';
import {fitBox} from './camera.js';
import {fileUrl, loadGeometry, loadOptionalJson, runAction} from '../core/transport.js';
import {wallCenterline} from '../../../domain/snapping.mjs';
import {underlayOverlapsBox, underlayPlacement} from '../../../domain/underlay.mjs';
import {wallToDraft} from './overlay.jsx';

const ACTOR_KEY = 'space.canvas.actor.v1';
const DRAFT_SCHEMA = 'space-canvas-draft/v1';

// 画布的纯几何推导：视图拟合、包围盒、框选矩形与洞口投影都只做坐标运算。
export function modelBounds(model, floorId) {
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

export function unionBox(a, b) {
  if (!a) return b || null;
  if (!b) return a;
  return [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])];
}

export function rectRing([a, b]) {
  const x0 = Math.min(a[0], b[0]), x1 = Math.max(a[0], b[0]);
  const y0 = Math.min(a[1], b[1]), y1 = Math.max(a[1], b[1]);
  return [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
}

export function projectOnWall(host, p) {
  const {from, to} = host;
  const dx = to[0] - from[0], dy = to[1] - from[1];
  const len2 = dx * dx + dy * dy;
  if (!len2) return [from[0], from[1]];
  const t = Math.max(0, Math.min(1, ((p[0] - from[0]) * dx + (p[1] - from[1]) * dy) / len2));
  return [Math.round((from[0] + t * dx) * 10) / 10, Math.round((from[1] + t * dy) * 10) / 10];
}

// 旧模型里有墙多边形不足四点的情况：拿不到中心线就当没有，不参与吸附。
export function wallCenterlineSafe(wall) {
  const ring = wall.polygon?.outer || [];
  if (ring.length < 4) return null;
  return wallCenterline(ring);
}

export function datasetsOf(files = []) {
  return files.map(f => /^data\/datasets\/([^/]+)\/dataset\.json$/.exec(f)).filter(Boolean).map(m => m[1]);
}

function normalizeDraft(item) {
  if (!item || typeof item !== 'object') return null;
  if (item.kind === 'column' && !Array.isArray(item.ring) && Array.isArray(item.polygon)) return {...item, ring: item.polygon};
  return item;
}

// 草稿项 → 能力入参：只在这里做一次字段映射，界面不参与。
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

export function useCanvasResources({projectPath = '', project = null, activeDataset = '', view = null, setView = null, measure = null, underlayVisible = true, hiddenKinds = [], filters = {}}) {
  const files = project?.files || [];
  const datasets = useMemo(() => datasetsOf(files), [files.join(',')]);
  const hasDataset = datasets.length > 0;
  // 老项目的图元索引可能在 output/cad/source/source.json：从项目文件里挑一个。
  const sourceRel = useMemo(() => files.find(f => f === 'output/cad/source.json')
    || files.find(f => /^output\/.*source\.json$/.test(f))
    || '', [files.join(',')]);

  const [dataset, setDataset] = useState(datasets[0] || '');
  const [model, setModel] = useState(null);
  const [modelSeq, setModelSeq] = useState(0);
  const [floor, setFloor] = useState('');
  const [components, setComponents] = useState(null);
  const [marks, setMarks] = useState([]);
  const [queue, setQueue] = useState(null);
  const [queueLoading, setQueueLoading] = useState(false);
  const [queueError, setQueueError] = useState('');
  const [geometry, setGeometry] = useState(null);
  const [underlay, setUnderlay] = useState({meta: null, image: null});
  const [underlayShift, setUnderlayShift] = useState({dx: 0, dy: 0});
  const [draft, setDraft] = useState([]);
  const [actor, setActor] = useState(() => (typeof localStorage !== 'undefined' && localStorage.getItem(ACTOR_KEY)) || '');
  const [note, setNote] = useState('');
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const syncedDatasetRef = useRef('');
  const draftKeyRef = useRef('');
  const pastRef = useRef([]);
  const futureRef = useRef([]);
  const idRef = useRef(0);
  const geometryAbort = useRef(null);

  const floorId = floor || model?.floors?.[0]?.id || '';
  const floorObj = (model?.floors || []).find(f => f.id === floorId) || model?.floors?.[0] || null;
  const contentBox = useMemo(() => unionBox(modelBounds(model, floorId), geometry?.bounds), [model, floorId, geometry]);
  const contentW = contentBox ? contentBox[2] - contentBox[0] : 0;

  useEffect(() => {
    if (!datasets.length) return;
    if (!dataset || !datasets.includes(dataset)) setDataset(datasets[0]);
  }, [datasets.join(',')]);

  // 外层 BaselineMode 的底图路由是唯一真相：路由里的 dataset 变了，画布内部状态跟上。
  useEffect(() => {
    if (!activeDataset || activeDataset === syncedDatasetRef.current) return;
    syncedDatasetRef.current = activeDataset;
    if (datasets.includes(activeDataset)) setDataset(activeDataset);
  }, [activeDataset, datasets.join(',')]);

  useEffect(() => {
    if (!dataset) { setModel(null); return undefined; }
    let dead = false;
    loadOptionalJson(projectPath, `data/datasets/${dataset}/model.json`)
      .then(m => {
        if (dead) return;
        setModel(m);
        setFloor(m?.floors?.[0]?.id || '');
        setModelSeq(seq => seq + 1);
      })
      .catch(e => !dead && setError(e.message));
    return () => { dead = true; };
  }, [dataset, projectPath]);

  // 构件类别与标注跟数据集无关：没有数据集也能看图元、指派类别。
  useEffect(() => {
    let dead = false;
    loadOptionalJson(projectPath, 'data/cad/components.json')
      .then(c => !dead && setComponents(c || {kinds: {}, assignments: {}}))
      .catch(e => !dead && setError(e.message));
    return () => { dead = true; };
  }, [projectPath]);

  // 底图是可选资产：缺失就回到空态，加载失败也只影响底图本身。
  useEffect(() => {
    if (!files.includes('output/cad/underlay.json')) { setUnderlay({meta: null, image: null}); return undefined; }
    let dead = false;
    loadOptionalJson(projectPath, 'output/cad/underlay.json')
      .then(meta => {
        if (dead || !meta?.file) { if (!dead) setUnderlay({meta: null, image: null}); return; }
        const img = new window.Image();
        img.onload = () => !dead && setUnderlay({meta, image: img});
        img.onerror = () => !dead && setUnderlay({meta: null, image: null});
        img.src = fileUrl(projectPath, meta.file);
      })
      .catch(() => !dead && setUnderlay({meta: null, image: null}));
    return () => { dead = true; };
  }, [projectPath, files.join(',')]);

  useEffect(() => { setUnderlayShift({dx: 0, dy: 0}); }, [underlay.meta?.file]);

  // 视口取数：缩放/平移后补拉当前范围的折线。没有 cad-source 时直接给空态，不发空 path 请求。
  function fetchGeometry(box, {signal} = {}) {
    if (!sourceRel) return Promise.resolve({available: false, reason: '还没有图元索引：先跑 cad.inspect', rows: [], total: 0, bounds: null});
    return loadGeometry(projectPath, box, {signal, source: sourceRel});
  }

  useEffect(() => {
    if (!view) return undefined;
    const timer = setTimeout(() => {
      geometryAbort.current?.abort();
      const ac = new AbortController();
      geometryAbort.current = ac;
      fetchGeometry([view.x, view.y, view.x + view.w, view.y + view.h], {signal: ac.signal})
        .then(g => setGeometry(g))
        .catch(e => { if (e.name !== 'AbortError') setQueueError(e.message); });
    }, 120);
    return () => clearTimeout(timer);
  }, [view?.x, view?.y, view?.w, view?.h, projectPath, sourceRel]);

  useEffect(() => () => geometryAbort.current?.abort(), []);

  // 底图整体平移与越界提醒：只影响显示，不改项目数据。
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
    if (!underlayVisible || !placedUnderlay.meta || !placedUnderlay.image || !contentBox) return false;
    return !underlayOverlapsBox(
      placedUnderlay.meta,
      {width: placedUnderlay.image.naturalWidth, height: placedUnderlay.image.naturalHeight},
      contentBox
    );
  }, [underlayVisible, placedUnderlay, contentBox]);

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

  // 模型换了（数据集切换或重新载入）：先回到“未拟合”，交给下面的 effect 重新取景。
  useEffect(() => { setView?.(null); }, [modelSeq]);

  useEffect(() => {
    if (view) return undefined;
    let dead = false;
    const measured = () => (typeof measure === 'function' ? measure() : {width: 800, height: 520});
    fetchGeometry(null).then(g => {
      if (dead) return;
      setView?.(fitBox(unionBox(modelBounds(model, floorId), g.bounds) || [0, 0, 10000, 10000], measured()));
    }).catch(() => !dead && setView?.(fitBox(modelBounds(model, floorId) || [0, 0, 10000, 10000], measured())));
    return () => { dead = true; };
  }, [model, view, floorId, projectPath, sourceRel]);

  // 草稿：按 项目 + 数据集 + 楼层 存本地，刷新不丢。
  function draftStorageKey() {
    return `space.canvas.draft.v1:${project?.project?.id || 'project'}:${dataset}:${floorId}`;
  }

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
    if (!dataset || !floorId) return undefined;
    const timer = setTimeout(() => {
      try {
        localStorage.setItem(draftStorageKey(), JSON.stringify({schema: DRAFT_SCHEMA, savedAt: new Date().toISOString(), items: draft, view}));
      } catch {}
    }, 300);
    return () => clearTimeout(timer);
  }, [draft, view, dataset, floorId, projectPath]);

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
    const m = await loadOptionalJson(projectPath, `data/datasets/${dataset}/model.json`);
    if (m) { setModel(m); if (!m.floors?.some(f => f.id === floorId)) setFloor(m.floors?.[0]?.id || ''); }
  }

  async function reloadComponents() {
    const c = await loadOptionalJson(projectPath, 'data/cad/components.json');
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

  // 图层过滤后的可见图元，以及参与吸附的线：渲染、拾取、吸附共用同一份。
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

  function findModel(id) {
    for (const f of model?.floors || []) {
      for (const w of f.walls || []) if ((w.handle || w.id) === id) return {kind: 'wall', ...w, provenance: w.provenance};
      for (const c of f.columns || []) if ((c.handle || c.id) === id) return {kind: 'column', ...c, provenance: c.provenance};
      for (const d of f.doors || []) if (d.id === id) return {kind: 'door', ...d};
      for (const w of f.windowOpenings || []) if (w.id === id) return {kind: 'window', ...w};
    }
    return null;
  }

  // 把选中墙体转成可编辑草稿；返回新草稿 id，界面据此切换选中态。
  function convertToDraft(entity) {
    const draftWall = wallToDraft(entity);
    if (!draftWall) { setError('这面墙没有可用的中心线，无法编辑'); return null; }
    const id = nextId();
    commitDraft(prev => [...prev, {...draftWall, id}]);
    setMessage('已转成草稿：改完保存会替换原构件。');
    return id;
  }

  // 删除选中：草稿直接删；模型构件转成「判为无效 / 删除」草稿项，不进图元事实。
  function deleteSelected(selection = []) {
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
    if (extra.length) commitDraft(prev => [...prev, ...extra.map(x => ({...x, id: nextId()}))]);
  }

  // ---------- 标注写入 ----------
  async function save(onCommitted) {
    if (!dataset) { setError('还没有数据集：先运行 space dataset build'); return false; }
    if (!draft.length) { setMessage('没有草稿可保存'); return false; }
    if (!actor.trim()) { setError('先填操作者：人工改动要能追溯'); return false; }
    setBusy(true); setError(''); setMessage('');
    try {
      localStorage.setItem(ACTOR_KEY, actor.trim());
      const items = draft.map(d => toTraceItem(d, note.trim())).filter(Boolean);
      const r = await runAction(projectPath, 'annotation.trace', {dataset, floor: floorId, items, actor: actor.trim(), note: note.trim()});
      setDraft([]);
      pastRef.current = [];
      futureRef.current = [];
      onCommitted?.();
      setMessage(r.summary);
      await reloadModel();
      await refreshQueue();
      return true;
    } catch (e) {
      setError(e.code === 'E_STORE_CONFLICT' ? '保存冲突：文件已被外部修改，草稿已保留。可重新载入后再保存。' : e.message);
      return false;
    } finally { setBusy(false); }
  }

  async function saveMark({ring, note: markNote = '', basis = '', guess = null, onCommitted} = {}) {
    if (!ring) return false;
    if (!dataset) { setError('还没有数据集：先运行 space dataset build'); return false; }
    if (!actor.trim()) { setError('先填操作者'); return false; }
    const text = String(markNote || '').trim();
    if (!text) { setError('写一句"这里是什么"再保存'); return false; }
    setBusy(true); setError('');
    try {
      const r = await runAction(projectPath, 'annotation.mark', {
        dataset, action: 'add',
        marks: [{floor: floorId, shape: {kind: 'rect', ring}, note: text, guess: guess ? {kind: guess, label: ''} : null}],
        actor: actor.trim(), basis: String(basis || '').trim() || text
      });
      onCommitted?.();
      setMessage(r.summary);
      await refreshQueue();
      return true;
    } catch (e) { setError(e.message); return false; }
    finally { setBusy(false); }
  }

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

  // 供交互层生成草稿 id；和 pushItem 共用同一计数器，避免 id 撞车。
  function nextId() {
    idRef.current += 1;
    return `d${idRef.current}`;
  }

  return {
    datasets, hasDataset, sourceRel,
    dataset, setDataset, model, modelSeq, floor, setFloor, floorId, floorObj,
    components, marks, queue, queueLoading, queueError, refreshQueue,
    geometry, fetchGeometry, contentBox, contentW,
    underlay, underlayShift, setUnderlayShift, placedUnderlay, underlayMismatch, alignUnderlay,
    draft, commitDraft, undo, redo, pushItem, updateDraftItem, nextId, visibleRows, snapEntities, deleteSelected, convertToDraft,
    actor, setActor, note, setNote,
    message, error, setMessage, setError, busy,
    save, saveMark, assignEntities, resolveMark,
    reloadModel, reloadComponents
  };
}
