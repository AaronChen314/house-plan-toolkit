# 本地工作台

`space studio` 启动随包发布的前端应用。所有项目共用同一套界面与组件，项目只提供数据；工作台不生成项目级 HTML，也不复制前端代码。

```sh
space studio --project my-house/project.json --open
space studio --project my-house/project.json --watch   # 开发态：增量重编并经 SSE 自动热重载
```

只绑定 `127.0.0.1`，默认随机端口；`--port` 可固定端口。前端资源由 esbuild 在启动时启用代码分割（Code Splitting）：首屏 `/app.js` 仅加载轻量 2D 与外壳核心（约 350 KB），切入「三维」或「二三维分屏」时按需动态加载 Three.js 分包。完整前后端架构图与模块边界见 [设计工作台技术架构](design-studio-tech.md)。

## 界面：五区光桌工作台

工作台不做「能力浏览器」：能力表单、阶段侧栏和计划项都去掉了。界面按 **建筑制图光桌** 组织成五块，五个区域职责正交，任何一块都不再堆异构卡片：

```
顶栏 56px   [品牌 · 项目名]   [原始房况 ▸ 方案设计 ▸ 出图交付]   [⇄ 跟随终端] [阶段主按钮]
左栏 256px  当前房况底图（新复测提醒 · 套用最新实测尺寸） / 方案手风琴（每稿上下双行） / 视角与图纸
中央舞台    舞台顶条（平面 | 三维 | 二三维 | 对比 | 图纸·效果图 + 楼层与显示开关）
            全宽通知条（并发更新 / 底图有变） / 全出血视口 / 精调工具条与草稿胶囊
右栏 332px  下一步建议卡（文字在上、按钮独立在下）+ 方案概览 | 检查 | 改动与终端
底栏 40px   终端实时连接 · 作业进度 · 最新产物胶囊 · 毫米坐标 · 运行记录抽屉（196px）
```

三个阶段对应三种工作方式，切换只换舞台与右栏内容，左轨谱系始终在场：

- **原始房况**（默认落在没有方案的项目上）：一站式核查。三个子视图——**标注画布**（毫米坐标、工具与吸附齐全、未识别清单与图层图例、草稿存本地保存才写项目）、**待核房况清单**（逐项确认，必须写依据，可判为无效）、**几何索引**（按视口分页取图元）。这里的修正会同步给所有设计方案。
- **方案设计**：中央舞台五种模态——2D 精密平面、单实例 3D 白模、二三维同屏、双稿对比、施工图册与效果图几何锁核验；精调态下出现悬浮工具条与草稿胶囊，改动只在本地草稿里，点「存为新稿」才写版本。
- **出图交付**：两栏清点看板，三项达标核对（已定稿 / 无拆改与通行问题 / 配套图纸同步本稿）+ 缺项一键跳修 + 导出离线交付包与单网页快照；未达标时按钮保持禁用，不提供绕过开关。

底层术语（数据集 id、版本号、`stale`、变基）只留在代码与「改动与终端」折叠区，界面统一说大白话：**原始房况 / 第 N 稿 / 底图有变·待核对 / 套用最新实测尺寸**。

### 与终端、AI 同场

- 底栏常驻 **终端实时连接**（`GET /api/stream` 的 SSE）、当前作业进度条与最新产物胶囊；点胶囊直接打开刚落盘的图纸。
- **跟随终端更新** 开启时，终端写完盘界面自动跟进到最新稿，刚变的构件在平面上呼吸脉冲；关闭时只提示，不把正在看的稿次切走。
- 精调态有未提交草稿时，外部写入**绝不覆盖草稿**：顶部出现全宽横幅，提供「把我的修改合并到最新稿」与「知道了」。
- 每个写操作都对应一个已注册能力，右栏「改动与终端」折叠区给出等价的 `space` 命令，可直接复制给终端或 AI。

### 多模态视口

