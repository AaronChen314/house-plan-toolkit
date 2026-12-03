# 设计工作台（Studio）架构收敛与重构方案

配套：[工作台产品方案](design-studio.md) · [前端与协同技术基线（M7）](design-studio-tech.md) · [本地工作台说明](studio.md) · [系统总架构](architecture.md) · [总实现路线图](roadmap.md) · [开发与调试红线](contributing.md)。

> **定位（M7.5 已落地）**：M7 已跑通「原始房况 → 方案设计 → 出图交付」三阶段闭环与终端 SSE 实时协同，但因 M6 标注画布与 M7 五区光桌两代代码叠加，重构前 `src/studio/` + `src/server/` 膨胀至约 **1.5 万行**，出现双右栏套娃、双 2D 画布并存、6 层插槽透传与状态三头管理。本方案在不引入任何新第三方依赖、不改变对外产品交互闭环的前提下，已按 **Wave R0 → R3** 全部落地完成：服务端拆平为 5 个职责模块、前端抽离纯 JS `core/controller.js` 与共享 `canvas2d/` 内核、首屏 `/app.js` 减重 **78%**（1.59 MB → 350 KB）、全量模块控制在 `< 550` 行以内且 `tests/studio-arch.test.mjs` 架构守卫零豁免全绿。

---

## 0. 收敛目标与量化指标

| 维度 | 重构前现状（M7 初版） | 重构后目标（M7.5 收口） |
|---|---|---|
| **代码总规模（`src/studio` + `src/server`）** | ~15,300 行（多处超千行大文件） | **~11,500 行以内**（净减 2,500+ 行重复与胶水代码，单文件原则 `< 450` 行） |
| **组件渲染穿透深度** | 6 层（`main → AppShell → Mode → renderViewport → ViewportHost → Plan2DView`） | **3 层**（`WorkbenchShell → Feature → PlanCanvas / Stage3DView`，零 render-prop 绕路） |
| **2D 平面渲染引擎数量** | 2 套平行维护（`canvas/*` ~2,000 行 + `views/plan2d/*` ~3,180 行） | **1 套全局共享 `canvas2d/`**（统一图层管线 + 按阶段挂载可插拔 Tool） |
| **外壳职责（`AppShell`）** | 815 行上帝组件（6 个拉数 `useEffect` + 路由改道 + 250 行动作拼接） | **`< 180` 行纯五区 CSS Grid 布局壳**（副作用全部下沉至纯 JS `kernel/controller.js`） |
| **服务端路由结构** | 按历史批次裂为 `studio.mjs` + `studio-api.mjs`（1074 行），残留 `/api/components` | **`src/server/studio/` 4 个职责模块**（写操作 100% 归一到 `POST /api/run`，单项目共享 SSE Watcher） |
| **错误与门禁文案链路** | 服务端丢 `error.code`，前端靠正则 `scrubInternal` 抠报错字符串 | **结构化 `code + details` 全链路直透**，前端仅查 `kernel/copy.js` 白话字典 |
| **内部防御噪音代码** | 764 处 `?.`、37 处静默裸 `catch {}`、3 套多态几何互猜、多别名兜底 | **边界一次归一化，内部直取字段快速失败（Fail-Fast）**，前期单步净减 ~900 行防御胶水 |
| **首屏 JS 解析负担** | 单包内联全量 `three@0.170.0`，只看 2D 也要解析 3D 引擎 | **esbuild 代码分割（Code Splitting）**，`stage3d` 按需动态加载；开发态支持 `--watch` 毫秒级热更新 |

---

## 1. 现状诊断：七大结构性病灶

