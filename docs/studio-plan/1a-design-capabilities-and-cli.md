# 工单 1A（Wave 1 · 并行流 A）：设计写入（patch）、跨底图套用（rebase）、定稿门禁与版本检查

> **派单说明**：在工单 `00-contracts-and-domain.md` 合入后启动。本工单与 `1b`、`1c`、`1d` **完全文件隔离，可同时发给不同 AI 并行开发**。

---

## 1. 开工前必读

1. `AGENTS.md`、`docs/contributing.md`、`docs/storage.md`。
2. `docs/design-studio-tech.md` §7.3（新增与升级能力清单）与 §8（与 CLI 协作边界）。
3. 现有代码：`src/contracts/design-payload.mjs`（Wave 0 产出）、`src/domain/design.mjs`（Wave 0 产出）、`src/capabilities/design.mjs`、`src/capabilities/program.mjs`、`src/cli/commands/design.mjs`、`src/cli/commands/program.mjs`、`src/domain/checks.mjs`。

---

## 2. 文件边界（严格执行）

### 允许新增或修改的文件（独占）
- 修改 `src/capabilities/design.mjs`
- 修改 `src/capabilities/program.mjs`
- 修改 `src/cli/commands/design.mjs`
- 修改 `src/cli/commands/program.mjs`
- 新增 `tests/design-patch.test.mjs`

### 严禁触碰的文件
- `src/contracts/**`、`src/domain/demolition.mjs`、`src/domain/colorplan.mjs`、`src/capabilities/{documents,render,bundle,index,context}.mjs`、`src/server/**`、`src/studio/**`。
- 说明：`src/capabilities/index.mjs` 已经通过 `...designCapabilities` 和 `...programCapabilities` 自动展开这两个文件的 `capabilities` 数组，**无需也严禁修改 `src/capabilities/index.mjs`**！

---

## 3. 精确实现规范

### 3.1 新增能力 `design.patch`（在 `src/capabilities/design.mjs`）

写入设计方案内容的**唯一权威能力入口**：

- **契约元数据**：
  - `id: 'design.patch'`，`version: '1.0.0'`，`stage: 'design'`，`title: '提交设计方案改动'`
  - `params`：
    - `scheme`（`type: 'text'`, `required: true`）：方案 ID
    - `payload`（`type: 'json'`, `required: false`）：内存传入的 payload 对象或 JSON 字符串（供 `/api/run` 直接传参）
    - `file`（`type: 'path'`, `required: false`）：项目内或传入路径的 payload JSON 文件（与 `payload` 二选一）
    - `parentSeq`（`type: 'number'`, `required: false`）：基于哪一稿修改（缺省取当前最新稿 `currentVersion(design).seq`；支持从历史旧稿检出继续，生成最新递增 `seq` 且 `parent` 指向 `parentSeq`）
    - `baseDatasetHash`（`type: 'text'`, `required: false`）：草稿创建时锁定的数据集哈希；若传入且与当前 `ctx.store.hashOf(datasetFile)` 不一致，抛 `E_STORE_CONFLICT`
    - `basePayloadHash`（`type: 'text'`, `required: false`）：草稿创建时锁定的父版本规范化 payload SHA-256；不一致抛 `E_STORE_CONFLICT`
    - `note`（`type: 'text'`, `required: false`）：可选备注（留空自动用 `mergeDesign.summary` 填充）
  - `inputs: {design: 'space-design/v1', dataset: 'space-dataset/v1'}`
  - `outputs: {design: 'space-design/v1', version: 'space-design-version/v1'}`
  - `sideEffects: ['write:data']`，`idempotent: false`
  - `errors`: `['E_EXEC_PARAM', 'E_DATA_SCHEMA', 'E_DATA_INVALID', 'E_DATA_REFERENCE', 'E_DATA_RULE', 'E_STORE_CONFLICT', 'E_STORE_LOCK_REQUIRED', 'E_DATA_CONFIRM_REQUIRED', 'E_STORE_PATH', 'E_STORE_IO']`
