# 任务级效果评估（`kmind eval run`）

内容验收另走 `kmind eval content --project <name>`：读取 FEATURE_TREE 验收题，用 pack 统计可答率，并计算可迁移卡契约合格率。验收题为空、可答率或契约合格率低于 0.8 时非零退出。不改写知识正文。

M5 引入的离线评估闭环：用固定套件对比 **时间切分两视图** × **三层消融**，量化知识层对检索焦点、代码锚点、空手率与引用的实际贡献。全程**确定性**：不调 LLM、不联网、不依赖当前时间排序。

## 快速开始

```bash
# 跑内置基础套件（4 ablations × 2 views）
kmind eval run --suite tests/eval/fixtures/basic.suite.json

# 只看指定视图/消融，JSON 输出（可被 EvalReportSchema 校验）
kmind eval run --suite tests/eval/fixtures/basic.suite.json \
  --ablations full,no_anchors --views frozen --json
```

- `--ablations <list>`：`full` | `no_anchors` | `no_semantics` | `no_lessons` | `no_vectors` | `no_graph` | `no_entities`（默认前四档，与既有报告口径一致）
- `--views <list>`：`frozen` | `current`（默认全部）
- 非法套件 / 非法枚举值 → 非零退出并列出 Zod issues 或合法枚举
- 非 `--json` 输出摘要表：`view | ablation | cases | focusHit | altHit | anchorHit | empty | guided | stale | leak | avgChars | avgMs | recall@5 | mrr | ndcg@5 | facet | p95Ms`
- `--json` 输出完整 `EvalReport`（`version:'1'`、`suite`、`generatedAt`、`summaries[]`、`results[]`）

## 套件 JSON 字段（`EvalSuiteSchema`）

```json
{
  "version": "1",
  "name": "basic",
  "description": "可选",
  "cases": [
    {
      "id": "arch",
      "query": "buildContextPack",
      "asOf": "2026-10-01T00:00:00.000Z",
      "project": "kmind",
      "expectedFocusIds": ["k-2026-09-01-001"],
      "expectedAnchors": ["packages/core/src/query/context-pack.ts#buildContextPack"],
      "tags": ["arch"],
      "notes": "可选"
    }
  ]
}
```

| 字段 | 说明 |
|:---|:---|
| `id` | 用例唯一 id |
| `query` | 传给 `buildContextPack` 的检索词（场景关键词，非仓库名） |
| `asOf` | 时间切分截止点（ISO datetime）：`frozen` 视图据此过滤未来知识 |
| `project` | 可选 project 过滤 |
| `expectedFocusIds` | 理想焦点卡 id 列表（命中任一即 `focusHit`；空手救援用例可为空数组） |
| `expectedAnchors` | 期望被引用的代码锚点，格式 `file` 或 `file#symbol`（`./` 前缀会被归一化；带 symbol 时 symbol 必须精确相等） |
| `tags` / `notes` | 可选标注 |

## 两视图

| 视图 | 调用 | 语义 |
|:---|:---|:---|
| `frozen` | `buildContextPack(..., { asOf: case.asOf })` | 历史切分：只可见 `timestamp <= asOf` 的知识，模拟「当时回答」 |
| `current` | `buildContextPack(...)`（不传 `asOf`） | 当前视图：包含增量吸收后的新卡 |

## 四档消融

每个 ablation 在**临时 vault 快照**上运行（`buildEvalSnapshot`），跑完即删；不改源 vault。

| ablation | 消融层 | 具体做法 |
|:---|:---|:---|
| `full` | 不做消融 | 原样复制全部资产与向量 |
| `no_anchors` | 工程事实层 | 删除 `metadata.anchors` / `metadata.codeAnchors`，并从正文删除 `## 代码锚点` 段（到下一个 `## ` 标题或文末） |
| `no_semantics` | 项目语义层 | 移除 `type === 'concept'` 的卡 |
| `no_lessons` | 经验层 | 移除 `type ∈ ['pitfall','best_practice','problem_solution']` 的卡 |
| `no_vectors` | 稠密召回 | 快照不写向量，查询关闭 semantic 通道 |
| `no_graph` | 图扩展 | 清空 `related` / `links`，图通道无边可扩 |
| `no_entities` | 实体层 | `clearEntities()`，实体链接通道无 mention |

移除某类卡时同步清理其它卡 `related[]` / `links[]` 及 `metadata.links` 中指向被移除 id 的引用，避免悬空引用。

## 指标口径

