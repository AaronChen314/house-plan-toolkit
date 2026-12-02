// 设计工作台：三维空间舞台视图。
// 只往全局唯一的 WebGL 舞台里填白模场景，自身绝不创建渲染器。
import {h, Fragment} from 'preact';
import {useEffect, useRef, useState} from 'preact/hooks';
import * as THREE from 'three';
import {GLTFLoader} from 'three/addons/loaders/GLTFLoader.js';
import {disposeGroupResources, populateWhiteModelScene} from '../../../../viewers/white-model/scene-builder.mjs';
import {
  flyCameraTo,
  frameStage3D,
  mountStage3D,
  stage3dState,
  unmountStage3D
} from './singleton.js';

const DEFAULT_OPTIONS = {cutWallLow: true, exploded: false, ghostDemolish: false, furniture: true};
const MM = 1000;

// 模块级单件家具 GLB 缓存：每个 assetId 只请求解析一次，失败时缓存 null 无缝回退白模。
const assetPromiseCache = new Map();

function loadFurnitureAsset(assetId) {
  const key = String(assetId || '').trim();
  if (!key) return Promise.resolve(null);
  if (assetPromiseCache.has(key)) return assetPromiseCache.get(key);
  const file = key.endsWith('.glb') ? key : `${key}.glb`;
  const url = `/api/assets/furniture/${encodeURIComponent(file)}`;
  const promise = new GLTFLoader().loadAsync(url)
    .then((gltf) => {
      const src = gltf.scene;
      const bb = new THREE.Box3().setFromObject(src);
      const size = bb.getSize(new THREE.Vector3());
      const maxDim = Math.max(size.x, size.y, size.z);
      if (!(maxDim > 0)) return null;
      const u = maxDim > 100 ? 0.001 : maxDim > 12 ? 0.01 : 1;
      const inner = new THREE.Group();
      inner.add(src);
      inner.scale.setScalar(u);
      const center = bb.getCenter(new THREE.Vector3());
      inner.position.set(-center.x * u, -bb.min.y * u, -center.z * u);
      src.traverse((o) => {
        if (o.isMesh) {
          o.userData.assetGeometry = true;
          const mats = Array.isArray(o.material) ? o.material : [o.material];
          for (const m of mats) if (m) m.userData = {...(m.userData || {}), shared: true};
        }
      });
      const wrap = new THREE.Group();
      wrap.add(inner);
      wrap.userData.sizeMm = [size.x * u * MM, size.y * u * MM, size.z * u * MM];
      return wrap;
    })
    .catch(() => null);
  assetPromiseCache.set(key, promise);
  return promise;
}

function buildAssetInstance(template, slot) {
  const [sxMm, syMm, szMm] = template.userData.sizeMm || [1000, 800, 1000];
  const [x0, y0, x1, y1] = slot.bounds;
  const w = Math.max(x1 - x0, 50);
  const d = Math.max(y1 - y0, 50);
  const theta = slot.facing !== null
    ? slot.facing
    : (Number.isFinite(slot.rotationDeg) ? -slot.rotationDeg * Math.PI / 180 : 0);
  const swap = Math.abs(Math.round(theta / (Math.PI / 2))) % 2 === 1;
  const targetW = swap ? d : w;
  const targetD = swap ? w : d;
  const targetH = Math.max(slot.heightMm || syMm, 50);

  const instance = template.clone(true);
  instance.scale.set(
    sxMm > 0 ? targetW / sxMm : 1,
    syMm > 0 ? targetH / syMm : 1,
    szMm > 0 ? targetD / szMm : 1
  );
  const group = new THREE.Group();
  group.name = `${slot.label}（GLB）`;
  group.position.set(
    ((x0 + x1) / 2 - slot.centerMm[0]) / MM,
    (slot.baseMm || 0) / MM,
    ((y0 + y1) / 2 - slot.centerMm[1]) / MM
  );
  group.rotation.y = theta;
  group.add(instance);

  const meshes = [];
  group.traverse((o) => {
    if (o.isMesh) {
      o.userData.assetGeometry = true;
      o.userData.pickTarget = {kind: 'furniture', id: slot.id};
      o.userData.pickKey = `furniture:${slot.id}`;
      meshes.push(o);
    }
  });
  return {group, meshes};
}

function pickTargetOf(object) {
  for (let node = object; node; node = node.parent) {
    if (node.userData?.pickTarget) return node.userData.pickTarget;
  }
  return null;
}

function optionsKey(options) {
  return [
    options?.cutWallLow !== false,
    options?.exploded === true,
    options?.ghostDemolish === true,
    options?.furniture !== false,
    options?.showRoof === true,
    options?.cutWallMm ?? ''
  ].join('|');
}

function errorKey(ids) {
  if (!ids) return '';
  return [...ids].map(String).sort().join(',');
}

