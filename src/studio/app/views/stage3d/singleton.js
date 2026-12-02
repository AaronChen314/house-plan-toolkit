// 设计工作台：全局唯一 WebGL 舞台。
// 红线：一个页面任何时刻最多只有 1 个 <canvas data-webgl="stage3d">，也只有一个 WebGLRenderer。
// 从「三维全屏」切到「二三维同屏」时，把同一个 canvas 搬进新容器，绝不新建第二个渲染器。
import * as THREE from 'three';
import {OrbitControls} from 'three/addons/controls/OrbitControls.js';
import {normalizeCamera} from '../../../../contracts/rendering.mjs';

const MM = 1000;
const BACKGROUND = '#e9ecee';

// 模块级唯一实例。Node 测试通过 createRenderer 注入 mock，不碰真实 WebGL。
let stage = null;

export function createWebGLRenderer() {
  const renderer = new THREE.WebGLRenderer({antialias: true});
  renderer.setPixelRatio(Math.min(globalThis.devicePixelRatio || 1, 2));
  renderer.setClearColor(BACKGROUND);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 0.95;
  return renderer;
}

function now() {
  return typeof performance !== 'undefined' && typeof performance.now === 'function' ? performance.now() : Date.now();
}

function measure(host) {
  const rect = typeof host?.getBoundingClientRect === 'function' ? host.getBoundingClientRect() : null;
  const width = Math.max(1, Math.round(rect?.width || host?.clientWidth || 1));
  const height = Math.max(1, Math.round(rect?.height || host?.clientHeight || 1));
  return {width, height};
}

function ensureStage(options = {}) {
  if (stage) return stage;
  const factory = typeof options.createRenderer === 'function' ? options.createRenderer : createWebGLRenderer;
  const renderer = factory();
  if (!renderer || !renderer.domElement) throw new Error('无法创建三维画布');
  const canvas = renderer.domElement;
  canvas.dataset.webgl = 'stage3d';
  canvas.style.display = 'block';
  if (typeof canvas.setAttribute === 'function') canvas.setAttribute('aria-label', '住宅空间三维预览');

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(options.background || BACKGROUND);
  scene.add(new THREE.HemisphereLight(0xffffff, 0x8b979e, 1.3));
  const sun = new THREE.DirectionalLight(0xffffff, 2.1);
  sun.position.set(-12, 25, 15);
  scene.add(sun);
  const fill = new THREE.DirectionalLight(0xffffff, 0.7);
  fill.position.set(15, 10, -10);
  scene.add(fill);

  const camera = new THREE.PerspectiveCamera(40, 1, 0.05, 400);
  camera.position.set(6, 9, 9);
  camera.lookAt(0, 1, 0);

  stage = {
    renderer,
    scene,
    camera,
    canvas,
    host: null,
    controls: null,
    resizeObserver: null,
    rafId: 0,
    onFrame: null,
    lastFrameAt: now(),
    size: {width: 1, height: 1},
    target: new THREE.Vector3(0, 1, 0),
    flight: null
  };
  return stage;
}

function ensureControls() {
  if (!stage) return null;
  if (stage.controls) return stage.controls;
  if (typeof window === 'undefined' || typeof stage.canvas?.addEventListener !== 'function') return null;
  const controls = new OrbitControls(stage.camera, stage.canvas);
  controls.enableDamping = true;
  controls.maxPolarAngle = Math.PI * 0.94;
  controls.minDistance = 0.15;
  controls.maxDistance = 120;
  stage.controls = controls;
  return controls;
}