| # | 病灶 | 现有代码位置 | 具体表现与维护痛点 |
|---|---|---|---|
| **1** | **两代应用硬套娃（双右栏 / 双底栏）** | [`src/studio/app/modes/BaselineMode.jsx`](../src/studio/app/modes/BaselineMode.jsx)、[`src/studio/app/canvas/editor.jsx`](../src/studio/app/canvas/editor.jsx) | 外层 `AppShell` 常驻五区（含全局右检视栏 `InspectorPane` 与底栏 `CliDock`），但 `BaselineMode` 中央舞台直接嵌入了 M6 时期 1031 行的独立应用 `CanvasPanel`——自带 30+ 个 `useState`、独立 `canvas/api.js`、独立草稿存储，且在舞台内部又画了一套右抽屉 `canvas-drawer` 与底栏 `canvas-status`。 |
| **2** | **两套 2D 画布同质重复** | [`src/studio/app/canvas/`](../src/studio/app/canvas/) vs [`src/studio/app/views/plan2d/`](../src/studio/app/views/plan2d/) | 3D 侧已抽离共享 [`scene-builder.mjs`](../src/viewers/white-model/scene-builder.mjs)，但 2D 侧两套代码重复实现 `ResizeObserver`、底图 `underlay` 矩阵变换、`/api/geometry` 拉取、墙柱门窗 Canvas 渲染、框选与正交吸附（`Plan2DView.jsx` 甚至重写了一遍 `constrainOrtho`）。 |
| **3** | **6 层透传与 Render-Prop 迷宫** | [`src/studio/app/main.jsx`](../src/studio/app/main.jsx)、[`src/studio/app/views/ViewportHost.jsx`](../src/studio/app/views/ViewportHost.jsx) | 为表面规避 `import`，用 `renderViewport` 与 `renderPlan2D` 两层回调插槽层层打包透传 20+ 字段的 `modeProps / viewportProps`，语法解耦但语义强耦合，加一个交互参数需连穿 5 个文件。 |
| **4** | **状态“三头政权”，所有权打架** | [`core/store.js`](../src/studio/app/core/store.js)、[`shell/AppShell.jsx`](../src/studio/app/shell/AppShell.jsx)、各子视口 | ① `AppShell` 用 6 个带 `useRef` 锁的 `useEffect` 拉数并手写动作拼接，架空了声明式 [`core/commands.js`](../src/studio/app/core/commands.js)；② 对比功能的数据拉取裂在 `AppShell`（`/api/diff`）与 `ViewportHost`（右侧 `/api/model`）两处；③ `store.ui` 与 `Stage3DView` / `CompareView` 内部工具条状态重复且互相覆盖。 |
| **5** | **前后端契约断层，前端靠正则洗字** | [`src/server/studio.mjs`](../src/server/studio.mjs)、[`modes/DeliverMode.jsx`](../src/studio/app/modes/DeliverMode.jsx) | `/api/run` 失败返回 HTTP 200 且丢弃 `SpaceError.code`；`gate.blockers` 仅给拼装文本，逼迫前端用正则抠掉 `scheme-a#002`、`draft`、`H12`；同一个 `datasetName` 辅助函数在三处组件重复粘贴。 |
| **6** | **服务端按历史批次而非职责切分** | [`src/server/studio.mjs`](../src/server/studio.mjs)、[`src/server/studio-api.mjs`](../src/server/studio-api.mjs) | 老接口（`?path=`、残留专用写接口 `/api/components`）在 `studio.mjs`，新接口在 1074 行的 `studio-api.mjs`；每个 SSE 连接独立创建 `fs.watch` + `120ms` 轮询定时器，高频请求重复读盘算 SHA-256。 |
| **7** | **并行开发遗留的海量“过度防御”胶水** | 全仓 764 处 `?.`、37 处裸 `catch {}`（集中于 [`draw.js`](../src/studio/app/views/plan2d/draw.js)、[`locate.js`](../src/studio/app/core/locate.js)、[`store.js`](../src/studio/app/core/store.js)、[`AppShell.jsx`](../src/studio/app/shell/AppShell.jsx)） | 多 Agent 隔离开发时互不信任内部契约，每个文件各自写一套「猜 4 种多边形字段名、猜 3 层 model 嵌套、猜 5 种事件句柄键名、双轨受控/非受控签名、用 `try/catch {}` 静默吞掉纯函数异常、在纯浏览器组件判 `typeof window`」，既淹没核心逻辑，又掩盖真实契约 Bug。 |

---

## 2. 目标架构设计

核心原则：**抽走上帝组件副作用、合并唯一 2D 引擎、按三阶业务域纵切自治插槽、用静态单测锁死单向依赖**。

### 2.1 全局前后端分层与单向依赖图

```mermaid
flowchart TB
  subgraph Shell ["L4-D 布局外壳层 src/studio/app/shell/ (纯布局 <180行)"]
    WS["WorkbenchShell.jsx (五区 CSS Grid 容器)"]
    TB["TopModeBar.jsx · LineageRail.jsx · CliDock.jsx"]
  end

  subgraph Features ["L4-C 业务阶段层 src/studio/app/features/ (三阶自治插槽)"]
    FB["baseline/ 原始房况\n(标注 · 待核清单 · 几何索引)"]
    FD["design/ 方案设计\n(五模态切换 · 草稿微调 · 方案检视)"]
    FV["deliver/ 出图交付\n(三关门禁看板 · 离线包与快照导出)"]
  end

  subgraph Engines ["L4-B 共享视口引擎层 (纯受控渲染 · 禁 fetch · 禁写盘)"]
    C2D["canvas2d/ 唯一 2D 制图引擎\n(PlanCanvas + 图层管线 + 可插拔 Tool)"]
    S3D["stage3d/ 唯一 3D 舞台\n(Singleton WebGL + scene-builder)"]
    CMP["compare/ & gallery/\n(同步双视口对比 · 施工图 SVG · 几何锁拉帘)"]
  end

  subgraph Kernel ["L4-A 前端内核层 src/studio/app/kernel/ (纯 JS · 零 JSX)"]
    CTRL["controller.js (路由驱动预取 · 防竞态 · 动作编排)"]
    STR["store.js (route / remote / draft / runtime 四档状态)"]
    API["api.js (唯一 HTTP 与 SSE 客户端)"]
    CPY["router.js (Hash 唯一真相) · copy.js (结构化白话字典)"]
  end

  subgraph Shared ["L0-L1 跨端共享契约与纯函数层"]
    DOM["src/contracts/ + src/domain/\n(mergeDesign · diffDesign · snapping · geometry · checks)"]
  end

  subgraph Server ["L4-S 服务端薄 BFF 层 src/server/studio/"]
    S_IDX["index.mjs (静态服务 · esbuild 分包与 --watch)"]
    S_MOD["read-model.mjs (谱系/版本/合模查询 · 按 seq 快照缓存)"]
    S_GEO["read-geometry.mjs (SQLite R-tree 视口图元与几何)"]
    S_SSE["stream-hub.mjs (单项目共享 Watcher · SSE 扇出广播)"]
    S_RUN["POST /api/run (100% 唯一写入口 → L3 runCapability)"]
  end

  WS --> TB
  WS --> FB & FD & FV
  FB --> C2D
  FD --> C2D & S3D & CMP
  CMP --> C2D
  FB & FD & FV --> CTRL & STR & CPY
  CTRL --> STR & API & CPY
  C2D & S3D & CTRL --> DOM
  API --> S_IDX & S_MOD & S_GEO & S_SSE & S_RUN
  S_MOD & S_GEO --> DOM
```

### 2.2 分层职责与禁止项对照表

