# 本地工作台

`space studio` 启动随包发布的前端应用。所有项目共用同一套界面与组件，项目只提供数据；工作台不生成项目级 HTML，也不复制前端代码。

```sh
space studio --project my-house/project.json --open
```

只绑定 `127.0.0.1`，默认随机端口；`--port` 可固定端口。前端资源由 esbuild 在启动时打包，无需额外构建步骤。

## 界面：三个面板

工作台不做「能力浏览器」：能力表单、阶段侧栏和计划项都去掉了，只保留真正在浏览器里能完成、并且有冒烟覆盖的三件事：

- **标注画布**（默认）：一张毫米坐标的画布，底图只是可选背景。工具：选择 / 画墙（连续、正交、键入长度）/ 柱 / 多边形 / 门 / 窗 / 标记 / 判无效；吸附端点、交点、中点、垂足、轴向；右侧抽屉是属性、未识别清单与图层。图层里有一份构件类别图例：颜色、中文名、数量。点一行隐藏/显示同类图元，悬停一行把同类高亮、其余压暗——这是「构件核对」的替代。底图可开关、调透明度；底图与线稿对不上时点「底图对齐到图元」（只影响显示，不改项目数据）。草稿存本地，保存才写项目。
  没有数据集时进入**只读浏览**：照样画底图与图元，点线可在「属性」里指派构件类别；补画与标记会提示先运行 `space dataset build`。
- **确认清单**：逐项确认数据集里的假设值，必须写依据，可判为无效。
- **几何索引**：按视口分页取图元（`/api/entities`），没建索引时给出重建命令。

画布的图元几何走 `GET /api/geometry?project=…&path=…&box=…`（服务端视口过滤 + 进程内缓存），
不会整包加载 `output/cad/source.json`；`path` 可指向 `output/cad/source.json` 或老项目的 `output/cad/source/source.json`。构件改判统一走 `annotation.assign`，宿主不再自己写盘。

图纸导入、识别、三维、出图、交付这些能力仍然存在，但**只在 CLI 里用**：

```sh
space cap list                # 已实现 + 计划中，带参数与副作用
space cap run cad.inspect --project p --dxf source/drawings/plan.dxf
space dataset build --project p --source output/cad/source.json --id d1 --confirm
space build --project p --viewer drawing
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

- 工作台不执行需要外部依赖的能力（Python / Blender / Chrome），这些只能走 CLI。
- 画布的图元层一次最多取 5000 条折线；超出时截断并提示放大查看。
- 标注画布没有房间对象：房间先用标记表达。

## 验证

```sh
node --test tests/studio.test.mjs     # 注册表、路径守卫、服务、能力无头调用
space studio --project examples/two-level/project.json --open
```
