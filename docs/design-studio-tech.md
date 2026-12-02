# 设计工作台：前端、多模态视口与 CLI 协同技术方案（v2）

配套：[产品与交互架构方案](design-studio.md)、[本地工作台现状](studio.md)、[标注画布技术方案](annotation-canvas-tech.md)、[架构设计](architecture.md)、[契约与存储](storage.md)、[开发与调试](contributing.md)。
实现：[`src/studio/app/`](../src/studio/app/)、[`src/server/studio-api.mjs`](../src/server/studio-api.mjs)，浏览器端到端冒烟：[`src/checks/studio.mjs`](../src/checks/studio.mjs)。

> 状态：**M7 已落地**。文中列出的 `space-design-payload/v1`、`design.patch`、`design.rebase`、`/api/designs`、`/api/diff`、`/api/stream` 均已实现并通过冒烟（见 §7 与 §12）。下一阶段对双 2D 画布、上帝组件 `AppShell` 与服务端单文件的模块化减法演进见 **[Studio 架构收敛与重构方案（Wave R0–R4）](studio-refactor.md)**。

---

## 0. 核心技术决策总表

| 决策域 | 结论 | 工程理由 |
|---|---|---|
| **前端技术栈** | 沿用 `preact` + `esbuild` 启动时内存打包 + 仓库已内置的 `three@^0.170.0`；**不引入任何新框架或状态/路由/WebSocket 库** | 保持零额外构建步骤、离线自包含；`three` 已在 `package.json` 依赖中服务白模视图，直接复用即可 |
| **目录分层** | `core`（传输/流/路由/状态/草稿/命令）→ `shell`（五区光桌骨架）→ `modes`（三阶工作模式）→ `views`（五大视口模态） | 面板不直接 `fetch`，视口纯渲染不调能力，彻底防止长成几千行的巨型组件 |
| **状态模型** | **四档分离**：路由态 / 远端权威快照 / 本地工作草稿 / CLI 实时运行态（`runtime`） | 把外部 CLI 的高频进度脉冲与用户的本地编辑草稿物理隔离，互不冲刷 |
| **CLI 实时协同** | 原生 HTTP `GET /api/stream`（Server-Sent Events）+ `store.jobProgress` 派生心跳 | Node `node:http` 原生支持 SSE，无需第三方包；复用 `src/contracts/transport.mjs` 已有的 `space-job/v1` 与 `.space/events.jsonl` |
| **写入通道** | **100% 走 `POST /api/run`** 调已注册能力；严禁新增专用写端点 | 保证 Studio 能做的每一件事 CLI / Agent 都能用完全相同的契约复现 |
| **多模态同源** | 服务端/领域层唯一 `mergeDesign(baseModel, payload)` 产出合并模型，2D/3D/对比视口同源消费 | 严禁前端私自拼接预览几何，严禁把合并模型落 `output/` 再反读（守住 `assertSourceNotGenerated` 红线） |
| **三维生命周期** | 全局唯一 `WebGLRenderer` 实例（Singleton Stage Host） | 满足 `docs/studio.md`「单页最多一个 3D 舞台实例」硬约束；切分屏时 DOM 挂载迁移，切离时挂起帧循环并按需释放 |

---

## 1. 代码库现状核对（设计必须建立在这些客观事实之上）

| # | 现状事实 | 代码位置 | 对本方案的直接约束 |
|---|---|---|---|
| 1 | `startStudio` 在启动时用 esbuild 将 `src/studio/app/main.jsx` 打包为内存 ESM，仅绑定 `127.0.0.1` | `src/server/studio.mjs` | 新模块包括 `three` 子模块均由 esbuild 统一打包；注意控制首屏体积或按需初始化 3D 场景 |
| 2 | `three@0.170.0` 已在 `dependencies` 中，且已有完整白模构建、剖低、爆炸、漫游与 CC0 GLB 家具加载逻辑 | `package.json`、`src/viewers/white-model/viewer.js` | 版本级 3D 白模可直接抽离复用白模几何构建纯逻辑，无需新引依赖，但必须改成接收内存模型而非读 DOM `<script>` |
| 3 | 现有标注画布已拆为 8 个清晰模块（`camera/render-canvas/overlay/properties/queue/layers/shortcuts/api`） | `src/studio/app/canvas/` | 「① 数据基线」模式直接复用现有 `canvas/`、`ConfirmPanel` 与 `IndexPanel`；2D 设计平面沿用同一套毫米相机约定 |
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

## 2. 前端目录与模块分层

