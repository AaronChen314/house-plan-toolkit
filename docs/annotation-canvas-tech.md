# 标注画布 · 技术实现方案

配套文档：[标注画布 PRD](annotation-canvas.md)。本文只讲怎么做：数据、契约、算法、接口、前端结构、测试与 PR 切分。

> 实现状态：P0–P3 已落地（契约、能力、CLI、`/api/geometry`、画布与未识别清单）。
> 与本文档的差异：坐标统一为 **y 向下**（与 cad-source 的 `x=CAD.x、y=-CAD.y` 一致），
> 像素换算不翻 y，`underlay.origin` 是图片左上角；`remove` 只允许删除自绘构件，编辑识别构件用 `replaceHandle` 保留来源。

---

## 0. 策略与关键决定

| 决定 | 结论 | 理由 |
|---|---|---|
| 坐标 | 前端只在**模型毫米**里工作；屏幕坐标只出现在相机变换 | 底图比例错误不能再污染标注 |
| 几何来源 | 绘制用 `output/cad/source.json` 的折线（服务端视口过滤）；索引只用于总览与统计 | 索引表里 `geom` 恒为 NULL，只有包围盒，拿不到点 |
| 底图 | 单独一层 `<canvas>`，按 `mmPerPx/origin/rotationDeg` 摆位 | 保留扫描件可用，但不再是坐标系 |
| 权威几何 | 客户端只提交 `from/to`、`polygon` 等**原始输入**；门窗轮廓、墙环由领域层重算 | 不信任前端几何，保证与 CLI 同一结果 |
| 草稿 | 本地 `localStorage`，不写项目文件 | 键击级状态不属于权威数据；项目写入只经 `store` |
| 未识别清单 | 只读能力 `annotation.queue` 聚合三源 | 不落库就不会过期；计数永远由事实算出 |
| 人工建模的持久化 | 描图记录存 `items`，`dataset.build` 按序重放 | 与"重建保留确认记录"同一思路，不新增文件 |
| 批量操作 | 允许批量**指派类别**，必须带依据；确认数值仍一次一条 | 保持"不批量静默通过"的红线 |

---

## 1. 现有实现核对（已验证）

写代码前先确认这些事实，方案就是围绕它们设计的：

| 事实 | 位置 | 影响 |
|---|---|---|
| 索引只存包围盒，`geom` 插入时为 NULL | `src/indexer/entities.mjs` `insertEntities` | 画布点集必须另取；`/api/entities` 只能用于概览 |
| `output/cad/source.json` 已是 `dataset.build`、`index rebuild` 的输入 | `src/capabilities/data.mjs` `readSource`、`src/indexer/build.mjs` `loadSource` | 继续作为矢量读源，不违反"生成物不能当输入"（该守卫只作用于渲染层，且 cad-source 是解析产物、事实上的源索引） |
| `objectExists()` 只认楼层 id 与 `floors[].trace[].handle` | `src/capabilities/data.mjs:173` | **现有缺陷**：`annotation.confirm` 无法确认描图生成的墙/门/窗 |
| `dataset.build` 重写 `model.json`，只保留 `confirmations` | `src/capabilities/data.mjs:342-405` | **现有缺陷**：人工描图/补画的构件在重建后丢失；人工假设也会被 `previewAssumptions` 覆盖 |
| `POST /api/components` 直接 `store.writeData` | `src/server/studio.mjs` | 宿主层写权威数据、绕过能力层；一次只能改一条 |
| 前端由 esbuild 打包 preact，`src/domain/**` 无 Node 依赖 | `src/server/studio.mjs`、`docs/contributing.md` 红线 2 | 吸附/门洞几何/handle 计算可以直接被前端 import，一份实现 |
| `TracePanel` 无 wheel/pointer 处理，`viewBox` 固定 | `src/studio/app/main.jsx` | 必须重写视图层，不是在原组件上加按钮 |
| 写盘必须 `baseHash + confirm`；计划能力不得带实现 | 红线 4、7 | 新能力按数据能力登记；marks 也要基准哈希 |

---

## 2. 总体架构

```mermaid
flowchart TB
  subgraph 浏览器
    UI[CanvasPanel<br/>tools / camera / draft]
    CV[canvas 层：底图 + CAD 图元]
    SV[SVG 层：构件 / 草稿 / 标记 / 手柄]
    LS[(localStorage 草稿)]
  end
  subgraph 本地服务
    GE[/GET /api/geometry/]
    CAP[能力层 annotation.*]
    Q[annotation.queue]
    ST[(store: data/ output/)]
    GC[几何缓存 loadSource + trim]
  end
  UI --> CV & SV
  UI <--> LS
  UI -->|视口请求| GE --> GC --> ST
  UI -->|保存| CAP --> ST
  UI -->|清单| Q --> GC
  Q --> ST
```

请求时序（保存）：

```mermaid
sequenceDiagram
  participant U as 用户
  participant P as CanvasPanel
  participant S as 服务端
  participant C as 能力 annotation.trace
  participant F as store
  U->>P: Ctrl+S
  P->>P: 校验草稿（非空 / actor / 依据）
  P->>S: POST /api/run {capability:'annotation.trace', params:{items, actor, underlay}}
  S->>C: runCapability
  C->>F: readJson(model), hashOf(model)
  C->>C: mergeTrace + validateModel
  C->>F: writeData(model,{baseHash,confirm})
  C->>F: writeData(dataset.json,{baseHash,confirm})  # traces 追加 items
  C-->>S: {summary, data}
  S-->>P: {ok, summary, data}
  P->>P: 清草稿 + 提示"新增 3、更新 1"
  P-->>U: toast
```

---

## 3. 数据设计

### 3.1 描图项（`space-trace/v1` 扩展，向后兼容）

