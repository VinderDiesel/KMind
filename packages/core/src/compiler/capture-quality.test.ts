import { describe, expect, it } from 'vitest';
import { createAssetTypeRegistry } from '../asset-types/registry.js';
import {
  assessCaptureQuality,
  countComponentBlobs,
  listTopicHeadings,
} from './capture-quality.js';

const DETAILED_FEATURE = `
编译手工 raw 时跳过 session，并按质量闸拦截过短正文。

## 适用场景
手工编译 manual raw，且需要跳过 session 升知识时。

## 适用边界
只覆盖 compile 质量闸；不覆盖远程同步或个人经验 mine。

## 实现方式
1. 在 \`packages/core/src/compiler/pipeline.ts\` 的 \`createPipeline\` / \`isSessionCompileAllowed\` 增加 session 双闸门。
2. 调用方执行 \`pnpm kmind compile\` 时跳过 \`sessions/\` raw；hook 同样生效。
3. 仅当 \`compileSessions=true\` 且 \`KMIND_COMPILE_SESSIONS=1\` 时才允许升知识。

\`\`\`ts
if (isSessionRaw && !allowSessions) return;
\`\`\`

## 注意事项
- 仅跳过编译，不删除已有 Markdown；清理用 \`kmind purge-sessions\`。
- 旧 vault 需显式写 compileSessions: false 与 requireQualityGate: true。
- 增量写入必须 related 挂到本 project 总览，避免孤岛。

## 红线规避
- **禁止**再把整段 session JSONL 当知识资产编译入库。
- **禁止**用总结性一句话代替实现步骤与配置键名。
- **禁止**目录级标题冒充架构知识。
- 必须先 search 判重再 capture。

## 代码锚点
- \`packages/core/src/compiler/pipeline.ts\` · \`isSessionCompileAllowed\` · function
`;

const BROAD_LIKE_015 = `
## 六阶段数据管道
FETCH → WRITE 表…

## 核心组件（实现方式）
- OntologyEngine（ontology/engine.py）：组装 registry 与管道。
- PipelineOrchestrator（ontology/pipeline_orchestrator.py）：协调流程。
- ReasoningEngine（ontology/reasoning_engine.py）：一致性检查。
- SubgraphModeler（ontology/subgraph_modeler.py）：映射规则。
- OntologyLibrary（ontology/ontology_library.py）：schema 管理。

## 核心数据结构 Individual
iri、class_iri…

## 本体术语
T-Box / A-Box…

## 注意事项
- 顺序不可改。

## 红线规避
- 禁止全量 upsert 边映射；用 \`--skip-vertices\`。
`;

