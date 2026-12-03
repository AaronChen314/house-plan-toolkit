# 设计工作台：前端、多模态视口、薄 BFF 与 CLI 协同技术架构（v3 · 现行基线）

配套：[产品与交互架构方案](design-studio.md)、[本地工作台说明](studio.md)、[标注画布技术方案](annotation-canvas-tech.md)、[系统总架构](architecture.md)、[契约与存储](storage.md)、[架构收敛记录](studio-refactor.md)、[开发与调试](contributing.md)。
实现：[`src/studio/app/`](../src/studio/app/)、[`src/server/studio/`](../src/server/studio/)，静态架构守卫：[`tests/studio-arch.test.mjs`](../tests/studio-arch.test.mjs)，端到端冒烟：[`src/checks/studio.mjs`](../src/checks/studio.mjs)。

> 状态：**M7 / M7.5 现行架构基线**。五区光桌、纯 JS `core/controller` 控制器、共享 `canvas2d` 渲染底座、esbuild 按需分包懒加载 Three.js（首屏 `/app.js` 350 KB）、服务端五模块薄 BFF（单项目共享 SSE `StreamHub` + 按事件 `seq` 快照缓存）以及零豁免静态架构守卫均已落地全绿。

---

## 0. 核心技术决策总表

| 决策域 | 结论 | 工程理由 |
|---|---|---|
| **前端技术栈与分包** | `preact` + `esbuild` 启动时代码分割（`splitting: true`）+ 内置 `three@^0.170.0`；**不引入任何新框架或状态/路由/WebSocket 库** | 首屏 `/app.js` 仅加载约 350 KB 核心代码，Three.js（约 1.1 MB）打入独立 chunk 仅在切入 `三维 / 二三维` 时按需动态加载；`--watch` 支持增量热重载 |
| **前端单向分层** | `core/`（零 DOM 纯 JS 内核）→ `shell/` + `modes/`（五区外壳与三阶编排）→ `canvas2d/` + `views/` + `canvas/`（纯受控图形视口） | 副作用全部收拢进 `core/controller.js`；视口零 `fetch`、零写盘；`Baseline` 右抽屉通过 Portal 汇入全局唯一 `InspectorPane`，彻底消除双右栏套娃 |
| **边界归一化与反过度防御** | **边界一次解析，内部直取字段快速失败（Fail-Fast）**；锁定 6 类内部唯一标准数据形状 | 消除内部多别名猜测（如 `data ?? payload`）与包裹纯函数的静默裸 `catch {}`，由 `tests/studio-arch.test.mjs` 零豁免静态拦截 |
| **状态模型** | **四档分离**：路由态 `route` / 远端权威快照 `remote` / 本地工作草稿 `draft` / 终端协同流态 `runtime`（派生逻辑拆入独立 `selectors.js`） | 把外部 CLI 的高频进度脉冲与用户的本地编辑草稿物理隔离，互不冲刷 |
| **服务端薄 BFF** | `src/server/studio/` 五职责模块（`index / shared / read-model / read-geometry / stream-hub`） | 单项目共享 1 套 `fs.watch` 向多标签页扇出 SSE；读模型按 `(projectDir, seq, registryStamp)` 缓存避免重复算哈希 |
| **唯一写入与错误穿透** | **100% 走 `POST /api/run`** 调已注册能力；异常原样透传结构化 `{code, error, message, details, logs}`，门禁附结构化 `blocker.reason` | 保证 Studio 与 CLI / Agent 完全同源；前端经 `core/copy.js` 按错误码查表展示白话，无需正则抠报错字符串 |
| **多模态同源与单 WebGL** | 服务端与前端草稿共用 `src/domain/design.mjs` 纯函数 `mergeDesign`；全局唯一 `WebGLRenderer` 实例（`stage3d/singleton.js`） | 严守生成物不反读红线；`三维 ↔ 二三维分屏` 跨容器搬运同一 WebGL `<canvas>`，切回纯 2D 时挂起帧循环 |

---

## 1. 代码库现状核对（设计必须建立在这些客观事实之上）

| # | 现状事实 | 代码位置 | 对本方案的直接约束 |
|---|---|---|---|
| 1 | `startStudio` 用 esbuild 将 `src/studio/app/main.jsx` 分包构建至 `src/studio/__dist__`（ESM + chunks），仅绑定 `127.0.0.1` | `src/server/studio/index.mjs` | 3D 视口经 `import()` 动态分包，保持首屏 `< 500 KB`；`--watch` 下通过 `esbuild.context` 增量重编并广播 `event: reload` |
| 2 | `three@0.170.0` 已内置，白模几何构建纯逻辑独立于 `scene-builder.mjs` | `src/viewers/white-model/scene-builder.mjs` | 版本级 3D 白模直接消费内存合并模型（保留墙/拆除幽灵墙/新建墙分色），不读写 DOM `<script>` |
| 3 | 二维底图、CAD 折线、房间标签与毫米相机已收敛为共享 `canvas2d/` 内核 | `src/studio/app/canvas2d/`、`src/studio/app/canvas/` | 原始房况标注画布（`canvas/`）与方案设计平面/对比视口（`views/plan2d/`、`compare/`）共用同一套毫米相机与底层绘制函数 |
| 4 | 领域层 `src/domain/**` 严禁引入 `node:*`、`fs`、`process`，静态扫描卡死 | `tests/store.test.mjs` | 前端可直接安全 `import` `src/domain/**` 中的吸附、多边形面积（`ringArea`）、拆改分类与 `mergeDesign` |
| 5 | `src/` 与 `bin/` 严禁出现绕过 `src/store/` 的 `writeFileSync / appendFileSync / createWriteStream` | `tests/store.test.mjs`、`src/store/atomic.mjs` | CLI 作业进度心跳若需落 `.space/jobs/`，**必须封装在 `src/store/` 内**，绝不在能力或 CLI 命令里裸调 `fs` |
| 6 | 每次数据或产物写入都会追加 `.space/events.jsonl`（含单调递增 `seq`、`op`、`path`、`sha256`、`actor`）并受 `.space/write.lock` 串行保护 | `src/store/events.mjs`、`src/store/index.mjs` | Studio 服务端只需监听 `.space/` 目录变更并增量读取 `events.jsonl` 尾部，即可实时捕获外部 CLI / Agent 的一切写入 |
| 7 | 传输契约已预留 `JOB_STATES`、`jobFrame`（`space-job/v1`：`progress/result/error/log`）与 `workerFrame` | `src/contracts/transport.mjs` | L4 运行时进度流不必另起炉灶，直接补齐 `jobFrame` 的字段约定与 SSE 推送即可 |
| 8 | 推导图状态机固定为 `draft → confirmed → stale → superseded`，且状态权威在文件不在 SQLite | `src/contracts/graph.mjs`、`src/capabilities/design.mjs` | 双轨版本流转必须严格走 `canTransition`，任何 `stale` 标记必须写回版本 JSON 文件 |
| 9 | 固定机位契约（`CAMERA_FIELDS`）、基础图/风格图分离（`styleSplit`）与施工图图层（`LAYERS`）均已落地 | `src/contracts/rendering.mjs`、`documents.mjs` | 3D 机位锚点、效果图几何锁核验器与施工图册图层开关直接绑定现有契约常量 |
| 10 | 模型本身不含置信度；`confidence` 与 `provenance` 存于 `components.json` 与 `dataset.traces` | `src/contracts/components.mjs`、`tracing.mjs` | 严禁把 `confidence` 塞进 `space-model/v1`；由只读端点聚合为 `{handle: {confidence, provenance, sourceCount}}` |
| 11 | 浏览器冒烟脚本断言首屏不请求整包 `source.json` / `model.json`，窄屏无横向溢出 | `src/checks/studio.mjs` | 新五区外壳必须保持首屏轻量摘要请求，并同步扩充冒烟断言 |
| 12 | 现有 CLI 有 `design create/version/fork/confirm/stale`，尚缺写入设计 payload 与跨集变基的命令 | `src/capabilities/design.mjs` | 必须先补 `design.patch` 与 `design.rebase` 能力及对应 CLI 子命令 |

