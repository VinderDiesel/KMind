# 从零训练时效判定器

训练只负责产出权重。search、pack、capture 会在 `artifact/weights.json` 通过校验后自动加载。

## 命令

在仓库根目录：

```bash
pnpm --filter @kmind/freshness-judge train
pnpm --filter @kmind/freshness-judge train:eval
```

`train` 读取 `train/seed/train.jsonl` 与 `train/seed/heldout.jsonl`，从随机初始化训练单隐层 MLP。held-out 通过门槛后才写入 `packages/freshness-judge/artifact/weights.json` 和 `manifest.json`。这两份文件不进 git。门槛失败时进程以非零退出，并且不写权重。

可选参数：`--epochs`、`--lr`、`--hidden`、`--seed`、`--out`。`--audit <freshness jsonl 目录>` 必须和 `--knowledge <卡片目录>` 一起用。只吸收 `kind=outcome` 且 `action` 为 `supersede` 或 `capture_supersedes` 的行，解析出的正文只留在内存里。

`train:eval` 用 `loadFreshnessJudge` 重新加载 artifact，再对 held-out 打一次同样的指标。

## 种子

种子是手工改写的同构样本，三类都有：

- `duplicate`：标题 Jaccard 低于 0.92，正文几乎相同
- `supersedes`：其中一批正文不含冲突词
- `unrelated`：其中一批与候选卡同项目

不读取 `.kmind-knowledge`，不把工作仓库或会话正文写进种子。

## 门槛

- 三类 argmax 准确率至少 0.85
- 全部无冲突词 `supersedes` 的置信度不低于 0.75
- 全部同项目 `unrelated` 不会以不低于 0.75 的置信度被判成 `supersedes`

特征必须来自 `src/features.ts` 的 `buildPairFeatures`。`inputDim` 等于 `FEATURE_DIM`。标签顺序固定为 `unrelated`、`duplicate`、`supersedes`。
