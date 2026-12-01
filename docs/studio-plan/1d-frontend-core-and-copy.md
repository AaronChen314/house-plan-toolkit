# 工单 1D（Wave 1 · 并行流 D）：前端无界面内核、草稿基准锁、共用拾取器与大白话字典

> **派单说明**：在工单 `00-contracts-and-domain.md` 合入后启动。本工单只写纯 JS 状态、算法与文案映射模块（零 DOM 依赖，直接在 Node `node --test` 中运行全量单测），与 `1a`、`1b`、`1c` **100% 文件隔离，可同时并行开发**。

---

## 1. 开工前必读

1. `AGENTS.md`、`docs/contributing.md`。
2. `docs/design-studio.md` §3.2、§6.3（**底层双轨留幕后、界面全面去术语化大白话对照表**）与 §7（选择与画布精调规则）。
3. `docs/design-studio-tech.md` §2、§3（四档状态与 `Follow CLI` 冲突隔离状态机）。
4. 现有可复用代码：`src/studio/app/canvas/camera.js`、`src/studio/app/canvas/api.js`、`src/domain/design.mjs`（Wave 0 产出）、`src/domain/geometry.mjs`。

---

## 2. 文件边界（严格执行）

### 允许新增或修改的文件（独占）
- 新增 `src/studio/app/core/transport.js`
- 新增 `src/studio/app/core/route.js`
- 新增 `src/studio/app/core/copy.js`
- 新增 `src/studio/app/core/draft.js`
- 新增 `src/studio/app/core/store.js`
- 新增 `src/studio/app/core/stream.js`
- 新增 `src/studio/app/core/commands.js`
- 新增 `src/studio/app/core/locate.js`
- 新增 `src/studio/app/views/shared/pick.js`
- 新增 `tests/studio-core.test.mjs`

### 严禁触碰的文件
- `src/studio/app/main.jsx`、`src/studio/app/canvas/**`、`src/studio/styles.css`、`src/server/**`、`src/capabilities/**`、`src/contracts/**`、`src/domain/**`。

---

## 3. 精确模块与导出接口规范

> 除 `stream.js`（浏览器 `EventSource` 适配器，需支持注入 mock EventSource 以便 Node 单测）和 `transport.js`（支持注入 `fetchImpl`）外，其余模块均为零环境依赖纯函数。

### 3.1 `src/studio/app/core/copy.js`（UI 去术语化大白话字典 — 强制规范）

所有面向设计师展示的状态、阶段、结构属性与错误恢复文案统一由本模块转换，**严禁把 `dataset / d1 / stale / superseded / rebase / uses / G1–G4` 原样吐到界面标题上**：

- `modeLabel(mode)`：`'baseline' -> '原始房况'`，` 'design' -> '方案设计'`，`'deliver' -> '出图交付'`。
- `modalityLabel(mod)`：`'plan2d' -> '平面'`，`'stage3d' -> '三维'`，`'split' -> '二三维'`，`'compare' -> '对比'`，`'sheets' -> '图纸·效果图'`。
- `statusLabel(status)`：`'draft' -> '推敲中'`，`'confirmed' -> '已定稿'`，`'stale' -> '底图有变·待核对'`，`'superseded' -> '历史旧稿'`。
- `actorLabel(actor)`：`'agent:...' -> 'AI 生成'`，`'cli' -> '终端命令'`，其余 -> `'设计师'`。
- `structureLabel(structure)`：`'load-bearing' -> '承重墙（严禁拆改）'`，`'exterior' -> '建筑外墙（不可拆）'`，`'partition' -> '非承重隔墙（可拆改）'`，`'new' -> '本方案新砌隔墙'`，`'unknown' -> '待现场核实是否承重'`。
- `riskLabel(risk)`：`'structural' -> '隔墙拆砌与门洞'`，`'configurable' -> '家具与房间调整'`，`'presentation' -> '视角与表现调整'`，`'none' -> '未做拆改'`。
- `versionLabel(seq)`：返回 `'第 ' + seq + ' 稿'`（不用 `#003` 作为主标题）。
- `errorGuidance(err)`：按 `E_STORE_CONFLICT / E_STORE_BUSY / E_DATA_RULE / E_DATA_CONFIRM_REQUIRED / E_DATA_REFERENCE / E_EXEC_DEPENDENCY` 返回 `{title, detail, actionLabel, actionKind}` 自然中文指引。
- `plainRebaseSummary({fromDataset, toDataset, applied = [], rejected = []})`：将跨数据集 `dryRun` 结果转成自然中文对象 `{headline, keptText, adjustedItems}`（例如将 `rejected` 翻译为「原计划改动的构件在新实测底图中已变化，套用后将自动取消该处改动」）。