| 层 | 目录 | 允许依赖 | 核心职责 | 严禁出现的行为（静态扫描拦截） |
|---|---|---|---|---|
| **L4-D 布局外壳** | `src/studio/app/shell/` | `features/*`, `kernel/*` | 五区 CSS Grid 排布、左右栏/底坞折叠、挂载当前路由激活的 `Feature` 三插槽 | 禁 `fetch/getJson`、禁拼装能力参数、禁写业务状态判断 |
| **L4-C 业务阶段** | `src/studio/app/features/{baseline,design,deliver}/` | `canvas2d/`, `stage3d/`, `compare/`, `gallery/`, `kernel/*`, `domain/*` | 按阶段组装 `{Toolbar, Stage, Inspector}` 三件套，把 `store` 数据与 `controller` 意图回调绑定到共享视口 | 禁绕过 `controller` 直接发请求、禁手写几何/面积/规则判断、禁正则抠报错文本 |
| **L4-B 视口引擎** | `src/studio/app/{canvas2d,stage3d,compare,gallery}/` | `domain/*`, `contracts/*`, `viewers/white-model/scene-builder.mjs` | 纯受控渲染（2D 双层 Canvas + SVG、3D 单例 WebGL、SVG 图纸与卷帘），仅通过回调上报拾取与草稿变更意图 | **严禁 `import` `kernel/api` 或 `kernel/store`**、严禁 `fetch`、严禁读写 `localStorage` |
| **L4-A 前端内核** | `src/studio/app/kernel/` | `domain/*`, `contracts/*` | 唯一网络与 SSE 通道、Hash 路由同步、路由驱动预取与防竞态取消、声明式能力调用、四档状态与结构化白话映射 | **零 JSX / 零 DOM 渲染依赖**（必须在纯 Node `node --test` 环境直接运行） |
| **L4-S 服务端 BFF** | `src/server/studio/` | `capabilities/*`, `store/*`, `indexer/*`, `domain/*`, `contracts/*` | 静态资源与热更新、只读聚合查询（按 `events.jsonl` `seq` 缓存）、单项目共享 SSE 广播、转发 `POST /api/run` | 严禁新增 `/api/run` 以外的任何写接口、严禁绕过 `store` 写文件 |

---

## 3. 五大核心重构机制（去防御先行）

### 3.0 前置脱水机制：边界一次归一化，内部零过度防御（Parse at Boundary, Fail-Fast Inside）

> **为什么必须在最前期（Wave R0，拆合模块之前）先删过度防御代码？**
> 1. **避免把脏胶水搬进新内核**：若不先收窄数据形状就去拆 `controller` 或合并 `canvas2d`，`draw.js / pick.js / locate.js` 里三套“猜 4 种几何字段、猜 3 种选中格式、猜 2 层模型外壳”的防御分支会被原样抄进新引擎，新模块一出生就是臃肿的。
> 2. **把“静默回退假数据”变成“单测立刻报错（Fail-Fast）”**：当前代码用 37 处裸 `catch {}` 包裹纯函数与状态选择器（例如 `try { return selectWorkingModel(state); } catch { return baseModel; }`），一旦重构搬迁漏改了字段名，界面不会报错，而是静默退回底图掩盖 Bug。先删掉内部伪防御，后续波次的任何接线偏差都会在单测里毫秒级暴露。

```mermaid
flowchart LR
  subgraph Boundary ["唯一信任边界 (Boundary: Parse Once)"]
    B_SRV["server/studio/read-model.mjs\n统一跑 prepareModel + 结构化 error.code/blocker.code"]
    B_API["kernel/api.js & draft.js\n网络 JSON 解析 · localStorage 容错 · 归一化模型外壳"]
  end

  subgraph Inside ["Studio 内部纯信任区 (Internal: Zero Duck-Typing · Fail-Fast)"]
    I_STORE["kernel/store.js & controller.js\n唯一 Action 签名 · 零 data??payload 双猜 · 零静默吞错"]
    I_ENG["canvas2d/ & stage3d/ & locate.js\n直读标准 {floors, outer, holes} · 唯一 {kind, id} 选中态"]
    I_UI["features/* & WorkbenchShell\n唯一 store 注入 · 按 code 查表渲染白话 · 零 typeof window"]
  end

  B_SRV -->|"标准响应契约"| B_API
  B_API ==>|"唯一标准形状 (Canonical Shapes)"| I_STORE
  I_STORE ==>|"确定性 Props"| I_UI & I_ENG
```

#### （1）Studio 内部六类对象的唯一标准形状（废除一切多态别名）

| 对象 | 内部唯一合法形状（Canonical Shape） | 必须直接删除的过度防御代码 |
|---|---|---|
| **空间模型 `Model`** | `{schema: 'space-model/v1', defaults, floors: Floor[], cameras: Camera[]}`（在服务端读出口统一经 `prepareModel` 归一化） | 删 `state.remote?.model?.model \|\| state.remote?.model`；删 `locate.js` 中 `floorsOf` 把单层或裸对象猜成 `floors` 的 3 分支兜底。 |
| **平面多边形 `Polygon`** | `{outer: [x, y][], holes: [x, y][][]}`（新砌墙在 `mergeDesign` 中已生成标准多边形，草稿橡皮筋仅读 `{a, b, thicknessMm}`） | 删 `plan2d/draw.js`（`polygonOf`）、`pick.js`（`normalizePolygon`）、`locate.js`（`polygonBounds`）各自手写的 `polygon / ring / footprint / outline` 四键循环递归猜测。 |
| **选中目标 `Selection`** | `{kind: TargetKind, id: string} \| null`（框选多选仅作为工具内部局部数组 `batchIds: string[]`） | 删 `Plan2DView.jsx` 中既认数组 `selection[0]` 又认单对象的双形态兼容。 |
| **检查与门禁项 `Issue / Blocker`** | `{code: string, severity: 'error' \| 'warn', target: {kind, id} \| null, message: string}` | 删 `ViewportHost.jsx` 中 `item?.handle ?? item?.object ?? item?.id` 三重猜测；删 `DeliverMode.jsx` 中 `scrubInternal / stripHandles / latinWords` 正则抠报错字符串。 |
| **Store Action 与事件帧** | 每种 `action.type` 固定唯一字段名；SSE `store` 事件严格消费 `space-events/v1` 已定义字段 | 删 `store.js` 中全部 `action.data ?? action.payload`、`event?.versionSeq ?? event?.version` 及 `handles / uses / pulseHandles / handle / target` 五合一拼凑。 |
| **外壳与视口组件 Props** | `WorkbenchShell` 固定接收 `{projectPath, store, controller}`；3D 预设字段统一叫 `cutWallLow` | 删 `AppShell.jsx` 的 `useStudioState(store, providedState, providedDispatch)` 受控/非受控双轨兼容壳与重抄的 30 行 `defaultState()`；删 `ViewportHost` 中 `raw.cutLow ?? raw.cutWallLow` 与 `LOCK_TABS` 多别名集合；删 `DeliverMode` 传中文 `{name: '交付'}` 再由 `AppShell` 正则检测静默 `delete params.name` 的左右手互搏代码。 |