describe('assessCaptureQuality', () => {
  it('given custom typeDef requiredSections when missing then fail', () => {
    const r = assessCaptureQuality(
      '## 其它\n\n' + 'x'.repeat(400) + '\n\n```\ncode block here enough\n```\n\n- step detail item here\n',
      'runbook',
      {
        typeDef: {
          id: 'runbook',
          enabled: true,
          scaffold: '',
          guidance: '',
          requiredSections: ['步骤'],
          rules: [{ minBodyChars: 100 }],
          classifyPatterns: [],
        },
      },
    );
    expect(r.ok).toBe(false);
    expect(r.reasons.some((x) => x.includes('## 步骤'))).toBe(true);
  });

  it('given detailed single-topic body when assess then ok', () => {
    const r = assessCaptureQuality(DETAILED_FEATURE, 'architecture_design');
    expect(r.ok).toBe(true);
    expect(r.reasons).toHaveLength(0);
  });

  it('given vague summary when assess feature then rejects', () => {
    const r = assessCaptureQuality(
      '总的来说这个方案更好。简单来说就是用向量库增强检索。主要是提升体验。',
      'architecture_design',
    );
    expect(r.ok).toBe(false);
    expect(r.reasons.length).toBeGreaterThan(0);
  });

  it('given short pitfall without steps when assess then rejects', () => {
    const r = assessCaptureQuality(
      '## 问题\n死锁了\n## 决策\n换 Redis',
      'pitfall',
    );
    expect(r.ok).toBe(false);
  });

  it('given multi-topic dump like 015 when assess then rejects scope', () => {
    const r = assessCaptureQuality(BROAD_LIKE_015, 'architecture_design', {
      title: 'CCDP 六阶段本体管道与核心组件',
    });
    expect(r.ok).toBe(false);
    expect(r.reasons.some((x) => x.includes('范围过大'))).toBe(true);
  });

  it('given overview without related when assess then rejects', () => {
    const body = `
## 阶段索引
| 阶段 | 职责 |
| FETCH | 拉数 |

## 红线规避
- 禁止打乱 FETCH→WRITE 顺序。
- 必须用 related 挂子节点。
`;
    const r = assessCaptureQuality(body, 'architecture_design', {
      title: 'CCDP 六阶段管道总览',
      related: [],
    });
    expect(r.ok).toBe(false);
    expect(r.reasons.some((x) => x.includes('related'))).toBe(true);
  });

  it('given thin overview with related when assess then ok', () => {
    const body = `
管道顺序固定：FETCH → SUBGRAPH_MODELING → INDIVIDUAL_CREATION → REASONING → VALIDATION → WRITE。

| 阶段 | 子节点 |
|------|--------|
| FETCH | 见 related |
| WRITE | 见 related |

## 红线规避
- **禁止**随意调换六阶段顺序。
- 细节在子节点，本卡只做导航。
`;
    const r = assessCaptureQuality(body, 'architecture_design', {
      title: 'CCDP 六阶段管道总览',
      related: ['k-2026-10-19-020', 'k-2026-10-19-021'],
    });
    expect(r.ok).toBe(true);
  });

  it('given incremental detail without related when assess then rejects', () => {
    const r = assessCaptureQuality(DETAILED_FEATURE, 'architecture_design', {
      title: 'AskAgentRouter 路由',
      incremental: true,
      hubIds: ['k-2026-10-19-050'],
    });
    expect(r.ok).toBe(false);
    expect(r.reasons.some((x) => x.includes('增量'))).toBe(true);
  });

  it('given incremental detail with related when assess then ok', () => {
    const r = assessCaptureQuality(DETAILED_FEATURE, 'architecture_design', {
      title: 'AskAgentRouter 路由',
      related: ['k-2026-10-19-050'],
      incremental: true,
      hubIds: ['k-2026-10-19-050'],
    });
    expect(r.ok).toBe(true);
  });

  it('given code title with protocol dump when assess then topic-drift hint', () => {
    const body = `
hello 导出保持纯函数，供单测与 DigTask 锚定。

## 适用场景
导出纯函数供单测与 DigTask 锚定，且调用方只需拿到返回值时。
## 适用边界
不覆盖协议说明、coverage 验收或会话编译闸门。
## 验证方式
运行 \`pnpm test\` 并确认 hello 单测仍通过。
## 实现方式
1. 在 \`packages/core/src/hello.ts\` 的 \`hello\` 导出中保持纯函数、无副作用，便于单测与 DigTask 锚定。
2. 调用方通过 \`import { hello } from './hello.js'\` 使用；禁止平行复制实现。
3. 整理后必须跑 kmind coverage；bootstrap 输出本身不等于 complete；FEATURE_TREE done 不等于图完整。
4. capture-propose 只落提案，真正过闸在 capture-commit；二次 commit 同一 proposalId 应失败。

\`\`\`ts
export function hello(): number { return 1; }
\`\`\`

## 注意事项
- 仅作为实现卡；协议词不应挤进同卡。
- 空库 search 的 emptyRate 会偏高，属召回统计预期。
- 失败时看 quality_gate.reasons，按锚点与挂图补齐后重试。

## 红线规避
- **禁止** project=global 或缺 project。
- **禁止**宣称 complete 仅因 capture 成功或 search 命中。
- **禁止**忽略 bootstrap DigTask 与类型对齐。
- **禁止**把 coverage / bootstrap 协议说明塞进业务实现卡。
`;
    const soft = assessCaptureQuality(body, 'best_practice', {
      title: 'hello 纯函数导出',
    });
    expect(soft.ok).toBe(true);
    expect(soft.hints.some((h) => h.includes('主题漂移'))).toBe(true);

    const hard = assessCaptureQuality(body, 'best_practice', {
      title: 'hello 纯函数导出',
      strictTopic: true,
    });
    expect(hard.ok).toBe(false);
    expect(hard.reasons.some((r) => r.includes('主题漂移'))).toBe(true);
  });
});

