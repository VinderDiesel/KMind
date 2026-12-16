# 故障排查

按 doctor 错误码与常见现象定位。命令默认作用于当前 vault（`--vault <path>` 可指定，`--json` 便于脚本）。

## `platform_drift`

**现象**：`kmind plugin doctor <id>` 返回 `platform_drift`（MCP 配置不可读/缺失，或 skills 目录丢失）。

**原因**：平台升级后重写了自己的配置、用户删了 skills 目录，或配置文件 YAML/JSON 语法被改坏。

**处理**：
1. 读 doctor 返回的 `message` 中的具体路径，检查文件是否存在、语法是否合法。
2. 若文件合法但缺 `kmind` 键：`kmind plugin install <id> --force`（会重新注入 `kmind` 键，其他键保留；写入前自动备份 `<file>.kmind.bak`）。
3. 若是 skills 目录丢失：加 `--skip-skills` 之外重装即可（不带 `--skip-skills`）。
4. 配置已被平台彻底替换且无法还原：`kmind plugin uninstall <id> --dry-run` 查看台账，再 `kmind plugin uninstall <id>` 后重新 install。

## `mcp_unreachable`

**现象**：`kmind plugin doctor <id> --http` 返回 `mcp_unreachable`（`http://127.0.0.1:7822/health` 不可达）。

**处理**：
1. 确认 MCP HTTP 服务在跑：`kmind mcp-serve --http`（或 daemon/平台托管进程）；默认端口 7822，被占用时显式指定端口并重新 `plugin install <id> --http --force`。
2. 本地验证 `curl -s http://127.0.0.1:7822/health` 应返回 `{"ok":true}`。
3. stdio 模式下不会起 HTTP 端口，`--http` 探测失败属预期；改用客户端日志确认 stdio 进程是否被拉起。
4. 若使用自定义端口，确认平台配置中的 URL 与探测端口一致。

## `sessions_unreadable`

**现象**：doctor 返回 `sessions_unreadable`，或 `kmind ingest` 解析不到会话。

**处理**：
1. 检查描述符中的 glob 路径在该用户 home 下是否存在（orca 路径含空格，用引号）。
2. dsh 会话为 `session.v4.jsonl.zstd`（zstd **多帧**）：确认文件完整且 `format: dsh-jsonl`；损坏的压缩流会被跳过而非崩溃。
3. 权限不足（如只读容器挂载）时，`kmind ingest --dry-run` 会给出可读错误；修正目录权限或通过 `~/.kmind/platforms/<id>.yaml` 覆盖 sessions glob。
4. `kmind plugin doctor <id>` 的 `sessions_unreadable` 表示父目录也不存在 → 确认平台确实在该 home 下运行过。

## `ingest` 无候选

**现象**：`kmind ingest` 运行成功但 `candidateCount = 0`，`raw/` 没有新文件。

**排查顺序**：
1. `kmind ingest --dry-run` 看扫描的 source 与水位；确认 `config.ingest.sources` 非空（`kmind plugin install` 会自动写入）。
2. 水位幂等：同一会话 `lastMessageIdx` 之后无新消息则不会重复产候选；换新会话或确认平台确实追加了消息。
3. `ingest.policy` 默认 `draft`：候选写入 `audit/proposals/ingest-<YYYYMMDD>.json`，等待审核，不会自动进知识库；`kmind_ingest_status` / `kmind ingest` 报告里看 `today.candidateCount`。
4. 会话格式不匹配（如 `plain-jsonl` 但行内无 role/content）会被过滤；检查 `format` 与平台一致。
5. 会话正文被脱敏/过滤后为空也会跳过——检查是否只有系统噪声消息。

## `recall_gate` 拒写

**现象**：`kmind capture` / `kmind_capture` 返回 `recall_gate: 过去 <N>h 内 project=<p> 无 pack/search 召回 — 写知识前先 kmind_pack`。

**原因**：三阀之一 `recall.gate` 防止盲写重复知识：写之前必须先在窗口内对该 project 做过 `pack` 或 `search`。

**处理**：
1. 先 `kmind_pack "<场景关键词>"` 或 `kmind_search "<query>"`（同一 project），再重试 capture。
2. 确认召回使用了正确 project（`--project`），不是提交到别的库。
3. 确认 `audit/search-queries/<day>.jsonl` 可写（只读 vault 或权限异常会导致没有记录）。
4. 不要通过改配置绕过闸门；如确需调整窗口，见 vault `config.yaml` 的 `recall.gate` 项并在团队内评审。

## `stale_dependents`

**现象**：`kmind lint` / health 报告出现 `stale_dependents`（medium），指向被旧结论仍在引用。

**原因**：依赖目标 B 已 `deprecated` / 过期 / 被 `supersedes`，但引用它的 A 尚未复核。

**处理**：
1. 按 issue 的 `nextAction`：
   - 目标还能续期：`kmind expiry refresh --id <target>`
   - 已有新结论：`kmind expiry supersede --id <target> --by <新卡id>`（回执含 `affected` 下游清单，写 `audit/supersede-<YYYYMMDD>.json`，不改写旧卡正文）
