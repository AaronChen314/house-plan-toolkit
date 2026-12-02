# 变更记录

## 未发布 — 缺陷修复（底图 / 标注 / DXF）

### 修复

- **底图与构件镜像**：标注画布与平面视图各自在贴图仿射里手写了一个负号，把 y 向下的底图又翻了一次，导致底图和构件成镜像、贴不上。现在两处统一用 `domain/underlay.mjs` 的 `underlayAffine`；新增 `src/checks/underlay.mjs` 做像素级回归（左下必须有红块、右下必须有蓝块，错了即失败）。
- **DXF 外圈尺寸标注全部丢失**：`src/cad/read.py` 对 `DIMENSION` 调 `ezdxf.path.make_path` 会抛异常并被静默跳过。现在按 `defpoint/defpoint2/defpoint3` 与标注角度自己算几何与文字（`actual_measurement` 在实体上常为空），并**不展开匿名块 `*D`**——LibreDWG 转出的多条标注常共用同一个块，按条展开会重复很多遍。
- **底图没有尺寸线和文字**：`src/cad/raster.py` 之前只画折线。现在渲染 `DIMENSION`（尺寸线、45° 建筑标记、数字）、`TEXT/MTEXT/ATTRIB/ATTDEF`（中文用内置 `china-s`），画布外扩留边避免文字被裁，并展开一层块，与 `read.py` 的图元集合对齐。
- **画布上的门点不到、看不到开启弧**：Model 层的门只有两条细线。现在补开启弧、半透明扇区热区与洞口热区，并加 `data-testid="model-door-<id>"`；标注冒烟新增"门有弧、有热区、点得中、能判为无效/删除"的断言。
- **宽推拉门甩出几米长线**：`door` 契约新增 `doorType: swing | sliding | double`。推拉门不再生成 90° 开启端，改记 `slideMm`；`space-model/v1` 的 `openEnd` 改为可空（平开门仍必填），模型校验按门型分支；二维、三维白模与属性面板同步支持。
- **属性面板"看着有值却点不了「指派」"**：切换选中对象时重置类别与依据；按钮按"已指派类别"判断可用性；禁用原因写在按钮旁（先选类别 / 先写依据）。只读图元按 Delete 不再静默，改为提示"可点忽略"。
- **`space skills sync --project project.json` 报 ENOTDIR**：与其他命令统一，传文件时自动取所在目录。
- **`space store` 重复的 `summary`**：删掉被覆盖的那条，帮助文本恢复 `--strict / --json / --limit`。
- **`cad.raster` 的 FutureWarning**：优先 `import pymupdf as fitz`，旧版本回退 `fitz`。

### 变更

- 交付与检查读取门扇几何的地方全部按"`openEnd` 可空"处理：净空检查对推拉门跳过开启扇碰撞，白模按 `slideMm` 平移门扇。


## 未发布 — 设计工作台（M7）

工作台从「看图纸的三个面板」变成一张设计决策台：底图核对、方案推敲、出图交付三个阶段在同一屏里，二维、三维与图纸共用一稿数据，终端与界面同时改同一份项目。

### 新增

- **方案增量为第一类数据**：`design-payload/v1` 只记「这稿改了什么」（墙拆/留/新砌、洞口、房间用途、家具增删移），基线空间数据保持只读；一稿一文件，方案目录与历史版本可回溯。见 [产品与交互架构](docs/design-studio.md)。
- **能力**：`design.patch`（乐观锁写新稿、承重/外墙拆除拦截、内容不变零写盘）、`design.rebase`（底图复测后套用，先 `dryRun` 预演再决定是否剔除失效句柄）、`design.confirm` 增加定稿门禁；`program.check` 支持按方案稿次检查；拆改图、彩平图、交付包按稿次叠加设计增量，打包前过三关硬门禁。
- **CLI**：`space design patch|rebase`、`space program check --scheme --seq`；所有能力执行时写作业进度帧，终端与界面都能看到进行到哪一步。
- **只读聚合与实时流**：`/api/designs`、`/api/design`、`/api/model`、`/api/diff` 与原生 SSE `/api/stream`（作业进度、存储变更、写锁、断线补发），界面跟着终端更新而不用手刷。
- **五区光桌工作台**：顶栏（三阶段）、左栏（底图与方案谱系）、中央舞台（平面 / 三维 / 二三维同屏 / 两稿对比 / 图纸与效果图）、右栏检查器、底部终端协同坞；平面视口带毫米标尺、房间净面积、拆改与家具摆放，三维白模与平面共用一套选中与机位。
- **草稿与定稿分开**：界面改动只落本地草稿，逐笔撤销，存盘才成为新一稿；终端或 AI 同时写入时不覆盖草稿，只提示「你的修改已保留」。
- **合成示例** `examples/design-sample/`：两版房况底图、两个方案、多次稿次与拆改/家具增量，供回归与演示。

### 变更