### 3.2 `src/studio/app/core/route.js`（双向可寻址深链）

- `parseHash(hashString)` 与 `formatHash(routeObj)`：
  - `#/baseline/:dataset/:subview`（默认 `subview = 'canvas'`，可选 `'confirm' | 'index'`）
  - `#/design/:scheme/:seq/:modality?floor=ground`（`seq` 为 `'latest'` 或正整数；`modality` 默认 `'plan2d'`）
  - `#/design/:scheme/:seq/compare/:rightScheme/:rightSeq`
  - `#/deliver/:scheme/:seq`
  - 空 hash 或非法 hash 回退到 `{workMode: 'design', scheme: null, seq: null, modality: 'plan2d', floor: null}`。

### 3.3 `src/studio/app/core/draft.js`（工作草稿、50 步撤销栈与三元基准锁）

导入 `src/contracts/design-payload.mjs` 的 `emptyDesignPayload / normalizeDesignPayload` 与 `src/domain/design.mjs` 的 `payloadHashData`：
- `createDraft({scheme, parentSeq, datasetId, baseHash, initialPayload})`：
  - `baseHash` 结构为 `{datasetHash, modelHash, payloadHash}`；
  - 初始化 `undoStack: []`，`redoStack: []`（上限 `MAX_UNDO = 50`）。
- `applyDraftChange(draft, mutatorOrPayload)`：推入当前快照到 `undoStack`，清空 `redoStack`，规范化新 `payload`。
- `undoDraft(draft)` / `redoDraft(draft)`：不可变返回新 `draft`。
- `isDraftDirty(draft, savedPayload)`：对比 `payloadHashData` 判断是否有实质改动。
- `checkDraftConflict(draft, latestRemoteBaseHash)`：返回 `{conflict: boolean, changedFields: string[]}`。

### 3.4 `src/studio/app/core/store.js`（四档状态机与 `Follow CLI` 协调）

维护四档状态 `{route, remote, draft, runtime, ui}`：
- `studioReducer(state, action)` 处理核心动作：
  - `route/change`、`remote/designsLoaded`、`remote/designLoaded`、`remote/modelLoaded`
  - `draft/enter`、`draft/mutate`、`draft/undo`、`draft/redo`、`draft/discard`、`draft/rebaseToLatest`
  - `runtime/followToggle`、`runtime/lockChanged`、`runtime/jobFrame`、`runtime/storeEvent`
- **硬性协同规则（写进 `runtime/storeEvent` 处理并单测卡死）**：
  1. 当 `state.draft !== null` 且 `isDraftDirty` 为真时：收到外部写入新版本或数据集变更事件，**绝对不清空或覆盖 `state.draft`**，而是设置 `state.runtime.upstreamNotice = {kind: 'conflict', event}`，保护用户手头草稿！
  2. 当无未保存草稿且 `state.runtime.followCli === true` 时：收到新版本写入事件标记 `needsRefresh = true`、自动切到最新 `seq` 并将涉及句柄推入 `pulseHandles`；`followCli === false` 时只刷新左栏列表数据，不强切用户正在看的旧稿。