---

## 2. 全局架构图与前后端模块目录

### 2.1 Studio 前后端全局分层与单向依赖图

```mermaid
flowchart TB
  subgraph UI ["前端交互与编排层 (src/studio/app/{shell,modes}/)"]
    SH["shell/AppShell.jsx · 五区光桌网格骨架"]
    BARS["TopModeBar · LineageRail · CliDock · RebaseModal"]
    INSP["InspectorPane + inspector/{OverviewTab,ChecksAndChangesTabs}"]
    MODES["modes/{BaselineMode,DesignMode,DeliverMode} + baseline/{SurveyChecklist,GeometryIndex}"]
  end

  subgraph VIEW ["受控视口与图形内核层 (零 fetch · 零写盘)"]
    VHOST["views/ViewportHost.jsx · 五模态切换与懒加载宿主"]
    C2D["canvas2d/ · PlanCanvas + camera + payload-ops + layers/{underlay,cad-entities,room-labels}"]
    P2D["views/plan2d/ · Plan2DView + PlanToolbar + use-plan-layers + draw + overlay"]
    CAN["canvas/ · editor + use-canvas-resources + toolbar + overlay (原始房况标注)"]
    S3D["views/stage3d/ + split/ · 动态分包懒加载 Three.js 单例 WebGL"]
    CMP["views/compare/ + gallery/ · CompareView · SheetViewer · GeometryLockView"]
  end

  subgraph CORE ["前端纯 JS 内核层 (src/studio/app/core/ · 零 JSX/DOM)"]
    CTRL["controller.js · 路由预取 · 竞态取消 · 动作编排"]
    STORE["store.js + selectors.js · 四档状态与纯派生选择器"]
    CMD["commands.js + draft.js + copy.js · 声明式命令 · 三元锁草稿 · 白话字典"]
    NET["transport.js + stream.js + route.js + locate.js · 唯一 HTTP/SSE/Hash 通道"]
  end

  subgraph BFF ["服务端薄 BFF 层 (src/server/studio/)"]
    B_IDX["index.mjs · HTTP 路由 · esbuild 分包与 --watch 热重载"]
    B_MOD["read-model.mjs · 谱系/合模/门禁只读聚合 (按 seq 缓存)"]
    B_GEO["read-geometry.mjs · SQLite R-tree 视口分页取图元"]
    B_HUB["stream-hub.mjs · 单项目共享 fs.watch 与 SSE 扇出广播"]
    B_SH["shared.mjs · 路径守卫 · 结构化 SpaceError 直透 · 100% POST /api/run"]
  end

  subgraph LOWER ["跨宿主共享底层 (L0 契约 — L3 能力)"]
    DOM["L1 src/domain/ + L0 src/contracts/ · mergeDesign · diffDesign · snapping · checks"]
    CAP["L3 src/capabilities/ + L2 src/store/ + src/indexer/ · 唯一写入口与事件流"]
  end

  SH --> BARS & INSP & MODES
  MODES --> VHOST & CAN
  CAN -.->|"createPortal 注入右栏插槽"| INSP
  VHOST --> P2D & CMP
  VHOST -.->|"dynamic import() 按需加载"| S3D
  P2D & CMP --> C2D
  CAN --> C2D
  SH & MODES & INSP --> CTRL & STORE & CMD
  CTRL --> STORE & CMD & NET
  C2D & P2D & S3D & CTRL --> DOM
  NET --> B_IDX & B_MOD & B_GEO & B_HUB & B_SH
  B_IDX --> B_MOD & B_GEO & B_HUB & B_SH
  B_MOD & B_GEO --> DOM & CAP
  B_SH --> CAP
```

### 2.2 五区光桌布局、Portal 右栏归一与 2D/3D 视口装配图

```mermaid
flowchart LR
  subgraph SHELL ["AppShell 五区固定光桌"]
    Z_TOP["顶栏 TopModeBar · 三阶切换 · 跟随终端 · 主动作"]
    Z_LEFT["左轨 LineageRail · 底图卡 · 方案手风琴 · 视角与图册"]
    Z_MAIN["中央舞台区 Stage · 全出血视口容器"]
    Z_RIGHT["右检视栏 InspectorPane (全局唯一 332px)"]
    Z_BOT["底栏 CliDock (全局唯一 40px) · SSE 进度与产物胶囊"]
  end

  subgraph STAGE2D ["共享 2D 渲染底座 (canvas2d/ + views/shared/)"]
    PC["PlanCanvas.jsx · ResizeObserver + L0/L1 双层 Canvas 宿主"]
    LY["layers/{underlay,cad-entities,room-labels} + camera.js + pick.js + rulers.jsx"]
  end

  subgraph STAGE3D ["按需分包 3D 内核 (chunk 懒加载)"]
    SGL["stage3d/singleton.js · 全局唯一 WebGLRenderer 实例池"]
    SCB["viewers/white-model/scene-builder.mjs · 保留/拆除幽灵/新建墙网格"]
  end

  Z_MAIN -->|"原始房况 · 标注画布"| ED["canvas/editor.jsx"]
  ED ==>|"Portal #studio-baseline-inspector-slot"| Z_RIGHT
  ED --> LY

  Z_MAIN -->|"方案设计 · 2D 平面 / 双稿对比"| P2["Plan2DView / CompareView"]
  P2 --> PC --> LY

  Z_MAIN -.->|"方案设计 · 三维 / 二三维分屏 (动态分包)"| P3["Stage3DView / SplitSyncView"]
  P3 --> SGL --> SCB
  P3 --> PC

  Z_MAIN -->|"方案设计 · 图纸与效果图"| GAL["SheetViewer (SVG) / GeometryLockView (卷帘)"]
```

### 2.3 现行目录结构（单文件全部 `< 550` 行）