| 字段 | 定义 |
|:---|:---|
| `focusHit` | `pack.focus !== null && expectedFocusIds.includes(pack.focus.id)` |
| `alternativesHit` | `focusHit || pack.alternatives.some(a => expectedFocusIds.includes(a.id))` |
| `anchorHit` | `expectedAnchors` 为空 → `true`；否则每个期望锚点都在 `pack.codeAnchors` 命中（`file#symbol` 精确匹配） |
| `empty` | `pack.focus === null` |
| `hasGuidance` | 非空手恒 `true`；空手时 `pack.nextActions` 非空才 `true`（P0-4 空手救援断言） |
| `staleCitation` | `pack.focus?.citesStale?.length > 0` 或存在 `cites_stale:` hint |
| `futureLeak` | 仅 `frozen`：pack 可见卡片（focus / alternatives / related / neighborhood.nodes）任一 `timestamp > asOf` 即 `true`；`current` 恒 `false` |
| `packChars` | `packSerializedChars(pack)`（序列化总字符，含 `budget`） |
| `latencyMs` | 单 case pack 组装耗时（实测；非确定性断言忽略） |
| `recallAt5` | 相关卡（`expectedFocusIds ∪ relevantIds`）落在 pack 排序前 5 的比例；排序 = focus → alternatives → facets |
| `mrr` / `ndcgAt5` | 首个相关卡的倒数排名均值；二元 nDCG@5。只统计有相关卡的用例 |
| `facetCoverage` | `expectedFacets` 中被 pack 的 focus / alternatives / facets 覆盖的类型比例；未声明时期望为 1 |

真实库门禁套件：`tests/eval/fixtures/kmind-vault.suite.json`（60 条场景/症状改写问句，覆盖 `.kmind-knowledge/knowledge`）。`tests/e2e/vault-recall.test.ts` 断言 `current|full` 的 recall@5 / MRR / nDCG / focusHit，并要求向量通道的 MRR 高于 `no_vectors`。

汇总（`EvalSummarySchema`）按 `(view, ablation)` 输出，排序固定为 `views` 顺序 × `ablations` 顺序；比率为原始浮点，`avgPackChars` / `avgLatencyMs` 四舍五入 1 位小数。新增 `emptyWithGuidanceRate`：空手用例中带 `nextActions` 的比例（无空手用例时为 1）。

## 回归门禁（thresholds）

套件可声明 `thresholds`（对 `current|full` 汇总生效）：

```json
"thresholds": { "focusHitRate": 0.6, "maxAvgPackChars": 8000, "emptyWithGuidanceRate": 1, "recallAt5": 0.9, "mrr": 0.85 }
```

`kmind eval run --suite tests/eval/fixtures/agent-efficiency.suite.json` 任一阈值不达标 → 打印 `GATE_FAIL <指标> <实测> <阈值>` 并以非零码退出（达标打印 `GATE_PASS`）；`--json` 输出附 `gate:{pass,failures[]}`。CI 通过 `tests/e2e/eval.test.ts` 内嵌该套件断言，等价于门禁。

## 「估算节省」口径（recall-stats --report）

`kmind recall-stats --report` 输出 `duplicateQueryRate`（同窗口内相同 `(project, kind, query)` 的重复次数 / 总查询数）与 `topEmptyQueries`（空手高频词 → 知识缺口）。**重复注入字符估计 = 重复次数 × 平均 pack 字符**，仅作内部参考区间：它衡量的是「同场景重复 pack 可被 alreadyRecalled 去重省下的字符」，不等同于端到端轮次节省（无跨会话因果数据，禁止作为对外宣传硬数字）。

## 防泄漏与防作弊红线

1. **`futureLeakCount` 必须为 0**：`frozen` 视图出现任何 cutoff 之后的知识即视为泄漏，套件不可信；先修检索/时效过滤，不要放宽断言。
2. **不得靠删用例提分**：用例失败时定位知识缺口或检索缺陷；删除/改写 `expectedFocusIds`、`asOf` 规避失败视为作弊。
3. **不得用 LLM 合成检索答案**：评估 runner 只跑确定性检索与结构化 pack，不引入 LLM 生成内容。
4. **消融只经快照删层实现**：不允许在评估代码里对特定用例 id / 查询词做特判。
5. **临时快照必须清理**：`finally` 中关闭快照 store 并删除临时目录，评估不污染工作区。

## 实现锚点

- Schema：`packages/shared/src/schemas/eval.schema.ts`
- 快照消融：`packages/core/src/eval/snapshot.ts`（`buildEvalSnapshot`）
- Runner：`packages/core/src/eval/runner.ts`（`runEvalSuite`）
- CLI：`packages/cli/src/commands/eval.ts`（`cmdEvalRun`）
- Fixtures：`tests/eval/eval-fixtures.ts`、`tests/eval/fixtures/basic.suite.json`
- e2e：`tests/e2e/eval.test.ts`