#### （2）“合法边界防御”与“内部过度防御”一刀切判准

| 场景 | 判定 | 处理方式 |
|---|---|---|
| 网络 HTTP / SSE 帧 `JSON.parse`、`localStorage` 读写配额异常、外部 `.glb` / 底图图片缺失、服务端校验外部 URL 查询参数 | **合法边界防御（保留）** | 收拢在 `kernel/api.js`、`kernel/draft.js`、`Stage3DView` 资产加载器与 `server/studio/` 入口处，报错必须转译为明确状态或结构化 `SpaceError`。 |
| 包裹纯函数（`selectWorkingModel`、`mergeDesign`、`resolveLevels`、`ringArea`）的 `try { ... } catch {}` | **过度防御（必删）** | 纯函数抛错说明内部数据契约已破损，必须直接让单测和开发控制台爆出调用栈，严禁静默吞错返回旧快照。 |
| 仅在浏览器挂载的 `.jsx` 组件内判断 `typeof window !== 'undefined'`、`typeof ResizeObserver === 'function'` | **过度防御（必删）** | 纯逻辑已抽入零 DOM 的 `kernel/`，`.jsx` 视图层默认运行于现代浏览器（Chrome/Safari/Edge），直接调用标准 Web API。 |
| 父组件已归一化的列表（如 `cameras`），子组件再合并 3 个来源去重一遍 | **过度防御（必删）** | 只在 `selectWorkingModel` 出口聚合并去重一次，下游视口直接只读消费 `model.cameras`。 |

### 3.1 三阶自治插槽协议（消灭“M6 套娃”与双右栏）

不再让外层外壳写死「方案概览」右栏并把 `BaselineMode` 当黑盒塞进中间，而是定义统一的 **Feature 插槽接口**：每个业务阶段模块导出 `{Toolbar, Stage, Inspector}` 三个组件片段，由 `WorkbenchShell` 注入固定五区网格。

```mermaid
flowchart LR
  Route["URL Hash 路由态\n#/baseline | #/design | #/deliver"] --> ActiveFeature{"当前激活 Feature"}

  ActiveFeature -->|"mode = baseline"| F1["features/baseline\n导出 {Toolbar, Stage, Inspector}"]
  ActiveFeature -->|"mode = design"| F2["features/design\n导出 {Toolbar, Stage, Inspector}"]
  ActiveFeature -->|"mode = deliver"| F3["features/deliver\n导出 {Toolbar, Stage, Inspector}"]

  subgraph Grid ["WorkbenchShell 五区固定网格 (全局唯一骨架)"]
    Z1["顶栏 TopModeBar: 阶段切换 · 跟随终端 · 阶段主动作"]
    Z2["左轨 LineageRail: 房况底图卡 · 方案手风琴 · 视角与图纸"]
    Z3["中央舞台区: StageToolbar 插槽 + StageBody 插槽"]
    Z4["右侧检视栏 (全局唯一 332px): InspectorBody 插槽"]
    Z5["底栏 CliDock (全局唯一 40px): SSE 进度 · 毫米坐标 · 产物预览"]
  end

  F1 & F2 & F3 ==>|"注入主舞台"| Z3
  F1 & F2 & F3 ==>|"注入右检视栏 (消灭画布内置右抽屉)"| Z4
```

- **切到 `baseline`（原始房况）**：`Stage` 渲染 `PlanCanvas`（或待核清单/索引表），原 `canvas/editor.jsx` 内置的「属性 / 未识别清单 / 图层与底图校准」直接作为 `baseline.Inspector` 挂进全局右侧 332px 检视栏；光标毫米坐标与草稿状态统一汇入全局底栏 `CliDock`。
- **切到 `design`（方案设计）**：`Stage` 按模态渲染 `PlanCanvas / Stage3DView / SplitSyncView / CompareView / SheetViewer`，`Inspector` 渲染「下一步指引 + 方案概览/选中详情 | 检查 | 改动与终端」。
- **切到 `deliver`（出图交付）**：`Stage` 渲染三关清点看板与成果清单，`Inspector` 渲染当前交付摘要与等价 CLI 归档命令（或按需自动收起右栏留出宽屏看板）。

### 3.2 纯 JS 控制器（`kernel/controller.js`）与状态唯一归属铁律

将原先堆在 `AppShell.jsx` 组件内部的 6 个 `useEffect` 拉数瀑布、首屏默认路由推断、以及 250 行手工命令拼装全部下沉为无框架依赖的 `createStudioController({store, api, router})`：

