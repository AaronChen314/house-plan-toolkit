# 手工测试流程（CLI 能力）

给测试同学用：按阶段把 22 个已实现能力走一遍，每步有**预期输出**，对不上就按模板报 issue。全程在一个临时项目里进行，不碰真实项目。

- 基线版本：**v0.7.1**（从 [Release](https://github.com/AaronChen314/house-plan-toolkit/releases) 安装）
- 预计耗时：首次约 20 分钟，之后回归约 8 分钟
- 只用 CLI 就能覆盖全部能力；工作台另见 [studio](studio.md)

## 0. 准备

```sh
# 独立前缀安装，别覆盖开发机的 space
npm install -g --prefix ~/hp/v0.7.1 \
  https://github.com/AaronChen314/house-plan-toolkit/releases/download/v0.7.1/house-plan-toolkit-0.7.1.tgz
export SPACE=~/hp/v0.7.1/bin/space        # Windows: ~/hp/v0.7.1/Scripts/space
export PKG=~/hp/v0.7.1/lib/node_modules/house-plan-toolkit
# Windows 的 PKG 在 ~/hp/v0.7.1/node_modules/house-plan-toolkit

$SPACE version      # 期望 toolkit = 0.7.1
$SPACE doctor       # 记录输出；Python 依赖缺就先跑下一步
```

```sh
mkdir -p ~/hp-lab && cd ~/hp-lab
$SPACE init --id lab --dir lab
$SPACE setup --project lab          # Python 依赖装进项目的 .space/venv
$SPACE lint --project lab/project.json
```

**预期**：`lint` 输出 `PASS lab — 0 error / 0 warning`。

> 没有真实图纸时，用合成 DXF（ezdxf 已随 `space setup` 装好）：

```sh
cd lab && ~/hp-lab/lab/.space/venv/bin/python - <<'PY'
import ezdxf
doc = ezdxf.new(); msp = doc.modelspace()
for a, b in [((0,0),(6000,0)), ((6000,0),(6000,4000)), ((6000,4000),(0,4000)), ((0,4000),(0,0)), ((3000,0),(3000,2500))]:
    msp.add_line(a, b, dxfattribs={'layer': 'WALL'})
msp.add_text('3600', dxfattribs={'layer': 'DIM', 'height': 200}).set_placement((3000, -300))
doc.saveas('source/drawings/20260101-plan.dxf')
PY
```

## 1. 图纸：解析与缓存

```sh
S=~/hp/v0.7.1/bin/space
$S cap run cad.inspect --project project.json --dxf source/drawings/20260101-plan.dxf --out output/cad
```

**预期**：`6 个图元，0 条提示`，产出 `output/cad/source.json`。

再跑一次，**预期**出现「（命中解析缓存）」字样，且 Python 不再被调用。

```sh
$S cap run cad.preview --project project.json --source output/cad/source.json
```

**预期**：`6 个图元`。

## 2. 数据：数据集、确认、规则检查

```sh
$S dataset build --project project.json --source output/cad/source.json --id d1 --confirm
```

**预期**：`d1：N 条 trace，4 条预览假设`，并提示把 `project.json` 的 `model` 指向 `data/datasets/d1/model.json`。

> ⚠️ **已知步骤**：`dataset build` 不改 `project.json.model`（数据集才是权威）。不手动指过去，`space check` / `program check` 会报 `Project has no verified model yet`——这是预期行为，不是 bug。

```sh
# 手动把 project.json 的 model 改成 data/datasets/d1/model.json
$S annotation list --project project.json --dataset d1
```

**预期**：`状态 draft · 确认 0 条 · 假设 4 条`，列出 4 项待确认（elevation / clearHeight / wallHeight / slabThickness）。

```sh
$S annotation confirm --project project.json --dataset d1 \
  --object ground --field clearHeight --value 2750 --basis "图纸标注 2.75m" --actor 你的名字
$S annotation list --project project.json --dataset d1
```

**预期**：`已确认 1 条`，清单里该项显示「已确认 2750」。

**负向**（都应当失败）：

```sh
$S annotation confirm --project project.json --dataset d1 --object ground --field clearHeight --value 2800
# 预期：Error: 确认必须写依据（basis）

$S annotation confirm --project project.json --dataset d1 --object ghost --field heightMm --value 100 --basis x
# 预期：模型里没有 ghost（除非加 --invalid）
```

```sh
$S program check --project project.json
$S check --project project.json
```

**预期**：`通过` / `没有发现问题`。草稿模型没有墙体和门窗，所以规则检查本来就是 0 问题。

## 3. 设计版本

```sh
$S design create --project project.json --scheme a --dataset d1
$S design confirm --project project.json --scheme a --seq 1
$S design version --project project.json --scheme a --note "第二版"
$S design fork --project project.json --from a#1 --scheme b
$S graph show --project project.json
```

**预期**：`a#001 … 已确认`；`graph show` 显示 `dataset 1 · design 2`，边为 `d1→a`、`d1→b`，复制 1 条。

## 4. 施工图（拆改图）

草稿模型没有墙，先换成带墙的模型再出图：

```sh
cp $PKG/examples/two-level/data/model.json data/datasets/d1/model.json
$S store rebuild --project project.json
$S doc render --project project.json --scheme a --seq 1
```

**预期**：`拆改图 · a#001`，`比例 1:100 · 图层 frame, wall-existing, opening, dimension, note`。

**关键行为**（不是 bug）：再改模型后直接重出会被拒绝——

```sh
$S doc render --project project.json --scheme a --seq 1
# 预期：Error: 输入或产物已变化…先确认再重出：加 force
$S doc check --project project.json
# 预期：1 张，1 张待复核（并写明原因）
$S doc render --project project.json --scheme a --seq 1 --force
# 预期：重出成功，doc check 回到「全部与输入一致」
```

## 4.4 AI 识别的交接（主路径）

CLI 不做感知。让模型看图，CLI 负责校验与存盘：

```sh
$S trace brief --project project.json --dataset d1        # 任务单：底图路径 / mmPerPx / origin / items 形状
$S trace save --project project.json --dataset d1 --file items.json --actor 你的名字 --provenance ai --dry-run
$S trace save --project project.json --dataset d1 --file items.json --actor 你的名字 --provenance ai
$S trace review --project project.json --dataset d1        # 按来源统计，列出低置信度
```

**预期**：`--dry-run` 只报校验结果不写盘；写盘后 `trace review` 显示 `ai N`，`confidence < 0.8` 的墙被列出；studio 里 AI 墙虚线、低置信度红点。

## 4.4.1 构件指派（类别由项目数据定义）

`space cap run cad.inspect --project <project.json> --dxf <dxf> --out output/cad` 之后，
工作台 →「标注画布」：

- 图元层画出解析结果，按 `data/cad/components.json` 的 `kinds[].color` 上色；没有标注显示「未标注」。
- 点一条线 → 右侧「属性」显示 handle、图层、当前类别与依据；选类别 + 填依据 → 指派。
- 批量：右侧「未识别」按区域列出未标注图元，勾选 → 选类别 → 填依据 → 指派（写回 `components.json`）。
- 类别的中文名、颜色、判定依据都写在项目数据里；工具不内置类别表，也不从图层名猜构件。

**预期**：指派后该线在画布上换色；`data/cad/components.json` 出现 `assignments` 记录（带依据与来源）；
`space annotation queue --project … --dataset …` 的未标注计数下降。

**负向**：不填依据不能指派；不在图元索引里的 id、不在 `kinds` 里的类别都会被拒。

图层 0 上的线条没有语义，会一直是「未标注」——这不是漏判，而是文件本身没写。
要变成墙/门，走 AI 提议或标注画布补画，见 4.5 / 4.6。

## 4.5 PDF / 截图 → 底图（可选）

```sh
# 图纸放进项目（存储层不允许项目外路径）
cp 你的图纸.pdf source/drawings/20260101-plan.pdf
$S cap run cad.raster --project project.json --source source/drawings/20260101-plan.pdf --out output/cad
```

**预期**：`底图已生成：output/cad/underlay.png（1653×1170，200dpi，1 像素 = 0.127 mm）`。

打开工作台 →「标注画布」→ 顶部「图层」里可开关底图并调透明度；`mm/像素`、原点、旋转从 `underlay.json` 读入。
没有底图也可以直接标注：坐标永远是模型毫米，底图只是背景。

**验证（画布）**：

- 按 `W`，在空白处点起点、再点终点（拖到一半按 `Shift` 试正交；键入数字再回车试精确长度）。
- 状态栏出现「草稿 N 未保存」；`Ctrl+Z` 能撤销；按 `F` 回到全图。
- 右侧「未识别 N」里列出未标注图元的区域；点「定位」会飞过去。
- 填操作者后点「保存」，提示「标注已合并 · ground：新增 …」；`data/datasets/<id>/model.json` 里出现对应构件。

## 4.6 标注与未识别清单（命令行）

以下为不开工作台时的等价路径。

```sh
cat > items.json <<'JSON'
[{"kind":"wall","from":[0,0],"to":[6000,0],"thicknessMm":200},
 {"kind":"door","from":[1000,0],"to":[1900,0],"thicknessMm":200,"heightMm":2100}]
JSON
$S trace save --project project.json --dataset d1 --file items.json --actor 你的名字
$S trace list --project project.json --dataset d1
$S trace review --project project.json --dataset d1
```

**预期**：`标注已合并 · ground：新增 1 面墙、1 个门`；再跑一次变成「更新 1 面墙、1 个门」，数量不增加；
`trace list` 每次留一条记录；`trace review` 按来源统计构件。

```sh
# 指派图元类别（批量，必须写依据）
echo '{"E1":"wall","E2":"wall","E3":"ignored"}' > assign.json
$S annotation assign --project project.json --dataset d1 --file assign.json --actor 你的名字 --basis "CAD 图元 H1–H3"

# 圈一处看不懂的地方，再看未识别清单
echo '[{"floor":"ground","shape":{"kind":"rect","ring":[[0,0],[1200,0],[1200,800],[0,800]]},"note":"这里是什么？"}]' > marks.json
$S annotation mark add --project project.json --dataset d1 --file marks.json --actor 你的名字 --basis "图纸右上角"
$S annotation queue --project project.json --dataset d1
```

**预期**：`annotation queue` 显示未标注 / 低置信 / 待确认三段计数；`--json` 可导出明细。
`dataset build` 重建后，上面补画的墙与门仍在（描图记录会重放）。

**负向**：不带 `--actor` 应被拒（人工改动必须可追溯）；`annotation assign` 不带 `--basis` 也应被拒。

### 4.7 DWG 与 AI 提议（可选）

DWG 需要本机转换器（ODA 推荐；LibreDWG 的输出在部分图上 ezdxf 读不了）：

```sh
$S cap run cad.convert --project project.json --file source/drawings/plan.dwg --out output/cad/converted.dxf
# 没有转换器时报 E_EXEC_DEPENDENCY 并给安装提示，属预期
$S cap run cad.raster --project project.json --source output/cad/converted.dxf --out output/cad
$S trace brief --project project.json --dataset d1
```

DXF 也能直接出底图（不必先转 PDF），AI 看底图输出 `items` 后按 4.4 提交。

## 5. 渲染与交付

```sh
$S render colorplan --project project.json --scheme a --seq 1
$S bundle export --project project.json --scheme a --seq 1 --name lab
$S deliver snapshot --project project.json --scheme a --seq 1 --name lab
```

**预期**：

- 彩平：`彩平图 · a#001（XX.X ㎡ · 6 个图层）`
- 交付包：`交付包 lab：7 个文件`，生成 `output/bundle/lab/index.html`
- 快照：`只读快照 lab：… 内嵌 7 个文件哈希`

**离线验收**（最有价值的一步）：

```sh
node $PKG/src/checks/bundle.mjs project.json lab
# 预期：PASS bundle offline · 7 个文件 · 清单页零外部请求 · 快照 file:// 打开零网络
```

也可以手动双击 `output/bundle/lab/index.html` 与 `output/snapshot/lab.html`，断网后应当照常显示。

## 6. 索引、存储与推导图

```sh
$S index rebuild --project project.json --source output/cad/source.json
$S index stat --project project.json
$S index query --project project.json --box 0,0,7000,5000 --limit 3
$S store verify --project project.json
$S store events --project project.json --limit 5
$S graph stale --project project.json --node d1
```

**预期**：索引有图元数；`query` 返回分页结果（`3 条，下一页 --offset 3`）；`store verify` 为 PASS；`graph stale` 只预演、不写文件。

## 7. 门面与负向

```sh
$S cap list                      # 22 已实现 + 3 计划中
$S cap show doc.furniture        # 显示阻塞原因
$S cap run doc.mep --project project.json
# 预期：Error: doc.mep 还没有实现——…点位数据…
$S render interior --project project.json
# 预期：Error: 目前只实现 render colorplan
$S plugin list                   # 预期：已关闭（SPACE_PLUGINS=1 开启）
$S capabilities --check          # 预期：22 个已实现，3 个计划中
```

## 8. 结果怎么报

用仓库的 **测试反馈** issue 模板，必须包含：

1. `space version` 的 toolkit 字段（本例 `0.7.1`）
2. `cat .agents/skills/.skills-version`（跑过 `space skills sync` 才有）
3. 平台（macOS / Windows）与 `space doctor` 输出
4. 出问题的**完整命令**与**预期 vs 实际**
5. 产物路径或截图（`space store verify` 输出也很有用）

## 不需要测的

- `doc.mep`、`doc.furniture`、`render.interior`：只有契约，调用会被明确拒绝，这是设计而非缺陷。
- `render.interior` 的「只有契约」提示、`cap list` 里的计划项：属于门面行为，看一眼即可。
- `SPACE_PLUGINS` / `space index global`：开发者扩展能力，测试阶段可跳过。
