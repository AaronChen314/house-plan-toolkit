# 开发与调试

面向在这个仓库里改代码的人或 agent。开工前先读本页，再按 [AGENTS.md](../AGENTS.md) 找具体任务的入口文档。

## 环境

| 需要 | 说明 |
|---|---|
| Node.js **22.5+** | 几何索引依赖 `node:sqlite`；20–22.4 能跑但索引降级（`space doctor` 会提示） |
| Python 3.10+ | DXF 解析、几何校验、打包；依赖见 `requirements.txt` |
| Chrome / Chromium | 只有浏览器冒烟检查需要（`src/checks/*.mjs`） |
| 私有词表（可选） | `~/.config/house-plan/denylist.txt` 或 `SPACE_DENYLIST`；没有时 `verify:public` 只做结构检查 |

```sh
npm ci
space setup --project .        # 在仓库内建 .space/venv 并装 Python 依赖
space doctor                   # 逐项确认：Node / Python / 依赖 / 浏览器 / 索引 / 技能包
```

`space doctor` 的「阻塞项」通常只有两类：Python 依赖缺、或 Node 版本不够跑索引。

## 分层与改动落点

依赖单向：契约 → 领域 → 存储 → 能力 → 宿主。改之前先判断落在哪一层。

| 要改什么 | 放哪里 |
|---|---|
| 错误码、schema 登记、能力字段、接口签名 | `src/contracts/` |
| 几何、竖向、规则、差异、图面渲染 | `src/domain/`（纯函数，禁 IO） |
| 读写文件、事件、原子写 | `src/store/`、`src/indexer/` |
| 一个新操作 | `src/capabilities/<域>.mjs` |
| 命令、参数、输出 | `src/cli/commands/` + `src/cli/registry.mjs` |
| 工作台前端与服务端 BFF | `src/studio/app/`（`core / shell / modes / canvas2d / views / canvas`）、`src/server/studio/` |

## 加一个能力

1. 在对应的域文件里追加一个对象（`source` / `model` / `data` / `design` / `program` / `documents` / `render` / `bundle`）。
2. 补齐契约字段：`id`（`域.动词`）、`version`、`stage`、`title`、`description`、`params`、`inputs`、`outputs`、`sideEffects`、`requires`、`idempotent`、`errors`（只能引用 `src/contracts/errors.mjs` 已登记的码）。
3. 在 `src/capabilities/index.mjs` 的数组里加一行展开。
4. 写测试：直接 `import` 该文件的 `capabilities`，用 `createContext` + `store.scope(id)` 调用 `run`。
5. 跑 `space capabilities --check` 和 `npm test`。CLI（`space cap run`）与工作台会自动出现，不需要另写界面。

只有契约、还没实现的，登记到 `PLANNED_CAPABILITIES`（`src/contracts/capability.mjs`）：**不能带 `run`**，必须有 `blockedBy`；两端会置灰并拒绝执行。

## 加一条命令

新建或追加 `src/cli/commands/<域>.mjs`，导出 `{name, group, usage, summary, run(args, {print, error, root})}`，在 `src/cli/registry.mjs` 加 import 与展开项。帮助文本自动生成；`--project` 之类的参数用 `args.take()`，未识别的参数要让调用方看见（默认会报错，透传命令标 `forward: true`）。

## 加一份契约

`src/contracts/<域>.mjs` 导出：schema id、构造函数、校验器（返回问题数组，不抛）、必要常量；在 `schemas.mjs` 登记 schema id。契约测试放 `tests/contracts.test.mjs` 或同域测试文件。

## 验证

按场景分层跑，**日常开发与提交不要求跑完整验证或重型 benchmark**：

```sh
node --test tests/store.test.mjs   # 1) 日常开发/本地提交：只跑改动相关的单测（最快）
npm run verify                     # 2) 推共享分支/PR 门禁：单测 + 契约 + 目录 + 技能 + 发布边界（约 8 秒）
npm run bench                      # 3) 重型性能基准汇总：仅在明确指令或发版前独占进程执行
npm run verify:browser             # 4) 浏览器冒烟（需要 Chrome）：仅在明确指令或发版前执行
```

单项：

```sh
npm test                                   # 全量单测（不含 benchmark）
npm run bench:index                        # 仅跑五万图元索引基准（仅明确指令或发版前）
space lint --project examples/two-level/project.json
space capabilities --check
node src/checks/bundle.mjs <project.json> <包名>   # 交付包离线打开（需要该项目有数据集与设计版本）
```

## 红线（会被测试拦下来）