```
src/studio/app/
  main.jsx                      应用入口：组装 Store、SSE 监听与五区外壳
  core/
    transport.js                getJson / runCapabilityFetch / 统一错误结构归一化
    stream.js                   EventSource('/api/stream') 连接管理、断线重连、事件分发与 Follow CLI 协调
    route.js                    Hash 路由：#/:mode/:target...（支持深链直达任意模式/方案/版本/模态/构件）
    store.js                    四档状态 Reducer + 纯函数 Selectors（~50 行轻量订阅）
    draft.js                    工作草稿管理、50 步快照撤销栈、三元基准锁校验、规范化哈希判重
    commands.js                 声明式动作表：UI 动作 → 能力 ID → 参数构造 → 依据要求 → 等价 CLI 命令生成
    locate.js                   跨模态定位：handle / roomId / issue / cameraId → 2D 包围盒 & 3D 目标视点
  shell/
    AppShell.jsx                五区光桌网格骨架（顶栏 + 左轨 + 舞台区 + 右检视器 + 底栏协同坞）
    TopModeBar.jsx              三阶工作模式切换（① 数据基线 / ② 方案设计 / ③ 成果交付）+ Follow CLI + 主动作
    LineageRail.jsx             左轨：绑定数据集卡、多方案与版本谱系树、固定机位与图种清单
    InspectorPane.jsx           右栏：顶部「下一步指引条」+ 三页签（属性与依据 / 核查与确认 / 变更与 CLI）
    CliDock.jsx                 底栏：常驻实时进度脉冲条 + 可上拉展开的作业流/日志/中间产物预览抽屉
  modes/
    BaselineMode.jsx            ① 数据基线模式：整合现有 canvas/（标注画布）、确认清单、几何索引与 d1↔d2 对比
    DesignMode.jsx              ② 方案设计模式：驱动中央多模态舞台、精调工具胶囊与草稿生命周期
    DeliverMode.jsx             ③ 成果交付模式：三关交付门禁看板、全套图册复核、离线包与快照签发
  views/
    ViewportHost.jsx            统一视口宿主：管理五大模态切换与全局唯一 WebGL 实例挂载/回收
    shared/
      pick.js                   与标注画布共用的拾取内核（像素容差、3 秒循环候选、框选求交）
      rulers.jsx                毫米级自适应顶部/左侧标尺、比例尺与指北针组件
    plan2d/
      Plan2DView.jsx            2D 平面组装（图层胶囊、浮动精调工具条、保存胶囊）
      draw.js                   L0 底图 Canvas + L1 空间构件/拆改/家具/动线净宽 Canvas 绘制
      overlay.jsx               L2 SVG 交互层：悬停光带、选中手柄、问题红环、门弧穿透、机位视锥、CLI 脉冲环
    stage3d/
      singleton.js              全局唯一 WebGLRenderer + Scene + OrbitControls 池化与 DOM 迁移守卫
      white-builder.js          从 viewers/white-model 提炼的纯模型网格构建器（支持保留/拆除幽灵框/新建墙分色）
      Stage3DView.jsx           3D 视图控制条（1.2m 剖低 / 全高 / 多层爆炸 / 1.6m 漫游 / 剖切 / 白模↔深化GLB）
    split/
      SplitSyncView.jsx         左 Plan2D + 右 Stage3D 同屏双栏（共享选中态、悬停高亮与机位拖拽）
    compare/
      CompareView.jsx           跨版/跨方案比选：同步双相机并排 | 红青差集叠图 + 下方空间面积/工程量得失表
    gallery/
      SheetViewer.jsx           确定性施工图 SVG 预览器（按 LAYERS 独立开关图层、缩放、溯源输入哈希链）
      GeometryLockView.jsx      表现图画廊 +「几何锁」核验器（白模固定机位底图 vs 效果图：左右卷帘 / 叠透 / 闪烁）
  canvas/                       保留现有标注画布模块，作为 BaselineMode 默认主视图并共享 camera/snapping
  styles.css                    Drafting Lighttable 设计变量体系、等宽数字排版与高对比图面样式
```

**分层铁律（纳入代码评审检查表）**：
1. `views/**` 纯粹消费归一化 Props 与回调，**严禁调用 `fetch`、严禁读写 `localStorage`、严禁拼接能力参数**。
2. 几何求交、多边形面积（`ringArea`）、标高解析（`resolveLevels`）、方案合并（`mergeDesign`）、差异计算（`diffDesign`）**一律 `import` 自 `src/domain/**`**。
3. 同一时刻 DOM 中最多存在一个 `<canvas data-webgl="stage3d">`；`ViewportHost` 在 `3D` 与 `2D·3D` 间切换时移动宿主节点，切到纯 `2D / 对比 / 图册` 时停止 `requestAnimationFrame` 循环。
4. **界面文案去术语化与防挤压纪律**：`dataset / d1 / stale / rebase / uses / sha256 / G1–G4` 仅保留在契约、状态与「命令与底层记录」折叠区，主界面统一经文案字典映射为设计师白话（「原始房况 / 第 N 稿 / 底图有变·待核对 / 套用新底图」）；侧栏列表项严禁单行强塞 3 个以上胶囊导致省略号截断，统一采用上下双行留白结构与手风琴单方案聚焦展开。