```text
src/server/
  studio.mjs                      2 行兼容入口，重导出 startStudio
  studio/
    index.mjs                     HTTP 路由分发、esbuild 分包构建（__dist__）与 --watch 热重载
    shared.mjs                    项目路径守卫、参数解析、POST /api/run 唯一写转发与结构化错误透传
    read-model.mjs                /api/designs、/api/design、/api/model、/api/diff 只读聚合与按 seq 读缓存
    read-geometry.mjs             /api/index、/api/geometry 基于 SQLite R-tree 的视口包围盒分页取图元
    stream-hub.mjs                /api/stream 单项目共享 fs.watch 监听器、断线补发与多客户端 SSE 扇出

src/studio/
  styles.css                      Drafting Lighttable 设计变量体系、五区网格与高对比图面样式
  app/
    main.jsx                      应用入口：创建 store + controller + SSE 连接并挂载 AppShell
    core/                         纯 JS 内核层（零 Preact/JSX/DOM 依赖，可在 Node 单测直接运行）
      controller.js               路由驱动并行预取（含 compare 双模型）、AbortController 防竞态、commands 动作编排
      store.js                    route / remote / draft / runtime 四档状态 Reducer 与轻量订阅容器
      selectors.js                selectWorkingModel（内存实时合模）、下一步指引、风险与门禁纯派生选择器
      commands.js                 声明式动作表：UI 意图 → 能力 ID → 参数构造 → 等价 space CLI 命令生成
      draft.js                    工作草稿管理、50 步撤销/重做栈、三元基准锁校验与 localStorage 镜像
      copy.js                     结构化错误码 / blocker.reason → 设计师大白话文案与恢复引导字典
      transport.js                全应用唯一 HTTP 客户端（getJson / getText / loadGeometry / runCapability）
      stream.js                   SSE EventSource 连接管理、断线重连与事件帧归一化
      route.js                    URL Hash 双向解析与序列化（#/:mode/... 全状态深链）
      locate.js                   跨模态空间定位：handle / roomId / issue / cameraId → 2D 包围盒 & 3D 视点
    shell/                        五区光桌固定外壳层
      AppShell.jsx                五区 CSS Grid 容器 + 将 UI 意图映射到 controller 动作表（299 行）
      TopModeBar.jsx              三阶工作模式切换（原始房况 / 方案设计 / 出图交付）+ 跟随终端开关 + 主按钮
      LineageRail.jsx             左轨：当前房况底图卡、方案与稿次手风琴树、固定视角与图纸入口
      InspectorPane.jsx           全局唯一右检视栏：下一步建议卡 + Baseline Portal 插槽 / 设计三页签切换
      inspector/
        OverviewTab.jsx           方案概览 / 选中构件详情与改造依据编辑页签
        ChecksAndChangesTabs.jsx  检查问题定位页签 + 改动摘要与等价 CLI 命令复制页签
      CliDock.jsx                 全局底栏：SSE 实时连接灯、作业进度条、最新产物预览胶囊与运行记录抽屉
      RebaseModal.jsx             跨房况底图（d1 → d2）变基预演与冲突确认弹窗
    modes/                        三阶工作模式组装层
      BaselineMode.jsx            ① 原始房况模式：切换标注画布、待核房况清单与几何索引
      baseline/
        SurveyChecklist.jsx       逐项确认参数与判无效面板（强制填写实测依据）
        GeometryIndex.jsx         只读几何索引覆盖率核查面板
      DesignMode.jsx              ② 方案设计模式：挂载 ViewportHost 与浮动精调保存胶囊
      DeliverMode.jsx             ③ 出图交付模式：三关门禁清点看板、缺项一键跳修、交付包与单页快照签发
    canvas2d/                     跨模式共享 2D 渲染底座
      PlanCanvas.jsx              ResizeObserver 自适应尺寸测量 + L0/L1 双层高分屏 Canvas 受控宿主
      camera.js                   毫米坐标 ↔ 屏幕像素正交相机变换、缩放夹持与自适应取景
      payload-ops.js              方案草稿纯函数操作（点墙拆留、新增隔墙、家具摆放移动、相机落位）
      layers/
        underlay.js               L0 栅格底图矩阵配准与透明度绘制
        cad-entities.js           L1 CAD 原始折线绘制与视口 LOD 降级
        room-labels.js            房间色块、避让家具的房间名/净面积排版与开洞辅助绘制
    views/                        方案设计五大受控视口（严禁私自 fetch 或写 localStorage）
      ViewportHost.jsx            五模态切换宿主；通过 lazy import() 按需加载 Stage3DView 与 SplitSyncView
      shared/
        pick.js                   像素容差拾取、重叠构件循环点选与矩形框选求交
        rulers.jsx                毫米级自适应顶部/左侧标尺、比例尺与指北针
      plan2d/
        Plan2DView.jsx            2D 方案平面主视图（组合 PlanCanvas、PlanToolbar、use-plan-layers 与 SVG 交互层）
        PlanToolbar.jsx           平面图层胶囊、精调工具条与框选批量操作栏
        use-plan-layers.js        通过 core/transport 按视口范围拉取底图与 CAD 折线的受控资源 Hook
        draw.js                   保留墙/拆除斜影墙/新建墙、柱、门窗、定制柜与动线包络绘制（499 行）
        overlay.jsx               L2 SVG 交互层：悬停光带、选中手柄、阻断红环、门弧穿透、机位视锥与 CLI 脉冲环
      stage3d/
        singleton.js              全局唯一 WebGLRenderer + Scene + OrbitControls 实例池与跨容器 DOM 迁移守卫
        Stage3DView.jsx           3D 白模控制条（剖低鸟瞰 / 全高 / 多层爆炸 / 人眼漫游 / 拆改幽灵开关 / 深化 GLB）
      split/
        SplitSyncView.jsx         左 Plan2DView + 右 Stage3DView 同屏联动（共享选中态、悬停与机位拖拽）
      compare/
        CompareView.jsx           跨稿/跨方案同步双相机对比（并排 | 差集叠图）+ 房间净面积/拆砌墙工程量得失表
      gallery/
        SheetViewer.jsx           确定性施工图 SVG 预览器（按 LAYERS 独立开关图层、缩放、溯源哈希链）
        GeometryLockView.jsx      表现图画廊 +「几何锁」核验器（白模固定机位底图 vs 效果图左右卷帘与叠透比对）
    canvas/                       原始房况专用标注画布（右抽屉经 Portal 注入全局 InspectorPane）
      editor.jsx                  标注交互状态机（连续画墙、键入毫米长度、画柱、门窗开洞、待确认标记）
      use-canvas-resources.js     数据集模型、未识别队列、底图校准与标注草稿持久化 Hook
      toolbar.jsx                 顶栏、左侧工具轨、内联长度/标记浮层、右检视抽屉与底部状态栏
      render-canvas.js            标注态底图与未归类图元绘制
      overlay.jsx                 标注态 SVG 构件层、门开启弧热区、吸附十字与草稿控制柄
      properties.jsx / queue.jsx / layers.jsx / shortcuts.js / camera.js
```

**分层铁律（由 `tests/studio-arch.test.mjs` 自动化静态拦截，当前豁免数 = `0`）**：
1. **单向依赖，严禁反向引用**：`core/**` 严禁引用 `preact`、`.jsx` 或任何上层目录；`views/**` 与 `canvas2d/**` 严禁引用 `shell/**`、`modes/**` 或 `core/controller.js`。
2. **网络与存储唯一收口**：全前端仅 `core/transport.js` 可调用 `fetch`，仅 `core/stream.js` 可创建 `EventSource`；`views/**` 与 `canvas2d/**` 严禁私自发请求或读写 `localStorage`。
3. **几何与业务纯逻辑唯一下沉**：面积（`ringArea`）、标高（`resolveLevels`）、合模（`mergeDesign`）、对比（`diffDesign`）、吸附（`snapping`）一律引自 `src/domain/**`。
4. **单 WebGL 实例与按需分包**：DOM 中最多存在 1 个 `<canvas data-webgl="stage3d">`；`three` 仅存在于异步 chunk 中，首屏纯 2D 模式零加载。
5. **内部零过度防御与单文件体积上限**：禁止 `action.data ?? action.payload` 双键名猜测、禁止非 IO 边界静默裸 `catch {}`、`src/studio/app/**` 与 `src/server/studio/**` 任意单文件行数 `< 600` 行。

---

## 3. 四档状态、纯控制器编排与 CLI 协同协议