- **执行逻辑**：
  1. 校验方案与引用的数据集、`model.json` 存在且合法；
  2. 用 `validateDesignPayload` 校验入参，不合法抛 `E_DATA_INVALID`（或 schema 不对抛 `E_DATA_SCHEMA`）；
  3. 规范化 `normalized = normalizeDesignPayload(rawPayload)`（若 `ctx.store.actor` 存在且 `normalized.actor` 未填，补上 `actor`）；
  4. **No-op 幂等保护**：计算 `normalized` 与基准版本 `parentVersion.payload` 的规范化字符串摘要——**若内容完全相同，不新建版本文件、不改写磁盘**，直接返回 `{summary: '内容未变化，未生成新稿', outputs: [], data: {scheme, seq: parentVersion.seq, unchanged: true}}`；
  5. 运行 `mergeDesign(baseModel, normalized)` 与拆改承重检查：若存在**拆除已确认为 `load-bearing` 或 `exterior` 墙体**，直接以 `E_DATA_RULE` 拒绝写入；
  6. 自动由 `deriveUsesFromPayload(normalized)` 计算 `uses`；递增 `seq = nextSeq(design)`，原子更新 `design.json`（带读取时的 `baseHash`）并写入新版本文件 `versions/<seq>.json`（`baseHash: null`）。

### 3.2 新增能力 `design.rebase`（在 `src/capabilities/design.mjs`）

将方案从旧房况底图（如 `d1`）套用升级到新复测底图（如 `d2`），保留全部历史稿次可追溯：

- **参数**：`scheme`（必填）、`toDataset`（必填，目标数据集 ID）、`fromSeq`（可选，默认最新稿）、`dropRejected`（`boolean`，默认 `false`：为 `true` 时自动剔除在新底图中已失效的句柄条目）、`dryRun`（`boolean`，默认 `false`）。
- **执行逻辑**：
  1. 读取源版本 `payload` 与目标数据集 `toDataset` 的 `model.json`；
  2. 执行 `mergeDesign(targetModel, payload)` 得到 `{applied, rejected, summary, risk}`；
  3. 若 `dryRun: true`：**不写任何文件**（注意：能力 `sideEffects` 仍声明 `['write:data']`，`dryRun` 时不调 `writeData` 即可），返回 `{summary, outputs: [], data: {dryRun: true, fromDataset, toDataset, applied, rejected, canAutoApply: rejected.length === 0}}`；
  4. 若正式执行：如果 `rejected.length > 0 && !dropRejected`，抛 `E_DATA_RULE` 提示存在不兼容构件需确认清理；否则（或 `dropRejected: true` 清理失效句柄后）更新 `design.dataset = toDataset`（注意：同步放宽或兼容历史版本目录项的 `dataset` 校验——若 `design.json` 切换了当前绑定 `dataset`，历史 `versions/<old>.json` 仍保留其当时的 `dataset: 'd1'`，确保 `design.json` 目录项不因跨底图升级报错！如需要，只在 `design.json` 顶层记最新 `dataset` 并在版本条目记各自 `dataset`），生成新版本 `seq = nextSeq(design)`（`dataset: toDataset`）。
  - **特别核对**：检查 `src/contracts/datasets.mjs` 第 87 行 `if (v?.dataset && v.dataset !== obj.dataset)`——`catalogEntry` 默认**不写** `v.dataset`（只写 `seq, status, at, note, forkedFrom`），保持这一约定即可天然兼容跨数据集升级！

### 3.3 升级 `program.check` 与 `design.confirm`

1. **`src/capabilities/program.mjs`（按版本检查）**：
   - 给 `program.check` 增加两个可选参数：
     - `{key: 'scheme', label: '方案 id（留空检查项目默认模型）', type: 'text'}`
     - `{key: 'seq', label: '版本号（留空取方案最新版）', type: 'number'}`
   - 当未传 `scheme` 时：**保持现有行为 100% 不变**（读 `loadProject(ctx.file)`，保证全部旧测试全绿！）。
   - 当传入 `scheme` 时：
     - 读取对应设计版本（`seq` 缺省取 `currentVersion`）及其引用的 `dataset` 和 `model.json`；
     - 调用 `mergeDesign(baseModel, version.payload)`；
     - 将 `merge.rejected` 转为 `severity: 'error', code: 'design-target-rejected'` 的问题项；
     - 检查所有被标为 `demolish` 的墙体：若该墙在 `baseModel` 中 `structure` 为 `'unknown'`，或在 `dataset.assumptions` 中存在 `field === 'structure'` 且尚未在 `dataset.confirmations` 中确认，生成 `severity: 'error', code: 'unconfirmed-wall-structure'`（未核实承重前禁止定稿！）；
     - 在 `merge.model` 上运行 `validateModel`、`checkDemolition`、`checkOpenings`、`checkCirculation` 并汇总返回 `{passed, scope: 'version', scheme, seq, dataset: dataset.id, rejected: merge.rejected, issues, byRule}`。
