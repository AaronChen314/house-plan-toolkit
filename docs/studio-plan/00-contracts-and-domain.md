# 工单 00（Wave 0 · 先行底座）：设计 Payload 契约、模型扩充、纯函数合并与合成样本

> **派单说明**：本工单是所有并行任务的契约地基（Wave 0），需最先单独完成后合入主干，再并行启动 `1a / 1b / 1c / 1d`。
> **预计工作量**：中小（纯契约 + 纯函数 + 1 套合成示例项目，不碰 CLI、不碰 Server、不碰前端）。

---

## 1. 开工前必读

1. `AGENTS.md` 与 `docs/contributing.md`（重点看十一条红线：`src/domain/` 禁 IO、项目写入只经 `store`、禁止本机绝对路径）。
2. `docs/design-studio-tech.md` §7.1–§7.2（`space-design-payload/v1` 与 `mergeDesign` / `diffDesign` 规范）。
3. 现有代码：`src/contracts/schemas.mjs`、`src/contracts/datasets.mjs`、`src/contracts/rendering.mjs`、`src/domain/model.mjs`、`src/domain/geometry.mjs`。

---

## 2. 文件边界（严格执行）

### 允许新增或修改的文件（独占）
- 新增 `src/contracts/design-payload.mjs`
- 修改 `src/contracts/schemas.mjs`（登记 `space-design-payload/v1`）
- 修改 `src/contracts/datasets.mjs`（`validateDesignVersion` 在 `payload !== null` 时调用 `validateDesignPayload`）
- 修改 `src/contracts/index.mjs`（导出 `design-payload.mjs` 公共符号）
- 新增 `src/domain/design.mjs`（唯一合并、差异与风险分级纯函数）
- 修改 `src/domain/model.mjs`（兼容校验可选的 `floor.rooms[]` 与墙/柱 `structure` 字段）
- 修改 `src/domain/index.mjs`（导出 `design.mjs` 公共函数）
- 新增 `examples/design-sample/**`（双底图 `d1/d2` + 双方案 `scheme-a/scheme-b` 合成示例）
- 新增 `tests/design-domain.test.mjs`

### 严禁触碰的文件
- `src/capabilities/**`、`src/cli/**`、`src/server/**`、`src/studio/**`、`package.json`。

---

## 3. 精确实现规范

### 3.1 契约：`src/contracts/design-payload.mjs`

登记常量 `DESIGN_PAYLOAD_SCHEMA = 'space-design-payload/v1'`（role: `'authoritative'`，同步加进 `src/contracts/schemas.mjs` 的 `SCHEMAS`）。

```js
// 标准形状
{
  schema: 'space-design-payload/v1',
  actor: 'studio',                     // 可选字符串，记录来源（如 'studio' | 'cli' | 'agent:floor-plan-design'）
  walls: [
    // 对数据集中已有墙体的改造动作（不允许物理删除数据集原墙）
    {handle: 'H8', action: 'demolish' | 'keep', basis: '120mm轻质砖非承重'}
  ],
  openings: [
    // 对数据集中已有门窗洞口的调整
    {handle: 'D4', action: 'resize' | 'flip' | 'seal', widthMm: 850, sillMm: 0, headMm: 2100, basis: '扩门洞满足净宽'}
  ],
  additions: [
    // 方案新增构件：id 必须以 'D-' 开头，与原图 handle 命名空间严格隔离
    {
      id: 'D-W01',
      kind: 'wall' | 'column' | 'door' | 'window',
      floor: 'ground',
      label: '新砌入户隔墙',          // 可选人类可读名
      polygon: {outer: [[...]], holes: []}, // 或墙体线段 a:[x,y], b:[x,y], thicknessMm:120
      heightMm: 2800,
      host: null,                    // door/window 时必填宿主墙 handle 或 D-* id
      basis: '增加入户视线遮挡'
    }
  ],
  rooms: [
    // 覆盖房间名称与功能用途
    {id: 'R1', name: '主卧套间', use: 'suite'}
  ],
  furniture: [
    // 方案家具摆放（新增 id 用 'D-' 前缀；移动/替换/隐藏已有家具填 targetId）
    {
      id: 'D-F01',
      op: 'add' | 'move' | 'replace' | 'hide',
      targetId: null,
      floor: 'ground',
      kind: 'island',
      label: '中岛吧台',
      assetId: null,
      bounds: [3950, 3350, 5450, 4100], // [minx, miny, maxx, maxy] 毫米
      footprint: null,                  // 可选多边形，缺省由 bounds 派生矩形环
      heightMm: 900,
      rotationDeg: 0,
      basis: '补充简餐洄游动线'
    }
  ],
  cameras: [
    // 固定机位列表（复用 src/contracts/rendering.mjs 的 normalizeCamera / validateCamera）
    {id: 'cam-living-01', label: '客餐厅主视角', target: [4500, 1200, 2600], azimuthDeg: 38, elevationDeg: 26, distanceMm: 5200, fovDeg: 45}
  ]
}
```