```mermaid
sequenceDiagram
  autonumber
  actor User as 设计师 (浏览器)
  participant View as Feature / PlanCanvas
  participant Ctrl as kernel/controller + store
  participant Hub as server/studio (BFF + StreamHub)
  participant Cap as L3 runCapability + L2 Store
  actor CLI as 终端 CLI / AI Agent

  Note over User,Cap: 1. 路由驱动单向取数 (视图组件零 fetch)
  User->>Ctrl: 切换路由 #/design/a/2/compare/b/1
  Ctrl->>Hub: 并行请求 /api/design + /api/diff + 右侧 /api/model (带请求序号防竞态)
  Hub-->>Ctrl: 命中 seq 内存快照或聚合返回
  Ctrl->>View: 原子更新 store.remote，纯 Props 同步渲染

  Note over User,Cap: 2. 本地草稿微调与显式提交 (唯一写入口)
  User->>View: 在 PlanCanvas 点墙拆除 / 拖摆家具
  View->>Ctrl: onDraftMutate (写 store.draft + 50步撤销栈)
  Ctrl->>View: 调用 domain/mergeDesign 内存实时合成 2D/3D 预览
  User->>Ctrl: 点击「存为新稿」
  Ctrl->>Hub: POST /api/run (design.patch + 三元基准锁)
  Hub->>Cap: 校验乐观锁 → 原子写 003.json → 写 events.jsonl
  Cap-->>Ctrl: 返回 {ok: true, data: {seq: 3}} (失败则透传结构化 error.code)

  Note over User,CLI: 3. 终端 / AI 并发写入与草稿保护隔离
  CLI->>Cap: space render colorplan / space design patch
  Cap->>Hub: 追加 .space/events.jsonl 与 jobs/active.jsonl
  Hub-->>Ctrl: 单项目共享 Watcher 推送 SSE (job 进度 / store 事件)
  alt 存在未提交脏草稿 (draft dirty)
    Ctrl->>View: 冻结当前画布不重取，弹出「上游已更新」冲突横幅
  else 查看态且开启跟随终端
    Ctrl->>Hub: 按最新 seq 增量刷新受影响快照
    Hub-->>Ctrl: 返回最新合并模型与产物清单
    Ctrl->>View: 平滑切至新稿 + 变更构件播放 2s 脉冲环
  end
```

#### 状态唯一归属决策表（杜绝多处备份打架）

| 状态类别 | 唯一合法存放处 | 典型字段 | 硬约束 |
|---|---|---|---|
| **导航与定位态** | `store.route`（双向绑定 `location.hash`） | `workMode`, `dataset`, `subview`, `scheme`, `seq`, `modality`, `floor`, `rightScheme`, `rightSeq` | 刷新或分享 URL 必须还原同一画面；禁止组件另存 `activeModality` 副本 |
| **远端权威快照** | `store.remote` | `project`, `designs`, `design`, `model`, `rightModel`, `diff`, `baselineDataset`, `cadGeometry` | **仅 `controller.js` 可写**；进入 `compare` 时由 `controller` 并行预取 `diff + rightModel` |
| **未保存编辑草稿** | `store.draft`（镜像持久化 `localStorage`） | `kind: 'trace' \| 'design'`, `base`, `payload / items`, `undoStack`, `redoStack` | 原始房况补画草稿与方案拆改草稿共用同一套撤销栈与上游冲突保护机制 |
| **终端协同运行态** | `store.runtime` | `connected`, `followCli`, `lock`, `activeJob`, `events`, `pulseHandles`, `upstreamNotice`, `toast`, `busy` | 由 SSE 流与 `controller.exec()` 统一驱动，不在 `AppShell` 另开局部 `busy/error/toast` |
| **纯视口局部瞬态** | 对应视口组件内部 `useState` | 3D 剖低/爆炸/漫游预设、对比并排/叠图模式、鼠标悬停对象、橡皮筋框选矩形 | **谁渲染控制按钮谁就近持有**，从 `store.ui` 移除重复的 `stage3dOptions` 等冗余字段 |

### 3.3 全局唯一 `canvas2d` 制图引擎（图层管线 + 可插拔 Tool）

对标 3D 侧共享 `scene-builder.mjs` 的成功经验，把原 `canvas/*` 与 `views/plan2d/*` 合流为单一受控制图引擎 `src/studio/app/canvas2d/`：

```mermaid
flowchart TB
  subgraph Props ["PlanCanvas 受控输入 (纯 Props + 意图回调)"]
    P1["scene: {underlay, cadEntities, model, draftOverlay, issues, pulseHandles}"]
    P2["camera: 外部受控视口或内部自适应视口 (camera.js)"]
    P3["activeTool: 工具状态机实例 + onDraftMutate / onSelect"]
  end

  subgraph Pipeline ["共享双 Canvas + 单 SVG 渲染管线 (canvas2d/layers/)"]
    L0["L0 Base Canvas: 栅格底图矩阵变换 (underlay.js)"]
    L1["L1 Main Canvas: CAD 折线 (LOD) + 楼板/房间色块 + 墙柱门窗 + 拆改/家具 + 标尺"]
    L2["L2 Interactive SVG: 悬停光带 + 选中手柄 + 吸附十字 + 阻断红环 + 机位视锥 + CLI 脉冲"]
  end

  subgraph Tools ["可插拔交互工具集 (canvas2d/tools/ · 共用 pick.js 与 domain/snapping.mjs)"]
    T_BASE["原始房况工具包 (traceTools)\n点选改判 · 连续画墙(键入长度) · 画柱 · 门窗开洞 · 待确认标记"]
    T_DES["方案设计工具包 (designTools)\n点选循环 · 点墙拆留 · 框选批量拆墙 · 新砌隔墙 · 摆放拖拽家具 · 机位拖拽"]
    T_RO["只读联动工具包 (viewTools)\n双视口同步平移缩放 · 点击飞向定位"]
  end

  Props --> Pipeline
  Tools -->|"驱动临时橡皮筋与草稿变更"| Pipeline
  T_BASE -->|"写 traceDraft"| StoreDraft["store.draft"]
  T_DES -->|"写 payloadDraft"| StoreDraft
```