- **工作台入口改为完整应用**：`space studio` 首屏按项目状态落到「原始房况」或最近方案，`examples/two-level` 这类无设计方案的项目仍先看标注画布。
- **白模场景构建抽成共享模块**：`src/viewers/white-model/scene-builder.mjs` 同时服务离线白模与工作台三维舞台，拆除墙以幽灵体块呈现、新砌墙单独配色。
- **界面文案去术语**：方案/稿次/底图状态一律说人话，不出现 `dataset`、`stale`、`superseded`、`rebase` 等工程词；交付缺项也翻成设计师能直接照做的下一步。

### 修复

- 工作台对比视图两侧曾各自渲染同一份模型、相机互相推动导致死循环；现在左右共用一份相机、各自取对应稿次数据。
- 三维视图在平面/二三维/三维之间切换会重复创建 WebGL 上下文；改为全应用唯一渲染器，切换只搬画布。
- 出图交付看板的缺项曾直接展示服务端原文（含方案 id 与状态枚举）；现在统一映射为大白话提示。

## 未发布 — 标注画布

把「底图描图」升级成一张毫米坐标的画布：坐标不再由 PNG 决定，未识别内容有了清单与去向。

### 新增

- **标注画布**（工作台）：选择 / 画墙（连续、正交、键入长度）/ 柱 / 多边形 / 门 / 窗 / 标记 / 判无效；
  吸附端点、交点、中点、垂足、线上、轴向；拖动端点、撤销重做、草稿本地持久化、快捷键；
  底图降级为可关闭的背景层，没有 PNG 也能标注。见 [标注画布](docs/annotation-canvas.md)。
- **未识别清单**：未标注图元（按邻近聚类）、低置信构件（<0.8）、待确认标记三源合并；定位、批量指派类别、标记解决 / 忽略，处理后可清零。
- **能力**：`annotation.assign`（批量指派，必须带依据）、`annotation.mark`（`MK-n` 状态机）、`annotation.queue`（只读聚合）；
  `annotation.trace` 1.1 支持墙/柱/门/窗/`invalid`/`remove` 与 `replaceHandle`、`dryRun`。
- **CLI**：`space annotation assign|mark|queue`；`space trace save` 自动支持新构件类型；
  `space trace brief` 给出底图像素尺寸与 y 翻转后的换算公式；`space trace review` 覆盖全部构件。
- **几何接口**：`GET /api/geometry?project=…&box=…` 视口取折线（服务端过滤 + 进程内缓存），画布不再整包拉 `source.json`。

### 变更

- **工作台只留三个面板**：去掉按阶段排的能力侧栏、能力表单、计划项与日志面板。图纸导入、识别、三维、出图、交付只在 CLI 里用（`space cap run` / 各域命令），工作台不再假装能执行需要 Python / Blender / Chrome 的任务。新增能力仍会自动出现在 CLI 与 `/api/run`，需要专用面板时单独接。
- **构件类别图例回到画布**：图层面板按 `kinds` 列出颜色、中文名与数量；点一行隐藏/显示同类，悬停一行高亮同类、压暗其余（原来的「构件核对」过滤器）。隐藏只影响显示与拾取，不改数据。
- **没有数据集也能看图纸**：标注画布降级为只读浏览，图元、底图照常显示，点线可在属性里指派构件类别；补画与标记提示先 `space dataset build`。图元索引默认 `output/cad/source.json`，也认老项目的 `output/cad/source/source.json`（`/api/geometry` 增加 `path` 参数）。

### 修复

- **画布打开后看不见图纸**：视图适配后容器尺寸变化时只改了宽高、没保持中心，图纸被拽向左上角并放大；
  同时 LOD 在 20m 宽就切成包围盒，而 cad-source 图元常常没有包围盒字段，结果一条线都不画。现在按中心缩放、
  图元包围盒由 points 现算、LOD 阈值提到 60m。
- **窗口大小变化会缩放图纸**：改为保持 mm/像素不变，只改变可见范围。
- **滚轮缩放一下冲到底**：改为按 deltaY 指数缩放、单次夹住范围、最大只到图纸宽度的 4 倍；
  缩得太远或移出图纸时出现「回到全图」提示，并加了 +/- 与全图按钮。
- **底图与线稿对不上**：图层面板加「底图对齐到图元」，按两者范围中心平移底图（只影响显示）。
- **构件类别只有全显没有全隐**：图例补「全显 / 全隐」两个一键开关。
- **构件与底图上下颠倒**：画布曾把模型坐标当成 y 向上并翻了一次，而 `cad-source` 的 `read.py` 就是 `x=CAD.x、y=-CAD.y`（y 向下），
  结果所有构件上下镜像、底图南北反。现在全链路统一为 **y 向下、不翻 y**；`underlay.origin` 是图片左上角，
  DXF 出底图写 `[minx, -maxy]`。
- **重建数据集抹掉人工构件**：`dataset.build` 现在重放 `dataset.traces[].items`，
  并保留仍成立的人工假设（例如描图默认门高）。
