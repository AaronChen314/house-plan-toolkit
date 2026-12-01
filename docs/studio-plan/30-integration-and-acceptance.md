# 工单 30（Wave 3 · 收口总装与端到端验收）：视口宿主接线、浏览器防挤压冒烟与原型清理

> **派单说明**：在 Wave 2（`2a`、`2b`、`2c`）全部合入后启动，是 M7 的最后一道收口工单。

---

## 1. 开工前必读

1. `AGENTS.md`、`docs/contributing.md`、`docs/design-studio.md`、`docs/design-studio-tech.md`。
2. Wave 1–2 已落地的全部模块：`src/studio/app/core/*`、`shell/*`、`modes/*`、`views/plan2d/*`、`views/{stage3d,split,compare,gallery}/*`、`src/server/studio-api.mjs`。
3. 现有浏览器冒烟脚本：`src/checks/studio.mjs`、`src/checks/annotation.mjs`。

---

## 2. 文件边界（严格执行）

### 允许新增、修改或删除的文件
- 新增 `src/studio/app/views/ViewportHost.jsx`（将 `Plan2DView`、`Stage3DView`、`SplitSyncView`、`CompareView`、`SheetViewer`、`GeometryLockView` 按 `modality` 统一组装，注入 `renderPlan2D` 插槽）
- 修改 `src/studio/app/main.jsx`（接入 `store`、`route`、`connectProjectStream` 与 `AppShell`；兼容原有测试所需的深链与 `data-testid`）
- 修改 `src/checks/studio.mjs`（扩充多模态、零整包、单 WebGL、防文字挤压溢出与 SSE 实时跟随的端到端 Chrome 冒烟断言）
- 修改 `docs/studio.md`、`docs/roadmap.md`、`docs/design-studio.md`、`docs/design-studio-tech.md`（将 M7 已落地项勾选更新，移除对临时静态原型的引用）
- 删除 `docs/prototype/` 目录（按 `docs/design-studio.md` 约定：正式实现并跑通浏览器冒烟后删除静态假数据原型，不留死文件在仓库里）

---

## 3. 精确实现与接线要求

### 3.1 `ViewportHost.jsx` 与 `main.jsx` 总装

1. **首屏智能落点与向后兼容**：
   - 打开项目后并行请求 `/api/project` 与 `/api/designs`：
     - 若项目已有设计方案（如 `examples/design-sample`），默认进入 `方案设计` 模式的最近方案最新稿（`plan2d` 模态）；
     - 若项目尚无设计方案或尚无数据集（如 `examples/two-level` 或刚导入 CAD 的项目），默认平顺落在 `原始房况` 模式的 `标注画布`（保留 `[data-testid="canvas-nav"]`、`confirm-nav`、`index-nav` 或在 `BaselineMode` / 顶栏保持兼容钩子，确保现有 `src/checks/annotation.mjs` 与原有工作台冒烟不破！）。
2. **SSE 实时联动闭环**：
   - 项目打开后立即建立 `connectProjectStream(projectPath, ...)`，离开或切换项目时断开旧流；
   - 终端执行 `space design patch`、`space doc render`、`space render colorplan`、`space annotation confirm` 时，界面无需手动刷新即可在底栏展示实时进度条、落盘预览胶囊，并按 `Follow CLI` 与草稿隔离规则自动刷新或弹出保护横幅。

### 3.2 浏览器端到端冒烟扩充（`src/checks/studio.mjs`）

在 `src/checks/studio.mjs` 中同时覆盖基础项目与 `examples/design-sample/project.json`（拷贝至 `os.tmpdir()` 执行写操作测试，不污染仓库示例目录！），断言以下 6 条硬指标：

1. **首屏零整包请求**：首屏网络请求中 `/api/file?.*source\.json` 次数严格为 `0`。
2. **三阶段与五模态切换零报错**：依次点击切换 `原始房况` → `方案设计`（依次切 `平面` → `三维` → `二三维` → `对比` → `图纸·效果图`）→ `出图交付`，`pageerror` 数量严格为 `0`。
3. **全局唯一 WebGL 实例硬断言**：在 `三维` → `二三维` → `平面` 连续切换后，检查 DOM 中 `canvas[data-webgl="stage3d"]` 数量始终 `<= 1`。
4. **排版防挤压与防溢出硬断言（`1360×860` 与 `1200×800` 双视口）**：
   - `document.documentElement.scrollWidth <= window.innerWidth`（零横向滚动条）；
   - `.stage-bar` 单行高度 `<= 56px`（舞台顶条未因拥挤折成两行）；
   - 遍历所有可见按钮与状态标签，断言无文字溢出裁切（`scrollWidth <= clientWidth + 2`）；
   - 遍历页面可见标题与按钮文本，断言不包含生硬工程术语（`轨道一`、`轨道二`、`stale`、`superseded`、`rebase`）。
5. **端到端交互与门禁闭环**：在临时副本项目中通过界面或 `runCapability` 触发一次 `design.patch` 提交新稿，验证 SSE 自动推送使界面稿次递增；验证未定稿时导出交付包按钮处于禁用态，定稿并更新拆改图后可成功导出。
6. **原型清理核查**：删除 `docs/prototype/` 后，`npm run skills:check` 与 `npm run verify:public` 无任何断链或残留引用。

---

## 4. 最终全量验收命令（全部绿灯即宣告 M7 完成）

```sh
npm run verify
npm run bench:index
npm run verify:browser
node src/checks/studio.mjs examples/design-sample/project.json
```
