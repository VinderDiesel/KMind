# 可迁移模式飞轮（个人经验）

把「这次优化」变成「下次同类场景可搜到并直接用于开发计划」的可靠闭环。

## 目标

- **记**：跨项目套路以场景索引（适用场景 / 适用边界），不是仓库流水账。
- **搜**：需求评估、架构设计、写开发计划、多 I/O/性能类实现前，Agent 必须 `kmind_pack`（场景词）。
- **进化**：缺场景契约进入 lint/evolution；套用后 `recall-feedback`。

## 类型与契约

个人经验中下列类型为可迁移模式（`personalPattern` 闸门）：

- `best_practice`
- `pitfall`
- `problem_solution`

正文强制：

```markdown
## 适用场景
…

## 适用边界
…

## 实现方式
…

## 注意事项
…

## 红线规避
…

## 验证方式
…（推荐）
```

写入后 `metadata.scenario` / `metadata.boundary` 由正文抽取；FTS 索引会并入场景文本。

## 操作节奏

```bash
kmind experience mine run
kmind experience digest --show          # 标注「可迁移模式候选」vs「一次性」vs「缺场景」
kmind experience confirm-drafts         # 缺场景 → rejected + reasons
kmind pack "多请求 并行 串行 await" --project personal
kmind recall-feedback --useful true     # 套用后
kmind lint                              # pattern_scenario 规则
kmind evolution scan
```

## Agent 契约

见 `skills/kmind-capture/SKILL.md` 与根目录 `AGENTS.md`：

1. 计划 / 设计前 `kmind_pack`，查询用场景词。
2. 定案后沉淀个人模式卡（场景节齐全）。
3. 项目专属实现可另建项目卡，`related` 指回个人模式卡。

## 非目标

- 不自动把会话升知识。
- 不要求九类每次齐全。
- git mine 只产候选；模式卡靠场景契约 + 确认晋升。
