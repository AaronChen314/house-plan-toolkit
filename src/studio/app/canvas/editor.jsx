// 标注画布：交互状态机（工具/选中/吸附/草稿指针）、键盘与鼠标事件、右侧抽屉组装。
// 取数与草稿持久化在 use-canvas-resources.js，操作面在 toolbar.jsx，坐标换算只在 camera.js。
import {h} from 'preact';
import {createPortal} from 'preact/compat';
import {useEffect, useMemo, useRef, useState} from 'preact/hooks';
import {fitBox, panBy, toModel, zoomAt} from './camera.js';
import {drawScene, pickEntity} from './render-canvas.js';
import {Overlay} from './overlay.jsx';
import {isTypingTarget, toolForKey} from './shortcuts.js';
import {CanvasDrawer, CanvasNotice, CanvasStatusBar, CanvasToolbar, LengthForm, MarkForm, ReadonlyBanner, ToolRail} from './toolbar.jsx';
import {modelBounds, projectOnWall, rectRing, unionBox, useCanvasResources} from './use-canvas-resources.js';
import {nearestWall, parseLengthMm, snapCandidates, pickSnap, constrainOrtho, applyLength} from '../../../domain/snapping.mjs';

const dist = (a, b) => Math.hypot(b[0] - a[0], b[1] - a[1]);