```js
// 已有，保持不变
{kind:'wall', from:[x,y], to:[x,y], thicknessMm:200, provenance:'manual', confidence?}
{kind:'invalid', handle:'H1', reason:'家具边'}

// 新增
{kind:'wall',    from, to, thicknessMm, replaceHandle?, basis?, sourceHandles?}
{kind:'column',  polygon:[[x,y]×n], replaceHandle?, basis?, sourceHandles?}
{kind:'door',    from, to, hinge:'left'|'right', openDirection:'in'|'out',
                 thicknessMm:200, heightMm:2100, replaceHandle?, basis?, sourceHandles?}
{kind:'window',  from, to, thicknessMm:200, sillMm:900, headMm:2100,
                 replaceHandle?, basis?, sourceHandles?}
{kind:'remove',  handle:'TR-…', reason:'画错了'}
```

校验规则（`validateTraceItem`）：

| 字段 | 规则 |
|---|---|
| `from/to` | 两个有限数；间距 ≥ 1mm；门窗还要求间距 ≥ 300mm（人可开的洞） |
| `thicknessMm` | 1–1000 |
| `heightMm` | 600–4000（门） |
| `sillMm/headMm` | 0 ≤ sill < head ≤ 4000（窗） |
| `polygon` | ≥ 3 个点、点不重复；面积 ≥ 100mm² |
| `hinge/openDirection` | 枚举 |
| `replaceHandle` | 非空字符串；仅在目标存在时替换，否则按新建处理并在结果里标 `replaceMiss` |
| `remove` | 目标必须存在且 `provenance === 'manual' || tracedBy` 否则 `E_DATA_RULE` |
| `provenance` | 枚举（沿用现有） |

**handle 生成**（纯函数，保证幂等）：

```js
// 墙沿用现有格式，不能改：TR-<from>-<to>-<thickness>
traceHandle(from, to, thicknessMm)

// 新增构件统一：TR-<K>-<几何摘要>
traceId('column', ring)            // TR-C-…
traceId('door', [P1, P2], hinge)   // TR-D-…
traceId('window', [P1, P2])        // TR-K-…
```

摘要用同一套 `round(0.1) → 字符串 → 下划线` 规则（`p` 代替 `.`、`m` 代替 `-`），和现有墙 handle 一致，便于测试与人工阅读。

### 3.2 模型落点

| 描图项 | 写进 `floors[]` | 必需字段 | 备注 |
|---|---|---|---|
| wall | `walls[]` | `handle, polygon, thicknessMm, provenance, tracedAt, tracedBy` | 与现在相同 |
| column | `columns[]` | `handle, polygon, provenance, tracedBy` | `columns` 只接受 `polygon` |
| door | `doors[]` | `id, kind:'door', doorType, hinge, closedEnd, openEnd, heightMm, thicknessMm, provenance, sourceHandles:[wallHandle?]` | 平开门由 `hinge/closedEnd/openEnd` 决定；推拉门 `openEnd` 为 `null`，改记 `slideMm`（单扇滑移向量） |
| window | `windowOpenings[]` | `id, kind:'window', footprint:{outer}, sillMm, headMm, provenance, sourceHandles` | `prepareModel` 会同步 `f.windows` |

新增的通用审计字段（schema 允许附加属性，`validateModel` 不拒绝）：`provenance`、`confidence`、`basis`、`tracedAt`、`tracedBy`、`sourceHandles`、`assumed`（门窗默认值来源）。

### 3.3 待确认标记（`space-marks/v1`）

位置：`data/datasets/<id>/marks.json`（`data/**` 自动是 data 模式，写盘必须带 `baseHash + confirm`）。

```json
{
  "schema": "space-marks/v1",
  "dataset": "d1",
  "marks": [{
    "id": "MK-3",
    "status": "open",
    "floor": "ground",
    "shape": {"kind": "rect", "ring": [[0,0],[2400,0],[2400,1800],[0,1800]]},
    "guess": {"kind": "door", "label": "疑似门连窗"},
    "note": "右上角这段看不清",
    "basis": "图纸 A-101 右上角",
    "sourceHandles": ["H12","H13"],
    "createdBy": "aaron",
    "createdAt": "2026-05-10T09:00:00.000Z",
    "resolution": null
  }]
}
```

状态机：

```
open ──resolve(action=assign|trace|invalid)──▶ resolved
  └────dismiss(reason)──────────────────────▶ dismissed
resolved/dismissed ──reopen()──▶ open          (误操作可撤回)
```

- `id` 分配：`MK-<max(existing)+1>`，在能力层分配，避免多标签同时生成同号。
- `resolution` 必填 `basis`、`at`、`by`、`targets`；`dismiss` 只允许"不是构件"这类判断。

### 3.4 未识别清单（只读）

```js
// space-annotation-queue/v1
{
  dataset, floor, available: true,
  counts: {unassigned: 12, lowConfidence: 2, marks: 3, total: 17},
  items: [{
    id: 'UNASSIGNED-4' | 'LOW-TR-D-…' | 'MK-3',
    source: 'unassigned' | 'lowConfidence' | 'mark',
    floor: 'ground',
    bbox: [minx, miny, maxx, maxy],
    handles: ['H12','H13'], layers: ['WALL'], count: 8,
    confidence: null,
    reason: '图元未指派构件类别',
    markId: 'MK-3' | null
  }]
}
```

### 3.5 审计与重建（修两个现存缺陷）

**缺陷 1：描图构件在 `dataset.build` 后丢失。**
修法：`traceRecord` 增存 `items`（归一化后）与 `removed/invalid`；`dataset.build` 读出 `previous.traces`，按时间顺序对新建模型执行 `mergeTrace`（`remove`/`invalid` 同步重放）。限制：单次描图 ≤ 500 项（超出提示分批保存），避免审计记录膨胀。

**缺陷 2：`annotation.confirm` 找不到描图构件。**
修法：`objectExists` 扩展为扫描 `walls/columns/doors/windowOpenings` 的 `handle|id`，并支持 `floor:id` 形式；同时把"人工假设"一并保留：

```js
// dataset.build 内
dataset.assumptions = previewAssumptions('ground');
const kept = (previous?.assumptions || []).filter(a => a.basis !== 'preview' && objectExists(model, a.object));
dataset.assumptions = mergeByObjectField(dataset.assumptions, kept);
```