### 3.1 数据流与实时协同时序图

```mermaid
sequenceDiagram
  autonumber
  actor User as 设计师 (浏览器)
  participant UI as Shell / Modes / Views
  participant Ctrl as core/controller + store
  participant BFF as server/studio (BFF + StreamHub)
  participant Core as L3 runCapability + L2 Store
  actor CLI as 终端 CLI / AI Agent

  Note over User,BFF: 1. 路由驱动并行预取与按 seq 读缓存 (视口零私自请求)
  User->>Ctrl: 导航 #/design/a/2/compare/b/1
  Ctrl->>BFF: 并行 GET /api/design + /api/diff + 右侧 /api/model (AbortController 防竞态)
  BFF-->>Ctrl: 命中 (seq, registryStamp) 内存快照或实时合模返回
  Ctrl->>UI: 原子派发 store.remote，纯 Props 驱动双视口同步渲染

  Note over User,Core: 2. 本地草稿同源实时预览与唯一写入口提交
  User->>UI: 点墙拆留 / 新砌隔墙 / 拖摆家具
  UI->>Ctrl: onDraftMutate 更新 store.draft (50 步撤销栈 + localStorage 镜像)
  Ctrl->>UI: selectors 调纯函数 domain/mergeDesign 零 IO 合成 2D/3D 即时态
  User->>Ctrl: 点击「存为新稿」
  Ctrl->>BFF: POST /api/run (commands.js 构造 design.patch + 三元基准锁)
  BFF->>Core: 校验基准哈希 → 原子写 003.json → 追加 .space/events.jsonl
  Core-->>Ctrl: 成功返回 {ok:true, data}；失败保留结构化 {code, details} 查 copy.js 白话字典

  Note over User,CLI: 3. 终端 CLI 并发执行、共享 Watcher 扇出与脏草稿隔离
  CLI->>Core: 执行 space render colorplan 或 space design patch
  Core->>BFF: 写入 .space/jobs/active.jsonl 与 .space/events.jsonl
  BFF-->>Ctrl: StreamHub 单实例 fs.watch 扇出 SSE (job 进度帧 / store 事件帧)
  alt 本地存在未提交草稿 (draft dirty)
    Ctrl->>UI: 冻结当前画布绝不冲刷草稿，弹出「上游已更新」变基/对照横幅
  else 查看态且开启「跟随终端」
    Ctrl->>BFF: 按新 seq 增量拉取最新模型与产物摘要
    BFF-->>Ctrl: 返回更新后快照
    Ctrl->>UI: 平滑切换新稿 + 变更构件播放呼吸脉冲 + 底栏弹出新图纸预览胶囊
  end
```

### 3.2 四档状态划分与纯控制器（`core/controller.js`）

所有副作用、异步请求序号保护（`AbortController`）与 `commands.js` 能力执行均集中在无 UI 依赖的 `createStudioController` 中，使 `AppShell.jsx` 退化为纯布局订阅组件：

| 状态档 | 职责 | 存放位置 | 更新触发源 |
|---|---|---|---|
| **1. 路由态 `route`** | 当前工作模式、目标数据集、方案、版本号、楼层、呈现模态、对比目标 | `location.hash` ↔ `route.js` | 用户导航，或查看态下 `Follow CLI` 自动推进 |
| **2. 远端权威快照 `remote`** | 项目概览、数据集与方案谱系树、当前合并模型、对比右侧模型 `rightModel` 与 `diff`、检查与门禁结果 | `store.js` 内存态 | **仅 `controller.js` 可写**；首屏/切路由按需并行拉取，收到 SSE `store` 事件后局部重取 |
| **3. 本地工作草稿 `draft`** | 尚未提交为正式版本的 `payload` 增量、50 步撤销/重做栈、三元基准锁 `base` | `draft.js` + `localStorage` 按版本键隔离 | 仅由用户在「精调态」下的编辑动作修改 |
| **4. 运行时流态 `runtime`** | SSE 连接状态、项目写锁持有方、活跃 CLI/Agent 作业进度、最近事件流与待预览产物队列 | `store.js` 的 `runtime` 分支 | 由 `stream.js` 接收 `/api/stream` 帧实时驱动 |

#### 路由深链格式（全状态可寻址，便于与 CLI 互跳）

```text
#/baseline/:dataset/:subview                         # 例：#/baseline/d1/canvas  | #/baseline/d1/confirm
#/design/:scheme/:seq/:modality?floor=ground         # 例：#/design/a/4/split?floor=ground
#/design/:scheme/:seq/compare/:otherScheme/:otherSeq # 例：#/design/a/4/compare/b/2
#/deliver/:scheme/:seq                               # 例：#/deliver/b/2
```

### 3.3 草稿三元基准锁与 `Follow CLI` 冲突隔离状态机

草稿在创建瞬间锁定三元基准指纹：

```js
base = {
  scheme: 'a',
  parentSeq: 4,
  datasetId: 'd1',
  datasetHash: 'sha256...',   // dataset.json + model.json 组合摘要
  payloadHash: 'sha256...'    // 父版本规范化 payload 摘要
}
```

当 `stream.js` 收到外部 CLI 或 Agent 的写入事件时，按以下状态机严格分流：

| 当前前端状态 | `Follow CLI` 开关 | 外部 CLI 发生什么 | 前端确定性行为 |
|---|---|---|---|
| **查看态（无本地草稿）** | **开（默认）** | Agent 提交了新版本 `a#005` 或新产出 `colorplan` | 自动局部拉取新版本数据、平滑更新 2D/3D 舞台，对变更构件播放 2 秒青色脉冲环；底部协同坞浮出 `[预览刚生成的彩平图]` 胶囊 |
| **查看态（无本地草稿）** | **关** | 同上 | 不自动切走当前正在审阅的版本；左轨版本树追加 `#005 · 新` 徽章，顶栏轻提示可一键切过去 |
| **精调态（`draft` 有未提交改动）** | 任意 | 上游数据集被改判，或 Agent 并发提交了 `a#005` | **绝对冻结当前画布，不丢弃用户一笔草稿**；顶栏基准徽章变琥珀色警告 `⚡ 上游已更新`，提供三选一：`① 分屏对照上游新版`、`② 将当前草稿变基到新版`、`③ 继续编辑稍后另存分叉` |
| 任意 | 任意 | `.space/write.lock` 被外部进程持有 | 顶栏写动作按钮短暂显示忙碌锁图标「CLI 正在写入…」，释放后自动恢复，避免撞出 `E_STORE_BUSY` |

---

## 4. 服务端薄 BFF 架构（`src/server/studio/` 五模块）

遵循「写 100% 走 `POST /api/run`，读走只读聚合端点（不写盘、不改状态）」原则，服务端按职责拆分为 `index / shared / read-model / read-geometry / stream-hub` 五个模块（历史遗留的 `POST /api/components` 专用写路由已彻底移除）：

### 4.1 只读聚合端点与按 `seq` 读缓存

`read-model.mjs` 以 `(projectDir, latestEventSeq, registryStamp)` 为键缓存谱系与合并模型快照——在项目未发生新写入时，前端切换模态或对比视图直接命中内存快照，避免高频重读磁盘与重复计算 SHA-256。