export function CanvasPanel({projectPath, project, activeDataset = '', onDatasetChange = null}) {
  const [tool, setTool] = useState('select');
  const [view, setView] = useState(null);
  const [selection, setSelection] = useState([]);
  const [hover, setHover] = useState(null);
  const [snap, setSnap] = useState(null);
  const [rubber, setRubber] = useState(null);
  const [box, setBox] = useState(null);
  const [layers, setLayers] = useState({underlay: true, entities: true, model: true, draft: true, marks: true});
  const [opacity, setOpacity] = useState(0.35);
  const [filters, setFilters] = useState({unassignedOnly: false});
  const [hiddenKinds, setHiddenKinds] = useState([]);
  const [highlightKind, setHighlightKind] = useState(null);
  const [drawer, setDrawer] = useState('queue');
  const [markInput, setMarkInput] = useState(null);
  const [markNote, setMarkNote] = useState('');
  const [markBasis, setMarkBasis] = useState('');
  const [markGuess, setMarkGuess] = useState('');
  const [rubberInput, setRubberInput] = useState(null);
  const [thickness, setThickness] = useState(200);
  const [mousePoint, setMousePoint] = useState(null);
  const [drawerHost, setDrawerHost] = useState(null);

  const {
    datasets, hasDataset,
    dataset, setDataset, model, floor, setFloor, floorId, floorObj,
    components, marks, queue, queueLoading, queueError,
    geometry, contentBox, contentW,
    underlay, placedUnderlay, underlayMismatch, alignUnderlay,
    draft, commitDraft, undo, redo, pushItem, updateDraftItem, nextId, visibleRows, snapEntities, deleteSelected, convertToDraft,
    actor, setActor, note, setNote,
    message, error, setMessage, setError, busy,
    save, saveMark, assignEntities, resolveMark
  } = useCanvasResources({
    projectPath, project, activeDataset, view, setView, measure: measureStage,
    underlayVisible: layers.underlay, hiddenKinds, filters
  });

  const stageRef = useRef(null);
  const canvasRef = useRef(null);
  const sizeRef = useRef({width: 800, height: 520});
  const dragRef = useRef(null);
  const rubberRef = useRef(null);
  const boxRef = useRef(null);
  const spaceRef = useRef(false);

  const snapRadiusMm = view ? 10 * view.w / Math.max(sizeRef.current.width, 1) : 200;
  const lost = !!(view && contentBox && (view.x > contentBox[2] || view.x + view.w < contentBox[0]
    || view.y > contentBox[3] || view.y + view.h < contentBox[1] || view.w > contentW * 2.5));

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

  // 画布尺寸变化：重算视图比例，不改变中心
  useEffect(() => {
    const el = stageRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return undefined;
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

  // ---------- 吸附与指针 ----------
  function setBoth(setter, ref, next) {
    const value = typeof next === 'function' ? next(ref.current) : next;
    ref.current = value;
    setter(value);
  }
  const setRubberBoth = (next) => setBoth(setRubber, rubberRef, next);
  const setBoxBoth = (next) => setBoth(setBox, boxRef, next);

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
  function measureStage() {
    const rect = stageRef.current?.getBoundingClientRect();
    if (rect && rect.width >= 120 && rect.height >= 120) sizeRef.current = {width: rect.width, height: rect.height};
    return sizeRef.current;
  }
  const modelPoint = (e) => {
    const r = rectOf();
    return toModel([e.clientX - r.left, e.clientY - r.top], view, r);
  };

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
      } else if (dist(rb.from, point) >= 1) {
        pushItem({kind: 'wall', from: rb.from, to: point, thicknessMm: rb.thicknessMm});
        setRubberBoth({kind: 'wall', from: point, to: point, thicknessMm: rb.thicknessMm});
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
        const item = {kind: 'column', ring: rectRing([a, b]), id: nextId()};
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
    item.id = nextId();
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
    if (mod && e.key.toLowerCase() === 's') { e.preventDefault(); submitSave(); return; }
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
      if (markInput) { e.preventDefault(); submitMark(); return; }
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
    const bounds = unionBox(modelBounds(model, floorId), geometry?.bounds) || [0, 0, 10000, 10000];
    setView(fitBox(bounds, rectOf()));
  }

  function deleteSelection() {
    deleteSelected(selection);
    setSelection([]);
  }

  function locate(item) {
    if (!item.bbox) return;
    setView(fitBox(item.bbox, rectOf(), 0.45));
    if (item.handles?.length) setHover({kind: item.source, at: [item.bbox[0], item.bbox[3]], label: item.handles[0]});
  }

  // ---------- 操作面 ----------
  function zoom(factor, opts) {
    setView(v => (v ? zoomAt(v, factor, [rectOf().width / 2, rectOf().height / 2], rectOf(), opts) : v));
  }

  async function submitSave() {
    await save(() => { setSelection([]); setRubberBoth(null); });
  }

  async function submitMark() {
    await saveMark({
      ring: markInput?.ring, note: markNote, basis: markBasis, guess: markGuess,
      onCommitted: () => { setMarkInput(null); setMarkNote(''); setMarkBasis(''); setMarkGuess(''); setDrawer('queue'); }
    });
  }

  function commitLength(raw) {
    const mm = parseLengthMm(raw);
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

  // ---------- 渲染 ----------
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!view || !canvas) return;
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

  const selectedEntity = useMemo(() => {
    const sel = selection.find(s => s.type === 'entity');
    return sel ? (geometry?.rows || []).find(e => e.id === sel.id) || null : null;
  }, [selection, geometry]);

  const drawerElement = (
    <CanvasDrawer
      drawer={drawer} onDrawer={setDrawer} hasDataset={hasDataset}
      queue={queue} queueLoading={queueLoading} queueError={queueError} components={components}
      model={model} marks={marks} draft={draft} selection={selection} selectedEntity={selectedEntity} busy={busy} geometry={geometry}
      layers={layers} onLayer={(k, v) => setLayers(prev => ({...prev, [k]: v}))}
      opacity={opacity} onOpacity={setOpacity} filters={filters} onFilters={setFilters}
      hiddenKinds={hiddenKinds} onToggleKind={(k) => setHiddenKinds(prev => (prev.includes(k) ? prev.filter(x => x !== k) : [...prev, k]))}
      onShowAllKinds={() => setHiddenKinds([])} onHideAllKinds={(kinds) => setHiddenKinds(kinds)} onKindHover={setHighlightKind}
      hasUnderlay={!!underlay.meta} onAlignUnderlay={alignUnderlay}
      onUpdateDraft={updateDraftItem} onDelete={deleteSelection}
      onConvertToDraft={(entity) => { if (convertToDraft(entity)) setSelection([]); }}
      onAssign={assignEntities} onResolveMark={resolveMark} onLocate={locate}
      onSelectModel={(id) => { setSelection([{type: 'model', id}]); setDrawer('properties'); }}
      onInvalidModel={(id) => { commitDraft(prev => [...prev, {id: nextId(), kind: 'invalid', handle: id, reason: '置信度低 / 核对后无效'}]); setMessage('已加入草稿：判为无效'); }}
    />
  );

  return (
    <div class="panel canvas-panel" data-testid="canvas-panel">
      <CanvasToolbar
        datasets={datasets} dataset={dataset} onDataset={(next) => { setDataset(next); onDatasetChange?.(next); }}
        floors={model?.floors || []} floorId={floorId} onFloor={setFloor}
        hasDataset={hasDataset}
        thickness={thickness} onThickness={setThickness}
        actor={actor} onActor={setActor}
        note={note} onNote={setNote}
        draftCount={draft.length} busy={busy}
        onUndo={undo} onRedo={redo}
        onZoomIn={() => zoom(0.8)} onZoomOut={() => zoom(1.25, {maxW: Math.max(20000, contentW * 4 || 1_000_000)})}
        onFit={fitAll} onSave={submitSave}
      />

      {!hasDataset && <ReadonlyBanner />}
      {(message || error) && (
        <CanvasNotice error={error} message={message} onDismiss={() => { setError(''); setMessage(''); }} />
      )}

      <div class={drawerHost ? 'canvas-body drawer-external' : 'canvas-body'} key="body">
        <ToolRail hasDataset={hasDataset} tool={tool} onSelectTool={(id) => { setTool(id); setRubberBoth(null); setRubberInput(null); }} />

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
              onPickModel={(sel) => { if (tool === 'invalid') { commitDraft(prev => [...prev, {id: nextId(), kind: 'invalid', handle: sel.id, reason: '识别错误 / 图上不存在'}]); setMessage('已加入草稿：判为无效'); return; } setSelection([sel]); setDrawer('properties'); }}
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
            <MarkForm
              components={components} guess={markGuess} note={markNote} basis={markBasis} busy={busy}
              onNote={setMarkNote} onBasis={setMarkBasis} onSave={submitMark}
              onCancel={() => { setMarkInput(null); setMarkNote(''); setMarkBasis(''); }}
            />
          )}
          {rubberInput !== null && (
            <LengthForm
              value={rubberInput}
              onInput={setRubberInput}
              onCommit={commitLength}
              onCancel={() => setRubberInput(null)}
            />
          )}
        </div>

        {drawerHost ? createPortal(drawerElement, drawerHost) : drawerElement}
      </div>

      <CanvasStatusBar
        underlayMismatch={underlayMismatch} tool={tool} snap={snap} mousePoint={mousePoint}
        draft={draft} hasDataset={hasDataset} queue={queue} view={view} size={sizeRef.current}
      />
    </div>
  );
}

export default CanvasPanel;
