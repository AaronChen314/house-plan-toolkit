# 工单 2A（Wave 2 · 并行流 A）：五区光桌疏朗外壳、三阶段大白话流程与底部终端协同坞

> **派单说明**：在 Wave 1（`1a–1d`）全部合入后启动。本工单负责工作台五区主外壳、三阶段工作模式容器与全局样式表，与 `2b`（2D 平面视口）、`2c`（3D/分屏/对比/画廊视口）**100% 文件隔离，可同时发给 3 个 AI 并行开发**。

---

## 1. 开工前必读

1. `docs/design-studio.md` §3（**建筑制图光桌视觉语言、五区疏朗布局与防挤压规范**）与 §6.3（**大白话表达结构数据变化**）。
2. **视觉与交互标杆**：交互原型 `docs/prototype/design-studio.html`（收口阶段已随正式组件落盘移除；其配色变量、间距留白、手风琴单展开方案列表、双行版本卡、大白话文案与底栏布局现已落在 `src/studio/styles.css` 与 `src/studio/app/shell/*` 中，实现时以正式组件为准）。
3. 依赖的已就绪模块：`src/studio/app/core/*.js`（Wave 1D 产出）、`src/studio/app/canvas/editor.jsx`（现有标注画布）。

---

## 2. 文件边界（严格执行）

### 允许新增或修改的文件（独占）
- 新增 `src/studio/app/shell/AppShell.jsx`
- 新增 `src/studio/app/shell/TopModeBar.jsx`
- 新增 `src/studio/app/shell/LineageRail.jsx`
- 新增 `src/studio/app/shell/InspectorPane.jsx`
- 新增 `src/studio/app/shell/CliDock.jsx`
- 新增 `src/studio/app/shell/RebaseModal.jsx`
- 新增 `src/studio/app/modes/BaselineMode.jsx`
- 新增 `src/studio/app/modes/DesignMode.jsx`
- 新增 `src/studio/app/modes/DeliverMode.jsx`
- 修改 `src/studio/styles.css`（保留现有 `canvas/` 标注画布所需选择器的同时，引入完整的 Drafting Lighttable 设计变量与五区疏朗样式，禁止破坏标注画布原有样式）

### 严禁触碰的文件
- `src/studio/app/main.jsx`（留给 Wave 3 总装接线，避免与测试冲突！）
- `src/studio/app/views/**`（由 `2b` 与 `2c` 独占开发；`DesignMode.jsx` 通过接收 `renderViewport(viewportProps)` 渲染插槽解耦，零跨文件冲突！）
- `src/studio/app/canvas/**`、`src/server/**`、`src/capabilities/**`。

---

## 3. 精确组件与排版防挤压规范

### 3.1 排版留白与防挤压硬指标（对照原型；原型已随正式组件落盘移除，尺寸与留白以 `src/studio/styles.css` 为准）

1. **五区网格尺寸**：
   - 顶栏固定高度 `56px`（`padding: 0 20px`）；
   - 中间工作体 `grid-template-columns: 256px minmax(0, 1fr) 332px`（左右栏均支持一键收起为 `44px` 窄条）；
   - 底栏常驻条高度 `40px`，展开运行记录抽屉时高度 `196px`。
2. **顶栏 `TopModeBar.jsx`（杜绝拥挤）**：
   - 左侧：品牌标识 + 项目名称（窄屏 `<1260px` 自动隐藏项目副标题）；
   - 中间：三阶段切换胶囊 **`原始房况` · `方案设计` · `出图交付`**（调用 `copy.modeLabel`，**禁止**在按钮文字里拼接 `d1` 或 `scheme-a#003`）；
   - 右侧：`跟随终端更新：开启/关闭` 切换钮 + 当前阶段 1–2 个主动作按钮（`微调本稿` / `基于第 N 稿继续改` / `存为第 N 稿` / `设为定稿`）。
   - `data-testid`：`mode-baseline`、`mode-design`、`mode-deliver`、`toggle-follow`、`btn-edit`、`btn-commit`、`btn-confirm`。
3. **左栏 `LineageRail.jsx`（手风琴单展开 + 双行版本卡 + 大白话底图提醒）**：
   - **当前房况底图区**：平时只显示简洁单行卡片（底图名称 + `已核实` / `待核实` 标签 + `去核对房况 ▸` 链接）；**当 `selectNewerSurveyDataset` 检测到存在更新的数据集时**，在下方渲染醒目提示卡：「发现最新复测底图 · `[套用最新实测尺寸]`」（点击打开 `RebaseModal.jsx`）。
   - **设计方案区**：右上角 `+ 复制新方案`（调 `design.fork`，若尚无方案则显示 `+ 新建方案` 调 `design.create`）；方案列表采用**手风琴单展开**——仅当前激活方案展开版本时间轴，其余方案收起为单行卡片；每个版本项采用**上下双行排版**（上行：`第 N 稿` + `AI 生成 / 设计师` 标签 + 右对齐状态标签；下行：完整改动摘要，自然换行，**严禁单行塞 4 个胶囊挤出省略号**）。
   - **室内视角与配套图纸区**：列出当前方案机位与施工图/彩平图/效果图入口；`PLANNED_CAPABILITIES` 中的未开放图种显示温和的 `暂未开放`（鼠标悬停展示原因，禁用点击）。