| 端点 | 模块 | 参数 | 返回结构要点 | 职责边界 |
|---|---|---|---|---|
| `GET /api/designs` | `read-model.mjs` | `project` | `{datasets:[{id,status,sourcesCount,pendingConfirmations,unrecognizedCount,floors}], schemes:[{scheme,dataset,forkedFrom,versions:[{seq,parent,status,actor,at,usesCount,risk,summary}]}], outputs:{docs:[],renders:[],syncs:[],bundles:[],snapshots:[]}}` | 首屏谱系树一次成型；`summary` 与 `risk` 由领域纯函数派生 |
| `GET /api/design` | `read-model.mjs` | `project, scheme, seq` | `{version, design, baseHash:{datasetHash,payloadHash}, merge:{applied,rejected}, checks:{passed,issues,byRule,scope}, gate:{confirmable,deliverable,blockers:[{code,reason,docKind?,handles?,message}]}, gaps:[], cliRecipes:{...}}` | 单版本完整决策上下文；`gate.blockers` 带结构化 `code / reason / docKind` 直供 `copy.js` 映射白话 |
| `GET /api/model` | `read-model.mjs` | `project, dataset, floor?, scheme?, seq?` | `{schema, datasetId, mergedFrom:{scheme,seq}|null, floors:[...], model:{...经 prepareModel 归一化的完整或单层模型}, confidence:{handle:{value,provenance,sourceCount}}, cameras:[]}` | 供 2D 平面与 3D 舞台同源取数；带 `scheme+seq` 时内存执行 `mergeDesign` 返回，**不写任何临时文件** |
| `GET /api/diff` | `read-model.mjs` | `project, left, right` | `{kind:'version'|'scheme'|'dataset', geometryDiff:{added,removed,modified}, metricsDiff:{areaByRoom,demolishMm,newWallMm,issueDelta}, payloadDiff:[]}` | 驱动 `CompareView` 与 `d1 ↔ d2` 数据集校正对比；纯调用 `src/domain/` 差异函数 |
| `GET /api/index` · `/api/geometry` | `read-geometry.mjs` | `project, box?, limit?, source?` | 索引统计摘要与视口包围盒裁剪后的分页图元折线（默认上限 3000/5000 条，附 `truncated` 标记） | 首屏零 `source.json` 整包加载；基于 SQLite R-tree 毫秒级查询 |

### 4.3 唯一写入口与结构化异常穿透：`POST /api/run`

`shared.mjs` 统一承接 `POST /api/run`，调用 `runCapability` 执行已注册能力。捕获 `SpaceError` 或运行异常时，**完整保留结构化字段返回**：`{ok: false, code: e.code || 'E_EXEC_PROCESS', error: e.message, message: e.message, details: e.details || null, logs}`，前端 `transport.js` 直接还原 `err.code` 与 `err.details`，严禁靠正则解析英文报错文本。

### 4.4 单项目共享实时流：`GET /api/stream?project=`（`stream-hub.mjs`）

同一项目无论打开多少个浏览器标签页，`StreamHub` 对该项目的 `.space/` 目录**仅维护 1 个共享 `fs.watch` 监听器**（配低频对账定时器兜底原子改名，最后一个连接断开时自动释放 Watcher），向订阅集合扇出四类标准 SSE 事件帧：

```text
event: store
data: {"schema":"space-events/v1","seq":142,"type":"write","mode":"data","op":"design.patch","path":"data/designs/a/versions/004.json","actor":"agent:floor-plan-design","at":"..."}

event: job
data: {"schema":"space-job/v1","jobId":"j-8f3a","capability":"render.colorplan","actor":"cli","state":"running","percent":75,"step":"排版房间面积与指北针","preview":{"kind":"svg","path":"output/render/colorplan/a-004.svg"},"at":"..."}

event: lock
data: {"locked":true,"pid":48210,"at":"..."}

event: reload
data: {"at":"..."}
```

- **断线恢复**：支持浏览器原生 `Last-Event-ID`（对应 `events.jsonl` 的 `seq`），重连后自动补发断线期间漏掉的 `store` 事件。
- **开发态热重载**：启动 `space studio --watch` 时，`index.mjs` 开启 `esbuild.context().watch()` 增量重编前端分包并监听 `styles.css`，编译完成后通过 `StreamHub` 广播 `event: reload`，浏览器自动刷新并依托 URL Hash + `localStorage` 草稿无损恢复现场。

---

## 5. CLI / Worker 实时进度与过程预览机制

为了让终端里运行的 CLI 命令（以及子进程里的 Python / Blender）能实时把进度与阶段产物投射到 Studio，按分层纪律落地以下机制：

1. **存储层封装派生进度原语（严守静态扫描红线）**：
   - 在 `src/contracts/store.mjs` 的派生存储清单登记 `'jobs'`（路径 `.space/jobs/active.jsonl`，属可删可忽略的运行期瞬态文件，不进 `files.json` 权威哈希表）。
   - 在 `src/store/events.mjs` 封装 `appendJobFrame(dir, frame)`（内部复用受控低层文件句柄追加，不触发 `tests/store.test.mjs` 对业务层裸调 `fs.writeFileSync` 的拦截）。
2. **能力执行上下文注入 `ctx.progress`**：
   - `runCapability`（`src/capabilities/index.mjs`）自动在开始时写入 `state: 'running'`，结束时写入 `state: 'done' | 'failed'`，并向 `ctx` 提供 `ctx.progress({percent, step, preview, message})`。
   - 外部 Python / Blender 子进程输出符合 `src/contracts/transport.mjs` `parseWorkerFrame(line)` 的 JSON 行（`{"schema":"space-worker/v1","type":"progress",...}`）时，`runProcess` 自动转译为 `ctx.progress`，同时在 CLI 终端渲染单行动态进度条、在 Studio 底部协同坞驱动实时进度与预览胶囊。
3. **中间产物落盘即预览**：
   - 任何阶段性产物一旦通过 `ctx.store.writeArtifact(rel, ...)` 原子落盘（例如多机位渲染完第 1 个机位），能力调用 `ctx.progress({step: '机位 living-01 完成', preview: {kind: 'image', path: rel}})`，前端即可通过 `/api/file?project=...&path=...` 安全读取并展示缩略预览，绝不读取半截临时文件。

---

## 6. 多模态视口内核设计

### 6.1 视口宿主契约（`ViewportHost`）

所有视口组件接收统一标准的数据契约，彻底解耦数据获取与空间渲染：

```js
// 传给任一模态视口的标准 Props（纯只读 + 标准意图回调）
{
  modality: 'plan2d' | 'stage3d' | 'split' | 'compare' | 'sheets',
  model: mergedModelData,          // 来自 /api/model（含本地 draft 在内存中经同一 mergeDesign 叠加后的即时态）
  confidence: confidenceMap,       // {handle: {value, provenance, sourceCount}}
  issues: currentIssues,           // 来自 program.check，按构件 handle / roomId 索引
  selection: selectedTargets,      // [{kind:'wall'|'door'|'room'|'furniture'|'camera', id}]
  pulseHandles: recentCliHandles,  // 最近 2 秒由 CLI 更新的构件句柄集合
  onSelect(targets),
  onDraftMutate(mutator),          // 仅精调态有效
  onCameraPin(cameraSpec)          // 固定机位拾取/更新
}
```

> **为什么本地草稿编辑时能实时看到 2D/3D 变化而不违背“唯一实现”原则？**
> 因为 `mergeDesign(baseModel, draftPayload)` 是写在 `src/domain/design.mjs` 里的**纯函数**（零 IO）。服务端 `/api/model` 用它算已保存版本，前端在精调态下直接 `import {mergeDesign} from '../../../domain/design.mjs'` 算未保存草稿——**两端跑的是同一行代码**。