describe('concept type semantics', () => {
  const CONCEPT_BODY = `
订单完成指支付成功且全部子发货单签收，而不是接口返回成功。

## 定义
「订单完成」在本项目中指支付成功且全部子发货单签收，而不是接口返回成功。
前端看到的「已完成」徽标只是派生展示，不代表订单聚合根已经进入终态。

## 易混淆对象
- 请求受理（RequestAccepted）≠ 业务完成（OrderCompleted）：前者只代表请求进入队列。
- 发货单签收（ShipmentSigned）≠ 订单完成：拆单后必须全部子单签收才成立。

## 状态与作用域
状态作用域为订单聚合根；发货单拥有自己的签收状态，二者不能互相替代。
退款中属于订单级中间态，不能按「未完成」处理；取消后不再接受签收推进。

## 工程映射
- \`packages/order/src/order-status.ts\` · \`deriveOrderStatus\` · function
- \`packages/order/src/shipment-sign.ts\` · \`onShipmentSigned\` · function

## 关键约束
- 所有子发货单签收后才能把订单置为 completed，必须由状态机唯一出口写入。
- 任何消费者不得自行拼接状态判断，需要消费方统一调用派生函数。

## 验证入口
- 单测 \`order-status.test.ts\` 覆盖拆单与部分签收两种场景，并断言中间态不被误判。
`;

  it('given concept body with anchor when assessed then ok', async () => {
    const reg = await createAssetTypeRegistry();
    const typeDef = reg.get('concept') ?? undefined;
    const res = assessCaptureQuality(CONCEPT_BODY, 'concept', {
      title: '订单完成状态语义',
      typeDef,
    });
    expect(res.reasons).toEqual([]);
    expect(res.ok).toBe(true);
  });

  it('given concept body without code citation when assessed then rejected', async () => {
    const reg = await createAssetTypeRegistry();
    const typeDef = reg.get('concept') ?? undefined;
    const body = `
订单完成指支付成功且全部子发货单签收，而不是接口返回成功。

## 定义
「订单完成」在本项目中指支付成功且全部子发货单签收，而不是接口返回成功。
前端看到的「已完成」徽标只是派生展示，不代表订单聚合根已经进入终态。

## 易混淆对象
- 请求受理不等于业务完成：前者只代表请求进入队列。
- 发货单签收不等于订单完成：拆单后必须全部子单签收才成立。

## 状态与作用域
状态作用域为订单聚合根；发货单拥有自己的签收状态，二者不能互相替代。
退款中属于订单级中间态，不能按「未完成」处理；取消后不再接受签收推进。

## 关键约束
- 所有子发货单签收后才能把订单置为 completed，必须由状态机唯一出口写入。
- 任何消费者不得自行拼接状态判断，需要消费方统一调用派生函数。

## 验证入口
- 单测覆盖拆单与部分签收两种场景，并断言中间态不被误判。
`;
    const res = assessCaptureQuality(body, 'concept', {
      title: '订单完成状态语义',
      typeDef,
    });
    expect(res.ok).toBe(false);
    expect(res.reasons.some((r) => r.includes('代码锚点'))).toBe(true);
  });

  it('given concept scaffold headings when listing topics then none counted', () => {
    const topics = listTopicHeadings(CONCEPT_BODY);
    expect(topics).toEqual([]);
  });

  it('given concept body without 适用边界 when assessed then soft hint keeps ok', async () => {
    const reg = await createAssetTypeRegistry();
    const typeDef = reg.get('concept') ?? undefined;
    const res = assessCaptureQuality(CONCEPT_BODY, 'concept', {
      title: '订单完成状态语义',
      typeDef,
    });
    expect(res.ok).toBe(true);
    expect(res.hints.some((h) => h.includes('适用边界'))).toBe(true);
  });

  it('given structured applicability when assessed then boundary hint suppressed', async () => {
    const reg = await createAssetTypeRegistry();
    const typeDef = reg.get('concept') ?? undefined;
    const res = assessCaptureQuality(CONCEPT_BODY, 'concept', {
      title: '订单完成状态语义',
      typeDef,
      hasStructuredApplicability: true,
    });
    expect(res.ok).toBe(true);
    expect(res.hints.some((h) => h.includes('适用边界'))).toBe(false);
  });

  it('given 适用边界 section when assessed then no boundary hint', async () => {
    const reg = await createAssetTypeRegistry();
    const typeDef = reg.get('concept') ?? undefined;
    const body = `${CONCEPT_BODY}\n## 适用边界\n仅适用于拆单发货；旧版直邮订单不适用。\n`;
    const res = assessCaptureQuality(body, 'concept', {
      title: '订单完成状态语义',
      typeDef,
    });
    expect(res.ok).toBe(true);
    expect(res.hints.some((h) => h.includes('适用边界'))).toBe(false);
  });
});

