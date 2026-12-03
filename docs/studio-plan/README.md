# 设计工作台（v2）分波次并行实现路线图与验收总纲

配套设计规范：[产品与交互架构方案](../design-studio.md) · [前端与协同技术方案](../design-studio-tech.md) · [架构收敛与重构方案](../studio-refactor.md) · [已落地工作台](../studio.md) · [架构红线](../contributing.md)。

> **状态归档**：本目录下的 Wave 0 → Wave 3（M7 功能闭环）已全部落地合入。针对落地后双画布并存、五区套娃与外壳过重的模块化收敛计划（Wave R0 → Wave R4），请直接查阅 **[Studio 架构收敛与重构方案](../studio-refactor.md)**。

本目录将设计工作台（M7 及 M8 预留接口）拆解为 **4 个推进波次（Wave 0 → Wave 3）、共 9 份自包含实现工单（Markdown）**。
**同一波次内的所有工单在文件边界上 100% 物理隔离（零重叠修改文件）**——你可以把同一波次的多份 MD 同时发给不同的 AI（各自基于上一波次合入后的基准分支建分支或 worktree 开发），完成后直接无冲突合并，交由验收方逐波次验收。

---

## 1. 全局推进拓扑图（串行锚点 + 多路并行）

```mermaid
flowchart TB
  subgraph W0["Wave 0 · 契约与纯函数底座（1 个 AI 先跑，约 15–20 分钟）"]
    T00["00-contracts-and-domain.md\n设计 Payload 契约 · mergeDesign · 模型字段扩充 · 合成样本"]
  end

  subgraph W1["Wave 1 · 四路无冲突并行（可同时发给 4 个 AI）"]
    T1A["1a-design-capabilities-and-cli.md\ndesign.patch · rebase · 定稿门禁 · 版本级检查"]
    T1B["1b-deliverables-overlay.md\n拆改图 · 彩平图叠加 Payload · 交付包三关守卫"]
    T1C["1c-runtime-progress-and-sse.md\n存储层进度心跳 · 4 个只读端点 · /api/stream SSE"]
    T1D["1d-frontend-core-and-copy.md\n四档状态机 · 草稿锁 · 共用拾取内核 · 大白话字典"]
  end

  subgraph W2["Wave 2 · 三路无冲突并行（Wave 1 合入验收后，同时发给 3 个 AI）"]
    T2A["2a-studio-shell-and-modes.md\n疏朗五区光桌外壳 · 三阶段白话流程 · 底部终端协同坞"]
    T2B["2b-plan2d-viewport.md\n2D 制图平面 · 毫米标尺 · 防压字标注 · 微调工具条"]
    T2C["2c-stage3d-compare-and-gallery.md\n单实例 3D 白模 · 二三维同屏 · 方案对比 · 效果图拉帘核验"]
  end

  subgraph W3["Wave 3 · 总装接线与端到端冒烟收口（1 个 AI 收尾）"]
    T30["30-integration-and-acceptance.md\nViewportHost + main.jsx 接线 · Chrome 防挤压与多模态冒烟 · 清理原型"]
  end

  T00 ==> T1A & T1B & T1C & T1D
  T1A & T1B & T1C & T1D ==> T2A & T2B & T2C
  T2A & T2B & T2C ==> T30
```

---

## 2. 派单清单与文件独占矩阵（防冲突总表）

> **派单规则**：把某份工单发给执行 AI 时，直接把对应 `.md` 文件喂给它即可（每份工单内已写明必读文档、独占文件清单、精确函数签名与自检命令）。**严禁任何 AI 修改其工单「允许修改/新增文件」之外的文件。**