- **描图构件无法确认**：`annotation.confirm` 的 `objectExists` 现在认模型里的墙/柱/门/窗。
- **宿主绕过能力写盘**：`POST /api/components` 改为转调 `annotation.assign`，支持批量。
- 画布容器在布局变化时短暂塌缩到 1px 会把视图放大几百倍；现在忽略异常尺寸，
  并给画布的顶层区域加稳定 key，消息出现时不再重建画布 DOM。

## 0.8.0-rc.1 — 2026-11-26

识别交给 AI，CLI 只做格式、契约与存盘；构件类别与颜色改为项目数据 + 技能知识。

### 变更

- **CLI 不再做识别**：移除 `cad.vector` 能力与 `src/domain/cadvec.mjs`（平行双线、实心填充、断口弧）。
  真实图纸证明规则适用面窄（结构图只认出 2 面墙、方案图直接拒绝），识别归 AI，人工兜底。
  `cadvec`、`cadsplit`、`analyze`、`wallfit`、`wallaudit`、`doorcheck` 从 `space run` 清单移出，
  脚本留在 `src/legacy/scripts/` 作参考。能力数 26 → 25。
- **构件类别与颜色不再是脚本里的规则表**：删掉 `src/contracts/cad-colors.mjs`（ACI 表、图层名正则、
  `classifyEntity` 置信度分层全部移除）。类别、颜色、判定依据写在项目的 `data/cad/components.json`
  （`cad-components/v1` 的 `kinds`）里，由人/AI 按 `docs/cad-conventions.md` 填写；代码只校验
  「kind 在 kinds 里、id 在图元索引里」。studio 没有标注就显示「未标注」，不从图层名猜构件。

### 新增

- **构件标注层** `cad-components/v1`：`kinds`（label/color/basis/group）+ `assignments`（id → kind、
  provenance、confidence、basis）。CLI `space components import|list|kinds|set|clear`；
  旧项目的 `{kind: {label, color, sourceIds[]}}` 能直接导入，认不出的 id 逐条报告。
  工作台「构件核对」按 kinds 上色与过滤，点线看依据并可当场改判（写回权威数据）。
- **AI 识别交接**：`space trace brief` 出任务单（底图路径、mmPerPx、原点、已有实体、items 形状），
  `space trace save --dry-run` 只校验不写盘，`--provenance ai` 批量标记来源。
- **工作台「数据预览」**：打开项目即显示模型里的墙/门/窗（只读），虚线=AI、点线=历史来源、红点=低置信度；
  「构件核对」显示逐条构件类型。
- **PDF / 图片 / DXF 转底图**：`cad.raster` 写 `output/cad/underlay.png` 与 `underlay.json`（mmPerPx、原点）。
- **DWG 转 DXF**：`cad.convert`，优先 ODA File Converter，备选 LibreDWG `dwg2dxf`；转换在 `.space/tmp/` 内、`cwd` 隔离。
- **插件与全局索引**：`space plugin list`、`space index global sync|list`。

### 修复

- **图元索引把图库当成平面图**：真实户型图里匿名块 `*U`（3416×1866mm 塞了 1317 个图元，还自我引用 28 层）
  被整块展开，产生了「家具 913 / 门 342」的假数据。现在大块（>500 图元）只记引用、按块名判环；
  同一份图从 1845 图元降到 557 条，`truncated=false`。
- 解析器前几版在「全展开」与「不展开」之间摆动，都会丢东西：最终默认展开顶层块（深度 1、总量 ≤2 万），
  `--no-blocks` 可关闭；解析缓存版本升到 3。
- `read.py` 尾部 argparse 缩进错误让 `--blocks` 静默失效。
- 底图线宽 0.3pt 在 4mm/像素下几乎不可见，改为 1.0pt。
- 工作台底图优先取 `output/cad/underlay.*`，不再把三维效果图当底图；模型/底图元数据只在文件存在时才请求。

## 0.7.1 — 2026-11-25

0.7.0 的 Release 流程在 Windows 上失败（tag 已推送但没生成 Release 产物），这一版修掉跨平台测试问题，是第一个可用的发布包。

### 修复

- **Windows 路径**：测试里用 `new URL(...).pathname` 取本地路径，Windows 得到 `/D:/a/...`，再 `path.resolve` 拼成 `D:\D:\a\...`；改用 `fileURLToPath`。
- **Windows 文件句柄**：删除索引文件或整个 `.space/` 前先 `closeReadHandles()`——数据库句柄未关时 Windows 报 `EPERM`/`EBUSY`。
- **假 Python**：测试里的 sh 脚本在 Windows 不可执行；改用 `process.execPath`（执行 `.py` 必然非零退出，效果等价）。
- **测试不再依赖本地构建产物**：「项目概览」断言 `output/` 下必须有文件，但 `output/` 在 gitignore 里，干净克隆时不存在；改为只校验路径形态，存在时才断言。
- **性能断言分层**：单测里「解析缓存命中 < 50ms」在共享 runner 上会假红，单测放宽为 500ms（只防没走缓存），真实 50ms 门槛仍由 `npm run bench:index` 独占进程卡。

### 验证

- CI：macOS + Windows × Node 22/24 全绿，macOS 浏览器冒烟通过。
- 本地 `npm test` 232 项、`npm run verify`、`npm run verify:browser` 通过。