1. **项目写入只经 `ctx.store`**。`src`、`bin` 里出现 `writeFileSync` / `appendFileSync` / `createWriteStream` 会被 `tests/store.test.mjs` 的静态扫描判红（豁免只有 `src/store/atomic.mjs` 与两个浏览器冒烟脚本）。
2. **领域层无 IO**。`src/domain/**` 不许 `import 'node:…'`、`fs`、`process`。
3. **外部进程只写临时目录**。Python / Blender 写到 `.space/tmp/` 或系统临时目录，产物由 `store.ingest` 搬进项目。
4. **权威数据要带基准哈希**。`writeData(rel, content, {baseHash, confirm: true})`；新建传 `baseHash: null`，冲突即 `E_STORE_CONFLICT`，不静默覆盖。
5. **产物必须确定**。渲染、施工图、快照里不要写时间戳、随机数或本机路径，否则确定性测试会红。
6. **生成物不能当输入**。`output/` 下的东西不能被任何能力读作数据源（`assertSourceNotGenerated`）。
7. **计划项不能带实现**，id 不得与已实现能力重名。
8. **`verify:public` 只扫 git 跟踪的文件**。新增文件先 `git add` 才进检查——曾因此漏掉测试里的本机绝对路径。
9. **测试用 `os.tmpdir()` 临时项目**，不要读写 `examples/`（并发用例会互相污染）。
10. **单元测试禁止包含 benchmark 与高耗时操作**：
    - 平时写测试用例只验功能与边界正确性，**禁止在 `tests/*.test.mjs` 里加 `performance.now()` 耗时断言、大规模循环压测或几十 MB 超大载荷**；所有重型性能基准统一归拢到 `src/benchmarks/`（通过 `npm run bench` 统领），**只在收到明确指令或发版前才执行**，不进日常测试与提交流程。
    - 禁止在单测里高频 `spawnSync` / `execFileSync` 拉起 CLI 子进程或重复创建重型脚手架；CLI 命令与参数测试优先使用同进程 `runCli`（`src/cli/dispatch.mjs`），二进制入口只保留极少量轻量冒烟。
11. **`skills/*/references/` 是生成物**。改 `docs/` 里被 `skills/skills.json` 引用的文件后跑 `npm run skills:build`，不要手改 references。
12. **Studio 架构与反过度防御红线（`tests/studio-arch.test.mjs` 零豁免卡死）**：`src/studio/app/core/**` 保持纯 JS（禁引 `preact`、`.jsx` 或上层组件）；`views/**` 与 `canvas2d/**` 禁私自 `fetch / getJson`、禁反向引用 `shell / modes / controller`；内部模块禁写 `action.data ?? action.payload` 等双键名兜底与非 IO 边界的静默裸 `catch {}`；`src/studio/app/**` 与 `src/server/studio/**` 单文件行数不得超过 `600` 行。

## 分支模型（两人开发阶段）

```
feat/*  fix/*  ──合并──▶  develop  ──按需 PR（1 人 review）──▶  main  ──tag──▶  Release
```

- **`develop`**：日常集成分支，两人都可以直接推；推前必须过 pre-push 的 `npm run verify`（CI 也会在 `develop` 上跑）。
- **`main`**：只接受从 `develop` 合入的 PR，1 人 review + CI 绿；**tag 只从 `main` 打**。这样测试拿到的东西永远来自 `main`，`develop` 坏了不影响他们。
- **契约改动**（`src/contracts/`、`schemas/`）即使只进 `develop`，也走一次 PR 让另一位看一眼——这是唯一的串行点。

### 冲突怎么处理

- **只 rebase 自己还没推上去的提交**（`git pull --rebase`，首次配置 `git config pull.rebase true`）。
- **绝不 rebase 已经推送的 `develop`**：那会改写共享历史，另一位必须 force-pull 才能同步，CI 记录也会对不上。要合别人的改动用 merge。
- 冲突分两类：
  - 代码/文档：正常手工解。
  - **生成物**：`skills/*/references/*`、`skills/.bundle.json`、`examples/two-level/space.lock.json`、`package.json` 的 version —— **不要手解**，取任意一方的版本后重跑 `npm run skills:build` / `space lock`，由生成器决定内容。

### 单点操作（避免两人同时改）

| 操作 | 谁做 | 时机 |
|---|---|---|
| 改 `package.json` 版本 + `skills:build` + `space lock` | 一个人 | 只在发版提交里 |
| 写 CHANGELOG「未发布」段 | 两人都行 | 各自追加，发版时统一整理 |
| 契约改动 | 需要另一位 review | 随功能提交 |

## 提交前

- **日常开发与本地提交**：跑改动相关的单测文件即可（`node --test tests/<相关>.test.mjs`），不需要每次跑完整测试或 benchmark。
- **推送共享 `develop` / 发起 PR 前**：跑一次 `npm run verify`（快速门禁，不含 benchmark 与浏览器冒烟）。
- **重型 benchmark（`npm run bench` / `npm run bench:index`）与浏览器冒烟（`npm run verify:browser`）**：只在收到明确指令或准备发版打 tag 时再执行。

打版本、预发布 tag 与测试机安装见 [发版与测试流程](release.md)。

`git config core.hooksPath .githooks` 可启用仓库自带的 pre-commit（只跑 `npm test`）与 pre-push（跑 `npm run verify`）。