---

## 3. 四档状态模型与草稿-CLI 协同协议

### 3.1 四档状态划分

| 状态档 | 职责 | 存放位置 | 更新触发源 |
|---|---|---|---|
| **1. 路由态 `route`** | 当前工作模式、目标数据集、方案、版本号、楼层、呈现模态、对比目标 | `location.hash` ↔ `route.js` | 用户导航，或查看态下 `Follow CLI` 自动推进 |
| **2. 远端权威快照 `remote`** | 项目概览、数据集与方案谱系树、当前版本合并模型、检查结论、门禁结果 | `store.js` 内存态 | 首屏按需拉取；写操作成功或收到 SSE `store` 事件后**局部精准重取** |
| **3. 本地工作草稿 `draft`** | 尚未提交为正式版本的 `payload` 增量、50 步撤销/重做栈、三元基准锁 `base` | `draft.js` + `localStorage` 按版本键隔离 | 仅由用户在「精调态」下的编辑动作修改 |
| **4. 运行时流态 `runtime`** | SSE 连接状态、项目写锁持有方、活跃 CLI/Agent 作业进度、最近事件流与待预览产物队列 | `store.js` 的 `runtime` 分支 | 由 `stream.js` 接收 `/api/stream` 帧实时驱动 |

#### 路由深链格式（全状态可寻址，便于与 CLI 互跳）

```text
#/baseline/:dataset/:subview                         # 例：#/baseline/d1/canvas  | #/baseline/d1/confirm
#/design/:scheme/:seq/:modality?floor=ground         # 例：#/design/a/4/split?floor=ground
#/design/:scheme/:seq/compare/:otherScheme/:otherSeq # 例：#/design/a/4/compare/b/2
#/deliver/:scheme/:seq                               # 例：#/deliver/b/2
```

### 3.2 草稿三元基准锁与 `Follow CLI` 冲突隔离状态机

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

## 4. 服务端接口：四个只读聚合端点 + 一个原生 SSE 实时流

遵循「写一律走 `POST /api/run`，读走只读聚合端点（不写盘、不改变项目状态）」原则，在 `src/server/studio.mjs` 扩充以下端点：

### 4.1 只读数据端点

| 端点 | 参数 | 返回结构要点 | 职责边界 |
|---|---|---|---|
| `GET /api/designs` | `project` | `{datasets:[{id,status,sourcesCount,pendingConfirmations,unrecognizedCount,floors}], schemes:[{scheme,dataset,forkedFrom,versions:[{seq,parent,status,actor,at,usesCount,risk,summary}]}], outputs:{docs:[],renders:[],syncs:[],bundles:[],snapshots:[]}}` | 首屏谱系树一次成型；`summary` 与 `risk` 由服务端读取 payload 用领域纯函数派生 |
| `GET /api/design` | `project, scheme, seq` | `{version, design, baseHash:{datasetHash,payloadHash}, merge:{applied,rejected}, checks:{passed,issues,byRule,scope}, gate:{confirmable,deliverable,blockers[]}, gaps:[], cliRecipes:{...}}` | 单版本完整决策上下文；调用 `program.check` 与 `doc.check` 纯逻辑给出权威门禁与缺口 |
| `GET /api/model` | `project, dataset, floor?, scheme?, seq?` | `{schema, datasetId, mergedFrom:{scheme,seq}|null, floors:[{id,name,levels,counts}], floor:{...合并后的单层或全楼层轻量模型}, confidence:{handle:{value,provenance,sourceCount}}, cameras:[]}` | 供 2D 平面与 3D 舞台同源取数；带 `scheme+seq` 时在服务端内存执行 `mergeDesign` 后返回，**不写任何临时文件** |
| `GET /api/diff` | `project, left, right` | `{kind:'version'|'scheme'|'dataset', geometryDiff:{added,removed,modified}, metricsDiff:{areaByRoom,demolishMm,newWallMm,issueDelta}, payloadDiff:[]}` | 驱动 `CompareView` 与 `d1 ↔ d2` 数据集校正对比；纯调用 `src/domain/` 差异函数 |

### 4.2 实时协同流：`GET /api/stream?project=`（Server-Sent Events）