#### 标准 Tool 插件契约（新增交互工具只需加一个 `< 120` 行纯模块）

```js
// src/studio/app/canvas2d/tools/tool-contract.js
export const exampleTool = {
  id: 'draw-wall',
  cursor: 'crosshair',
  onPointerDown(ctx, pointMm, event) {},
  onPointerMove(ctx, pointMm, event) {},
  onPointerUp(ctx, pointMm, event) {},
  onKeyDown(ctx, event) {},              // 如键入精确毫米长度、Esc 逐级取消
  renderOverlay(ctx, transientState) {}  // 返回当前工具专属临时 SVG 橡皮筋/尺寸气泡
};
```

### 3.4 服务端薄 BFF 拆平与结构化契约穿透

将 `src/server/studio.mjs` 与 `src/server/studio-api.mjs` 合并重组为 `src/server/studio/` 下的 4 个小模块，消除历史包袱：

1. **写入口彻底唯一化**：移除历史遗留的 `POST /api/components`，前端统一调用 `POST /api/run`（`capability: 'annotation.assign'`）；所有只读接口统一使用 `?project=<project.json>` 参数（兼容旧 `?path=` 别名但内部归一）。
2. **错误与门禁结构化直透**：
   - `POST /api/run` 捕获异常时保留完整结构：`{ok: false, code: e.code || 'E_EXEC_PROCESS', message: e.message, details: e.details || null, logs: e.logs || []}`；
   - `/api/design` 的 `gate.blockers` 每条附结构化字段：`{code: 'VERSION_NOT_CONFIRMED' | 'CHECK_ERRORS' | 'UNCONFIRMED_STRUCTURE' | 'DOC_STALE' | 'REJECTED_HANDLES', docKind?, handles?, message}`，前端 `kernel/copy.js` 直接按 `blocker.code` 映射设计师大白话与一键修复路由，彻底删除 `DeliverMode.jsx` 的正则清洗函数。
3. **单项目共享 SSE `StreamHub` 与按 `seq` 读缓存**：
   - 同一项目打开多个浏览器标签页时，服务端只维护 **1 套 `fs.watch(.space)` + 1s 兜底低频对账**，向该项目订阅集合扇出广播；
   - `read-model.mjs` 以 `(projectDir, latestEventSeq, registryStamp)` 为键缓存谱系摘要与合并模型，未发生新写入时切换视图零磁盘重算哈希。
4. **开发态毫秒级热更新（`space studio --watch`）**：
   - 开启 `--watch` 时使用 `esbuild.context()` 增量重编前端 bundle 并动态读取 `styles.css`，构建完成后通过 `StreamHub` 推送 `event: reload`，浏览器自动刷新并依托 URL Hash + `localStorage` 草稿原位恢复。

---

## 4. 新旧目录与文件迁移映射总表

| 现有路径（重构前） | 目标路径（重构后） | 处置动作 |
|---|---|---|
| `src/server/studio.mjs` + `src/server/studio-api.mjs` | `src/server/studio/{index,read-model,read-geometry,stream-hub}.mjs`（原 `src/server/studio.mjs` 仅留 5 行兼容重导出 `startStudio`） | **拆平重组**（删 `/api/components`，补结构化 `code` 与共享 Watcher） |
| `src/studio/app/core/transport.js` + `core/stream.js` + `canvas/api.js` | `src/studio/app/kernel/api.js` | **三合一**（唯一 HTTP + SSE 客户端，删除 `canvas/api.js`） |
| `src/studio/app/core/route.js` | `src/studio/app/kernel/router.js` | **迁入** |
| `src/studio/app/core/{store,draft}.js` | `src/studio/app/kernel/{store,draft}.js` | **迁入瘦身**（清掉 `store.ui` 与视口重复开关，统一 `trace / design` 草稿外壳） |
| `src/studio/app/core/commands.js` + `AppShell.jsx` 内手写动作函数 | `src/studio/app/kernel/{commands,controller}.js` | **收口**（所有写能力调用必须经 `commands.js` 参数构造器，清空 `AppShell` 内手写拼参） |
| `src/studio/app/core/copy.js` + 各组件散落的 `datasetName / scrubInternal` | `src/studio/app/kernel/copy.js` | **归一**（删除 3 处重复 helper 与 `DeliverMode` 正则抠字） |
| `src/studio/app/core/locate.js` | `src/studio/app/kernel/locate.js` | **迁入** |
| `src/studio/app/canvas/camera.js` + `views/shared/{pick.js,rulers.jsx}` | `src/studio/app/canvas2d/{camera.js,pick.js,rulers.jsx}` | **合流底座** |
| `src/studio/app/canvas/render-canvas.js` + `views/plan2d/draw.js` | `src/studio/app/canvas2d/layers/{underlay,cad-entities,space-model,design-overlay}.js` | **按图层拆薄合并**（每个图层绘制器 `< 300` 行，消除双份绘制代码） |
| `src/studio/app/canvas/{editor.jsx,overlay.jsx,shortcuts.js}` + `views/plan2d/{Plan2DView.jsx,overlay.jsx}` | `src/studio/app/canvas2d/{PlanCanvas.jsx,OverlaySvg.jsx}` + `canvas2d/tools/{trace-tools,design-tools}.js` | **合流唯一 2D 舞台**（退役整个旧 `src/studio/app/canvas/` 目录） |
| `src/studio/app/canvas/{properties,queue,layers}.jsx` + `modes/BaselineMode.jsx` | `src/studio/app/features/baseline/{index,BaselineStage,BaselineInspector,SurveyChecklist,GeometryIndex}.jsx` | **去套娃重装**（原画布内置右抽屉变为 `BaselineInspector` 注入全局右栏） |
| `src/studio/app/modes/DesignMode.jsx` + `views/ViewportHost.jsx` + `shell/InspectorPane.jsx` | `src/studio/app/features/design/{index,DesignToolbar,DesignStage,DesignInspector}.jsx` | **压平**（删除 `renderViewport` 插槽与 `ViewportHost` 中间转发壳，直接组合视口） |
| `src/studio/app/modes/DeliverMode.jsx` | `src/studio/app/features/deliver/{index,DeliverStage,DeliverInspector}.jsx` | **迁入**（改读结构化 `blocker.code`） |
| `src/studio/app/views/{stage3d,split,compare,gallery}/*` | `src/studio/app/{stage3d,compare,gallery}/*` | **平迁保留**（动态 `import()` 懒加载 `stage3d`） |
| `src/studio/app/shell/{AppShell,TopModeBar,LineageRail,CliDock,RebaseModal}.jsx` | `src/studio/app/shell/{WorkbenchShell,TopModeBar,LineageRail,CliDock,RebaseModal}.jsx` | **极薄化**（`WorkbenchShell.jsx` 压至 `< 180` 行纯布局） |