export function Stage3DView(props) {
  const {
    model = null,
    floor = null,
    stage3dOptions = {},
    selection = null,
    errorIds = null,
    cameras = [],
    cameraSpec = null,
    glbUrl = null,
    onSelect = null,
    onOptionsChange = null,
    compact = false,
    title = '三维空间'
  } = props;

  const hostRef = useRef(null);
  const groupRef = useRef(null);
  const pickablesRef = useRef([]);
  const centerMmRef = useRef(null);
  const buildIdRef = useRef(0);
  const mountedRef = useRef(false);
  const [localOptions, setLocalOptions] = useState({});
  const [status, setStatus] = useState('');
  const [glbBusy, setGlbBusy] = useState(false);

  const options = {...DEFAULT_OPTIONS, ...stage3dOptions, ...localOptions};
  const hasModel = Boolean(model && Array.isArray(model.floors) && model.floors.length);
  const oKey = optionsKey(options);
  const eKey = errorKey(errorIds);
  const sKey = typeof selection === 'string' ? selection : selection ? `${selection.kind ?? ''}:${selection.id ?? ''}` : '';

  // 挂载唯一舞台；卸载时只解绑自己这一份，不动还在用的容器。
  useEffect(() => {
    const host = hostRef.current;
    if (!host) return undefined;
    mountStage3D(host, {onFrame: null});
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      unmountStage3D(host);
      const group = groupRef.current;
      if (group) {
        disposeGroupResources(group);
        stage3dState()?.scene?.remove(group);
        groupRef.current = null;
      }
      pickablesRef.current = [];
    };
  }, []);

  // 场景重建：模型 / 楼层 / 观察选项 / 选中 / 问题构件变化都重来一次。
  useEffect(() => {
    const stage = stage3dState();
    if (!stage) return;
    const previous = groupRef.current;
    if (previous) {
      disposeGroupResources(previous);
      stage.scene.remove(previous);
      groupRef.current = null;
      pickablesRef.current = [];
    }
    if (!hasModel) return;

    const root = new THREE.Group();
    root.name = '白模场景';
    const buildId = ++buildIdRef.current;
    let assetSlots = [];
    try {
      const result = populateWhiteModelScene(root, model, {
        cutWallLow: options.cutWallLow !== false,
        exploded: options.exploded === true,
        ghostDemolish: options.ghostDemolish === true,
        furniture: options.furniture !== false,
        showRoof: options.showRoof === true,
        cutWallMm: Number.isFinite(options.cutWallMm) ? options.cutWallMm : undefined,
        floorId: floor || null,
        selectedId: selection,
        errorIds
      });
      pickablesRef.current = result.pickables;
      centerMmRef.current = result.centerMm ?? model?.view?.centerMm ?? null;
      assetSlots = Array.isArray(result.assetSlots) ? result.assetSlots : [];
      setStatus('');
    } catch (error) {
      setStatus(`这一稿暂时画不出来：${error.message}`);
    }
    stage.scene.add(root);
    groupRef.current = root;

    // 异步按单件 assetId 加载并贴地替换对应家具白模，加载失败则无缝保留白模体块。
    for (const slot of assetSlots) {
      loadFurnitureAsset(slot.assetId).then((template) => {
        if (!template || !mountedRef.current || buildIdRef.current !== buildId) return;
        const {group: glbGroup, meshes} = buildAssetInstance(template, slot);
        slot.floorGroup.add(glbGroup);
        slot.fallbackGroup.visible = false;
        pickablesRef.current = [
          ...pickablesRef.current.filter(m => m.userData?.pickKey !== `furniture:${slot.id}`),
          ...meshes
        ];
      });
    }

    const box = new THREE.Box3().setFromObject(root);
    if (!box.isEmpty()) frameStage3D(box);
  }, [hasModel, model, floor, oKey, sKey, eKey]);

  // 点击拾取：拖拽旋转不算点选，位移超过 5 像素一律忽略。
  useEffect(() => {
    const canvas = hostRef.current?.querySelector('canvas');
    if (!canvas) return undefined;
    let startX = 0;
    let startY = 0;
    const onDown = (event) => {
      startX = event.clientX;
      startY = event.clientY;
    };
    const onUp = (event) => {
      if (Math.hypot(event.clientX - startX, event.clientY - startY) > 5) return;
      const stage = stage3dState();
      if (!stage) return;
      const rect = canvas.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      const pointer = new THREE.Vector2(
        ((event.clientX - rect.left) / rect.width) * 2 - 1,
        -((event.clientY - rect.top) / rect.height) * 2 + 1
      );
      const raycaster = new THREE.Raycaster();
      raycaster.setFromCamera(pointer, stage.camera);
      const hit = raycaster.intersectObjects(pickablesRef.current, false)[0];
      const target = hit ? pickTargetOf(hit.object) : null;
      if (target && typeof onSelect === 'function') onSelect(target);
    };
    canvas.addEventListener('pointerdown', onDown);
    canvas.addEventListener('pointerup', onUp);
    return () => {
      canvas.removeEventListener('pointerdown', onDown);
      canvas.removeEventListener('pointerup', onUp);
    };
  }, [onSelect, hasModel]);

  // 机位：外部点一个视角，舞台平滑飞过去（自动带入当前模型的 centerMm 偏置）。
  useEffect(() => {
    if (!cameraSpec) return;
    flyCameraTo(cameraSpec, {centerMm: centerMmRef.current});
  }, [cameraSpec]);

  // 可选深化模型（.glb）：有就加载同一场景根节点，没有就继续看实时白模。
  useEffect(() => {
    if (!glbUrl) return undefined;
    let cancelled = false;
    setGlbBusy(true);
    new GLTFLoader().loadAsync(glbUrl)
      .then((gltf) => {
        if (cancelled) return;
        const stage = stage3dState();
        const root = groupRef.current;
        if (!stage || !root) return;
        disposeGroupResources(root);
        root.clear();
        root.add(gltf.scene);
        pickablesRef.current = [];
        setStatus('已切到深化模型预览');
        const box = new THREE.Box3().setFromObject(root);
        if (!box.isEmpty()) frameStage3D(box);
      })
      .catch((error) => {
        if (!cancelled) setStatus(`深化模型打不开，先看实时白模：${error.message}`);
      })
      .finally(() => {
        if (!cancelled) setGlbBusy(false);
      });
    return () => {
      cancelled = true;
    };
  }, [glbUrl]);

  const toggle = (patch) => {
    setLocalOptions((current) => {
      const next = {...current, ...patch};
      if (typeof onOptionsChange === 'function') onOptionsChange(next);
      return next;
    });
  };

  const multiFloor = (model?.floors?.length ?? 0) > 1;
  const ghostAvailable = Boolean(model?.floors?.some((item) => (item.walls ?? []).some(
    (wall) => wall.demolition === true || wall.demolish === true || wall.action === 'demolish'
  )));

  const buttonStyle = (active) => ({
    border: '1px solid ' + (active ? '#2f8fd8' : '#cfd6db'),
    background: active ? '#e8f4fd' : '#fff',
    color: '#243039',
    borderRadius: '999px',
    padding: compact ? '2px 9px' : '3px 11px',
    fontSize: compact ? '11px' : '12px',
    cursor: 'pointer'
  });

  return (
    <div class="stage3d-view" style={{display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0, background: '#eef1f3'}}>
      <div class="stage3d-bar" style={{display: 'flex', gap: '6px', alignItems: 'center', flexWrap: 'wrap', padding: '6px 8px'}}>
        <strong style={{fontSize: compact ? '12px' : '13px', color: '#243039'}}>{title}</strong>
        <button type="button" style={buttonStyle(options.cutWallLow !== false)} onClick={() => toggle({cutWallLow: true, exploded: false})}>低处鸟瞰</button>
        <button type="button" style={buttonStyle(options.cutWallLow === false && options.exploded !== true)} onClick={() => toggle({cutWallLow: false, exploded: false})}>全部高度</button>
        {multiFloor && (
          <button type="button" style={buttonStyle(options.exploded === true)} onClick={() => toggle({exploded: true, cutWallLow: false})}>楼层分开看</button>
        )}
        {ghostAvailable && (
          <button type="button" style={buttonStyle(options.ghostDemolish === true)} onClick={() => toggle({ghostDemolish: options.ghostDemolish !== true})}>
            {options.ghostDemolish ? '收起拆掉的墙' : '看拆掉的墙'}
          </button>
        )}
        <button
          type="button"
          style={buttonStyle(false)}
          onClick={() => {
            const stage = stage3dState();
            const root = groupRef.current;
            if (!stage || !root) return;
            const box = new THREE.Box3().setFromObject(root);
            if (!box.isEmpty()) frameStage3D(box);
          }}
        >回到全景</button>
        {cameras.length > 0 && (
          <span style={{display: 'inline-flex', gap: '4px', flexWrap: 'wrap'}}>
            {cameras.slice(0, 4).map((camera, index) => (
              <button
                key={camera.id || `cam-${index}`}
                type="button"
                style={buttonStyle(false)}
                onClick={() => flyCameraTo(camera, {centerMm: centerMmRef.current})}
              >{camera.label || `视角 ${index + 1}`}</button>
            ))}
          </span>
        )}
      </div>
      <div style={{position: 'relative', flex: 1, minHeight: compact ? '240px' : '320px'}}>
        <div ref={hostRef} class="stage3d-host" style={{position: 'absolute', inset: 0, overflow: 'hidden'}} />
        {!hasModel && (
          <div style={{position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', textAlign: 'center', padding: '18px', color: '#5a6570', fontSize: '13px', lineHeight: 1.7, background: 'rgba(238,241,243,.94)'}}>
            先选一个方案版本，这里就会立起这一稿的三维白模。
          </div>
        )}
        {(status || glbBusy) && (
          <div style={{position: 'absolute', left: '10px', bottom: '10px', right: '10px', background: 'rgba(255,255,255,.92)', border: '1px solid #dde3e8', borderRadius: '8px', padding: '6px 10px', fontSize: '12px', color: '#4a5560'}}>
            {glbBusy ? '深化模型加载中…' : status}
          </div>
        )}
      </div>
    </div>
  );
}

export default Stage3DView;
