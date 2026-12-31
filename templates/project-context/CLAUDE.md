# CLAUDE.md

（项目特有说明可写在上方。）

<!-- kmind:agent-protocol:start -->
## KMind

遵循本仓库 **AGENTS.md** 中的「KMind 团队知识协议」（触发信号表 + 负列表 + 三级兜底）。
要点：开发前按场景词 `kmind_pack`（brief 一次即可，同场景勿重复）；先完整回复用户。仅在随后进入知识库整理时，才写「本次对话任务已结束。」再提示整理（不影响代码功能，可离开或等待），然后 `kmind_capture_suggest` → `kmind_capture`。没有后续知识库流程时不要写这句。
若 `.kmind-knowledge/run/agent-health.json` 存在且 `ok` 为 false：本会话不调用 KMind MCP / CLI，直读 Markdown 后继续当前需求。损坏视为缺失。否则 MCP 工具不可用时改用 CLI：`kmind pack "<场景词>" --detail brief`；再不行直读 `.kmind-knowledge/FEATURE_TREE.md` + `knowledge/`。
KMind 失败时只诊断一次：先看 `.kmind-knowledge/run/agent-health.json`（损坏视为缺失）；失败则 `kmind doctor --agent --platform <当前IDE> --json --write-health`，把修复项告诉用户后继续当前需求。CLI 不可用时手写熔断 JSON，必须含 `ok:false`、`diagnosedAt`、`repoRoot`、`issues[].code/message/fix`。修好后重跑该命令或 `kmind setup agent <当前IDE>` 以清除熔断。禁止 clone、build 或安装 KMind。
<!-- kmind:agent-protocol:end -->