必须导出以下纯契约函数：
1. `emptyDesignPayload(overrides = {})`：构造合法空 payload。
2. `normalizeDesignPayload(input)`：
   - 缺省数组补 `[]`；
   - **确定性排序**：`walls` 按 `handle` 字典序、`openings` 按 `handle`、`additions` 按 `id`、`rooms` 按 `id`、`furniture` 按 `id`、`cameras` 按 `id` 排序，且 `action === 'keep'` 的无意义墙覆盖项在规范化时剔除（恢复保留等价于不覆盖）；
   - 保证语义相同的两份输入经 `JSON.stringify(normalizeDesignPayload(x))` 后字节 100% 相同。
3. `validateDesignPayload(obj)`：返回 `problems: string[]`（不抛异常）：
   - 校验 `schema`、数组类型、主键唯一性；
   - `additions[].id` 与 `op === 'add'` 的 `furniture[].id` 必须匹配 `/^D-[A-Za-z0-9._-]+$/`；
   - `walls[].action === 'demolish'`、`openings[]`、`additions[]` 缺少非空 `basis` 时报错（结构与砌筑变动强制带依据）；
   - `cameras[]` 调用 `validateCamera` 校验。
4. `deriveUsesFromPayload(payload) -> string[]`：
   - 自动提取并返回排序去重后的原数据集句柄数组：`walls[].handle`、`openings[].handle`、`furniture` 中非 `D-` 的 `targetId`、`additions` 中非 `D-` 的 `host`。

### 3.2 模型契约兼容扩充：`src/domain/model.mjs`

在不破坏现有 263 项测试与 `examples/two-level/` 的前提下：
- 允许 `floor.rooms`（可选数组）：每项校验 `{id, name, use?, polygon | ring, provenance?}`，其中多边形环至少 3 个有效坐标点且不自交/零面积。
- 允许墙体与柱体带可选 `structure` 字段：合法枚举为 `['load-bearing', 'partition', 'exterior', 'unknown']`，传入非法枚举值时记入校验 `issues`。

### 3.3 领域纯函数：`src/domain/design.mjs`

> 严禁任何 IO 模块导入！前端与服务端将直接共用此文件。

必须实现并导出：
1. `mergeDesign(baseModel, payload, options = {}) -> {model, applied, rejected, summary, risk}`：
   - **不修改入参 `baseModel` 与 `payload`**（深拷贝或结构化克隆）；`payload` 为 `null/undefined` 时原样返回 `baseModel` 副本，`applied=[]`，`rejected=[]`，`risk='none'`。
   - **墙体合并**：在各楼层 `walls` 中按 `id` 或 `handle` 查找目标墙；若找不到或目标对象不是墙，推入 `rejected: [{kind: 'wall', target: handle, reason: '...'}]`（**绝不静默丢弃**）；命中则挂上 `action: 'demolish'`、`demolish: true`（兼容 `checkDemolition` 现有字段读取！）与 `basis`。
   - **洞口合并**：查找目标门/窗，命中则更新 `widthMm / sillMm / headMm` 或翻转开向 / 标记封洞；未命中进 `rejected`。
   - **新增构件合并（`additions`）**：按 `floor` 归入对应楼层的 `walls / columns / doors / windows`（若线段墙 `a, b, thicknessMm` 传入，自动生成矩形 `polygon` 外环并标记 `action: 'new', newWall: true, provenance: 'design', basis`）；楼层不存在或宿主墙不存在则进 `rejected`。
   - **房间合并（`rooms`）**：按 `id` 覆盖对应楼层 `rooms[]` 的 `name` 与 `use`；未命中进 `rejected`。
   - **家具合并（`furniture`）**：`add` 追加到对应楼层 `furniture[]`（缺 `footprint` 时由 `bounds` 生成矩形环）；`move / replace` 更新目标项；`hide` 从合并结果移除目标项；`targetId` 未命中进 `rejected`。
   - `risk`：调用 `classifyPayloadRisk(payload)` 返回 `'none' | 'presentation' | 'configurable' | 'structural'`（有 `walls / openings / additions` 为 `'structural'`；仅有 `furniture / rooms` 为 `'configurable'`；仅有 `cameras` 为 `'presentation'`）。
   - `summary`：生成自然中文短摘要（如 `'拆除 1 面墙 · 新增 1 段隔墙 · 布置 1 件家具'`，无改动返回 `'未做拆改'`）。