## 0.7.0 — 2026-11-25

### 新增

- 能力插件：`space-plugin/v1` 清单（`plugin.json` + 入口 `.mjs`），两个来源（项目 `plugins/`、`~/.config/house-plan/plugins/`），默认关闭、`SPACE_PLUGINS=1` 开启。加载后走同一注册表：`space cap`、`space capabilities`、工作台侧边栏自动出现，工作台按钮标 `⊕`。
- 只读全局索引：`~/.cache/house-plan/index.sqlite`（`SPACE_GLOBAL_INDEX` 可重定向），只存项目 id、名称、路径、各类计数与工具版本，不存几何；`space index global sync|list|stat`。
- `space plugin list|dirs`；`space doctor` 增加「能力插件」「全局索引」两项。

### 契约

- `src/contracts/plugins.mjs`：清单字段、id / 版本 / 入口越界校验、`pluginsEnabled`、插件 id 不得覆盖内置或计划项。
- `src/contracts/global-index.mjs`：记录字段、`FORBIDDEN_FIELDS`（geom / geometry / points / polygon / footprint / content / model 一律拒绝）、查询串归一化。

### 修复（收尾三笔账）

- `src/checks/layout.mjs` W005 的修复建议原来指向不存在的 `space upgrade`，改为「重新运行 space lock」。
- 索引的 Node 门槛收成一个常量 `INDEX_NODE_MIN`（`src/indexer/db.mjs`），`space version` 输出 `requirements: {toolkit: '>=20', index: '>=22.5.0'}`，`doctor` 与报错信息都引用它——不再出现「engines 说 20、索引要 22.5」的说法不一致。
- 新增 `node src/checks/bundle.mjs <project.json> [包名]`：起本地只读服务打开包内 `index.html`，并用 `file://` 打开单文件快照，断言零外部请求、清单页行数与条目一致、包内逐文件哈希与清单一致。M4 的「交付包在无本机环境的机器上能打开」由结构成立变为实测。

### 验收

- `npm test` 232 项全绿（新增插件 5、全局索引 4）。
- 插件：默认关闭时看不到；开启后加载、执行、`--check` 通过；覆盖内置 id 或坏清单被拒且不影响其他插件；关闭后彻底移除。
- 全局索引：同一项目重复同步是更新而不是新增；表结构里没有任何几何列；`list` 不需要 `--project`；索引落在项目之外，项目 `store verify` 不受影响。
- 离线验收：`PASS bundle offline · 7 个文件 · 清单页零外部请求 · 快照 file:// 打开零网络`。

### M4 渲染与交付

#### 新增

- `src/contracts/rendering.mjs`：渲染记录（`space-render/v1`）、固定机位、基础图/风格图分离、交付包清单（`space-bundle/v1`）、只读快照（`space-snapshot/v1`）、写权限守卫。
- `src/domain/colorplan.mjs`：确定性彩平（固定图层顺序、鞋带公式算面积、文字全部来自数据）。
- `src/domain/bundle.mjs`：交付包条目归位、离线清单页、单文件快照 HTML（内嵌 JSON 安全转义）。
- `src/domain/rendering.mjs`：机位指纹、条目排序去重、包完整性判定、风格参数校验。
- 能力：`render.colorplan`、`bundle.export`、`deliver.snapshot`。
- CLI：`space render colorplan`、`space bundle export`、`space deliver snapshot`。

#### 验收

- `npm test` 217 项全绿（新增渲染契约 7、彩平 8、交付包 9、端到端 4）。
- 同输入彩平两次字节一致；两个交付包的条目与哈希一致。
- 交付包逐文件哈希与源一致；快照哈希清单包含设计版本哈希。
- 渲染与交付过程中 `data/` 一个字节未变（写权限守卫）。
- `render.interior` 按未知能力拒绝，`space render interior` 提示「只有契约」。

#### 已知缺口

- `render.interior` 未实现：需要栅格渲染器，契约与风格分层已就绪。

### 能力门面

#### 新增

- 计划中能力登记 `PLANNED_CAPABILITIES`（`doc.mep`、`doc.furniture`、`render.interior`）：只有契约与 `blockedBy`，不带实现；`validatePlanned` 卡住「计划项带实现」「缺阻塞原因」「id 重复」。
- CLI 通用门面 `space cap list|show|run`：参数由契约生成（number / boolean / 文本），契约外参数直接报错；未实现能力按 `E_EXEC_NOT_IMPLEMENTED` 拒绝并带出阻塞原因。
- 工作台门面：侧边栏显示计划中能力（置灰 + 「·」），点进去只有说明与阻塞原因，不渲染执行按钮；`/api/capabilities` 同时返回 `planned`。
- 新错误码 `E_EXEC_NOT_IMPLEMENTED`（执行类）：区分「没登记」与「登记了但没实现」。

#### 变更

- `space capabilities` 输出改为 `{implemented, planned}`（原来是能力数组）；`--check` 同时校验两份登记。
- `runCapability` 与工作台运行接口对计划项返回同一条可读错误，两端说法一致。

