# CLAUDE.md

遵循仓库根目录 **[AGENTS.md](./AGENTS.md)**（编码铁律 + KMind 知识协议）。

需求评估 / 功能问答 / 案例分析 / 架构设计 / 写代码前查 `kmind_pack` / `kmind_search`（九类资产按场景组合）；先完整回复用户。仅在随后进入知识库整理时才写「本次对话任务已结束。」再进入整理：`kmind_capture_suggest` → `kmind_capture`。没有后续知识库流程时不要写这句。细则见 Skills：`kmind-capture`、`kmind-code-bridge`。

<!-- kmind:agent-protocol:start -->
## KMind

遵循本仓库 **AGENTS.md** 中的「KMind 团队知识协议」。开发前查 `kmind_pack`；先回复用户。仅在随后进入知识库整理时才写「本次对话任务已结束。」再整理知识库：`kmind_capture_suggest` → `kmind_capture`。没有后续知识库流程时不要写这句。KMind 失败时只诊断一次：先看 `.kmind-knowledge/run/agent-health.json`（损坏视为缺失）；若 `ok` 为 false，本会话不调用 KMind MCP / CLI，直读 Markdown 后继续当前需求。修好后运行 `kmind doctor --agent --platform <当前IDE> --write-health` 清除熔断。禁止 clone、build 或安装 KMind。
<!-- kmind:agent-protocol:end -->
