# 工单 1B（Wave 1 · 并行流 B）：拆改图、彩平图叠加设计 Payload 与交付包三关硬守卫

> **派单说明**：在工单 `00-contracts-and-domain.md` 合入后启动。本工单与 `1a`、`1c`、`1d` **完全文件隔离，可同时发给不同 AI 并行开发**。

---

## 1. 开工前必读

1. `AGENTS.md`、`docs/contributing.md`、`docs/storage.md`（施工图与渲染交付章节）。
2. `docs/design-studio.md` §6.2（G4 对外交付三道硬门禁）与 `docs/design-studio-tech.md` §7.3、§8。
3. 现有代码：`src/domain/design.mjs`（Wave 0 产出）、`src/domain/demolition.mjs`、`src/domain/colorplan.mjs`、`src/capabilities/documents.mjs`、`src/capabilities/render.mjs`、`src/capabilities/bundle.mjs`、`tests/doc.test.mjs`、`tests/render.test.mjs`、`tests/bundle.test.mjs`。

---

## 2. 文件边界（严格执行）

### 允许新增或修改的文件（独占）
- 修改 `src/domain/demolition.mjs`
- 修改 `src/domain/colorplan.mjs`
- 修改 `src/capabilities/documents.mjs`
- 修改 `src/capabilities/render.mjs`
- 修改 `src/capabilities/bundle.mjs`
- 新增 `tests/deliverables-payload.test.mjs`

### 严禁触碰的文件
- `src/contracts/**`、`src/domain/design.mjs`、`src/capabilities/{design,program,index,context}.mjs`、`src/cli/**`、`src/server/**`、`src/studio/**`。

---

## 3. 精确实现规范

### 3.1 `doc.wall-demolition` 叠加设计版本 `payload`（`src/capabilities/documents.mjs` + `src/domain/demolition.mjs`）

现状问题：`doc.wall-demolition` 只读了 `dataset` 的原始 `model.json`，完全忽略了 `version.payload`，导致方案 A 和方案 B 出的拆改图一模一样。

改造要求：
1. 在 `src/capabilities/documents.mjs` 中：
   - 读取 `model` 与 `version` 后，调用 `mergeDesign(model, version.payload)` 得到 `{model: mergedModel, rejected}`；
   - 若 `rejected.length > 0`，抛 `E_DATA_RULE`（提示存在失效的构件引用，需先更新方案版本再出施工图）；
   - 将 `mergedModel` 传给 `demolitionSpec(mergedModel, ...)`；
   - 在 `liveInputs` 的 `design` 对象或 `params` 中确保版本文件 `sha256` 已覆盖 `payload` 变化（现有 `versionRel` 整文件哈希已包含 `payload`；同时在 `doc.check` 复核时，确保当版本状态为 `stale` 或版本哈希变化时准确标为 `stale`）。
2. 在 `src/domain/demolition.mjs` 中：
   - 确保 `mergeDesign` 标记的拆除墙（`action === 'demolish'` 或 `demolish === true`）绘制在 `'wall-demolish'` 虚线层；
   - 确保 `mergeDesign` 新增的新砌墙（`action === 'new'` 或 `newWall === true`）绘制在 `'wall-new'` 层；
   - 将拆除与新砌墙的说明（墙体名称/`handle` + `basis`）按固定排序生成到图纸 `notes[]`（绘制在 `'note'` 图层），保证**相同输入重复渲染 SVG 字节与 SHA-256 100% 恒定**（严禁写入时间戳！）。

### 3.2 `render.colorplan` 叠加设计版本 `payload`（`src/capabilities/render.mjs` + `src/domain/colorplan.mjs`）

1. 在 `src/capabilities/render.mjs` 中：
   - 同样调用 `mergeDesign(model, version.payload)`；若 `rejected.length > 0` 抛 `E_DATA_RULE`；
   - 将 `mergedModel` 传入 `buildColorplan(mergedModel, ...)`。