#### 验收

- `npm test` 223 项全绿（新增门面 6 项）。
- 每条计划项在 CLI（`cap list` / `cap show`）与工作台（`/api/capabilities`）上都可达，且都不可执行。
- 已实现的 22 个能力全部能从 `space cap run` 走通参数解析。

### 开发准备

#### 新增

- `docs/contributing.md`：开工说明书——环境要求、分层落点、加能力/命令/契约的步骤、验证循环、十条红线与提交前检查。
- `npm run verify`：一条命令跑快速门禁（232 项测试 + 能力契约 + 目录规范 + 技能包 + 发布边界，约 7 秒）。
- `npm run verify:browser`：浏览器冒烟（白模 + 工作台，需 Chrome）。
- `.githooks/pre-commit`：可选启用（`git config core.hooksPath .githooks`），提交前只跑 `npm test`；已加入发布白名单。

#### 修复

- `verify:public` 现在会自动读取 `~/.config/house-plan/denylist.txt`（之前只在显式传 `--denylist` 或设 `SPACE_DENYLIST` 时才生效，与 README 说法不一致）。

### 协作准备

#### 新增

- `.gitattributes`：文本统一 LF、二进制按字节保存。`skills/.bundle.json` 记录 22 个文档的哈希，行尾漂移会让 `skills:check` 与 `store verify` 在 Windows 上误报。
- `.github/ISSUE_TEMPLATE/`：`bug`、`feature`、`test-feedback` 三个模板。bug 强制填版本 / 平台 / `space doctor` / 复现命令；feature 强制填「落在哪一层」与「契约影响」；test-feedback 强制填 tag 与 `.skills-version`。
- `.github/workflows/verify.yml`：macOS + Windows × Node 22/24 跑 `npm run verify`；macOS 单独跑浏览器冒烟。
- `docs/release.md`：版本规则、发版前必跑项、tag 与预发布（`-rc.N`）流程、测试机隔离安装、回滚约定。
- 分支模型：`develop` 集成、`main` 只收 PR、tag 只从 `main` 打；CI 现在也覆盖 `develop`，并新增 `.githooks/pre-push` 在推送前跑 `npm run verify`。冲突规则与「生成物不手解」写进 `docs/contributing.md`。
- `.github/workflows/release.yml`：打 tag 自动发版——校验 tag 与 `package.json` 版本一致、跑门禁、`npm pack`、干净前缀试装（`space version` / `capabilities --check` / `skills check`），最后用 `gh` 建 Release 并附 tarball；带 `-` 的 tag 自动标 prerelease。测试机改从 Release 附件安装，不 clone 仓库。

#### 修复

- `tests/store.test.mjs` 的「目录不可写」用例原来依赖 `chmod`，在 Windows 上不生效会假红；改为跨平台的「目标是目录」失败注入，POSIX 下额外保留 chmod 用例。

### 文档

- README 重写：版本到 0.7.0、Node 门槛（索引需 22.5+）、按阶段重排的命令表、目录与项目侧约定同步到数据集/设计版本/交付目录。
- `docs/project-layout.md` 补齐 `data/datasets`、`data/designs`、`output/{cad,doc,render,bundle,snapshot}`、`.space/`、`plugins/` 与写入边界表。
- `schemas/README.md` 从「四种接口」扩为分组总表（17 份 schema），修好指向 `docs/design-sync-manifest.md` 的错误相对链接。
- `docs/public-surface.md` 样例白名单与真实 manifest 对齐，补 P006/P007，说明运行时目录不在发布面内。
- `docs/studio.md` 能力表按五个阶段重写，补三个专用面板与计划中能力的展示方式；新增能力的示例改成当前契约字段。
- `docs/architecture.md` 新增「实现状态（0.7.0）」，标出 L4 运行时只有契约与锁。
- `docs/roadmap.md` 删除 M3/M4 重复的「原计划」块，起点改为留档并指向当前进度。
- `docs/usage.md` 修正技能数量、Node 门槛与家具资产描述。

### 未完成清单（截至 0.7.0）

- `doc.mep`：卡在数据契约——`space-model/v1` 没有点位（插座 / 水位 / 回路）。
- `doc.furniture`：卡在 `detail`（层板 / 抽屉 / 挂衣区）字段约定；轮廓与柜顶有效顶面已能算。
- `render.interior`：卡在渲染器选型（Blender / three 离屏），不属于确定性 SVG 链。
- 存储实现切换：按 roadmap 条件搁置——等真正出现多人并发需求再评估。
- 现有项目迁移：属使用者项目目录，仓库内不涉及。

## 0.6.0 — 2026-11-25

M3 按计划只做「契约接口 + 一种图打通」，水电图与定制家具图留在契约里，缺口写在下方。

### 新增