### 6.2 共享 `canvas2d` 底座与二维精密平面（`canvas2d/` + `views/plan2d/`）

`<PlanCanvas>` 组件统一管理 `ResizeObserver` 尺寸测量、DPR 高分屏缩放与 L0/L1 双层 `<canvas>`；底层绘制器拆入 `canvas2d/layers/` 供各平面视口复用：

| 图层 | 渲染载体与模块 | 内容与性能策略 |
|---|---|---|
| **L0 栅格底图** | `<canvas>`（`canvas2d/layers/underlay.js`） | 可选 `output/cad/underlay.png`（按 `mmPerPx / origin / rotationDeg` 矩阵变换），默认关闭，可调透明度 |
| **L1 图元与空间构件** | `<canvas>`（`cad-entities.js` + `room-labels.js` + `plan2d/draw.js`） | CAD 视口折线（`use-plan-layers.js` 调 `transport.loadGeometry`，上限 3000/5000 条）+ 楼板、房间色块与避让家具的净面积标签、保留墙/拆除斜影墙/新建墙、柱、门窗、活动家具与定制柜、动线净宽包络带；超阈值自动 LOD 降级 |
| **L2 交互与态势叠加** | `<svg>`（`plan2d/overlay.jsx`） | 悬停光带、选中控制柄、框选矩形、低置信琥珀 `?` 标、阻断问题红环、固定机位视锥手柄、CLI 更新呼吸脉冲环；关键元素挂确定性 `data-testid` |

门窗挖洞线与开启扇弧统一设置 `pointer-events: none`，仅门扇实体线响应门拾取，彻底根治“门洞处墙体点不中”的交互顽疾。

### 6.3 按需分包三维空间舞台与单实例 WebGL 守卫（`views/stage3d/`）

1. **共享几何构建层 + 动态分包懒加载**：
   - `src/viewers/white-model/scene-builder.mjs` 封装“从 `space-model/v1` 数据与 `resolveLevels` 生成楼板、墙体拉伸（含门窗开洞）、栏杆、楼梯及 GLB/体块家具”的纯 Three.js 逻辑（供离线白模打包与 Studio `Stage3DView` 共同调用）；
   - `ViewportHost.jsx` 通过 `import('./stage3d/Stage3DView.jsx')` 与 `import('./split/SplitSyncView.jsx')` 按需加载 Three.js chunk，使首屏 2D 模式完全免除 3D 引擎解析开销。
2. **设计版本专属材质语义**：
   - 保留墙体：素白漫反射石膏材质（`#fafaf7`）+ 柔和棱线；
   - **拆除墙体（拆改幽灵开关）**：默认隐藏以展示改造后真实空间，开启「显示拆除对比」时渲染为 22% 透明朱砂红体块 + 虚线棱边，直观审视砸墙前后的视线贯通与梁位关系；
   - 新建墙体：浅青灰材质（`#dceaf2`）+ 深蓝棱线，一眼区分原建筑与后砌体；
   - 问题高亮：被 `program.check` 标为 `error` 的构件（如净高不足、开门碰撞）叠加红色包围框标识。
3. **五种三维观察预设 + 深化 GLB 切换**：
   - 预设切换：`1.2m 剖低鸟瞰`（默认，最适合审视室内家具与动线）| `全高轴测` | `多层爆炸图`（两层/跃层户型拉开层间距离）| `1.6m 人眼漫游` | `剖切盒`；
   - 固定机位联动：直接消费 `src/contracts/rendering.mjs` 的 `normalizeCamera({target, azimuthDeg, elevationDeg, distanceMm, fovDeg})`，点击机位平滑过渡，也可将当前视角保存为机位参数；
   - **白模 ↔ 深化场景切换**：若当前版本关联了 `model.convert` 产出的 `.glb`，在同一场景根节点切换显示，切换前显式 `geometry.dispose()` 与 `material.dispose()` 防止显存泄漏。

### 6.4 方案对比视口与“几何锁”核验器

- **`CompareView`（同步对比）**：双 2D 画布共享同一个 `camera` 状态引用（平移/缩放一侧，另一侧零延迟同步跟随），下方渲染由 `/api/diff` 返回的结构化对比表（各房间净面积差、拆墙长度差、新砌长度差、问题数差）。
- **`GeometryLockView`（表现图几何锁核验）**：上下叠放固定机位白模底图（`base`）与效果图（`style/visual`），通过 CSS `clip-path: inset(0 calc(100% - var(--split)) 0 0)` 实现 60fps 丝滑左右卷帘，以及 `opacity` 滑杆叠透核对墙线、门窗洞口与家具外廓是否严丝合缝。

---

## 7. 契约与领域能力增量（按依赖顺序落地）

所有增量遵循 **L0 契约 → L1 领域纯函数 → L2 存储 → L3 能力 → L6 CLI 与 Studio** 的单向顺序：

### 7.1 设计版本内容契约：`space-design-payload/v1`

写入 `data/designs/<scheme>/versions/<seq>.json` 的 `payload` 字段（并在 `src/contracts/schemas.mjs` 登记）：

```js
{
  schema: 'space-design-payload/v1',
  actor: 'human:designer' | 'agent:floor-plan-design' | 'cli',
  walls: [
    // 对数据集中已有墙体的动作：拆除或保留恢复（不允许物理删除数据集墙体）
    {handle: 'H8', action: 'demolish', structureChecked: true, basis: '非承重轻质砖隔墙，业主确认做开放餐厨'}
  ],
  openings: [
    // 对已有门窗洞口的调整（改宽、移位、改开向、封洞）
    {handle: 'D3', action: 'resize' | 'flip' | 'seal', widthMm: 850, sillMm: 0, headMm: 2100, basis: '满足无障碍净宽 ≥800'}
  ],
  additions: [
    // 方案新砌墙体、新增门窗洞口（独立 D- 命名空间，与图纸 handle 严格隔离）
    {id: 'D-W01', kind: 'wall', floor: 'ground', a: [3600, 4200], b: [3600, 5100], thicknessMm: 120, heightMm: 2800, basis: '新砌玄关遮挡隔墙'},
    {id: 'D-D01', kind: 'door', floor: 'ground', host: 'D-W01', offsetMm: 150, widthMm: 850, headMm: 2100, swing: 'left-in', basis: '新增套房门'}
  ],
  rooms: [
    // 房间命名与功能用途覆盖
    {id: 'R1', name: '主卧套房', use: 'suite'}
  ],
  furniture: [
    // 活动家具与定制柜体块摆放（引用 catalog assetId 或参数化尺寸）
    {id: 'D-F01', op: 'add' | 'move' | 'replace' | 'hide', targetId: null, floor: 'ground', kind: 'island', assetId: null, bounds: [2600, 4400, 4000, 5200], heightMm: 900, rotationDeg: 0, basis: '新增餐厨岛台'}
  ],
  cameras: [
    // 方案绑定的固定审视/渲染机位（直接复用 validateCamera 校验）
    {id: 'cam-living-01', label: '客餐厅主视角', target: [4500, 1200, 2600], azimuthDeg: 38, elevationDeg: 18, distanceMm: 5200, fovDeg: 45}
  ]
}
```