这样描图时写入的"门高 2100（默认值）"不会因为重建被冲掉，确认清单也点得到。

---

## 4. 契约层改动

### 4.1 `src/contracts/tracing.mjs`

```js
export const TRACE_ITEM_KINDS = ['wall', 'column', 'door', 'window', 'invalid', 'remove'];
export const DOOR_HEIGHTS = [1800, 2000, 2100, 2400];
export const WINDOW_DEFAULTS = {sillMm: 900, headMm: 2100};

export function traceItem(item) { /* 按 kind 归一并只保留白名单字段 */ }
export function validateTraceItem(item) { /* 上表规则，返回中文问题串 */ }
```

`traceRecord` 扩展：

```js
{at, actor, floor, walls, columns, doors, windows, invalid, removed, lowConfidence,
 byProvenance, underlay, note, items}   // items 供重建重放
```

### 4.2 `src/contracts/markup.mjs`（新）

```js
export const MARKS_SCHEMA = 'space-marks/v1';
export const MARK_STATUS = ['open', 'resolved', 'dismissed'];
export const MARK_RESOLUTIONS = ['assign', 'trace', 'invalid', 'dismiss'];

export function emptyMarks(dataset)
export function mark({id, floor, shape, note, basis, guess, sourceHandles, by, at})
export function resolveMark(mark, {action, targets, basis, by, at, note})
export function reopenMark(mark, {by, at, reason})
export function validateMarks(doc, {dataset, floors, handles})
export function nextMarkId(marks)                    // MK-<max+1>
export function markSummary(marks)                   // {open, resolved, dismissed, byFloor}
```

校验：`shape.kind ∈ rect|polygon`；`ring` ≥ 3 点且面积 ≥ 100mm²；`status/resolution` 一致；`basis` 非空；`floor` 必须在模型里存在。

---

## 5. 领域层

### 5.1 几何（`src/domain/tracing.mjs` + `geometry.mjs`）

新增纯函数（全部带单测，输入输出可手算）：

```js
wallPolygon(from, to, t)                       // 已有
doorFromWall({from, to, thicknessMm, hinge, openDirection, doorType}) // → {hinge, closedEnd, openEnd, doorType, slideMm?, leafMm?}
// doorType: swing（默认）| sliding（openEnd=null, slideMm）| double（leafMm = 半扇）
windowFootprint({from, to, thicknessMm})       // → {outer:[4 点]}
columnPolygon(ring)                            // → 规范化环（去重相邻重复点）
segmentIntersection(a1,a2,b1,b2)               // geometry.mjs，供吸附
pointToSegment(p, a, b)                        // → {distance, t, foot}
```

门的几何（自证）：

```
u = normalize(to - from), n = (-u.y, u.x)
P1, P2 = from, to（都在墙中线上）
hingePoint  = hinge === 'left' ? P1 : P2
closedEnd   = hinge === 'left' ? P2 : P1
openEnd     = hingePoint + (openDirection === 'in' ? 1 : -1) * n * width
width       = |P2 - P1|
```

窗：`ring = [P1+n·t/2, P2+n·t/2, P2−n·t/2, P1−n·t/2]`，`sillMm/headMm` 取 item 或默认值并记 `assumed`。

### 5.2 `mergeTrace` 重构

```js
export function mergeTrace(model, {floor, items, actor, at}) {
  // 1) clone；2) 逐项分派 applyItem；3) 每个数组按 handle|id 排序（确定性）
  // 4) 返回 {model, applied, invalidHandles, removed, replaceMiss, floor}
}
```

分派规则：

| kind | 目标数组 | 替换键 | 说明 |
|---|---|---|---|
| wall | `walls` | `handle`（或 `item.replaceHandle`） | 替换时保留原 `provenance` 除非本次显式给 |
| column | `columns` | `handle` | 同上 |
| door | `doors` | `id` | `sourceHandles[0]` 记录宿主墙 handle（若能吸附到） |
| window | `windowOpenings` | `id` | 写入后 `f.windows = windowOpenings.map(w=>w.footprint)` |
| invalid | — | — | 只收集 handle，供 `dataset.traces.invalid` 审计 |
| remove | 四个数组 | `handle|id` | 仅 `manual`/`tracedBy` 可删，否则抛错 |

不用 `structuredClone` 之外的深拷贝技巧；保持"不修改输入"的现有契约（`tests/trace.test.mjs` 已断言）。

### 5.3 吸附（`src/domain/snapping.mjs`，新）

```js
export const SNAP_PRIORITY = {endpoint:0, intersection:1, midpoint:2, perpendicular:3, online:4, axis:5, grid:9};

export function snapCandidates({entities, point, radiusMm, modes, lastPoint, gridMm})
// entities: [{id, handle, kind, points:[[x,y]…]}]（调用方已按视口裁剪）
// → [{point:[x,y], type, target:{id, handle, kind}, distanceMm}]

export function pickSnap(candidates)  // 先按 SNAP_PRIORITY，再按 distanceMm
export function constrainOrtho(from, to)           // Shift：锁 0/90/45
export function applyLength(from, to, lengthMm)    // 键入长度，方向不变
```

实现要点：

- 端点/中点：遍历候选实体的顶点；上限 400 个实体（约 4000 点），视口外不进入。
- 交点：只对距光标 `radiusMm` 内的线段两两求交（上限 40 条 → 780 对）。
- 垂足：`pointToSegment` 距离 ≤ 半径且 `t∈[0,1]`。
- 轴向：由 `lastPoint` 生成 0/90/45 四条射线，把光标投到射线上。
- 网格：`gridMm`（默认 100，可关）。
- 半径：前端传 `10px × mmPerPx(当前缩放)`，域函数只认毫米。
- 纯函数、无 IO，保证前端与能力层用同一份（红线 2 已保证可被打包）。

### 5.4 底图校准（`src/domain/underlay.mjs`，新）

