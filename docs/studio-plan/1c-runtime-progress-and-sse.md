# 工单 1C（Wave 1 · 并行流 C）：存储层进度心跳、只读聚合端点与原生 SSE 实时流

> **派单说明**：在工单 `00-contracts-and-domain.md` 合入后启动。本工单与 `1a`、`1b`、`1d` **完全文件隔离，可同时发给不同 AI 并行开发**。

---

## 1. 开工前必读

1. `AGENTS.md`、`docs/contributing.md`（**特别注意红线 1**：`tests/store.test.mjs` 静态扫描禁止在 `src/store/atomic.mjs` 之外裸写 `writeFileSync / appendFileSync / createWriteStream`！请看清现有 `src/store/events.mjs` 是如何用 `fs.openSync + fs.writeSync` 实现追加的）。
2. `docs/design-studio-tech.md` §4（四个只读端点 + `/api/stream` SSE）与 §5（CLI/Worker 实时进度机制）。
3. 现有代码：`src/contracts/store.mjs`、`src/contracts/transport.mjs`、`src/store/events.mjs`、`src/capabilities/context.mjs`、`src/capabilities/index.mjs`、`src/server/studio.mjs`、`tests/store.test.mjs`、`tests/studio.test.mjs`。

---

## 2. 文件边界（严格执行）

### 允许新增或修改的文件（独占）
- 修改 `src/contracts/store.mjs`（在 `DERIVED_STORES` 登记 `{name: 'jobs', path: '.space/jobs', description: '运行期作业进度流（M7）'}`）
- 修改 `src/store/events.mjs`（新增 `jobStreamFile`、`appendJobFrame`、`readJobFrames`、`readEventsAfter`、`lockStatus`）
- 修改 `src/capabilities/context.mjs`（在 `ctx` 上挂载 `progress(payload)`，并在 `runProcess` 中用 `parseWorkerFrame` 解析子进程进度行转发给 `ctx.progress`）
- 修改 `src/capabilities/index.mjs`（在 `runCapability` 开始/进度/完成/失败时写入标准 `jobFrame`）
- 新增 `src/server/studio-api.mjs`（实现四个只读聚合查询与 SSE 流管理器，保持 `studio.mjs` 精简）
- 修改 `src/server/studio.mjs`（挂载新增只读路由与 `/api/stream`，并在 `close()` 时清理所有活跃 SSE 连接与文件监听器！）
- 新增 `tests/studio-stream.test.mjs`

### 严禁触碰的文件
- `src/capabilities/{design,program,documents,render,bundle}.mjs`、`src/cli/**`、`src/domain/**`、`src/studio/**`。

---

## 3. 精确实现规范

### 3.1 存储层派生作业进度原语（`src/store/events.mjs`）

- 路径约定：`.space/jobs/active.jsonl`（位于 `.space/` 内部，不进 `files.json` 权威文件哈希表，`space store verify` 天然不受干扰）。
- 实现并导出：
  1. `appendJobFrame(dir, frame)`：调用 `src/contracts/transport.mjs` 的 `jobFrame(frame.type, frame)` 校验格式后，按与 `appendEvent` 相同的 `fs.openSync(file, 'a')` + `fs.writeSync` 方式单行追加（文件超过 512KB 时可安全截断保留最近 200 行，避免无限膨胀）。
  2. `readEventsAfter(dir, afterSeq = 0)`：高效读取 `.space/events.jsonl` 尾部 `seq > afterSeq` 的事件数组。
  3. `readRecentJobs(dir, {limit = 30} = {})`：读取最近作业帧。
  4. `lockState(dir)`：只读检查 `.space/write.lock` 是否存在且未超时，返回 `{locked: boolean, pid: number|null, at: string|null}`。

### 3.2 `runCapability` 注入实时进度（`src/capabilities/context.mjs` + `src/capabilities/index.mjs`）

- 每次 `runCapability` 生成唯一短 `jobId`（如 `crypto.randomBytes(4).toString('hex')`），记录 `actor = actor || ctx.store.actor || 'cli'`：
  - 启动时写一条 `jobFrame('progress', {jobId, capability: cap.id, title: cap.title, actor, state: 'running', percent: 0, step: '开始执行'})`；
  - `ctx.progress({percent, step, preview, message})` 写入 `jobFrame('progress', {jobId, capability: cap.id, title: cap.title, actor, state: 'running', percent, step, preview, message})`；
  - 成功时写 `jobFrame('result', {jobId, capability: cap.id, title: cap.title, actor, state: 'done', percent: 100, summary: result.summary, outputs: result.outputs || []})`；
  - 失败时写 `jobFrame('error', {jobId, capability: cap.id, title: cap.title, actor, state: 'failed', error: e.code || 'E_EXEC_PROCESS', message: e.message})`。
- 注意：写进度帧若遇磁盘异常只静默忽略，绝不影响能力本身的成败与确定性！

### 3.3 四个只读聚合端点（`src/server/studio-api.mjs`）

所有端点严格校验 `project` 参数（项目文件必须存在且为合法 `space-project/v1`；子路径一律走 `resolveInside` 防 `..` 越界，非法请求返回 400/404 JSON）：