- `src/contracts/documents.mjs`：图面数据（`space-sheet/v1`）、交付物记录（`space-doc/v1`）、交付清单（`space-doc-manifest/v1`）三份契约，图层规范（顺序 / 颜色 / 线宽 / 虚线）、每种图的图层白名单、图种登记（`implemented` 判据）。
- `src/domain/sheet.mjs`：确定性 SVG 渲染（图层分组、固定数字格式、XML 转义、无时间戳）。
- `src/domain/sheet-projection.mjs`：模型毫米 → 图纸毫米的投影，比例阶梯与越界检查。
- `src/domain/demolition.mjs`：模型 → 拆改图图面数据（保留 / 拆除 / 新建 / 门窗 + 尺寸 + 统计说明）。
- `src/domain/documents.mjs`：失效判定、清单合并、摘要。
- `src/store/documents.mjs`：交付清单读写（键排序保证字节稳定）与产物登记。
- 能力：`doc.wall-demolition`、`doc.check`、`doc.list`。
- CLI：`space doc render|check|list`。

### 变更

- 工作台按契约的 `type` 转换参数（number / boolean），不再把数字当字符串发给能力。
- `space version` 的 schema 列表改为从契约派生，避免漏登记。

### 验收

- `npm test` 189 项全绿（新增契约 7、拆改数据 10、渲染 10、投影 6、端到端 6）。
- 同一设计版本重复生成：产物哈希一致；第二次不重写文件（`unchanged`）。
- 模型变化后 `space doc check` 标待复核并写明原因；直接重出被 `E_DATA_RULE` 拒绝，`force` 才覆盖。
- 交付清单可回答「基于哪版数据、哪版设计、哪些确认值」。

### 已知缺口（M3 未完）

- `doc.mep`：`space-model/v1` 里没有点位概念（插座 / 水位 / 回路），需要先扩数据契约再出图。
- `doc.furniture`：柜体轮廓、高度、柜顶有效顶面数据齐全，缺 `detail`（层板 / 抽屉 / 挂衣区）的字段约定。
- 两者都已拒绝调用（`E_EXEC_UNKNOWN_CAPABILITY`），`space doc list` 会明确标注「只有契约与图层规范，未出图」。

## 0.5.0 — 2026-11-25

### 新增

- `src/contracts/graph.mjs`：推导图契约。七种节点类型、三种关系（派生 / 版本 / 复制）、四种状态与状态机、派生矩阵与复制矩阵、权威文件路径（`datasetFile` / `designVersionFile`）、`validateGraph()`。
- `src/domain/graph.mjs`：`impactOf` / `planStale` / `staleAfterChange` / `upstreamOf` 纯函数。
- `tests/graph.test.mjs`：12 项。含「校正只影响引用了该数据集的版本」与「一千节点影响分析 < 5ms」。
- `src/contracts/datasets.mjs`：数据集、设计方案、设计版本三种文件的形状与校验；`space-dataset/v1` 等三条 schema 登记。
- `src/store/graph.mjs`：推导图的索引投影（唯一写入入口）。`syncGraph` / `readGraph` / `projectFromFiles` / `markStaleProjection`；一次同步一条汇总事件。
- 能力：`dataset.build` / `dataset.diff` / `dataset.correct`（`src/capabilities/data.mjs`），`design.create|version|fork|confirm|stale`（`design.mjs`），`program.check`（`program.mjs`）。
- `src/domain/checks.mjs`：拆改可行性、门窗净宽与开启、动线宽度的纯函数检查。
- CLI：`space dataset build|diff|correct`、`space design create|version|fork|confirm|stale`、`space program check`、`space graph sync|show|stale`。
- `tests/m2.test.mjs`：跨 lane 集成用例——数据集→设计→图投影→校正预演，以及 CLI 全链路。

### 决定

- **`markStale` 写文件，不写索引**。数据集与设计版本的状态写在 `data/` 下的权威文件里；索引的 `node.status` 只是投影，删索引不会抹掉「待复核」结论。
- 版本不是边：版本链只记在 `node_version(parent_seq)`，`canEdge(…, 'version')` 直接拒绝。
- 复制只允许设计之间，且不传播失效。
- **节点状态取「最新版本」**：数据集看 `dataset.json.status`，设计看最大 `seq` 的版本状态。`graph show` / `graph stale` 会先从 `data/` 刷新投影再下结论。
- 图投影写入只有一个入口 `src/store/graph.mjs`；能力层只改文件。

### 验收

- `npm test` 146 项全绿。0.4.0 之后新增 44 项：图投影 10、数据集 7、设计 6、规则 15、跨 lane 集成 6（图契约 12 项在 0.4.0 前已落地）。
- 「校正后只有引用该数据集的设计被标待复核、复制出的方案不受影响」由集成用例覆盖。
- 真实示例 `examples/two-level` 跑 `space program check`：0 error / 0 warning。

### 修复

- **写权威数据后自动刷新推导图投影**：`runCapability` 在 `sideEffects` 含 `write:data` 的能力成功后调用 `projectFromFiles`，能力结果带 `graph: {nodes, edges, forks}`，CLI 不要求再手动 `space graph sync`。投影是派生数据，刷新失败只记日志、不影响能力成功。
- **`dataset.build` 重建保留确认记录**：`confirmations` 与 `corrections` 不再被重新解析抹掉；来源未变时状态保持不变、产物字节稳定；来源变化时只把 `confirmed` 降为 `stale` 并在摘要里提示，同时报告「确认记录指向的构件已不存在」的数量。

