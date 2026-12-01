# 工单 2C（Wave 2 · 并行流 C）：单实例 3D 白模舞台、二三维同屏、方案对比与效果图拉帘核验

> **派单说明**：在 Wave 1（`1a–1d`）全部合入后启动。本工单负责三维白模引擎抽离、单实例 WebGL 守卫、二三维分屏、方案对比与图纸/效果图画廊，与 `2a`、`2b` **100% 文件隔离，可同时并行开发**。

---

## 1. 开工前必读

1. `docs/design-studio.md` §4（M2 3D 空间舞台、M3 二三维同屏、M4 方案对比、M5 图册与效果图几何锁核验）。
2. `docs/design-studio-tech.md` §6.3–§6.4（**单实例 WebGL 生命周期守卫**与内存合并模型直驱，严禁写 `output/` 反读）。
3. 现有代码：`src/viewers/white-model/viewer.js`（仓库已有的 `three@0.170.0` 白模查看器）、`src/contracts/rendering.mjs`（`normalizeCamera`）、`src/contracts/documents.mjs`（`LAYERS`）。

---

## 2. 文件边界（严格执行）

### 允许新增或修改的文件（独占）
- 新增 `src/viewers/white-model/scene-builder.mjs`（从 `viewer.js` 无损提炼的可复用 Three.js 场景几何构建函数）
- 修改 `src/viewers/white-model/viewer.js`（改为复用 `scene-builder.mjs`，**必须确保 `space build --project examples/two-level/project.json` 与 `src/checks/white-model.mjs` 100% 行为不变通过**！）
- 新增 `src/studio/app/views/stage3d/singleton.js`（全局唯一 `WebGLRenderer` 实例池与 DOM 挂载迁移守卫）
- 新增 `src/studio/app/views/stage3d/Stage3DView.jsx`
- 新增 `src/studio/app/views/split/SplitSyncView.jsx`
- 新增 `src/studio/app/views/compare/CompareView.jsx`
- 新增 `src/studio/app/views/gallery/SheetViewer.jsx`
- 新增 `src/studio/app/views/gallery/GeometryLockView.jsx`
- 新增 `tests/studio-stage3d.test.mjs`

### 严禁触碰的文件
- `src/studio/app/shell/**`、`src/studio/app/modes/**`、`src/studio/app/views/plan2d/**`（`SplitSyncView` 和 `CompareView` 通过接收 `renderPlan2D(props)` 插槽属性调用 2D 平面，从而与 `2b` 完全解耦零冲突！）、`src/studio/app/main.jsx`、`src/studio/styles.css`。

---

## 3. 精确实现规范

### 3.1 提炼共享白模几何构建器（`src/viewers/white-model/scene-builder.mjs`）

从 `src/viewers/white-model/viewer.js` 提炼纯 Three.js 构建逻辑（不依赖全局 `document.getElementById('model-data')`）：
- 导出 `populateWhiteModelScene(rootGroup, modelData, options = {})`：
  - `options`：`{cutWallLow: true, exploded: false, ghostDemolish: true, selectedId: null, errorIds: new Set()}`；
  - **设计方案专属材质区分**：
    - 保留原墙：素白石膏漫反射材质（`#fafaf7`）+ 柔和边线；
    - **已拆除墙体（`action === 'demolish'`）**：`ghostDemolish === false` 时不生成网格（直观展示砸墙打通后的通透空间）；`ghostDemolish === true` 时渲染为半透明朱砂红体块（`opacity: 0.22, transparent: true, depthWrite: false`）+ 红色边线，方便核对砸墙前后的梁位与采光变化；
    - **新砌墙体（`action === 'new'`）**：浅青蓝灰材质（`#dceaf2`）+ 深蓝棱边；
    - **选中与错误高亮**：匹配 `selectedId` 的墙/家具叠加天蓝高亮色，匹配 `errorIds` 的对象叠加警示红框；
  - 导出 `disposeGroupResources(group)`：递归遍历调用 `geometry.dispose()` 与 `material.dispose()`（纹理存在时一并释放），杜绝频繁切换方案版本造成显存泄漏。

### 3.2 全局唯一 WebGL 舞台守卫（`src/studio/app/views/stage3d/singleton.js`）