```js
export function calibrateByTwoPoints({a, b, distanceMm, rotationDeg = 0, anchorModel, anchorPixel})
// 比例模式：mmPerPx = distanceMm / |b - a|；原点不动
// 定位模式：mmPerPx 同上，origin = anchorModel - R(rotationDeg) · (anchorPixel · mmPerPx)
export function imageToModel(underlay, px)  // 复用现有实现（保留 rotationDeg 语义）
```

两种模式在 UI 上分别是「只标定比例」和「吸附已知端点后标定比例+位置」；旋转仍是 0/90/180/270。

### 5.5 标记与清单（`src/domain/markup.mjs`，新）

```js
export function clusterUnassigned(entities, {gapMm = 600, cellMm = 800})
// 网格分桶 + 按 bbox 膨胀相交合并；先按 id 排序保证确定性
export function queueItems({model, components, marks, entities, floor, lowConfidence})
export function markAtPoint(marks, [x,y])   // 命中测试，给画布点击标记用
export function countBySource(items)
```

聚类复杂度 O(n)（每格只访问 8 邻格）；五万图元实测目标 < 30ms。

---

## 6. 能力层（`src/capabilities/data.mjs`）

### 6.1 `annotation.trace` 1.1.0

- 参数不变：`dataset, floor, items, underlay, actor, note`。
- 新增：items 支持多构件；参数 `dryRun`（只校验不写，CLI 已有同类语义）。
- 写序：校验 → 读 model/dataset 与各自 `baseHash` → `mergeTrace` → `validateModel` → 写 model → 写 dataset（traces 追加，含 `items`）→ 返回摘要。
- 事务性：两次写入都在同一项目锁内逐个提交；第二次失败时第一次已落盘——沿用现有做法，但在返回里明确 `partial: true` 与已完成项（或改为：先写 dataset 再写 model？不行，model 是事实）。改进：把一致性问题降级为"可重放"——`dataset.traces` 是重放源，`space trace repair` 可据它修复 model（后续可选）。
- 默认值即假设：门高/窗台/窗顶/墙厚来自默认时，写入 `dataset.assumptions`（`basis: 'preview'`，`note: '描图默认值'`），`object` 用构件 id。
- 错误码：`E_EXEC_PARAM`、`E_DATA_SCHEMA`、`E_DATA_REFERENCE`、`E_DATA_RULE`、`E_DATA_INVALID`、`E_STORE_*`。

### 6.2 `annotation.assign` 1.0.0

```js
params: [
  {key:'dataset', type:'text', required:true},
  {key:'assignments', type:'text'},     // JSON：{"1816/2C2":"wall", "1816/2C3":"ignored"}
  {key:'actor', type:'text', required:true},
  {key:'basis', type:'text', required:true},
  {key:'provenance', type:'text', default:'manual'}
]
inputs: {dataset:'space-dataset/v1'}, outputs: {dataset:'space-dataset/v1'}
```

- 校验：`source.json` 存在；每个 id 在索引里；每个 kind 在 `components.json.kinds` 里（`ignored` 自动登记为 `group: auxiliary` 的内置类别，若项目未定义则报错并给出补法）。
- 一次读、一次写 `data/cad/components.json`（`baseHash`），中途不改其他的文件。
- 源索引哈希变化的保护沿用现有逻辑（`doc.source.sha256` 不一致 → 拒绝）。
- 同时往 `dataset.traces` 追加一条 `{op:'assign', items:[{id, kind}], actor, at, basis}`，供追溯。

### 6.3 `annotation.mark` 1.0.0

```js
params: [{key:'dataset'}, {key:'action', type:'select', options:['add','resolve','dismiss','reopen']},
         {key:'marks', type:'text'}, {key:'actor', required:true}, {key:'basis'}]
```

- `add`：`nextMarkId` 分配；`basis` 必填（图上位置即可）。
- `resolve`/`dismiss`：必须带 `basis`；`targets` 校验存在（handle 或 traceId）。
- `reopen`：允许，留 `history`。
- 写入 `data/datasets/<id>/marks.json`；文件不存在时 `add` 创建、其余动作报 `E_DATA_REFERENCE`。

### 6.4 `annotation.queue` 1.0.0（只读）

- 参数：`dataset`、`floor`（可选）、`include`（逗号分隔，默认三类全含）、`limit`（默认 200）。
- 读：model、dataset、components、marks、几何缓存（`loadSource` + trim）。
- **不写任何文件**（`sideEffects: ['none']`），测试断言跑前后所有文件哈希不变。
- 索引不可用时：`unassigned` 源降级为 `available:false` 并给 `reason`，`lowConfidence` 与 `marks` 照常。

### 6.5 `dataset.build` 与 `objectExists`

见 3.5。两条都要有用例：重建后自绘墙仍在；`annotation.confirm` 能确认 `TR-D-…`。

---

## 7. 服务端（`src/server/studio.mjs`）

### 7.1 `GET /api/geometry`

```
GET /api/geometry?project=…&box=minx,miny,maxx,maxy&limit=2000&floor=ground
→ {available, rows:[{id,handle,type,layer,points,text?,at?,height?}], total, truncated}
```

- 复用 `loadSource(store, 'output/cad/source.json')`（JSON 直接读，DXF 走解析缓存）。
- 进程内 LRU：`Map<absPath, {mtimeMs,size,entities}>`，命中条件 `mtime+size` 不变；最多 2 个项目；实体只保留白名单字段（五万图元约 10–20MB）。
- 包围盒过滤 O(n) 线性扫描（五万量级 < 10ms）；按 `limit` 截断，`truncated: true` 时前端只画包围盒。
- 安全：`path` 只能指向项目内 `output/cad/`；沿用 `resolveInside` 与 store 的路径守卫。
- 无 source.json：`{available:false, reason:'还没有图元索引：space cap run cad.inspect'}`。

### 7.2 `POST /api/components` → 能力

保留原路由形状（`{project,id,kind}`）做单条兼容，内部转调 `annotation.assign`；新增 `{project, ids:[…], kind, basis, actor}` 走批量。返回 `{ok, label, counts}` 不变，前端与旧测试都不需要改。

### 7.3 其他