**确定性与安全不变量**：
1. 所有子数组在持久化前按主键（`handle` 或 `id`）字典序严格排序，保证相同语义生成的 JSON 字节与 SHA-256 100% 一致。
2. `uses` 字段由 `payload` 中引用的所有数据集构件句柄（`walls[].handle`、`openings[].handle`、被 `replace/move/hide` 的原始家具 ID、新门窗挂载的原始墙 `host`）**自动提取去重生成**，不再靠人工手填漏报。
3. 自动风险归类纯函数 `classifyPayloadRisk(payload)`：按变更内容自动映射为 `design-sync/v1` 的 `presentation | configurable | structural | services`，直接供三维同步门禁消费。

### 7.2 领域纯函数：`src/domain/design.mjs`

- `mergeDesign(baseModel, payload, {confirmations}) -> {model, applied, rejected, summary, risk}`：
  - 逐条校验目标 `handle` 是否仍存在于 `baseModel` 且类别兼容（如被改判为非墙体的句柄进入 `rejected[]`，绝不静默忽略）；
  - 纯函数零副作用，不修改入参，输出确定性合并模型供检查、出图、彩平、2D 与 3D 共同使用。
- `diffDesign(leftMerged, rightMerged, leftPayload, rightPayload) -> {geometryDiff, metricsDiff, payloadDiff}`：
  - 计算两版方案的面积表差、拆砌墙总长差与逐条决策差。

### 7.3 新增与升级能力清单

| 能力 ID | CLI 命令 | 说明 |
|---|---|---|
| **`design.patch`**（新增） | `space design patch --project P --scheme a --file payload.json [--base-hash H] [--actor A]` | 写入设计内容的唯一入口：校验三元基准锁 → 规范化排序 → 若与当前版 payload 哈希相同则幂等返回 `unchanged: true`（不建空版本）→ 否则递增 `seq` 写入新版本并自动更新 `uses` |
| **`design.rebase`**（新增） | `space design rebase --project P --scheme a --to-dataset d2 [--dry-run]` | 将方案最新版的 `payload` 在目标数据集 `d2` 上试运行 `mergeDesign`；`--dry-run` 返回 `applied / rejected` 预演清单，正式执行生成绑定 `d2` 的新版本 |
| **`design.confirm`**（增强） | `space design confirm --project P --scheme a --seq 4` | 增加 G3 定版门禁校验：内部运行版本级 `program.check` 确认无阻断 `error`、无未处理 `rejected`，且结构类动作的目标承重属性已非 `unknown/preview` |
| **`program.check`**（增强） | `space program check --project P [--scheme a --seq 4]` | 支持按指定方案版本检查（在 `mergeDesign` 结果上跑拆改承重、门净宽、开门碰撞、动线通道检查，并将 `rejected` 报告为阻断项） |
| **`doc.wall-demolition` / `render.colorplan`**（增强） | 现有命令不变 | 读取指定 `scheme + seq` 的 `mergeDesign` 模型渲染，并将版本 `payload` 哈希纳入 `inputs` 指纹链 |
| **`space-model/v1`**（兼容扩充） | — | 楼层可选 `rooms[]`（`id/name/use/ring/provenance`），墙/柱可选 `structure`（`load-bearing | partition | exterior | unknown`），补齐 `validateModel` 与 `annotation.confirm` 字段支持 |

---

## 8. 与 CLI 的协作边界与硬禁止清单

### 8.1 谁负责算结论（单一权威源对照）

| 结论项 | 唯一计算位置 | Studio 前端职责 |
|---|---|---|
| 合并后的空间模型与失效条目 `rejected` | `src/domain/design.mjs` `mergeDesign` | 调用 `/api/model` 展示；草稿期调用同一纯函数实时预览 |
| 拆改可行性、净宽、碰撞检查 | `program.check`（`src/domain/checks.mjs`） | 原样渲染 `issues` 并点击飞向定位，不在组件里手写 `if (width < 800)` |
| 施工图/彩平是否过期（`stale`） | `doc.check` + manifest `inputs` 哈希对比 | 直接读取 `/api/design` 返回的状态徽章 |
| 能否定版（G3）、能否导出交付包（G4） | `design.confirm` / `bundle.export` 能力守卫 + `/api/design` `gate` | 渲染三关清单与「去补齐」跳转，**不提供强制绕过按钮** |
| 房间面积、墙长、多边形包围盒 | `src/domain/geometry.mjs`（`ringArea` 等） | 直接 `import` 领域函数，禁止前端用矩形 `w * h` 估算异形房间 |
| 未识别队列与构件置信度 | `annotation.queue` + `/api/model` 聚合映射 | 按阈值（`< 0.8`）渲染视觉标记，不把 `confidence` 写回模型文件 |

### 8.2 七条硬禁止与内部六类标准数据形状（评审与静态扫描红线）

1. **禁止新增专用写接口**（如 `POST /api/design/save` 或已删除的 `/api/components`）；所有修改一律走 `POST /api/run`。
2. **禁止在前端循环调用能力做批量操作**；框选批量拆改或批量指派必须一次请求原子提交。
3. **禁止每次微小改动自动刷正式版本号**；连续微调留在工作草稿，显式提交才调 `design.patch`。
4. **禁止外部 CLI 更新静默冲掉用户未保存草稿**；有草稿时一律走冲突隔离横幅。
5. **禁止把合并模型写入 `output/` 再读回给三维或出图使用**；一律内存组合，严守生成物不可逆红线。
6. **禁止同时挂载两个及以上 WebGL 上下文**；`2D·3D` 分屏与 `3D` 全屏共享同一 `WebGLRenderer`。
7. **禁止在 `src/capabilities/`、`src/server/`、`src/cli/` 中直接调用 `fs.writeFileSync` / `appendFileSync`**；作业进度心跳必须走 `src/store/` 封装。

**边界归一化与内部唯一标准形状（拒绝多别名猜测与静默裸 `catch`）**：
- **空间模型 `Model`**：统一为经 `prepareModel` 归一化的 `{schema: 'space-model/v1', defaults, floors: Floor[], cameras: Camera[]}`；
- **平面多边形 `Polygon`**：统一为 `{outer: [x, y][], holes: [x, y][][]}`（不再兼容 `outline` 等猜测键名）；
- **选中目标 `Selection`**：方案视口统一为 `{kind, id} | null` 单一结构（框选多选仅存在于工具局部 `batchIds`）；
- **检查与门禁项 `Issue / Blocker`**：统一消费结构化 `{code, reason?, docKind?, severity, target, message}`；
- **Store Action**：每种 `action.type` 绑定唯一负载字段名，严禁 `action.data ?? action.payload` 双键兜底。

---

## 9. 错误码 → 界面反馈 → 可执行恢复动作