2. `classifyPayloadRisk(payload)`：独立导出上述风险分级纯函数。
3. `diffDesign(leftMerged, rightMerged, leftPayload, rightPayload) -> {payloadDiff, metricsDiff}`：
   - `payloadDiff`：逐条返回 `{group: 'wall'|'opening'|'addition'|'room'|'furniture', id, change: 'added'|'removed'|'modified', before, after}`；
   - `metricsDiff`：使用 `src/domain/geometry.mjs` 的 `ringArea` 计算两侧各房间面积（毫米平方与平方米）、拆除墙体总长（mm）、新砌墙体总长（mm）、家具件数差。
4. `payloadHashData(payload) -> string`：返回 `JSON.stringify(normalizeDesignPayload(payload))` 的规范化字符串（供上层算哈希或幂等判重，纯字符串处理，不引 `node:crypto`！）。

### 3.4 合成示例项目：`examples/design-sample/`

新建最小但完整的合成样本（通过 `space lint --project examples/design-sample/project.json`）：
- `project.json`（`space-project/v1`）与根目录 `model.json`（供基础 `space check` 通过）
- `source/manifest.json` + 一份极简合成源登记
- `data/datasets/d1/dataset.json` + `data/datasets/d1/model.json`（含首层 4–5 个 `rooms`、承重墙 `H5`、可拆轻质隔墙 `H8` / `H9`、待确认假设 `H6.structure`、门窗与基础家具）
- `data/datasets/d2/dataset.json` + `data/datasets/d2/model.json`（模拟现场复测开间 +80mm，且 `H9` 不再是墙体，用于后续测试变基与 `rejected`）
- `data/designs/scheme-a/design.json` + `versions/001.json`（空 payload）+ `versions/002.json`（带合法 `space-design-payload/v1`：拆 `H8`、新砌 `D-W01`、加中岛 `D-F01`、改房间名）
- `data/designs/scheme-b/design.json` + `versions/001.json`（`forkedFrom: {scheme: 'scheme-a', seq: 1}`）
- 注意：执行存储重建或直接生成匹配的 `.space/`？**不要把 `.space/` 提交进 `examples/`**（`.gitignore` 忽略 `.space/`，保持与 `examples/two-level/` 一致）。

---

## 4. 必写测试（`tests/design-domain.test.mjs`）

1. `validateDesignPayload`：合法完整对象通过；缺 `basis` 的拆墙/新砌墙被拒；新增构件不用 `D-` 前缀被拒；非法机位被拒。
2. `normalizeDesignPayload` + `payloadHashData`：打乱各子数组顺序后规范化输出字符串完全一致；`action: 'keep'` 自动消去。
3. `deriveUsesFromPayload`：准确提取原图墙/门/宿主句柄，排除 `D-*` 自建 ID。
4. `mergeDesign`：
   - 拆墙、新砌墙、改房间名、增删改家具均正确反映在返回的 `model` 中，且入参对象未被污染；
   - 目标句柄不存在（或在 `d2` 中已消失）时进入 `rejected[]` 且不抛异常；
   - 合并后的 `model` 能通过 `validateModel` 与 `checkDemolition`（拆承重墙 `H5` 时 `checkDemolition` 准确报 error！）。
5. `diffDesign`：准确算出两版方案的拆砌墙长度差与 `ringArea` 房间面积差。
6. `examples/design-sample/project.json` 通过 `lintProject` 与契约校验。

---

## 5. 完成自检命令（全部退出码为 0 方可交付）

```sh
node --test tests/design-domain.test.mjs
node bin/space.mjs lint --project examples/design-sample/project.json
npm run verify
```