- 保存、清单、标记全部走现有 `POST /api/run`，不新增写路由。
- 错误透传：`e.code` 一并返回，前端据此显示"重载/重试/补数据"。

---

## 8. 前端

### 8.1 目录与组件树

```
src/studio/app/canvas/
  editor.jsx        面板骨架：TopBar / ToolRail / Stage / Drawer / StatusBar
  store.js          useReducer + actions + undo 快照 + 草稿持久化
  camera.js         toScreen / toModel / zoomAt / pan / fit
  tools.js          工具定义、事件 → command、Esc 层级
  render-canvas.js  底图与 CAD 图元（DPR、裁剪、LOD、按颜色批处理）
  render-svg.jsx    构件、草稿、标记、手柄、浮标、吸附指示
  api.js            /api/geometry、/api/run 封装（AbortController、tile 缓存）
  queue.jsx         未识别清单抽屉
  properties.jsx    属性面板
  shortcuts.js      键位表与分发
```

`main.jsx` 用 `<CanvasPanel/>` 替换 `TracePanel`；`SourcePanel` 的改判能力作为画布的图元图层保留（批量）。

### 8.2 状态模型

```js
{
  view: {x, y, w},              // 模型毫米，y 向下
  layers: {underlay:true, entities:true, model:true, marks:true, draft:true},
  filters: {unassignedOnly:false, layerNames:[], kinds:[]},
  tool: 'select'|'wall'|'rect'|'polygon'|'door'|'window'|'mark'|'invalid',
  draft: {items:[], dirty:true},
  selection: {ids:[], kind:'draft'|'model'|'entity'},
  hover: {id, kind} | null,
  snap: {point, type, target} | null,
  input: {field:'length'|'angle', value} | null,
  remote: {entities:[], loading, truncated, error},
  queue: {counts, items, loading},
  save: {state:'idle'|'saving'|'saved'|'error', message}
}
```

- **撤销用快照**：只快照 `draft + selection`，上限 50 步（几百个 item 的 `structuredClone` 足够便宜，比 command/inverse 可靠）。
- 远端数据（图元）不进撤销栈，避免"撤销把图元也撤掉"。
- 每次 draft 变化写 localStorage（节流 300ms）。

### 8.3 相机与坐标

```js
// 模型毫米（y 向下）→ 屏幕像素（y 向下）：不翻 y
toScreen([x,y], view, rect) => [ (x-view.x)/view.w*rect.width,
                                 rect.height - (y-view.y)/view.h*rect.height ]
toModel([sx,sy], view, rect) => [ view.x + sx/rect.width*view.w,
                                  view.y + (rect.height-sy)/rect.height*view.h ]
zoomAt(view, factor, screenPoint, rect)   // 保持光标下的世界点不动
```

往返测试：`toModel(toScreen(p)) ≈ p`（误差 < 0.5mm），随机 1000 点。

### 8.4 双层渲染

| 层 | 技术 | 画什么 | 为什么 |
|---|---|---|---|
| 底层 | `<canvas>` | 底图（`drawImage` + 变换）、CAD 折线、文字 | 5000 线段/五万图元不能变成 DOM 节点 |
| 上层 | `<svg>` | 构件（填充+描边）、草稿、标记、端点手柄、尺寸浮标、吸附点、框选矩形 | 这些东西要点击、要 hover、要输入 |

绘制循环：

```js
function draw(canvas, {view, rect, dpr, underlay, entities, lod}) {
  ctx.setTransform(1,0,0,1,0,0);
  ctx.clearRect(0,0,canvas.width,canvas.height);
  // 底图：单独 save/restore，用 9 参数 setTransform 摆位（含 rotationDeg）
  // 图元：ctx.scale(dpr*rect.width/view.w, -dpr*rect.height/view.h) 后按颜色分组走 path
  // LOD：view.w > 200_000（约 1:200 以上缩小）只画 bbox 矩形
  // 文字：需要水平文字，单独一次不翻转的变换
}
```

- 只在 `view/entities/selection` 变化时重画；pointermove 只重画一张小的"交互 canvas"（或仅更新 SVG 浮标），避免整帧重绘。
- `devicePixelRatio` 上限 2；canvas 尺寸随容器 `ResizeObserver` 更新。

### 8.5 事件与工具状态机

| 事件 | select | wall | rect/polygon | door/window | mark | invalid |
|---|---|---|---|---|---|---|
| pointerdown 左 | 点选/开始框选 | 起点（或接上一段） | 起点 | 吸附墙 → 起点 | 起点 | 点选对象 |
| pointermove | 更新框选 | 预览+吸附+浮标 | 预览 | 沿墙预览宽度 | 预览 | hover 高亮 |
| pointerup | 结束框选 | — | 结束并生成 | 生成并保持工具 | 打开输入条 | 立即判无效（可撤销） |
| dblclick | 全图 | 结束连续 | 闭合 | — | — | — |
| keydown Esc | 取消选中 | 取消当前点 → 退出工具 | 同左 | 退出 | 取消输入条 | 退出 |
| keydown Enter | — | 结束连续 | 闭合 | 翻转/完成 | 保存标记 | — |
| keydown 数字/Tab | — | 进入长度/角度输入 | 宽×深输入 | 宽度输入 | — | — |
| keydown Delete | 删草稿 / 判无效 | — | — | — | — | — |
| wheel | 缩放（全工具） | 同左 | 同左 | 同左 | 同左 | 同左 |
| space+drag | 平移（全工具） | 同左 | 同左 | 同左 | 同左 | 同左 |

实现：`tools.js` 导出 `{onPointerDown, onPointerMove, onPointerUp, onKeyDown}` 的纯 reducer 片段，`editor.jsx` 只负责把 DOM 事件翻译成 `{type, point, modifiers}`。

### 8.6 吸附与提交的一致性

- 预览吸附：`snapCandidates` 输入 = 视口内实体（上限 400）+ 模型构件中心线 + 草稿端点；半径 = `10px → mm`。
- 提交：只把吸附后的**坐标**写进 item。服务端 `mergeTrace` 用同一份 domain 函数重算墙环/门窗轮廓 → 前端不可能"画的和存的不一样"。
- 吸附失败时不静默：半径内无候选就自由落点，状态栏显示"自由"。