4. **舞台顶条与并发横幅（在 `DesignMode.jsx` 内）**：
   - 舞台顶条（单行不折行）：左侧五模态切换（`平面 | 三维 | 二三维 | 对比 | 图纸·效果图`），右侧楼层选择与当前模态的显示开关胶囊，**不放冗长操作说明文字**。
   - **全宽通知横幅**：当 `runtime.upstreamNotice` 存在（草稿期外部 CLI 更新了新稿，或原始房况刚确认了承重墙导致方案变为 `底图有变·待核对`）时，在舞台顶条正下方渲染全宽暖色提示条，提供 `[把我的修改合并到最新稿]` / `[知道了]`，绝不塞进顶栏。
   - 精调态时渲染顶部居中悬浮工具条与底部悬浮草稿胶囊（`已改 N 处 · 撤销上一步 · 放弃修改 · 存为第 N 稿`）。
   - 主视口区域调用外部传入的 `renderViewport(viewportProps)` 渲染具体模态。
5. **右栏 `InspectorPane.jsx`（上下结构下一步卡 + 三页签）**：
   - 顶部「下一步建议卡」：**标题与说明在上，动作按钮独立在下**（`margin-top: 10px`），彻底杜绝文字与按钮横向挤压。
   - 三页签：**`方案概览`（选中对象时变为 `选中详情`） | `检查` | `改动与终端`**：
     - 未选中时显示 2×2 指标网格（首层套内净面积、拆墙/新砌墙长、底图依据、改动范围；数值带 `white-space: nowrap` 防单位断行）；
     - 选中墙/门/房间/家具时显示自然名称（编号置灰作副标）、墙体承重性质大白话、本稿拆改切换按钮、「原图画错了？去改房况」跳转、以及必填改造说明输入框与快捷填入胶囊；
     - `改动与终端` 页签：上方展示本稿白话改动清单，下方用 `<details>` 折叠收纳 **「终端 CLI 同步命令与底层详情」**（一键复制等价 `space` 命令）。
6. **三阶段页面组装**：
   - `BaselineMode.jsx`：内部提供子视图切换胶囊（`标注画布` 默认挂载现有 `CanvasPanel` | `待核房况清单` | `几何索引`），完成「原始房况」的一站式核查。
   - `DeliverMode.jsx`：两栏宽敞看板——左卡为「对外交付前清点（三项达标状态 + 缺项一键跳转修复 + 导出离线交付包 / 单网页快照按钮）」，右卡为「包含的交付成果清单」。
   - `CliDock.jsx`：40px 底栏展示 SSE 实时连接圆点、活跃 CLI/AI 作业进度条（百分比 + 当前步骤描述）、最新落盘产物的 `[✦ 最新生成：... · 点击查看]` 胶囊、毫米坐标与 `[运行记录 ▴]` 抽屉开关。
   - `RebaseModal.jsx`：打开时先调 `design.rebase`（`dryRun: true`），用 `copy.plainRebaseSummary` 展示保留项与自动调整项，用户点击「确认套用」再调正式 `design.rebase`（`dropRejected: true`）。

### 3.2 `DesignMode.jsx` 传给 `renderViewport` 的标准 `ViewportProps`（与 2B/2C 严格对齐）

```js
const viewportProps = {
  projectPath,
  modality,           // 'plan2d' | 'stage3d' | 'split' | 'compare' | 'sheets'
  scheme,
  seq,
  floor,
  layers,             // {grid, clearance, cameras, cadRaw, underlay}
  stage3dOptions,     // {cutLow, exploded, ghostDemolish, activeCam}
  compareOptions,     // {targetScheme, targetSeq, style: 'side'|'overlay', compareData}
  galleryOptions,     // {tab: 'sheet'|'colorplan'|'geolock', sheetLayers}
  model,              // 当前合并后模型
  confidence,         // 置信度聚合字典
  issues,             // 检查问题列表
  outputs,            // 已生成图纸与渲染清单
  selection,          // {kind, id} | null
  editing,            // boolean
  tool,               // 当前精调工具
  pulseHandles,       // CLI 刚更新的句柄数组
  onSelect,
  onMutatePayload,
  onCursorMove,
  onCameraSelect
};
```

---

## 4. 完成自检命令（全部退出码为 0 方可交付）

编写一个轻量构建校验（用 esbuild 内存打包验证 `AppShell.jsx` 与三个 `Mode` 组件 JSX 语法及导入路径 100% 合法，且不破坏现有门禁）：

```sh
node --input-type=module -e '
import {build} from "esbuild";
await build({
  entryPoints: ["src/studio/app/shell/AppShell.jsx", "src/studio/app/modes/BaselineMode.jsx", "src/studio/app/modes/DesignMode.jsx", "src/studio/app/modes/DeliverMode.jsx"],
  bundle: true, write: false, format: "esm", jsxFactory: "h", jsxFragment: "Fragment", loader: {".jsx": "jsx"}
});
console.log("Shell & Modes JSX bundle OK");
'
npm run verify
```