function stopLoop() {
  if (!stage) return;
  if (stage.rafId && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(stage.rafId);
  stage.rafId = 0;
}

function startLoop() {
  if (!stage || stage.rafId) return;
  if (typeof requestAnimationFrame !== 'function') return;
  const tick = () => {
    if (!stage || !stage.host) {
      if (stage) stage.rafId = 0;
      return;
    }
    stage.rafId = requestAnimationFrame(tick);
    stepStageFrame();
  };
  stage.rafId = requestAnimationFrame(tick);
}

function stopObserving() {
  if (!stage) return;
  if (stage.resizeObserver && typeof stage.resizeObserver.disconnect === 'function') stage.resizeObserver.disconnect();
  stage.resizeObserver = null;
}

function observe(host) {
  if (!stage || typeof ResizeObserver === 'undefined' || !host) return;
  if (stage.resizeObserver) {
    if (stage.resizeObserver.__host === host) return;
    stage.resizeObserver.disconnect();
  }
  const observer = new ResizeObserver(() => resizeStage3D());
  observer.__host = host;
  observer.observe(host);
  stage.resizeObserver = observer;
}

// 按容器实际尺寸更新画布与投影。容器尺寸为 0 时保持 1 px，避免除零。
export function resizeStage3D(width, height) {
  if (!stage) return {width: 0, height: 0};
  const size = Number.isFinite(width) && Number.isFinite(height)
    ? {width: Math.max(1, Math.round(width)), height: Math.max(1, Math.round(height))}
    : measure(stage.host);
  stage.size = size;
  stage.renderer.setSize(size.width, size.height);
  stage.camera.aspect = size.width / size.height;
  stage.camera.updateProjectionMatrix();
  return size;
}

/**
 * 把唯一的三维舞台挂到 hostElement 上。
 * 已在别的容器里时只搬 canvas（DOM reparenting），不新建 renderer。
 */
export function mountStage3D(hostElement, options = {}) {
  if (!hostElement || typeof hostElement.appendChild !== 'function') throw new Error('三维舞台需要一个可挂载的容器');
  const current = ensureStage(options);
  if (options.onFrame) current.onFrame = options.onFrame;
  if (options.background && current.scene.background) current.scene.background.set(options.background);

  if (current.host !== hostElement) {
    const parent = current.canvas.parentNode;
    if (parent && parent !== hostElement) parent.removeChild(current.canvas);
    hostElement.appendChild(current.canvas);
    current.host = hostElement;
  }

  ensureControls();
  observe(hostElement);
  resizeStage3D();
  startLoop();
  return current;
}

/** 解绑：只有当前宿主才允许真正卸载，避免旧视图卸载时掐掉新视图的循环。 */
export function unmountStage3D(hostElement) {
  if (!stage) return false;
  if (hostElement && stage.host && hostElement !== stage.host) return false;
  stopLoop();
  stopObserving();
  const parent = stage.canvas.parentNode;
  if (parent) parent.removeChild(stage.canvas);
  stage.host = null;
  stage.onFrame = null;
  stage.flight = null;
  return true;
}

export function stage3dState() {
  return stage;
}

/**
 * 相机参数（毫米 + 角度）→ 世界坐标（米）。
 * - 传入 centerMm 时（模型空间固定机位）：按模型平面 [x, y] 与竖向高度 z 换算，
 *   与 scene-builder.mjs 的 (-centerMm[0], +height, -centerMm[1]) 保持完全一致；
 * - 未传 centerMm 时（如 frameStage3D 的世界包围盒）：target 直接视为 Three.js 世界毫米 [x, yUp, z]。
 */
export function cameraPoseOf(cameraSpec, options = {}) {
  const spec = normalizeCamera(cameraSpec || {});
  const centerMm = Array.isArray(options?.centerMm) && options.centerMm.length === 2
    && options.centerMm.every(Number.isFinite)
    ? options.centerMm
    : null;

  let target;
  if (centerMm && cameraSpec?.coordSpace !== 'world') {
    const anchor = Array.isArray(cameraSpec?.anchor) && cameraSpec.anchor.length >= 2 && cameraSpec.anchor.every(Number.isFinite)
      ? cameraSpec.anchor
      : null;
    const planX = anchor ? anchor[0] : spec.target[0];
    const planY = anchor ? anchor[1] : spec.target[1];
    const elevZ = Number.isFinite(cameraSpec?.heightMm) ? cameraSpec.heightMm : spec.target[2];
    target = new THREE.Vector3(
      (planX - centerMm[0]) / MM,
      elevZ / MM,
      (planY - centerMm[1]) / MM
    );
  } else {
    target = new THREE.Vector3(spec.target[0] / MM, spec.target[1] / MM, spec.target[2] / MM);
  }

  const distance = Math.max(spec.distanceMm / MM, 0.05);
  const azimuth = THREE.MathUtils.degToRad(spec.azimuthDeg);
  const elevation = THREE.MathUtils.degToRad(THREE.MathUtils.clamp(spec.elevationDeg, -89, 89));
  const horizontal = Math.cos(elevation) * distance;
  const position = new THREE.Vector3(
    target.x + Math.cos(azimuth) * horizontal,
    target.y + Math.sin(elevation) * distance,
    target.z + Math.sin(azimuth) * horizontal
  );
  return {target, position, fovDeg: spec.fovDeg, spec};
}

/** 平滑飞向一个固定机位；Node 或首帧可用 {instant: true} 直接落位。 */
export function flyCameraTo(cameraSpec, options = {}) {
  if (!stage) return null;
  const pose = cameraPoseOf(cameraSpec, options);
  const duration = Number.isFinite(options.durationMs) ? Math.max(0, options.durationMs) : 280;
  const from = {position: stage.camera.position.clone(), target: (stage.controls?.target ?? stage.target).clone()};
  const apply = (position, target, fovDeg) => {
    stage.camera.position.copy(position);
    stage.camera.lookAt(target);
    if (Number.isFinite(fovDeg)) {
      stage.camera.fov = fovDeg;
      stage.camera.updateProjectionMatrix();
    }
    if (stage.controls) {
      stage.controls.target.copy(target);
      stage.controls.update();
    } else {
      stage.target.copy(target);
    }
  };

  if (options.instant || duration === 0 || typeof requestAnimationFrame !== 'function') {
    stage.flight = null;
    apply(pose.position, pose.target, pose.fovDeg);
    return {from, to: {position: pose.position.clone(), target: pose.target.clone()}};
  }

  stage.flight = {
    startedAt: now(),
    duration,
    fromPosition: from.position,
    fromTarget: from.target,
    toPosition: pose.position,
    toTarget: pose.target,
    fromFov: stage.camera.fov,
    toFov: pose.fovDeg
  };
  startLoop();
  return {from, to: {position: pose.position.clone(), target: pose.target.clone()}};
}

/** 把相机框到一组包围盒（世界坐标，米）。 */
export function frameStage3D(box, options = {}) {
  if (!stage || !box || !box.min || !box.max) return null;
  const center = new THREE.Vector3().addVectors(box.min, box.max).multiplyScalar(0.5);
  const size = new THREE.Vector3().subVectors(box.max, box.min);
  if (!Number.isFinite(size.length()) || size.length() === 0) return null;
  const radius = size.length() / 2;
  const distance = radius / Math.sin(THREE.MathUtils.degToRad(stage.camera.fov / 2)) * 1.05;
  const direction = options.direction ?? [1.05, 0.9, 1.25];
  const target = [center.x * MM, center.y * MM, center.z * MM];
  const azimuthDeg = THREE.MathUtils.radToDeg(Math.atan2(direction[2], direction[0]));
  const horizontal = Math.hypot(direction[0], direction[2]) || 1;
  const elevationDeg = THREE.MathUtils.radToDeg(Math.atan2(direction[1], horizontal));
  return flyCameraTo({
    target,
    azimuthDeg,
    elevationDeg,
    distanceMm: distance * MM,
    fovDeg: stage.camera.fov
  }, {instant: true});
}

function stepStageFrame() {
  if (!stage) return;
  const timestamp = now();
  const delta = Math.min(Math.max((timestamp - stage.lastFrameAt) / 1000, 0), 0.1);
  stage.lastFrameAt = timestamp;

  if (stage.flight) {
    const flight = stage.flight;
    const t = flight.duration <= 0 ? 1 : Math.min(1, (timestamp - flight.startedAt) / flight.duration);
    const eased = t * t * (3 - 2 * t);
    const position = new THREE.Vector3().lerpVectors(flight.fromPosition, flight.toPosition, eased);
    const target = new THREE.Vector3().lerpVectors(flight.fromTarget, flight.toTarget, eased);
    stage.camera.position.copy(position);
    stage.camera.lookAt(target);
    stage.camera.fov = flight.fromFov + (flight.toFov - flight.fromFov) * eased;
    stage.camera.updateProjectionMatrix();
    if (stage.controls) stage.controls.target.copy(target);
    else stage.target.copy(target);
    if (t >= 1) {
      stage.flight = null;
      if (stage.controls) stage.controls.update();
    }
  } else if (stage.controls) {
    stage.controls.update();
  }

  if (typeof stage.onFrame === 'function') stage.onFrame(delta);
  stage.renderer.render(stage.scene, stage.camera);
}

/** 单帧渲染（测试与截图同步用）。 */
export function renderStage3DFrame() {
  stepStageFrame();
}

/** 彻底释放：停循环、断开尺寸监听、丢上下文、清空单例。 */
export function disposeStage3D() {
  if (!stage) return false;
  stopLoop();
  stopObserving();
  const parent = stage.canvas?.parentNode;
  if (parent) parent.removeChild(stage.canvas);
  if (stage.controls && typeof stage.controls.dispose === 'function') stage.controls.dispose();
  if (typeof stage.renderer.dispose === 'function') stage.renderer.dispose();
  if (typeof stage.renderer.forceContextLoss === 'function') stage.renderer.forceContextLoss();
  stage.scene.clear();
  stage = null;
  return true;
}