2. **`src/capabilities/design.mjs` 中的 `design.confirm`（G3 定稿门禁）**：
   - 在执行 `transition(ctx, {scheme, seq, to: 'confirmed'})` 之前，当该版本 `payload !== null`（为兼容旧测试：`payload === null` 且无拆改的老用例若数据集无模型错误照常通过；有 `payload` 时严格执行门禁）时，调用上述版本检查逻辑：若存在任何 `severity === 'error'`，抛 `E_DATA_RULE`（附带首个错误说明与 `issues` 详情），禁止带病定稿！
3. **`design.fork` 补齐 `payload` 继承**：
   - 核对现有 `src/capabilities/design.mjs` 第 239 行：`design.fork` 复制源版本时，把 `payload: sourceVersion.payload ?? null` 与 `uses: sourceVersion.uses ?? []` 一并拷入新方案 `#001`（现有代码漏传了 `payload` 和 `uses`！修复它并保证原有 `tests/design.test.mjs` 全绿）。

### 3.4 CLI 命令同步扩充

1. `src/cli/commands/design.mjs`：
   - `usage` 更新为 `'space design create|version|patch|rebase|fork|confirm|stale --project <project.json> ...'`；
   - 支持 `space design patch --project P --scheme a --file payload.json [--parent-seq N] [--base-dataset-hash H] [--base-payload-hash H] [--note "..."] [--json]`（注意：读取 `--file` 时若为相对工作目录的外部 JSON 文件，在 CLI 层解析成对象传给 `payload` 参数，或项目内相对路径传 `file`，两种用法都顺畅支持！）；
   - 支持 `space design rebase --project P --scheme a --to-dataset d2 [--from-seq N] [--drop-rejected] [--dry-run] [--json]`。
2. `src/cli/commands/program.mjs`：
   - 支持可选 `--scheme <s>` 与 `--seq <n>` 透传给 `program.check`。

---

## 4. 必写测试（`tests/design-patch.test.mjs`）

使用 `os.tmpdir()` 临时项目目录（切勿写脏 `examples/`！）：
1. `design.patch` 正常提交生成 `#002`、自动算出 `uses`、相同 `payload` 再次提交返回 `unchanged: true` 且版本号不增加。
2. `baseDatasetHash` 或 `basePayloadHash` 不匹配时准确抛 `E_STORE_CONFLICT`。
3. 尝试将 `load-bearing` 承重墙标为 `demolish` 时，`design.patch` 直接以 `E_DATA_RULE` 拦截。
4. 从历史 `#001` 指定 `parentSeq: 1` 提交时，生成 `#003` 且 `parent === 1`，`#002` 原封不动。
5. `design.fork` 完整保留源版本的 `payload` 与 `uses`。
6. `program.check` 带 `--scheme / --seq`：对未确认 `structure` 假设的墙体拆改报 `unconfirmed-wall-structure`，确认后消失。
7. `design.confirm`：有阻断错误时拒绝定稿，修复后成功转为 `confirmed`。
8. `design.rebase`：`--dry-run` 不写盘并准确列出 `d2` 中失效的 `H9`；不带 `dropRejected` 时拒绝，带 `dropRejected: true` 时成功生成绑定 `d2` 的新稿，旧稿仍保留 `dataset: 'd1'`。
9. CLI 子命令 `space design patch`、`space design rebase --dry-run`、`space program check --scheme` 端到端无头调用通过。

---

## 5. 完成自检命令（全部退出码为 0 方可交付）

```sh
node --test tests/design.test.mjs tests/program.test.mjs tests/design-patch.test.mjs
node bin/space.mjs capabilities --check
npm run verify
```