### 8.7 请求层

```js
// api.js
geometry({box, limit, signal})      // 80ms debounce + AbortController
queue({dataset, floor})
run({capability, params})
```

- 视口请求按 `box` 量化到 500mm 网格作为缓存键，保留最近 12 个；平移时先画缓存、再增量补。
- 请求失败：图元层顶部一条"图元加载失败，重试"，不影响绘制与保存。
- 首屏：先画模型 + 地网格（不等图元），几何到达后补画。

### 8.8 草稿持久化

```js
key = `space.canvas.draft.v1:${projectId}:${dataset}:${floor}`
value = {schema:'space-canvas-draft/v1', savedAt, items, view}
```

- 载入时若 `items` 里有 `replaceHandle` 指向的构件已不存在 → 降级为新建并提示。
- 大小上限 2MB；超出提示"清空草稿"。
- 多标签：`storage` 事件只提示"另一标签已修改草稿"，不自动合并（避免静默覆盖）。

### 8.9 保存流程

1. `Ctrl+S` → 校验：草稿非空、`actor` 已填、每条 `basis` 已填（可批量填一句）。
2. 调 `annotation.trace`；门窗默认值在服务端生成 assumption。
3. 成功：清草稿、`toast` 摘要（新增/更新/判无效/删除）、刷新模型层与清单计数。
4. 失败：保留草稿，红色横幅 + `e.code`；`E_STORE_CONFLICT` → "文件已被外部修改"两个按钮：重新载入、保留草稿重试。

### 8.10 未识别清单

- 打开面板时拉一次 `annotation.queue`；保存成功后刷新；处理条目后就地更新计数（乐观更新 + 失败回滚）。
- 列表与画布共享 `highlight: {handles[], bbox}` 状态：hover 条目 → 高亮；点击 → `fit(bbox)` + 闪烁 1.2s。
- 批量指派：勾选 → 类别下拉 → 依据输入（必填）→ `annotation.assign` → 刷新计数。

### 8.11 性能预算

| 指标 | 预算 |
|---|---|
| `/api/geometry` p95（五万图元，视口 2000 条） | ≤ 60ms |
| 首屏可交互（模型已加载 + 首帧） | ≤ 1.5s |
| 拖拽时帧率（5000 线段 + 100 构件） | ≥ 30fps |
| SVG 节点数 | < 1500 |
| 草稿项上限 | 200（超出提示分批保存） |
| 几何缓存内存 | ≤ 40MB（两个项目） |

---

## 9. 测试

### 9.1 单测矩阵

| 文件 | 用例 |
|---|---|
| `tests/tracing-items.test.mjs`（新） | 每种 item 的合法/非法值；handle 稳定；`replaceHandle` 命中与落空；`remove` 拒绝非自绘；多构件合并幂等；输入不被修改 |
| `tests/snapping.test.mjs`（新） | 优先级（端点压中点）> 距离；阈值内/外；正交四种角度；`applyLength` 保方向；交点/垂足精确值 |
| `tests/underlay.test.mjs`（新） | 两点校准比例；定位模式原点；旋转 90/180/270 与现有 `imageToModel` 一致；非法输入 |
| `tests/markup.test.mjs`（新） | marks 状态机全路径；`MK-n` 分配；聚类确定性与合并；queue 三源计数与 floor 过滤 |
| `tests/trace.test.mjs`（改） | 现有断言全部保留；新增门/窗/柱写入后 `validateModel` 通过 |
| `tests/m2.test.mjs`（改） | 重建后自绘构件仍在；人工假设保留；`annotation.confirm` 能确认门窗 |

### 9.2 能力测试

- `annotation.assign`：批量写入、未知 id、未知 kind、源哈希变化、`baseHash` 冲突。
- `annotation.mark`：add→resolve→reopen；resolve 缺依据被拒；不存在的 handle 被拒。
- `annotation.queue`：只读（跑前后 `store.verify()` 与文件哈希不变）；无索引时降级字段。
- 全部用 `os.tmpdir()` 临时项目（红线 9），不碰 `examples/`。

### 9.3 浏览器冒烟

新增 `src/checks/annotation.mjs`（复用 `src/checks/browser.mjs`）：

1. 用能力在临时目录造项目（`dataset.build` + 一段 source.json）；
2. 启动 studio，打开「标注画布」；
3. 断言：画布存在、SVG 节点 < 1500、未识别清单有计数；
4. `page.mouse` 画一面墙 → 状态栏"草稿 1"；输入 `3600` → 保存；
5. 读 `model.json` 断言墙存在且长度为 3600（±1mm）；
6. 断言期间**没有**请求 `/api/file?…source.json`（不整包传图纸）。

扩展 `src/checks/studio.mjs`：把原来对 `trace-canvas` 的断言换成新画布；保留"无底图不白屏"。

### 9.4 性能

- `node src/checks/canvas-bench.mjs`：造五万图元项目，重复 200 次随机视口取数，输出 p50/p95 与 JS 体积；门槛 p95 ≤ 60ms。
- 帧率在冒烟脚本里取 `requestAnimationFrame` 平均间隔，只记录不卡门槛（CI 机器不稳）。

### 9.5 红线条目自查

| 红线 | 本方案怎么守 |
|---|---|
| 项目写入只经 store | 所有能力经 `ctx.store.writeData`；前端只写 localStorage |
| 领域层无 IO | `snapping/markup/underlay/tracing` 全纯函数，无 `node:*` |
| 外部进程只写临时目录 | 不新增外部进程 |
| 权威写入带 baseHash | marks/assign/trace 全部带 |
| 产物确定 | 不写时间戳到渲染物；marks/traces 的时间属于数据，允许 |
| 计划项不带实现 | 新能力实现后才登记，`blockedBy` 不出现 |
| 测试用 tmpdir | 是 |
| references 生成物 | 改 `docs/` 后跑 `skills:build` |

---

## 10. 实施计划（PR 切分）