describe('scope helpers', () => {
  it('given broad body when listTopicHeadings then returns non-structural h2', () => {
    const topics = listTopicHeadings(BROAD_LIKE_015);
    expect(topics.length).toBeGreaterThanOrEqual(3);
    expect(topics.some((t) => t.includes('核心组件'))).toBe(true);
  });

  it('given component list when countComponentBlobs then counts engines', () => {
    expect(countComponentBlobs(BROAD_LIKE_015)).toBeGreaterThanOrEqual(4);
  });

  it('given incident scaffold when assessed then structural headings do not count as topics', async () => {
    const body = [
      '预算裁剪顺序未固定导致 pack 输出膨胀，回滚后需按固定优先级重跑。',
      '## 事件概述',
      '2026-11-18 预算裁剪在线发布后 pack 输出异常膨胀，触发上游上下文超限。',
      '## 时间线',
      '10:00 发布；10:10 告警；10:40 回滚；11:20 定位裁剪顺序未固定。',
      '## 影响面',
      '召回接口 pack 输出平均字符数翻倍，部分客户端超时。',
      '## 根因',
      '裁剪顺序未固定，遇到超大 neighborhood 时先裁了 related 导致 focus 正文膨胀。',
      '## 证据',
      'audit 日志 pack.budget.usedChars 超出 maxChars，命令 `kmind pack --max-chars 500` 可复现。',
      '## 关联经验',
      '待沉淀经验卡（`links.derives_from` 指向本事件）。',
      '## 验证方式',
      '重跑 `kmind eval run` 确认 avgPackChars 回落且 futureLeakCount=0。',
    ].join('\n');
    expect(listTopicHeadings(body)).toEqual([]);
    const reg = await createAssetTypeRegistry();
    const res = assessCaptureQuality(body, 'incident', {
      title: '2026-11-18 预算裁剪故障复盘',
      typeDef: reg.get('incident') ?? undefined,
    });
    expect(res.ok).toBe(true);
  });

  it('given project pitfall without scenario when assessed then rejected', () => {
    const body = `中文查询为空时先核分词，不要先加向量。

## 实现方式
1. 在 \`packages/core/src/text/segment.ts\` 的 \`segmentText\` 先切分汉字。
2. 写入 FTS 与查询走同一套分词。
3. 用 \`kmind search\` 复核命中。

## 注意事项
只改 FTS 派生列，不要改 Markdown 正文。

## 红线规避
禁止把中文查询失败归因成库是空的。

## 现象
中文查询为空。
## 根因
unicode61 不切分汉字。
## 正确做法
先分词再写入 FTS。
`;
    const res = assessCaptureQuality(body, 'pitfall', { title: '中文召回为空' });
    expect(res.ok).toBe(false);
    expect(res.reasons.some((r) => r.includes('适用场景'))).toBe(true);
  });

  it('given transferable card without actionable verification when assessed then rejected', () => {
    const body = `hello 导出保持纯函数，供单测锚定。

${DETAILED_FEATURE}
## 适用场景
导出纯函数供单测锚定，且调用方只需拿到返回值时。
## 适用边界
不覆盖协议说明或会话编译闸门。
## 验证方式
确认前补充可核对证据。
`;
    const res = assessCaptureQuality(body, 'best_practice', {
      title: 'hello 纯函数导出',
    });
    expect(res.ok).toBe(false);
    expect(res.reasons.some((r) => r.includes('验证方式'))).toBe(true);
  });

  it('given problem_solution without solves when assessed then rejected', () => {
    const body = `平台接入统一走 descriptor，不再新增 adapters 引用。

${DETAILED_FEATURE}
## 适用场景
平台接入仍走旧 adapters 注册表时。
## 适用边界
只覆盖 descriptor 接入，不覆盖遗留内部件的删除。
## 验证方式
运行 \`kmind search "descriptor 接入"\` 并确认方案卡可召回。
`;
    const res = assessCaptureQuality(body, 'problem_solution', {
      title: '平台接入统一到 descriptor',
      links: [],
    });
    expect(res.ok).toBe(false);
    expect(res.reasons.some((r) => r.includes('solves'))).toBe(true);
  });

  it('given architecture body without lead when assessed then rejected', () => {
    const body = DETAILED_FEATURE.replace(
      '编译手工 raw 时跳过 session，并按质量闸拦截过短正文。\n\n',
      '',
    );
    const res = assessCaptureQuality(body, 'architecture_design', {
      title: 'session 编译闸门',
    });
    expect(res.ok).toBe(false);
    expect(res.reasons.some((r) => r.includes('一句话结论'))).toBe(true);
  });

  it('given existing architecture card without lead when assessed then format gate skipped', () => {
    const body = DETAILED_FEATURE.replace(
      '编译手工 raw 时跳过 session，并按质量闸拦截过短正文。\n\n',
      '',
    );
    const res = assessCaptureQuality(body, 'architecture_design', {
      title: 'session 编译闸门',
      existingCard: true,
    });
    expect(res.reasons.some((r) => r.includes('一句话结论'))).toBe(false);
  });
});