---

## 5. 架构守护红线（写入 `tests/studio-arch.test.mjs` 自动化门禁）

仿照 `tests/store.test.mjs` 对存储与领域层的静态卡口，新增前端与 BFF 架构静态扫描测试，任何违反直接红灯拦截：

1. **禁止反向依赖**：
   - `kernel/**` 严禁 `import` `preact`、任何 `.jsx` 或 `shell / features / canvas2d / stage3d`；
   - `canvas2d/**`、`stage3d/**`、`compare/**`、`gallery/**` 严禁 `import` `kernel/api`、`kernel/controller`、`shell/**`、`features/**`。
2. **禁止组件私自请求与私写存储**：
   - 除 `kernel/api.js` 外，`src/studio/app/**` 内严禁出现 `fetch(` 或 `new EventSource(`；
   - 除 `kernel/draft.js`（及操作者偏好封装）外，视图组件严禁直接读写 `localStorage`。
3. **禁止内部过度防御回潮（防静默吞错与多别名退化）**：
   - 除明确登记的 4 类外部 IO 边界文件（`kernel/api.js`、`kernel/draft.js`、`server/studio/*`、外部资产加载）外，`src/studio/app/**` 内严禁出现吞掉异常的裸 `catch {}`；
   - `src/studio/app/**` 内严禁出现 `action.data ?? action.payload` 等双键名兼容写法，`.jsx` 文件内严禁出现伪 SSR `typeof window` 判断。
4. **单文件复杂度警戒线**：
   - `src/studio/app/**` 与 `src/server/studio/**` 新增或重构后的模块单文件不得超过 `550` 行（防止再次长出千行大泥球）。
5. **继承全部既有红线**：
   - 全局最多 1 个 `<canvas data-webgl="stage3d">`；写操作 100% 经 `POST /api/run`；首屏 `source.json` 整包请求次数 `= 0`；1280px 视口零横向溢出与文字挤压。

---

## 6. 分波次重构 Roadmap（Wave R0 前置脱水 → Wave R4）

遵循**“先去防御脱水锁死内部契约，再拆合模块；每波次独立可合入、全程保持 `npm run verify` 与 `npm run verify:browser` 全绿”**原则，拆解为 5 个渐进波次：

```mermaid
flowchart LR
  subgraph R0 ["Wave R0 · 前置脱水: 去过度防御与内部契约锁死"]
    W0A["R0-A 锁定 6 类内部唯一数据形状\n删 draw/pick/locate 三套多态猜几何\n删 store/ViewportHost 别名猜测与双签名"]
    W0B["R0-B 清理 37 处静默裸 catch 与伪 SSR 防御\n补服务端 error.code / blocker.code 直透\n删 DeliverMode 正则洗字与 AppShell 参数暗改"]
    W0C["R0-C 新增 studio-arch.test.mjs\n锁死分层依赖 · 禁私自 fetch · 禁静默裸 catch"]
  end

  subgraph R1 ["Wave R1 · 服务端拆平与内核收口 (两路并行)"]
    W1A["R1-A 服务端拆为 4 模块\n移除 /api/components 专用写路由\n单项目共享 SSE Watcher + --watch"]
    W1B["R1-B 抽离纯 JS kernel/controller.js\n清空 AppShell 6 个拉数 useEffect\n合并唯一 api.js 与 copy.js"]
  end

  subgraph R2 ["Wave R2 · 外壳极薄化与去套娃 (两路并行)"]
    W2A["R2-A 废除 renderViewport 插槽透传\nWorkbenchShell 压至 <180 行纯网格壳\n清退 store.ui 冗余视口开关"]
    W2B["R2-B 落地三阶 Feature 插槽协议\n拆出 Baseline 右抽屉进全局检视栏\n待核清单与索引接入统一 store"]
  end

  subgraph R3 ["Wave R3 · 唯一 2D 制图内核合流"]
    W3["提炼 canvas2d/ 共享图层管线与可插拔 Tool\n迁移 traceTools / designTools\n退役旧 canvas/ 目录 (再减 ~1500 行)"]
  end

  subgraph R4 ["Wave R4 · 分包缓存与收口验收"]
    W4["esbuild 代码分割懒加载 Three.js\n服务端按 seq 快照缓存\n清零豁免名单与全套冒烟归档"]
  end

  W0A & W0B & W0C ==> W1A & W1B
  W1A & W1B ==> W2A & W2B
  W2A & W2B ==> W3 ==> W4
```

### 6.1 逐波次交付清单与并行文件边界