每个 PR 独立可合并、可回滚；P0 完成后命令行已能跑通全链路。

### PR1 契约与几何（2–3 天）

- `src/contracts/tracing.mjs`：item 扩展、校验、`traceRecord.items`
- `src/domain/tracing.mjs`：门/窗/柱几何、`mergeTrace` 分派、`remove`
- `src/domain/geometry.mjs`：线段求交、点到线段、环面积
- `src/contracts/markup.mjs` + `src/domain/markup.mjs`：标记与队列（纯函数）
- `src/domain/snapping.mjs`、`src/domain/underlay.mjs`
- 测试：`tracing-items`、`snapping`、`markup`、`underlay`；`trace.test.mjs` 全绿
- 验收：`npm test`；旧 items 行为不变

### PR2 能力与 CLI（2–3 天）

- `annotation.trace` 1.1、`annotation.assign`、`annotation.mark`、`annotation.queue`
- `dataset.build` 重放 traces、保留人工假设；`objectExists` 扩展
- CLI：`space annotation assign|mark|queue`；`space trace save` 自动支持新类型
- 验收：临时项目里用 CLI 完成"补画墙+门 → 圈标记 → 查清单 → 确认门高"

### PR3 服务端几何接口（1–2 天）

- `GET /api/geometry` + 几何缓存（`src/indexer/geometry.mjs`）
- `POST /api/components` 转调 `annotation.assign`（单条兼容 + 批量）
- 验收：`node --test tests/studio.test.mjs`；`node src/checks/studio.mjs` 不回归；几何接口 p95 达标

### PR4 画布骨架（4–6 天）

- `CanvasPanel` + 相机 + 双层渲染 + 图层 + 选择/框选 + 画墙 + 吸附 + 长度输入 + 撤销 + 草稿持久化 + 保存
- 替换 `TracePanel`（同 PR 删除旧组件），`SourcePanel` 改判并入图元图层
- 验收：浏览器冒烟画墙并保存成功；刷新草稿不丢；`verify:browser` 通过

### PR5 多构件与编辑（3–4 天）

- 门/窗/矩形/多边形、属性面板、端点拖动、`replaceHandle` 编辑、删除、复制、LOD
- 验收：编辑后墙数不变；门/窗保存后 `validateModel` 通过

### PR6 未识别清单闭环（3–4 天）

- 清单抽屉、定位联动、批量指派、标记创建/解决/忽略、清零计数
- 验收：清单可清零；批量操作带依据；`annotation.queue --json` 为交付清单引用

### PR7 打磨与文档（2–3 天）

- 两点校准、快捷键面板、触控、`src/checks/annotation.mjs`、`canvas-bench`、文档与技能同步
- 验收：`npm run verify`、`npm run verify:browser`、`npm run skills:check`

合计约 17–25 人日，与 PRD 的分期一致。

---

## 11. 兼容、迁移、回滚

- **数据**：旧 `space-trace/v1` items 完全兼容；旧 `underlay.json` 继续读；`dataset.traces` 增加 `items` 字段是additive；`marks.json` 是新文件，旧项目没有就按空处理。
- **能力版本**：`annotation.trace` 1.0 → 1.1（不破坏入参）；三个新能力 1.0。
- **CLI**：`space trace` 原命令不变；`space annotation` 新增子命令。
- **前端**：旧面板在 PR4 同一提交删除；回滚 = revert 该 PR，`annotation.trace` 仍可用旧 CLI 调用。
- **降级**：无 `node:sqlite` 时清单的 `unassigned` 源不可用，其余功能照常（现有产品策略一致）。
- **不做迁移命令**：没有 schema 破坏性变更。

---

## 12. 风险与对策

| 风险 | 对策 |
|---|---|
| 五万图元 JSON 传输/解析慢 | 服务端缓存 + 白名单字段裁剪 + 视口过滤 + 截断标记；预算 60ms |
| SVG 节点爆炸卡顿 | CAD 图元只在 canvas；SVG 只画交互对象；清单高亮限 20 个 handle |
| y 轴翻转写出镜像几何 | 统一 `toScreen/toModel` 与现有 `-y` 约定；单测往返 + 已知坐标黄金用例 |
| 前端与后端几何不一致 | 门窗只传 `from/to`，服务端重算；吸附/长度用同一 domain 函数 |
| 重建丢人工数据 | 已列为 P0 修复 + 回归用例锁住 |
| 批量操作变成"静默通过" | 批量只做类别指派且依据必填；数值确认仍逐条 |
| baseHash 冲突频繁 | 读-写窗口很短；冲突提示保留草稿并可重试 |
| 草稿 localStorage 被清 | 明确提示"未保存"；保存成功后写入项目为准；不把草稿当事实 |

---

## 附录 A：关键代码骨架

### A.1 item 归一化

```js
export function traceItem(item) {
  const base = {basis: item?.basis ?? null, sourceHandles: item?.sourceHandles ?? []};
  const pair = (p) => [Number(p?.[0]), Number(p?.[1])];
  if (item?.kind === 'invalid') return {kind: 'invalid', handle: item.handle ?? null, reason: item.reason ?? null};
  if (item?.kind === 'remove') return {kind: 'remove', handle: item.handle ?? null, reason: item.reason ?? null, ...base};
  if (item?.kind === 'wall') return {kind: 'wall', from: pair(item.from), to: pair(item.to),
    thicknessMm: Number(item.thicknessMm), provenance: item.provenance || DEFAULT_PROVENANCE,
    ...(item.replaceHandle ? {replaceHandle: item.replaceHandle} : {}), ...base};
  if (item?.kind === 'column') return {kind: 'column', polygon: (item.polygon || []).map(pair), ...base};
  if (item?.kind === 'door') return {kind: 'door', from: pair(item.from), to: pair(item.to),
    hinge: item.hinge || 'left', openDirection: item.openDirection || 'in',
    thicknessMm: Number(item.thicknessMm), heightMm: Number(item.heightMm), ...base};
  if (item?.kind === 'window') return {kind: 'window', from: pair(item.from), to: pair(item.to),
    thicknessMm: Number(item.thicknessMm), sillMm: Number(item.sillMm), headMm: Number(item.headMm), ...base};
  return item;
}
```