- 导出 `selectors`：`selectActiveScheme(state)`、`selectActiveVersion(state)`、`selectWorkingModel(state)`（草稿态实时调用 `mergeDesign`！）、`selectNextStep(state)`（返回右栏顶部「下一步建议」的大白话 `{tone, label, title, desc, actionLabel, actionId}`）、`selectNewerSurveyDataset(state)`（判断是否存在比当前方案绑定 `dataset` 更新的数据集，供左栏渲染「发现最新复测图」提示卡）。

### 3.5 `src/studio/app/core/transport.js`、`stream.js`、`commands.js`、`locate.js`

- `transport.js`：`getJson(url, {fetchImpl})`，`runAction(project, capability, params, {fetchImpl})`（统一 `POST /api/run`，禁止拼任何其他写 URL）。
- `stream.js`：`connectProjectStream(projectPath, handlers, {EventSourceImpl})`：封装 `/api/stream?project=...` 监听 `hello / store / job / lock` 四类事件及断线状态回调，返回 `disconnect()`。
- `commands.js`：声明 UI 动作到能力的映射与 `cliRecipeFor(ctx)`（生成右栏「改动与终端」折叠面板里的等价 `space ...` 命令字符串）。
- `locate.js`：`resolveTargetBounds(mergedModel, target)`：给定 `{kind: 'wall'|'door'|'window'|'room'|'furniture'|'camera', id}`，返回二维包围盒 `[minx, miny, maxx, maxy]` 与三维聚焦中心点 `[x, y, z]`。

### 3.6 `src/studio/app/views/shared/pick.js`（共用拾取内核）

- `hitTestPlan({pointMm, scalePxPerMm, floorModel, cameras = [], hiddenLayers = new Set()}) -> Candidate[]`：
  - 容差：`toleranceMm = Math.max(150, 10 / Math.max(scalePxPerMm, 1e-4))`；
  - 命中优先级排序：`camera` 视锥锚点 → `door / window` 扇实体线（**注意：开启扇弧不参与门拾取，保证门洞所在墙体可被点中！**）→ `wall / column` 多边形或中线 → `furniture` 轮廓 → `room` 多边形面；
  - 返回按优先级与距离排好序的候选列表 `[{kind, id, label, distanceMm}]`。
- `cycleCandidate(prevPick, candidates, nowMs)`：同一位置 3000ms 内连续点击时循环切换 `index = (index + 1) % candidates.length`，返回 `{selected, index, total}`。
- `boxSelectPlan({boxMm, floorModel})`：左→右（`x2 >= x1`）全包含选中，右→左（`x2 < x1`）包围盒/线段相交选中。

---

## 4. 必写测试（`tests/studio-core.test.mjs`）

1. `copy.js`：断言所有状态、阶段、结构枚举转换结果均不含 `'dataset'`、`'stale'`、`'superseded'`、`'rebase'`、`'轨道'` 等生硬术语。
2. `route.js`：四种路由格式双向编解码恒等，脏输入安全降级。
3. `draft.js`：修改、50 步撤销上限、重做、无改动判重、基准哈希冲突检测。
4. `store.js`：
   - 查看态 + `followCli=true` 收到外部新版本事件自动推进并记录 `pulseHandles`；
   - 查看态 + `followCli=false` 不切走当前历史稿；
   - **草稿态有改动时收到外部 CLI 更新，草稿内容分毫不损且生成 `upstreamNotice`**。
5. `pick.js`：120mm 薄墙在低缩放倍率下按 10px 容差准确点中；门洞重叠处连续点击 3 秒内循环切出「门 → 墙 → 房间」；左拖包含框选 vs 右拖相交框选准确区分，200 面合成墙框选耗时 `< 25ms`。

---

## 5. 完成自检命令（全部退出码为 0 方可交付）

```sh
node --test tests/studio-core.test.mjs
npm run verify
```