2. 逐张复核引用方 A：确认结论是否仍适用 → 需要时更新 A 的正文/适用条件并重写 `related`/`links`。
3. 重新 `kmind lint` 确认 `stale_dependents` 清零；`kmind pack` 若命中焦点或关联引用了陈旧卡，会给出 `cites_stale:<id>` hint，可按 `nextQueries` 展开新卡。

## recall 归因分诊（`--cause`）

**现象**：召回未命中或未被采用。用 `kmind recall-feedback --useful false --cause <cause> --project <p> --focus-id <id>` 记录局部反馈（只写 `audit/recall-feedback/`，不改写知识卡），再看 `kmind recall-stats --json` 的 `causeBreakdown` 与 `kmind evolution scan` 的 `source=feedback` 待办。

| cause | 含义 | 处置动作 |
|:---|:---|:---|
| `missing_content` | 库里根本没内容 | `kmind pack "<query>"` 确认缺口 → `kmind capture --project <p>` 补齐；处理完 `kmind evolution ack <id>` |
| `wrong_mapping` | 召回错卡/标题映射错 | `kmind pack --id <focusId> --detail full` 核对；建新卡并用 `supersedes` 指向旧卡（禁止改写旧卡）；ack |
| `retrieval` | 有内容但检索未命中 | 核对标题/关键词/适用场景/related 挂图；调整后重跑 `kmind pack` 验证；ack |
| `not_applied` | 读到了但没落地 | `kmind pack --id <focusId> --detail full`；补强实现方式/红线规避/验证方式；ack |
| `schema` | 契约/结构问题 | 检查契约/Zod schema 并补测试；ack |

## `budget_truncated:*` 展开

**现象**：`kmind pack` 返回 hints 含 `budget_truncated:<section>`、`budget_stop:<reason>`，`budget.truncated=true`。

**原因**：pack 总字符超出 `maxChars`（默认按 detail 档位：brief 4000 / standard 12000 / full 48000），裁剪器按固定优先级 `anchorImpact → neighborhood → related → alternatives → focus.bodyExcerpt → problemStatus` 自动停止裁剪；`focus` 永不丢弃。

**处理**：
1. 看 `budget.truncatedSections` 定位被裁段；按 `nextQueries` 提示展开（如 `kmind pack --id <focusId> --max-chars <n>` 或 `--detail full`）。
2. `stopReason=focus_over_budget` 表示仅 focus 核心字段已超预算（`bodyExcerpt` 已置空）：优先用 `--id <focusId> --detail full` 或提高 `--max-chars`（上限 200000）。
3. 预算裁剪只影响输出，不改写知识卡；不要为绕过预算手工改库。

## `incident_without_lesson`

**现象**：`kmind lint` / health / evolution queue 出现 `incident_without_lesson`（medium），指向 `type=incident` 的事件卡。

**原因**：事件卡尚未沉淀可复用经验——不存在其它卡通过 `links` 的 `derives_from` 指向本事件（`toId=事件id && relationType=derives_from`）。

**处理**：
1. 按 issue `nextAction` 补经验卡：`kmind capture --type pitfall --project <p> --incident <事件id> ...`（写入 `links: [{ id:<事件id>, relation:'derives_from' }]`），可复用教训建 `pitfall` / `best_practice` / `problem_solution`，不要写进事件卡正文。
2. 事件已过时/不再需要经验：将事件卡 `deprecated`（诊断不报 deprecated 事件）。
3. 重新 `kmind lint` 确认清零。

## `futureLeak`（评估防泄漏）

**现象**：`kmind eval run` 的 frozen 视图 `futureLeakCount > 0`，或某 case `futureLeak=true`。

**原因**：`frozen` 视图应只可见 `timestamp <= asOf` 的知识；但 pack 可见卡片（focus/alternatives/related/neighborhood.nodes）出现了 `timestamp > asOf` 的卡，说明 `asOf` 时效过滤被某层绕过（如 related/邻域未走 `isVisibleAt`，或卡 timestamp 写错）。

**处理**：
1. 在 `EvalReport.results` 中找 `view=frozen && futureLeak=true` 的 caseId / focusId，用同参数 `buildContextPack(..., { asOf })` 复现。
2. 检查 `pack` 组装链路（`visibleIdSet` / `applyReadFreshness` / `isVisibleAt`）与卡 `timestamp` / `metadata.retiredAt` / `supersedes` 关系。
3. 修代码/数据后重跑评估；**禁止**靠删用例、改 `asOf` 或放宽断言让 `futureLeakCount` 归零。

## 其他快速自检

```bash
kmind doctor                 # vault 目录/索引/配置健康
kmind lint                   # 规则报告（含 ontology-drift / stale_dependents / pattern_scenario / incident_without_lesson）
kmind recall-stats           # 空手率、appliedRate、未落地卡片、causeBreakdown
kmind ontology sync          # 老 vault 补齐内置类（含 Incident，消除 ontology-drift）
kmind eval run --suite tests/eval/fixtures/basic.suite.json  # 任务级评估（时间切分 + 消融）
```
