# 设计样本（合成数据）

仅用于开发与回归测试，**不是真实项目**。目录里的墙体、房间、家具与“确认记录”全部为合成数据。

## 内容

- `data/datasets/d1/`：原始房况，5 个房间，承重墙 `H5`，可拆轻质隔墙 `H8` / `H9`，`H6` 结构属性待复核。
- `data/datasets/d2/`：模拟现场复测，开间 +80mm，`H9` 不再是墙体，用于测试变基与 `rejected`。
- `data/designs/scheme-a/`：001 空 payload（原始房况），002 拆 `H8`、新砌 `D-W01`、加中岛 `D-F01`、改房间名。
- `data/designs/scheme-b/`：从 `scheme-a#001` 复制出来的空方案。

## 常用命令

```sh
space lint --project examples/design-sample/project.json
space program check --project examples/design-sample/project.json
space doc render --project examples/design-sample/project.json --scheme scheme-a --seq 2
space render colorplan --project examples/design-sample/project.json --scheme scheme-a --seq 2
```