### M2 收尾

#### 新增

- `annotation.confirm`：逐项确认（值 / 判为无效），必须写依据，记录时间与确认人；覆盖时保留 `previous` 历史；同内容重复确认不写盘。
- 设计版本 `uses`：声明该版本用到的构件 handle；`design.create --uses H1,H2`，`design.version` 未显式给时继承上一版本。
- 构件级影响：`dataset.correct` 的复核清单从「数据集节点」细化到「哪个版本用到变化的那个 handle」，且权威来自文件，不依赖索引。
- 工作台「确认清单」面板：逐项确认、判为无效，显示依据与时间；没有数据集时给出可执行提示。

#### 变更

- `dataset.correct` 的 `review` 结构：`suggested` 带 `matched`/`reason`（`touches-changed` / `depends-on-dataset`）、`untouched`、`changedHandles`、`downstream`（下游产物，索引缺失时显式降级）。
- 契约：`validateDataset` 要求每条确认必须带 `basis`；`invalid: true` 的确认可以不写值。`validateDesignVersion` 校验 `uses`。

#### 验收

- `npm test` 150 项全绿（新增确认 2 项、构件级影响 2 项、版本继承 1 项）。
- 端到端：`dataset build` → `annotation confirm` → `annotation list` 显示「已确认 1 条 · 待确认 3 条」；工作台面板显示状态行。
- 构件级：`uses: ['H1']` 的方案在 H1 变化时进复核清单，`uses: ['H2']` 的不受影响。

## 0.4.0 — 2026-11-25

### M1 几何索引与视口取数

#### 新增

- `src/indexer/`：SQLite 索引内核。schema（节点、边、版本、复制、实体、包围盒 rtree、事件、meta）、批量写入、包围盒查询、图层清单、索引摘要。
- `src/contracts/index-query.mjs`：查询契约（包围盒、图层/类型白名单、游标分页、可选总数）。
- 解析缓存：键为源文件哈希 + 解析器标识与版本 + 参数；命中直接读缓存，不重跑解析。
- `space index rebuild|stat|query|layers`：可从 `cad-source/v1` 产物建库（不解析），或从 DXF 解析后建库。
- `npm run bench:index`：五万合成图元的验收基准，未达标退出码 1（缓存命中 15ms、5000 条查询 p50 3.99ms、删索引后重建不重新解析）。
- `cad.inspect` 先查解析缓存，命中时完全不启动 Python，产物仍经存储登记。
- 工作台视口取数：`/api/index` 给摘要，`/api/entities` 按包围盒分页返回图元；新增「几何索引」面板，拖拽/滚轮换视口、按页加载。
- `node src/checks/studio.mjs <project.json>`：浏览器冒烟，断言首屏不请求整包 JSON、视口请求带包围盒、窄屏无横向滚动。
- `node` 表的最小数据集登记（`kind=dataset`），为 M2 的校正与设计留挂点。
- `space doctor` 增加「几何索引」检查；`node:sqlite` 不可用时索引命令返回 `available: false`，其余能力退回每次解析。

#### 变更

- 索引是派生存储（`store.derived('index')`）：整表重建而非逐行删除，重建时间从 541ms 降到 ~290ms；每次重建只写一条汇总事件。
- 读路径复用数据库句柄（按 mtime/size/inode 失效），工作台连续取视口不再每次开库。

#### 验收

- `npm test` 90 项全绿。
- `npm run bench:index` 达标。
- 索引不进文件登记，`space store verify` 不受影响。
- 工作台：两万图元项目首屏只取一页视口数据，整包 JSON 请求 0 次（`node src/checks/studio.mjs`）。

### M0 契约与存储骨架（已完成）

详见 [docs/storage.md](docs/storage.md)。

#### 新增

- `src/contracts/`：错误码表（四类前缀）、数据 schema 登记表、能力契约字段与校验、存储接口签名与不变量、CLI / 工作台 / worker 传输格式。
- `src/store/`：唯一写入入口。原子写（临时文件 + fsync + 改名）、基准哈希乐观锁、事件日志（每次写入与每次操作各一条）、artifact 内容寻址、项目写锁、`verify` / `rebuild`。
- `src/domain/`：几何、竖向关系、模型校验、尺寸校验下沉为纯函数；`src/space/*` 保留为兼容出口，视图与测试的引用路径不变。
- `space store verify|rebuild|events|stat`：核对登记、重建登记、导出事件日志、查看存储摘要。
- `space capabilities --check`：能力契约 lint。
- `docs/storage.md`：契约、存储、写入纪律与检查方式。
- 派生存储契约 `store.derived('index' | 'cache')`：SQLite 索引与解析缓存自己管文件，存储层管位置、项目锁与一条汇总事件；为 M1 预留，避免索引层另开发一套写法。

#### 变更