使用 Node 内置 `http.ServerResponse`（`Content-Type: text/event-stream; charset=utf-8`、`Cache-Control: no-cache`、`Connection: keep-alive`），每 15 秒发送 `: ping\n\n` 保活。服务端对已打开项目的 `.space/` 目录建立轻量监听（`fs.watch` + 80ms 防抖轮询兜底，兼容 macOS/Linux/Windows 原子改名），下发三类标准事件帧：

```text
event: store
data: {"schema":"space-events/v1","seq":142,"type":"write","mode":"data","op":"design.patch","path":"data/designs/a/versions/004.json","actor":"agent:floor-plan-design","at":"..."}

event: job
data: {"schema":"space-job/v1","jobId":"j-8f3a","capability":"render.colorplan","actor":"cli","state":"running","percent":75,"step":"排版房间面积与指北针","preview":{"kind":"svg","path":"output/render/colorplan/a-004.svg"},"at":"..."}

event: lock
data: {"locked":true,"pid":48210,"at":"..."}
```

- 断线恢复：支持浏览器原生 `Last-Event-ID`（对应 `events.jsonl` 的 `seq`），重连后自动补齐断线期间漏掉的 `store` 事件。
- 安全边界：`project` 参数经同一套项目路径校验；只推送元信息与项目内相对路径，不推送几何大包。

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

### 6.2 二维精密平面（`views/plan2d/`）

| 图层 | 渲染载体 | 内容与性能策略 |
|---|---|---|
| **L0 栅格底图** | `<canvas>` | 可选 `output/cad/underlay.png`（按 `mmPerPx / origin / rotationDeg` 矩阵变换），默认关闭，可调透明度 |
| **L1 原始图元与空间构件** | `<canvas>` | CAD 视口折线（`/api/geometry?box=`，上限 5000 条）+ 楼板、房间功能色块与净面积、保留墙/拆除斜影墙/新建墙、柱、门窗、活动家具与定制柜、动线净宽包络带；超 6000 节点自动 LOD 降级为包围盒轮廓 |
| **L2 交互与态势叠加** | `<svg>` | 悬停光带、选中控制柄、框选矩形、低置信琥珀 `?` 标、阻断问题红环、固定机位视锥手柄、CLI 更新呼吸脉冲环；关键元素挂确定性 `data-testid` |

门窗挖洞线与开启扇弧统一设置 `pointer-events: none`，仅门扇实体线响应门拾取，彻底根治“门洞处墙体点不中”的交互顽疾。

### 6.3 三维空间舞台与单实例 WebGL 守卫（`views/stage3d/`）

1. **抽离共享几何构建层**：
   - 将 `src/viewers/white-model/viewer.js` 中“从 `space-model/v1` 数据与 `resolveLevels` 生成楼板、墙体拉伸（含门窗开洞）、栏杆、楼梯及 GLB/体块家具”的纯 Three.js 逻辑提炼为无全局 DOM 副作用的模块（供离线白模打包与 Studio `Stage3DView` 共同调用）。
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

### 8.2 七条硬禁止（评审一票否决）

1. **禁止新增专用写接口**（如 `POST /api/design/save`）；所有修改一律走 `POST /api/run`。
2. **禁止在前端循环调用能力做批量操作**；框选批量拆改或批量指派必须一次请求原子提交。
3. **禁止每次微小改动自动刷正式版本号**；连续微调留在工作草稿，显式提交才调 `design.patch`。
4. **禁止外部 CLI 更新静默冲掉用户未保存草稿**；有草稿时一律走冲突隔离横幅。
5. **禁止把合并模型写入 `output/` 再读回给三维或出图使用**；一律内存组合，严守生成物不可逆红线。
6. **禁止同时挂载两个及以上 WebGL 上下文**；`2D·3D` 分屏与 `3D` 全屏共享同一 `WebGLRenderer`。
7. **禁止在 `src/capabilities/`、`src/server/`、`src/cli/` 中直接调用 `fs.writeFileSync` / `appendFileSync`**；作业进度心跳必须走 `src/store/` 封装。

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

### 10.2 性能硬指标

| 指标 | 预算上限 | 保障手段 |
|---|---|---|
| 首屏 API 请求数 | `≤ 4`（project + designs + design + 单层 model 摘要） | 聚合只读端点，严禁瀑布式 N+1 拉取 |
| SSE 事件端到端延迟（CLI 落盘 → 界面响应） | `< 150 ms`（本机回环） | `.space/` 目录监听 + 尾部增量偏移读取（`MAX_TAIL_BYTES`） |
| 2D 平面平移/缩放帧耗 | `≤ 16 ms`（60fps，五万图元底图） | 双层 Canvas 光栅绘制 + 视口包围盒裁剪 + 6000 节点 LOD 降级 |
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