| 波次 | 工单文件 | 可并行？ | 该 AI 独占允许新增 / 修改的文件 | 核心产出 |
|---|---|---|---|---|
| **Wave 0** | [00-contracts-and-domain.md](00-contracts-and-domain.md) | 先行锚点 | `src/contracts/design-payload.mjs`（新）<br>`src/contracts/{schemas,datasets,index}.mjs`<br>`src/domain/design.mjs`（新）<br>`src/domain/{model,index}.mjs`<br>`examples/design-sample/**`（新）<br>`tests/design-domain.test.mjs`（新） | 锁定 `space-design-payload/v1`、`mergeDesign`、`diffDesign`、`rooms[]` 与 `structure` 字段、双底图合成样本 |
| **Wave 1** | [1a-design-capabilities-and-cli.md](1a-design-capabilities-and-cli.md) | **与 1b/1c/1d 并行** | `src/capabilities/{design,program}.mjs`<br>`src/cli/commands/{design,program}.mjs`<br>`tests/design-patch.test.mjs`（新） | `design.patch`、`design.rebase`、`design.confirm` 定稿门禁、`program.check` 按版本检查与对应 CLI |
| **Wave 1** | [1b-deliverables-overlay.md](1b-deliverables-overlay.md) | **与 1a/1c/1d 并行** | `src/domain/{demolition,colorplan}.mjs`<br>`src/capabilities/{documents,render,bundle}.mjs`<br>`tests/deliverables-payload.test.mjs`（新） | 拆改图与彩平图叠加版本 `payload`（含新砌墙、拆除说明、改名房间、新添家具）；`bundle.export` 三关硬守卫 |
| **Wave 1** | [1c-runtime-progress-and-sse.md](1c-runtime-progress-and-sse.md) | **与 1a/1b/1d 并行** | `src/contracts/store.mjs`<br>`src/store/events.mjs`<br>`src/capabilities/{context,index}.mjs`<br>`src/server/studio-api.mjs`（新）<br>`src/server/studio.mjs`<br>`tests/studio-stream.test.mjs`（新） | `.space/jobs/` 派生进度原语、`ctx.progress` 注入、4 个只读聚合端点、`/api/stream` 原生 SSE 实时流 |
| **Wave 1** | [1d-frontend-core-and-copy.md](1d-frontend-core-and-copy.md) | **与 1a/1b/1c 并行** | `src/studio/app/core/*.js`（新，8 个模块）<br>`src/studio/app/views/shared/pick.js`（新）<br>`tests/studio-core.test.mjs`（新） | 四档状态机、`Follow CLI` 与草稿隔离协议、50 步撤销栈、像素容差拾取内核、**底层术语→大白话映射字典** |
| **Wave 2** | [2a-studio-shell-and-modes.md](2a-studio-shell-and-modes.md) | **与 2b/2c 并行** | `src/studio/app/shell/*.jsx`（新，5 个组件）<br>`src/studio/app/modes/*.jsx`（新，3 个模式）<br>`src/studio/styles.css` | 疏朗五区光桌骨架、手风琴双行版本卡、「原始房况/方案设计/出图交付」大白话界面、「套用新实测底图」弹窗、底栏终端协同坞 |
| **Wave 2** | [2b-plan2d-viewport.md](2b-plan2d-viewport.md) | **与 2a/2c 并行** | `src/studio/app/views/shared/rulers.jsx`（新）<br>`src/studio/app/views/plan2d/*`（新）<br>`tests/studio-plan2d.test.mjs`（新） | 全出血 2D 平面、自适应毫米标尺、双层 Canvas + SVG 交互层、房间文字避让防压字、门弧穿透、微调工具条 |
| **Wave 2** | [2c-stage3d-compare-and-gallery.md](2c-stage3d-compare-and-gallery.md) | **与 2a/2b 并行** | `src/viewers/white-model/scene-builder.mjs`（新）<br>`src/viewers/white-model/viewer.js`<br>`src/studio/app/views/{stage3d,split,compare,gallery}/**`（新）<br>`tests/studio-stage3d.test.mjs`（新） | 单实例 `three` 白模舞台（剖低/分层拉开/已拆墙虚影/固定视角飞行）、二三维同屏、双方案对比表、施工图预览与效果图拉帘核验器 |
| **Wave 3** | [30-integration-and-acceptance.md](30-integration-and-acceptance.md) | 收口总装 | `src/studio/app/views/ViewportHost.jsx`（新）<br>`src/studio/app/main.jsx`<br>`src/checks/studio.mjs`<br>`docs/{studio,roadmap,design-studio,design-studio-tech}.md`<br>删除 `docs/prototype/` | 挂载完整应用、跑通 Chrome 端到端冒烟（零整包、单 WebGL、1280px/1360px 零文字挤压截断、SSE 实时跟随）、清理静态原型 |