1. **`GET /api/designs?project=`**
   - 扫描 `data/datasets/*/dataset.json`、`data/designs/*/design.json` 及各自 `versions/*.json`、以及 `output/doc/manifest.json`、`output/render/**`、`output/bundle/*/manifest.json`、`output/snapshot/*.json`；
   - 对每个数据集返回：`{id, status, createdAt, sourcesCount, assumptionsCount, pendingConfirmations, floors: [...]}`；
   - 对每个方案返回：`{scheme, dataset, createdAt, versions: [{seq, parent, forkedFrom, status, actor, at, uses, risk, summary}]}`（其中 `risk` 与 `summary` 通过导入 `src/domain/design.mjs` 的 `classifyPayloadRisk` 与 `mergeDesign` 摘要或轻量推导得出）；
   - 返回 `outputs: {docs: [...], renders: [...], bundles: [...], snapshots: [...]}`。
2. **`GET /api/design?project=&scheme=&seq=`**（`seq` 可选，缺省取最新稿）
   - 读取目标版本、所属方案与对应数据集、`model.json`；
   - 调用领域纯函数 `mergeDesign`、模型与拆改/洞口/动线检查纯函数（直接调 `src/domain/model.mjs` + `src/domain/checks.mjs` + `src/domain/documents.mjs`，这样即使在 `1a` 尚未合入时也能独立自测通过！）；
   - 返回 `{design, version, baseHash: {datasetHash, modelHash, payloadHash}, merge: {applied, rejected, summary, risk}, checks: {passed, issues, byRule}, gate: {confirmable, deliverable, blockers}, outputs: [...]}`。
3. **`GET /api/model?project=&dataset=&floor=&scheme=&seq=`**
   - 读取 `dataset` 的 `model.json`；若同时传了 `scheme`（及可选 `seq`），在**服务端内存中**调用 `mergeDesign` 得到合并模型（**绝不落盘**）；
   - 若指定 `floor`，返回 `floors` 全楼层摘要列表 + 该单层的完整构件数据；未指定 `floor` 返回全楼层合并模型（供 3D 白模一次取用住宅模型）；
   - 从 `data/cad/components.json`（若存在）与 `dataset.traces` 聚合 `{confidence: {[handle]: {confidence, provenance, sourceCount}}}`，模型本体不掺杂 `confidence` 字段。
4. **`GET /api/diff?project=&left=&right=`**
   - 支持两种格式：
     - 方案版本对比：`left=scheme-a:1&right=scheme-b:1` → 分别跑 `mergeDesign` 后调用 `diffDesign` 返回 `{kind: 'design', payloadDiff, metricsDiff}`；
     - 数据集对比：`left=dataset:d1&right=dataset:d2` → 调用 `src/domain/datasets.mjs` 已有差异函数或模型构件对比返回 `{kind: 'dataset', ...}`。

### 3.4 原生 SSE 实时流：`GET /api/stream?project=`

- 响应头：`200`，`'content-type': 'text/event-stream; charset=utf-8'`，`'cache-control': 'no-cache, no-transform'`，`'connection': 'keep-alive'`。
- 连接建立立即发送一条 `event: hello\ndata: {"latestEventSeq": N, "lock": {...}}\n\n`；若请求头带 `Last-Event-ID`（数字），立即补发 `seq > lastId` 的 `event: store` 帧。
- 使用 `fs.watch` 监听 `<projectDir>/.space`（辅以 120ms 轻量节流核查文件大小/偏移变化，确保跨平台稳定不丢帧）：
  - `events.jsonl` 新增行 → 推送 `event: store\nid: <seq>\ndata: <JSON>\n\n`；
  - `jobs/active.jsonl` 新增行 → 推送 `event: job\ndata: <JSON>\n\n`；
  - `write.lock` 出现或消失 → 推送 `event: lock\ndata: <JSON>\n\n`。
- 每 15 秒写 `: ping\n\n`（`unref()` 定时器）；客户端断开（`req.on('close')`）或 `server.close()` 时**必须清理定时器、watcher 并结束响应流**，否则测试进程会挂起无法退出！

---

## 4. 必写测试（`tests/studio-stream.test.mjs`）

1. 静态扫描回归：先跑 `node --test tests/store.test.mjs` 确保零违规写入且 `space store verify` 完全通过。
2. `/api/designs`、`/api/design`、`/api/model`（带与不带 `scheme/seq/floor`）、`/api/diff` 对拷贝到临时目录的 `examples/design-sample` 返回正确结构；路径越界（`..`）与缺失参数返回 400/404。
3. SSE 实时推送实测：
   - 启动 `startStudio`，用 `fetch` 打开 `/api/stream?project=...` 读取流；
   - 在测试中调用 `runCapability`（例如 `design.version`）并触发 `ctx.progress`；
   - 断言在 300ms 内从 SSE 流中收到 `event: job`（含 `running` 与 `done`）以及 `event: store`（`seq` 递增）；
   - 测试带 `Last-Event-ID` 重连能准确补收漏掉的 `store` 事件；
   - 调用 `await studio.close()` 能干净退出，无句柄泄漏。

---

## 5. 完成自检命令（全部退出码为 0 方可交付）

```sh
node --test tests/store.test.mjs tests/studio.test.mjs tests/studio-stream.test.mjs
node bin/space.mjs capabilities --check
npm run verify
```