### A.2 门几何

```js
export function doorFromWall({from, to, thicknessMm, hinge = 'left', openDirection = 'in'}) {
  const [x1, y1] = from, [x2, y2] = to;
  const len = Math.hypot(x2 - x1, y2 - y1);
  if (!(len >= 300)) throw new Error('门洞宽度不足');
  const ux = (x2 - x1) / len, uy = (y2 - y1) / len;
  const nx = -uy, ny = ux;
  const sign = openDirection === 'in' ? 1 : -1;
  const hingePoint = hinge === 'left' ? [x1, y1] : [x2, y2];
  const closedEnd = hinge === 'left' ? [x2, y2] : [x1, y1];
  const openEnd = [hingePoint[0] + nx * sign * len, hingePoint[1] + ny * sign * len];
  return {hinge: hingePoint, closedEnd, openEnd, thicknessMm, widthMm: len};
}
```

### A.3 mergeTrace 分派

```js
function applyItem(floor, item, {actor, at, applied, invalidHandles, removed, replaceMiss}) {
  switch (item.kind) {
    case 'invalid': if (item.handle) invalidHandles.push(item.handle); return;
    case 'remove': {
      const hit = findEntity(floor, item.handle);
      if (!hit) throw new Error(`找不到要删除的构件：${item.handle}`);
      if (!(hit.entity.provenance === 'manual' || hit.entity.tracedBy)) throw new Error('只允许删除自绘构件');
      hit.array.splice(hit.index, 1); removed.push(item.handle); return;
    }
    case 'wall': { /* handle = replaceHandle || traceHandle(...) */ }
    case 'column': { /* handle = traceId('column', ring) */ }
    case 'door': { /* id = traceId('door', [from,to], hinge); 写 doors[] */ }
    case 'window': { /* id = traceId('window', [from,to]); 写 windowOpenings[] */ }
  }
  applied.push({kind: item.kind, handle: item.handle || item.id, replaced});
}
```

### A.4 几何接口

```js
// src/indexer/geometry.mjs
const cache = new Map();      // absPath → {mtimeMs, size, entities}
export async function geometryFor(store) {
  const rel = 'output/cad/source.json';
  if (!store.exists(rel)) return {available: false, reason: '还没有图元索引：先跑 cad.inspect'};
  const abs = store.resolve(rel);
  const st = fs.statSync(abs);
  const hit = cache.get(abs);
  if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) return {available: true, entities: hit.entities};
  const loaded = await loadSource(store, rel, {});
  const entities = (loaded.data.entities || []).map(trimEntity);
  cache.set(abs, {mtimeMs: st.mtimeMs, size: st.size, entities});
  return {available: true, entities};
}
export function inBox(entities, [minx, miny, maxx, maxy], limit) {
  const out = [];
  for (const e of entities) {
    if (e.maxx < minx || e.minx > maxx || e.maxy < miny || e.miny > maxy) continue;
    out.push(e);
    if (out.length >= limit) break;
  }
  return {rows: out, truncated: out.length >= limit};
}
```

### A.5 工具 reducer 片段

```js
export function pointerDown(state, ev) {
  const p = ev.model;
  switch (state.tool) {
    case 'wall':
      if (!state.rubber) return {...state, rubber: {from: p, to: p}};
      return commitWall(state, state.rubber.from, p);
    case 'door': {
      const wall = nearestWall(state.model, p, state.snapRadiusMm);
      return wall ? {...state, rubber: {host: wall.handle, from: p, to: p}} : state;
    }
    case 'mark':
      return {...state, rubber: {from: p, to: p, kind: 'mark'}};
    case 'select':
      return {...state, box: {from: p, to: p}};
    default:
      return state;
  }
}
```

### A.6 能力参数速查

```sh
space annotation assign  --project P --dataset d1 --file a.json --actor me --basis "CAD 图元 H12–H19"
space annotation mark    --project P --dataset d1 --add m.json --actor me --basis "图纸 A-101 右上角"
space annotation mark    --project P --dataset d1 --resolve MK-3 --action trace --target TR-D-… --basis "现场实测"
space annotation queue   --project P --dataset d1 --json
space trace save         --project P --dataset d1 --file items.json --actor me   # 支持墙/柱/门/窗/remove
```

---

## 附录 B：与 PRD 功能点的映射

| PRD 功能 | 技术落点 |
|---|---|
| F1–F3 缩放/平移/全图 | `camera.js` + `render-canvas.js` |
| F4 楼层 | `editor.jsx` 顶部条；草稿 key 带 floor；保存参数 `floor` |
| F5–F6 图层/过滤 | `layers.js` + `render-canvas.js`（canvas 按图层分桶） |
| F7–F8 坐标/降级 | `StatusBar` + `/api/geometry` 的 `truncated` 与 LOD |
| F9–F11 选择/属性 | `tools.js`（select）+ `properties.jsx` |
| F12–F14 编辑/数值 | 手柄（`render-svg`）+ `applyLength` + 属性表单 |
| F15 删除/无效 | item `remove` / `invalid`；能力层来源校验 |
| F16 撤销 | `store.js` 快照栈 |
| F17–F20 墙/矩形/多边形 | `tools.js` + domain 几何 |
| F21–F22 门/窗 | `doorFromWall` / `windowFootprint` + 吸附墙 |
| F23 标记 | `annotation.mark` + `queue.jsx` 输入条 |
| F24 判无效 | `annotation.trace`（invalid）+ 批量 |
| F25–F29 吸附/输入 | `snapping.mjs` + 状态栏/浮标 |
| F30–F35 清单 | `annotation.queue` + `queue.jsx` |
| F36–F41 保存/追溯 | `store.js` 持久化 + `annotation.trace` + assumptions |
| F42–F44 底图/校准 | 底图图层 + `underlay.mjs` |
| F45–F48 空态 | 各面板 `available/reason` 分支 |