---

## 3. 所有执行 AI 必须死守的 8 条仓库红线（验收一票否决项）

1. **存储唯一入口**：`src/` 与 `bin/` 内严禁出现 `writeFileSync` / `appendFileSync` / `createWriteStream`（`tests/store.test.mjs` 静态扫描直接判红）；一切项目写入经 `ctx.store`，派生进度走 `src/store/events.mjs` 内部原语。
2. **领域层绝对纯函数**：`src/domain/**` 严禁引入任何 `node:*`、`fs`、`http`、`child_process` 或读取 `process`。
3. **写操作 100% 走 `/api/run`**：禁止在 `src/server/` 新增专用写接口；禁止前端在循环里调 N 次能力做批量更新。
4. **生成物不可逆**：严禁把 `mergeDesign` 结果先写进 `output/` 再读回给三维或出图消费（违反 `assertSourceNotGenerated`）；一律内存组合。
5. **单页唯一 WebGL 实例**：任何时刻页面内最多存在 1 个三维 `<canvas data-webgl="stage3d">`；切分屏时迁移挂载节点，切离时停帧。
6. **界面去术语化与防挤压**：主界面严禁露出 `轨道一/轨道二`、`dataset/d1/d2`、`stale`、`rebase`、`uses`、`G1–G4` 等工程词，一律调用 `core/copy.js` 输出设计师大白话；顶栏与舞台顶条在 `1280px` 宽度下不得折行挤压，方案版本卡片必须采用手风琴单展开 + 上下双行排版。
7. **不引入任何新 npm 依赖**：只用现有 `preact`、`esbuild`、`three@0.170.0` 与 Node 内置模块，严禁改 `package.json` 的 `dependencies`。
8. **严禁泄漏本机绝对路径**：所有代码、注释、测试与样本文件中不得出现任何本机用户主目录或盘符绝对路径（`npm run verify:public` `P003` 拦截）。

---

## 4. 验收流程（每波次完成后交给我核查的标准清单）

每当一个波次的 AI 完成提交后，按以下四步验收：

1. **越界修改核查**：`git diff --name-only <基准>..HEAD`，确认该 AI 只动了工单授权列表内的文件，未破坏并行契约。
2. **自动化全绿门禁**：
   ```sh
   npm run verify                 # 全量单测 + 能力契约检查 + 目录规范 + 技能一致性 + 发布白名单
   npm run bench:index            # 确认五万图元索引性能未退化
   ```
3. **静态与红线复核**：核查无私算业务规则（面积/拆改/过期判定必须在 `domain` 或 `capabilities`）、无绕过 `store` 写入、确定性产物重复运行 SHA-256 字节一致。
4. **视觉与交互实测（Wave 2/3）**：启动 Chrome 无头渲染与真实视口截图（`1360×860` 与 `1200×800`），逐屏检查：零文字截断挤压、房间文字不压家具、单 WebGL 实例、终端执行 `space` 命令时界面 `<150ms` 实时展示进度与落盘预览。

---

## 5. 远期路线预留（M8，不在本轮 M7 工单内提前写死按钮）

M7 收口（Wave 3 通过）后，后续按同一契约模式独立扩展 M8：
- **M8-A 深化三维同台对照**：`Stage3DView` 接入 `design-sync/v1` 登记的 Blender 导出 `.glb`，支持「体块白模 ↔ 深化模型」一键切换并显式释放切换前显存。
- **M8-B 机电与定制柜数据契约及出图**：在 `space-model/v1` 与 `space-design-payload/v1` 补齐水电点位与柜内分格 `detail` 字段后，将 `doc.mep` 与 `doc.furniture` 从 `PLANNED_CAPABILITIES` 移入正式实现，自动点亮施工图册对应图种。