- CLI 改为命令表驱动：`bin/space.mjs` 只做分发，命令在 `src/cli/commands/` 按域分文件，帮助文本由注册表生成，未识别参数不再静默忽略。新增命令是纯追加，不再改同一段分支。
- 能力注册表按域拆分：`src/capabilities/{context,source,model}.mjs`，`index.mjs` 只做聚合，为 M2/M3 新增能力留出无冲突的落点。
- 能力注册表补齐契约字段（版本、输入输出、副作用、环境依赖、幂等性、错误码），`space capabilities` 输出随之扩展。
- 所有能力写入改经存储层：`cad.inspect` 与 `model.convert` 先写 `.space/tmp/`，再由存储搬进项目；`build.viewer` 的每个产物都登记并留事件。
- `space init`、`space lock`、`space skills`、家具资产脚本改用存储层的原子写入；新项目骨架逐文件登记。
- `space build --out` 必须落在项目内，否则按 `E_STORE_PATH` 拒绝。
- 权威数据修改需要 `baseHash` 与显式确认，哈希不一致直接拒绝。

#### 验收

- `npm test` 71 项全绿（原有 45 项不变，新增契约 7 项、存储 12 项、构建 4 项、CLI 3 项）。
- 静态扫描：除原子写入原语与两个浏览器冒烟脚本外，`src/`、`bin/` 无 `writeFileSync` / `appendFileSync` / `createWriteStream`；`src/domain/` 无 IO 依赖。
- 同一空间数据两次构建产物字节一致；示例数据产物（`model.json`、`validation.json`、构建报告）与重构前字节相同。
- `白模.html` 哈希因压缩器标识符重排变化，页面数据、体积与浏览器冒烟结果不变。

## 0.3.2 — 2026-11-24

### 文档

- 新增 `docs/architecture.md`：L0–L6 分层职责、三种数据关系、存储模型、写入纪律、决策记录。
- 新增 `docs/roadmap.md`：M0–M5 实现计划、验收指标、现有项目迁移安排。
- README 与 AGENTS.md 增加架构摘要与文档入口。

## 0.3.1 — 2026-11-23

### 修复

- 工作台构建用例改用临时项目，不再与并行用例共用示例 `output/`，消除偶发失败。

## 0.3.0 — 2026-11-23

### 新增

- `space studio`：随包发布的本地工作台。按阶段组织能力，所有项目共用；前端由 esbuild 在启动时打包。
- 能力注册表 `src/capabilities/`：`cad.inspect`、`cad.preview`、`model.validate`、`build.viewer`、`model.preview`、`model.convert`；CLI 与工作台调用同一实现。
- 3D 舞台 `src/studio/views/model3d.js`：GLB/GLTF/FBX/OBJ 预览、尺度与三角面统计、线框、动画播放、自动取景与资源释放。
- `space model convert`：调用本机 Blender 将 `.blend` 导出为 GLB。
- `space capabilities`：输出能力注册表，供脚本与界面共用。
- `space doctor` 增加 Blender 检测。

### 变更

- 新增运行时依赖 `preact`（工作台界面）；`three` 同时服务户型白模与外部模型预览。

### 限制

- 压缩模型（Draco/KTX2/MeshOpt）尚未接入解码器。
- 工作台不做数据编辑，仍以 CLI 与文件为准；写入仅限 `output/`。

## 0.2.0 — 2026-11-23

首个可作为独立工具安装的版本。

### 新增

- `space` 命令：`init`、`lock`、`lint`、`doctor`、`setup`、`skills build|check|sync|list`、`verify-public`。
- 技能自包含：每份技能带 `references/`，由 `docs/` 单一源生成；`skills:check` 校验一致性与链接。
- 目录规范校验（E001–E008 / W001–W008）与项目骨架模板；`space init` 生成即合规。
- 公开发布审计（P000–P007）：白名单、禁止类型、绝对路径、私有词表、二进制许可与哈希、历史提交。
- 版本锁 `space.lock.json`：工具版本、schema、布局版本、数据指纹。

### 变更

- 目录重组为 `bin/`、`src/`、`schemas/`、`skills/`、`docs/`、`templates/`、`examples/`、`tests/`。
- 依赖分层：`three`、`esbuild` 为必需；`puppeteer-core`、`@gltf-transform/*`、`sharp` 改为可选，缺失时 `space doctor` 说明降级范围。
- 公共家具资产改名，去掉具体项目痕迹；项目专用资产不再进入公共包。
- 示例项目改为完全合规：数据放 `data/`、输出在项目内 `output/`、含 `source/manifest.json` 与版本锁。

### 移除

- 根目录兼容层 `scripts/`、`assets/`、旧 `README.md` 与 `SKILL.md`；早期脚本统一在 `src/legacy/`，通过 `space run` 调用。
- 示例截图与第三方户型截图不再随包发布。

### 兼容

- 数据格式仍为 `space-project/v1`、`space-model/v1`、`design-sync/v1`；0.1.x 的项目可直接被 0.2 读取。
- 项目配置里的 `output` 必须位于项目内 `output/`，旧配置需按 `space lint` 提示迁移。