2. 在 `src/domain/colorplan.mjs` 中：
   - **已拆除的墙体（`action === 'demolish'`）在彩平图中不画实体墙块**（因为彩平图表达的是改造完成后的空间效果！）；
   - **新砌墙体（`action === 'new'`）正常作为实体墙绘制**；
   - 若楼层存在 `rooms[]`（含 `payload.rooms` 覆盖后的房间名与 `ringArea` 净面积），在房间中心绘制房间名称与平方米面积标注（兼容无 `rooms[]` 的老模型照常绘制楼层名与总面积，保证现有 `tests/render.test.mjs` 全绿！）；
   - `payload.furniture` 新增/移动的家具正常绘制，被 `hide` 的家具不绘制。

### 3.3 对外交付硬门禁（`src/capabilities/bundle.mjs`）

核对 `bundle.export` 与 `deliver.snapshot`：
- 先检查现有 `tests/bundle.test.mjs` 和 `tests/m4.test.mjs` 的调用前置条件，**保持向后兼容的前提下补齐门禁校验**：
  1. **门禁 1（必须已定稿）**：检查目标 `version.status === 'confirmed'`（若现有单测里有用 `draft` 测打包的用例，请先核查 `tests/bundle.test.mjs` 与 `tests/m4.test.mjs`！如果现有测试已经先 `confirm` 则直接强制 `version.status === 'confirmed'` 否则抛 `E_DATA_RULE`；如果某个历史单测未 `confirm`，请仔细阅读该单测意图：若契约本就要求 `confirmed`，直接强制；若有兼容开关需求，默认强制并在错误消息写明「版本尚未定稿（confirmed），不能导出正式交付包」）。
  2. **门禁 2（空间与拆改检查零阻断 error）**：在 `mergedModel` 上调用纯函数 `validateModel` + `checkDemolition` + `checkOpenings` + `checkCirculation`（直接从 `src/domain/` 导入纯函数，不跨调 `capabilities/program.mjs`！），若存在 `severity === 'error'` 或 `merge.rejected.length > 0`，抛 `E_DATA_RULE` 拒绝打包。
  3. **门禁 3（已登记交付图纸不得处于 `stale` 过期状态）**：若项目存在 `output/doc/manifest.json`，检查属于当前 `scheme` 的施工图记录是否与当前 `seq` 及输入哈希一致（不能把过期的旧版拆改图打进新版交付包！不一致时抛 `E_DATA_RULE`）。

---

## 4. 必写测试（`tests/deliverables-payload.test.mjs`）

基于临时目录拷贝 `examples/design-sample/` 或构造测试项目：
1. 对 `scheme-a#001`（空 payload）与 `scheme-a#002`（含拆墙 `H8`、新砌 `D-W01`、加中岛 `D-F01`、改房间名）分别执行 `doc.wall-demolition`：
   - 验证 `#002` 的 SVG 包含 `'wall-demolish'`、`'wall-new'` 图层与改造依据说明文字，且与 `#001` 产物不同；
   - 重复执行 `#002`（不改输入）验证确定性：产物 SHA-256 完全一致。
2. 对 `scheme-a#002` 执行 `render.colorplan`：
   - 验证已拆墙体不在彩平实体墙中出现，新砌墙、新增中岛与新房间名「主卧套间」出现在彩平 SVG 中。
3. 交付包三关门禁测试：
   - `draft` 未定稿版本调 `bundle.export` 被 `E_DATA_RULE` 拦截；
   - 含拆除承重墙 error 的版本调 `bundle.export` 被拦截；
   - 拆改图停留在 `#001` 而尝试打包已定稿的 `#002` 时被拦截；
   - 补齐 `#002` 拆改图且检查通过、已 `confirmed` 后，`bundle.export` 成功生成只读交付包。

---

## 5. 完成自检命令（全部退出码为 0 方可交付）

```sh
node --test tests/doc.test.mjs tests/render.test.mjs tests/bundle.test.mjs tests/m4.test.mjs tests/deliverables-payload.test.mjs
node bin/space.mjs capabilities --check
npm run verify
```
