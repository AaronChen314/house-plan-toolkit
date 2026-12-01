# 工单 2B（Wave 2 · 并行流 B）：2D 精密制图平面、防压字标注与微调交互视口

> **派单说明**：在 Wave 1（`1a–1d`）全部合入后启动。本工单独立实现 2D 精密平面视口组件，与 `2a`（五区外壳）、`2c`（3D/对比/画廊视口）**100% 文件隔离，可同时并行开发**。

---

## 1. 开工前必读

1. `docs/design-studio.md` §3.1（三通道图面语义）、§4（M1 · 2D 精密平面）、§7（选择与画布精调规则）。
2. `docs/design-studio-tech.md` §6.1–§6.2（视口宿主契约与二维双层 Canvas + SVG 架构）。
3. 现有可复用代码：`src/studio/app/canvas/camera.js`（毫米坐标相机 `toModel / panBy / zoomAt / fitBox`）、`src/studio/app/views/shared/pick.js`（Wave 1D 产出的拾取与循环候选内核）、`src/domain/geometry.mjs`（`ringArea` 多边形面积）。

---

## 2. 文件边界（严格执行）

### 允许新增或修改的文件（独占）
- 新增 `src/studio/app/views/shared/rulers.jsx`（自适应毫米顶标尺、左标尺、右下比例尺与指北针）
- 新增 `src/studio/app/views/plan2d/Plan2DView.jsx`（2D 平面视口主组件，接收标准 `ViewportProps`）
- 新增 `src/studio/app/views/plan2d/draw.js`（双层 `<canvas>` 绘制纯逻辑 + 房间标签防压字坐标计算纯函数）
- 新增 `src/studio/app/views/plan2d/overlay.jsx`（`<svg>` 交互与态势叠加层）
- 新增 `tests/studio-plan2d.test.mjs`

### 严禁触碰的文件
- `src/studio/app/shell/**`、`src/studio/app/modes/**`、`src/studio/app/views/{stage3d,split,compare,gallery}/**`、`src/studio/app/main.jsx`、`src/studio/styles.css`。

---

## 3. 精确实现规范

### 3.1 三层混合渲染架构（兼顾五万图元 60fps 与 DOM 可测性）

1. **L0 底图 `<canvas>`**：当 `layers.underlay` 开启且项目存在 `output/cad/underlay.png` + `underlay.json` 时，按 `mmPerPx / origin / rotationDeg` 矩阵绘制半透明底图（默认关闭）。
2. **L1 空间构件 `<canvas>`（`draw.js`）**：
   - 温润制图纸底色（`#f6f4ee`）与自适应毫米网格（随缩放自动切换 200mm / 1000mm / 5000mm 步长）；
   - 可选 CAD 图元折线层（按当前相机可见包围盒请求 `/api/geometry?project=...&box=...`，单次上限 5000 条，绝不请求整包 `source.json`！节点总数超 6000 时自动 LOD 降级为包围盒细框）；
   - 房间底色填充（干区暖米、厨卫冷青、阳台浅绿）；
   - 家具与定制柜轮廓（方案新增 `D-*` 家具用浅群青底色区分于原图家具）；
   - 墙体与柱体绘制（严格区分：`load-bearing / exterior` 深炭黑实填、`partition` 冷灰、`action === 'demolish'` 朱砂红虚线框 + 斜影填充、`action === 'new'` 群青蓝实填）；
   - 门窗洞口挖白与窗双线、门扇实体线及虚线开启扇弧；
   - **房间名称与净面积防压字算法（导出纯函数 `computeRoomLabelPosition(room, obstacles)` 供单测）**：
     - 面积一律调用 `src/domain/geometry.mjs` 的 `ringArea` 换算为 `m²`（保留 1 位小数）；
     - 若房间几何中心与该房间内的家具/新砌墙包围盒重叠，沿房间内候选采样网格挑选距离家具与墙边界最远的内部自由点放置文字，并加浅色描边光晕（`strokeText` 衬底），确保家具绝不压住房间名称与面积！
3. **L2 交互与态势 `<svg>`（`overlay.jsx`）**：
   - 悬停预亮光带（鼠标移上墙/门/房间时高亮轮廓并在角落浮标提示自然名称 + 尺寸 + 承重性质）；
   - 选中态高亮框与控制手柄（挂 `data-testid="plan2d-selected"`）；
   - 低置信度构件（`confidence[handle]?.confidence < 0.8`）绘制琥珀色 `?` 提醒圆标；
   - `issues` 中的阻断错误对象绘制红色定位警示环；
   - 固定机位视锥图标（`layers.cameras` 开启时绘制，点击选中并触发 `onCameraSelect`）；
   - **CLI 实时更新呼吸脉冲环**：对 `pulseHandles` 中的构件渲染青色脉冲动画环；
   - 拖拽框选矩形框（左→右实线蓝框包含选，右→左虚线绿框相交选）。

### 3.2 交互手感与精调动作

- 平移缩放：滚轮以光标为中心缩放，空格+左键或中键拖拽平移，双击或按 `F` 自适应全图（`fitBox`）；支持外部传入 `externalCamera` / `onCameraChange`（供 `CompareView` 双视口零延迟同步平移缩放复用！）。
- 点击拾取：调用 `views/shared/pick.js` 的 `hitTestPlan` 与 `cycleCandidate`（重叠处连续点击或按 `Tab` 切换候选，右上角轻提示 `候选 1/3`）；**门扇开启弧在 SVG 与拾取中一律穿透，绝不遮挡门洞所在墙段**。
- 精调态工具响应（通过 `onMutatePayload(prev => next)` 修改本地草稿，不直接发网络请求）：
  - `tool === 'select'`：点选或框选（框选多面非承重隔墙后浮出批量操作条：一键批量标拆除 + 统一填一次改造说明）；
  - `tool === 'demolish'`：点击非承重原图墙体即时切换 `demolish / keep`（点击承重墙或外墙时即时阻断并提示「承重墙与外墙不可拆除」）；
  - `tool === 'newwall'`：两点吸附绘制新砌隔墙段（生成唯一 `D-Wxx` ID）；
  - `tool === 'furniture'`：在点击位置放置预设尺度家具/岛台块（生成唯一 `D-Fxx` ID，选中后可拖拽平移）。

---

## 4. 必写测试（`tests/studio-plan2d.test.mjs`）

1. `computeRoomLabelPosition`：当房间正中央放了一张大双人床或茶几时，算出的文字坐标自动避开家具包围盒且仍严格落在房间多边形内部（`pointInPoly` 为真）。
2. `draw.js` 墙体样式分类纯函数：承重墙、普通隔墙、拆除墙、新砌墙各自映射到正确的颜色与线型描述。
3. esbuild 打包校验：`Plan2DView.jsx` 及其子模块零语法错误、零未解析导入。

---

## 5. 完成自检命令（全部退出码为 0 方可交付）

```sh
node --test tests/studio-plan2d.test.mjs
npm run verify
```