| 错误码 | 典型触发场景 | 界面呈现文案 | 一键恢复动作 |
|---|---|---|---|
| `E_STORE_CONFLICT` | 提交草稿时，基准版本或数据集已被 CLI/Agent 更新 | 「上游数据已更新，为保护已有成果未直接覆盖」 | `[分屏查看上游变更]` · `[变基到最新版本]` |
| `E_STORE_BUSY` | 提交瞬间恰逢 CLI 正在持有项目写锁 | 「CLI 正在写入项目文件，请稍候…」 | 自动监听 `lock` 事件释放后提示 `[重试提交]` |
| `E_DATA_RULE` | 标承重墙拆除、缺改造依据定版、未定版打包、覆写已有图纸未带 `force` | 逐条列出违反的具体工程规则与关联构件号 | `[定位问题构件]` · 图纸过期显示 `[重新生成覆盖]` |
| `E_DATA_CONFIRM_REQUIRED` | 结构属性仍为 `preview/unknown` 时尝试定版 | 「关联墙体承重属性尚未核实确认」 | `[跳至数据基线确认该项]` |
| `E_DATA_REFERENCE` | 缺少数据集、索引或前置文件 | 明确缺失资源与生成它的精确 CLI 命令 | `[复制 CLI 命令]`（若为纯 Node 能力则附 `[立即执行]`） |
| `E_EXEC_DEPENDENCY` | 本机缺 Python / ODA / Blender | 显示 `space doctor` 诊断摘要与环境配置指引 | `[复制终端执行命令]` |
| `E_EXEC_NOT_IMPLEMENTED` | 计划中能力（如 `doc.mep`、`doc.furniture`） | 左轨标为 `⊘ 契约待建` 并展示 `blockedBy` 说明 | 不渲染可执行按钮；若触发说明前端过滤漏口 |

---

## 10. 测试策略与性能硬预算

### 10.1 四层自动化验证

1. **领域与状态纯函数单测（`node --test`，无 DOM 依赖）**：
   - `mergeDesign`（正常叠加、句柄缺失进 `rejected`、类型不匹配拦截、输入乱序但输出哈希恒定）；
   - `diffDesign`、`classifyPayloadRisk`；
   - 前端 `store` reducer、四档状态与 `Follow CLI` 冲突隔离状态机、`draft` 三元基准锁与 50 步撤销、`pick.js` 容差拾取与循环候选、`route.js` 深链双向解析。
2. **能力与 CLI 对称测试（`tests/design-patch.test.mjs`）**：
   - `design.patch` 乐观锁冲突、相同 payload 不建空版本、`uses` 自动提取；
   - `design.rebase` 跨数据集迁移预演与正式提交；
   - `design.confirm` G3 门禁拦截与通过；`doc.wall-demolition` / `render.colorplan` 叠加 payload 确定性哈希测试。
3. **服务端端点与 SSE 流测试（扩充 `tests/studio.test.mjs`）**：
   - `/api/designs`、`/api/design`、`/api/model`（含 `?scheme=&seq=` 内存合并）、`/api/diff` 参数守卫与越界拒绝；
   - `/api/stream` 连接建立、外部触发 `store.writeData` 与 `ctx.progress` 后 100ms 内收到 `store` 与 `job` 事件帧、`Last-Event-ID` 断线补发。
4. **浏览器端到端冒烟（扩充 `src/checks/studio.mjs`，需 Chrome）**：
   - 首屏直达最近方案，**整包 `source.json` 请求次数 = 0**；
   - 切换 `① 数据基线 / ② 方案设计 / ③ 成果交付` 与五大视口模态无报错；
   - 切换 `3D` → `2D·3D` → `2D` 验证全局 WebGL canvas 数量始终 `≤ 1`；
   - 模拟 CLI 写入版本，断言界面自动更新且无未捕获异常；窄屏无横向滚动条。

### 10.2 性能与复杂度硬指标

| 指标 | 预算上限（现行实测） | 保障手段 |
|---|---|---|
| 首屏 `/app.js` 包体大小 | `< 500 KB`（现行约 **350 KB**） | `esbuild` `splitting: true`，`three` 与 `GLTFLoader` 拆入按需异步 chunk |
| 单文件代码行数上限 | `< 600` 行（现行全量 `≤ 550` 行） | `tests/studio-arch.test.mjs` 静态扫描零豁免拦截 |
| 首屏 API 请求数 | `≤ 4`（project + designs + design + 单层 model 摘要） | `core/controller.js` 聚合拉取 + 服务端按 `seq` 读模型缓存 |
| SSE 事件端到端延迟（CLI 落盘 → 界面响应） | `< 150 ms`（本机回环） | 单项目共享 `StreamHub` `.space/` 监听 + 尾部增量偏移读取（`MAX_TAIL_BYTES`） |
| 2D 平面平移/缩放帧耗 | `≤ 16 ms`（60fps，五万图元底图） | `<PlanCanvas>` 双层 Canvas 光栅绘制 + 视口包围盒裁剪 + LOD 降级 |
| 框选 200 个构件求交耗时 | `≤ 25 ms` | 包围盒粗筛后再做线段精确距离计算 |
| 3D 白模切换方案版本重建耗时 | `≤ 80 ms`（单套住宅规模） | 复用材质池与 GLB 缓存池（`glbCache`），仅重建变化楼层几何 |

---

## 11. 分阶段实施与 PR 切分（不撞文件边界）

每个 PR 保持独立可测、门禁全绿（`npm run verify`）：

1. **PR-1（L0/L1/L3 底座）**：`space-design-payload/v1` 契约、`rooms[]` 与 `structure` 字段、`src/domain/design.mjs`（`mergeDesign` + `diffDesign`）、`design.patch` 与 `space design patch`、`examples/design-sample` 合成样本。
2. **PR-2（检查与出图按版本叠加）**：`program.check` 支持 `--scheme/--seq`、`design.confirm` G3 门禁、`doc.wall-demolition` 与 `render.colorplan` 叠加版本 payload 并写入输入哈希链。
3. **PR-3（服务端只读聚合与 SSE 实时流）**：`store` 派生 `jobs` 进度原语、`ctx.progress` 注入、`/api/designs`、`/api/design`、`/api/model`、`/api/diff`、`/api/stream` 及服务端单测。
4. **PR-4（五区光桌外壳 + CLI 协同坞 + 数据基线整合）**：`core/*`、`shell/*`、`BaselineMode`（无缝整合现有标注画布、确认清单、几何索引）、`CliDock` 与 `Follow CLI` 状态机。
5. **PR-5（2D 决策平面 + 草稿精调 + 交付门禁页）**：`Plan2DView`、共用 `pick.js`、工作草稿与依据分级、`DeliverMode`、`SheetViewer` 及冒烟扩充。
6. **PR-6（单实例 3D 白模舞台 + 二三维分屏联动）**：抽离 `white-builder.js`、`Stage3DView`（含拆改幽灵对比与固定机位视锥）、`SplitSyncView` 与 WebGL 单实例断言。
7. **PR-7（方案对比视口 + 跨数据集变基）**：`CompareView`、`design.rebase` 能力与基准升级预演流；随后衔接 M8 的深化 `.glb` 与 `GeometryLockView` 效果图卷帘验收。

---

## 12. 验收与回归命令

> 落地后的一键门禁：`npm run verify`（纯函数与契约）+ `npm run bench:index`（索引预算）+ `npm run verify:browser`（标注画布与工作台端到端）。

```sh
npm test                                                           # 纯函数、契约、存储静态扫描、端点与 SSE 单测
npm run verify                                                     # 全量快速门禁（测试 + 能力契约 + 目录 + 技能 + 发布边界）
space design patch --project examples/design-sample/project.json --scheme a --file payload.json
space program check --project examples/design-sample/project.json --scheme a --seq 2
space doc render --project examples/design-sample/project.json --scheme a --seq 2
space render colorplan --project examples/design-sample/project.json --scheme a --seq 2
node src/checks/studio.mjs examples/design-sample/project.json     # 浏览器多模态与零整包冒烟
```

任何前端或服务端改动合入前，必须能清楚回答四个问题：**这一屏的数据从哪个只读端点来、写操作走了哪个能力契约、CLI 在终端跑的时候这一屏怎么实时响应、这个业务结论由哪一层纯函数或能力给出。**