严格落实 `docs/studio.md` 红线：**一个页面任何时刻最多保留 1 个 WebGL 舞台实例**。
- 维护模块级单例 `{renderer, scene, camera, controls, canvas, mountedHost, rafId}`：
  - `mountStage3D(hostElement, onFrame)`：
    - 首次调用时惰性创建唯一 `THREE.WebGLRenderer`（`canvas.dataset.webgl = 'stage3d'`）；
    - 若此前挂在另一个 DOM 容器（例如刚从 `3D 全屏` 切到 `二三维同屏` 右半屏），直接执行 `hostElement.appendChild(canvas)` 迁移同一个 `<canvas>` 并根据 `ResizeObserver` 更新 `renderer.setSize`，**绝不新建第二个 `WebGLRenderer`**；
    - 启动单个 `requestAnimationFrame` 按需渲染循环。
  - `unmountStage3D(hostElement)`：停止 `rafId` 帧循环并从已卸载宿主移出 `canvas`；提供 `disposeStage3D()` 供测试或极端内存回收显式释放上下文。
  - `flyCameraTo(cameraSpec)`：接收 `normalizeCamera({target, azimuthDeg, elevationDeg, distanceMm, fovDeg})` 参数，在 280ms 内平滑插值相机位置与 `controls.target`。

### 3.3 四个多模态视图组件

1. **`Stage3DView.jsx`**：
   - 挂载 `mountStage3D`，当 `model / floor / stage3dOptions / selection` 变化时重建场景组（先 `disposeGroupResources` 旧组，耗时控制在 `<80ms`）；
   - 支持点击三维网格拾取构件（`THREE.Raycaster` 读取 `mesh.userData.pickTarget` 回调 `onSelect`）；
   - 预留 `glbUrl` 可选属性（供 M8 挂载深化 `.glb` 切换，当前无 `.glb` 时纯粹渲染实时版本白模）。
2. **`SplitSyncView.jsx`（二三维同屏联动）**：
   - 左右双栏并排（左栏调用 `props.renderPlan2D({...props, compact: true})`，右栏渲染 `<Stage3DView {...props} />`）；
   - 左侧点选墙体、家具或相机图标时，右侧 3D 实时高亮对应体块或调用 `flyCameraTo` 飞向对应室内透视角。
3. **`CompareView.jsx`（双方案 / 跨稿次比选）**：
   - 上半区（占比约 72%）：
     - `style === 'side'` 时左右并排两个 `renderPlan2D`，共享同一个 `camera` 状态引用（平移缩放左侧，右侧零延迟同步跟随！）；
     - `style === 'overlay'` 时单视口叠图高亮差异构件；
   - 下半区（固定高约 185px 滚动表）：渲染 `/api/diff` 返回的结构化取舍对照表（各房间净面积对比、拆墙米数对比、新砌墙米数对比、改动要点；**表格第一列强制 `white-space: nowrap` 防止行标题断字**）。
4. **`SheetViewer.jsx` & `GeometryLockView.jsx`（图纸与效果图画廊）**：
   - `SheetViewer.jsx`：加载当前版本对应的确定性施工图或彩平图 SVG（`/api/file?project=...&path=...`），对施工图提供按 `LAYERS`（原墙保留 / 拆除墙体 / 新砌隔墙 / 尺寸标注 / 施工说明）独立切换图层显隐的胶囊条；若图纸尚未生成或已过期，给出清晰的大白话空状态与 `[一键生成最新图纸]` 按钮（走 `/api/run`）。
   - `GeometryLockView.jsx`：将固定视角白模底图与渲染效果图上下叠放，提供 **左右拉帘滑杆（CSS `clip-path: inset(0 0 0 ${split}%)`）** 与 **半透明叠透滑杆**，左侧标题左对齐、右侧标题右对齐（防止被 `clip-path` 裁掉文字！）；若当前项目尚无 `render.interior` 产物，展示清晰说明与终端/Skill 出图指引，不伪造假通过状态。

---

## 4. 必写测试（`tests/studio-stage3d.test.mjs`）

1. 回归测试：确保提炼 `scene-builder.mjs` 后，`tests/build.test.mjs` 全绿，白模构建产物正常。
2. `populateWhiteModelScene` 纯内存测试（Three.js 的 `Group / Mesh / ExtrudeGeometry` 可在 Node 环境无需 WebGL 直接构造几何体！）：
   - 传入 `mergeDesign` 合并后的模型，断言保留墙、新砌墙各自生成网格；
   - `ghostDemolish: true` 时拆除墙生成半透明网格，`ghostDemolish: false` 时拆除墙网格不生成；
   - `disposeGroupResources` 正常释放所有几何与材质且不抛错。
3. 单例守卫逻辑测试（注入 mock renderer）：连续在两个容器间切换 `mountStage3D(hostA)` -> `mountStage3D(hostB)`，断言底层 `createRenderer` 只被调用 **1 次**。
4. esbuild 打包测试：`Stage3DView / SplitSyncView / CompareView / SheetViewer / GeometryLockView` 全部编译通过。

---

## 5. 完成自检命令（全部退出码为 0 方可交付）

```sh
node --test tests/build.test.mjs tests/studio-stage3d.test.mjs
node bin/space.mjs build --project examples/two-level/project.json
npm run verify
```