| 波次 | 子任务（可并行槽位） | 独占修改文件范围 | 核心交付物 | 波次验收门禁 |
|---|---|---|---|---|
| **Wave R0**<br>前置脱水：去过度防御与契约锁死 | **R0-A 数据形状收窄**<br>**R0-B 清退裸 catch 与正则洗字**<br>**R0-C 架构静态门禁**（三路可并行） | • R0-A：`src/studio/app/core/{store,locate}.js`, `src/studio/app/views/{ViewportHost.jsx,shared/pick.js,plan2d/draw.js,plan2d/Plan2DView.jsx}`<br>• R0-B：`src/server/{studio,studio-api}.mjs`, `src/studio/app/core/copy.js`, `src/studio/app/shell/{AppShell,InspectorPane}.jsx`, `src/studio/app/modes/DeliverMode.jsx`<br>• R0-C：`tests/studio-arch.test.mjs`（新） | 1. 锁定 `Model / Polygon / Selection / Issue / Action / Props` 6 类唯一内部形状，删掉 `draw/pick/locate` 三套多态几何猜测与 `store` 多别名兜底；<br>2. 清理纯函数与状态层静默裸 `catch {}`、`.jsx` 伪 SSR `typeof window`、`AppShell` 受控/非受控双轨签名与参数暗改；<br>3. 服务端补齐 `error.code` 与 `blocker.code` 直透，删除 `DeliverMode` 正则抠报错与 3 处重复 `datasetName`；<br>4. 上线 `studio-arch.test.mjs` 拦截过度防御回潮。 | **不动目录结构先净减 ~900 行防御噪音**；`npm run verify` + `npm run verify:browser` 全绿；故意传入非法字段时单测立即 Fail-Fast 报错而非静默吞掉。 |
| **Wave R1**<br>服务端拆平与前端内核收口 | **R1-A 服务端 4 模块拆平**<br>**R1-B 纯 JS 控制器与 API 归一**（两路零冲突并行） | • R1-A：`src/server/**`, `src/cli/commands/studio.mjs`, `tests/studio.test.mjs`, `tests/studio-stream.test.mjs`<br>• R1-B：`src/studio/app/kernel/{api,router,store,draft,commands,controller,copy,locate}.js`, 删除 `src/studio/app/canvas/api.js`, `tests/studio-core.test.mjs` | 1. `studio-api.mjs` 拆为 `index / read-model / read-geometry / stream-hub` 4 模块，移除 `/api/components` 专用写路由；<br>2. 单项目共享 SSE Watcher + `space studio --watch` 热更新；<br>3. 合并唯一 `kernel/api.js`，实现 `kernel/controller.js` 统一接管路由预取（含 `compare` 并行拉 `diff + rightModel`）与 `commands.js` 动作编排。 | 多开 3 个 SSE 连接验证服务端仅建 1 个 `fs.watch`；`studio-core.test.mjs` 覆盖竞态取消与草稿隔离；`npm run verify` 全绿。 |
| **Wave R2**<br>外壳极薄化与去套娃 | **R2-A 外壳与方案/交付域**<br>**R2-B 原始房况去套娃**（两路并行） | • R2-A：`src/studio/app/main.jsx`, `src/studio/app/shell/**`, `src/studio/app/features/{design,deliver}/**`, 删除 `ViewportHost.jsx`<br>• R2-B：`src/studio/app/features/baseline/**`, `src/studio/app/canvas/{properties,queue,layers}.jsx` | 1. 废除 `renderViewport / renderPlan2D` 插槽，`WorkbenchShell.jsx` 瘦身至 `< 180` 行纯布局；<br>2. 清理 `store.ui` 中与 `Stage3DView / CompareView` 重复的状态；<br>3. `Baseline` 右抽屉正式迁入全局右检视栏，`SurveyChecklist` 与 `GeometryIndex` 接入统一 `controller/store`。 | `npm run verify:browser`（`studio.mjs` + `annotation.mjs` + `underlay.mjs`）全绿；DOM 断言 `baseline` 模式下全局仅 1 个右栏与 1 个底栏。 |
| **Wave R3**<br>唯一 2D 引擎合流 | 单路或串行两小步（图层管线 → 工具迁移） | `src/studio/app/canvas2d/**`（新）、`src/studio/app/features/{baseline,design}/**`、删除旧 `src/studio/app/canvas/` 与 `src/studio/app/views/plan2d/` | 1. 落地共享 `PlanCanvas.jsx` 与 `underlay / cad-entities / space-model / design-overlay / rulers` 图层管线；<br>2. 原始房况补画迁为 `traceTools`，方案微调迁为 `designTools`，共用 `pick.js` 与 `domain/snapping.mjs`；<br>3. 彻底删除旧 `canvas/` 目录，清零 `studio-arch.test.mjs` 全部迁移豁免。 | 标注补画冒烟（`annotation.mjs`）、底图对齐冒烟（`underlay.mjs`）、方案微调与双稿同步对比冒烟（`studio.mjs`）全绿；再净减重复代码 `>= 1,500` 行。 |
| **Wave R4**<br>分包缓存与收口 | 单路收尾 | `src/server/studio/{index,read-model}.mjs`, `src/studio/app/features/design/**`, `src/checks/studio.mjs`, `docs/{studio,design-studio-tech,roadmap}.md` | 1. 开启 esbuild `splitting: true` 动态懒加载 `stage3d`（首屏 2D 包体立降 ~60%）；<br>2. 服务端启用基于 `events.jsonl` `seq` 的读模型内存缓存；<br>3. 同步更新技术文档并归档旧描述。 | 首屏 `baseline / plan2d` 不加载 `three` chunk，切 `stage3d / split` 无缝加载且 WebGL 实例数 `<= 1`；全量门禁 `npm run verify && npm run bench:index && npm run verify:browser` 全绿。 |