五种模态共用同一份合并模型（`mergeDesign`）与同一套选中状态：2D 平面用双层 Canvas + SVG 交互层，3D 白模全页只保留一个 WebGL 实例（`三维 ↔ 二三维` 之间搬同一个 canvas），对比视图左右各一份平面共享相机、下方联动面积与拆改得失表。前端不私算业务结论：面积、墙长、检查结论、门禁都来自领域纯函数与只读聚合端点。

图纸导入、识别、三维深化、出图这些需要外部工具的能力仍然只在 CLI 里跑：

```sh
space cap list                # 已实现 + 计划中，带参数与副作用
space cap run cad.inspect --project p --dxf source/drawings/plan.dxf
space dataset build --project p --source output/cad/source.json --id d1 --confirm
space design patch --project p --scheme a --file payload.json
space doc render --project p --scheme a --seq 3
```

这样工作台不用假装能执行需要 Python / Blender / Chrome 的任务，也不会把「计划中」的功能摆在用户面前。

## 新增一个能力

能力写在自己的域文件里（`src/capabilities/<域>.mjs`），在 `index.mjs` 加一行展开；CLI 与 `/api/run` 自动出现，工作台不会自动长表单（需要专用面板时单独接）。

```js
{
  id: 'demo.thing',
  version: '1.0.0',
  stage: 'data',                   // source | data | design | model | delivery
  title: '示例能力',
  description: '显示在面板说明里',
  params: [{key: 'file', label: '文件', type: 'path', required: true}],
  inputs: {file: 'cad-source/v1'},
  outputs: {},
  sideEffects: ['none'],           // none | write:artifact | write:data | write:index
  requires: [],
  idempotent: true,
  errors: ['E_EXEC_PARAM'],        // 只能引用 contracts/errors.mjs 已登记码
  async run(ctx, params) {
    // ctx.file / ctx.dir / ctx.store / ctx.python / ctx.log / ctx.root
    // 写项目只经 ctx.store；返回 {summary, outputs:[{path, kind}], data}
  }
}
```

`space capabilities --check` 会校验字段与错误码。只有契约、还没实现的写在 `PLANNED_CAPABILITIES`（`src/contracts/capability.mjs`），CLI 显示为「未实现」并给出阻塞原因。

约定：

- `run` 是唯一实现，CLI 与画布都调它；不要在前端重写业务逻辑。
- 参数用 `params` 描述，CLI 与 `/api/run` 同源；`path`/`output` 类型在 CLI 里就是项目内路径。
- 只写 `output/`；需要改 `data/` 的能力必须先单独设计确认步骤。
- 新增能力要补 `tests/studio.test.mjs` 的注册表断言和一个无头调用用例。

## 安全与边界

- 文件接口只读项目目录内文件，`..` 越界直接拒绝。
- 渲染在浏览器内完成，不上传数据，不访问外部网络。
- 一个页面只保留一个 3D 舞台实例；切换模型会释放上一个 WebGL 上下文。
- `.blend` 转换依赖本机 Blender（`BLENDER_PATH` 或 PATH），缺失时其他能力不受影响。

## 已知限制

- 工作台不执行需要外部依赖的能力（Python / Blender / Chrome），这些只能走 CLI，进度与产物仍会回流到底栏协同坞。
- 画布的图元层一次最多取 5000 条折线；超出时截断并提示放大查看。
- 标注画布没有房间对象：房间先用标记表达。
- 效果图「几何锁」核验器已就位，但需要固定机位白模底图与效果图都落盘后才有可比对的两张图。

## 验证

```sh
node --test tests/studio.test.mjs             # 注册表、路径守卫、服务、能力无头调用
node src/checks/studio.mjs examples/design-sample/project.json   # 端到端：零整包、五模态、单 WebGL、防挤压、SSE、交付门禁
node src/checks/annotation.mjs                # 标注画布真画墙、保存、清单刷新
space studio --project examples/two-level/project.json --open
```
