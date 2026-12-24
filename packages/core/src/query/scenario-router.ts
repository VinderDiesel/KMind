import type { KnowledgeType } from '@kmind/shared';

/** Scenario the query is asking about; drives which knowledge types a pack surfaces. */
export type ScenarioIntent =
  | 'troubleshoot'
  | 'howto'
  | 'requirement'
  | 'architecture'
  | 'case'
  | 'general';

export interface ScenarioRoute {
  intent: ScenarioIntent;
  /** Types to fill first, in priority order. */
  types: KnowledgeType[];
}

const ROUTES: Record<ScenarioIntent, KnowledgeType[]> = {
  troubleshoot: ['pitfall', 'problem_solution', 'problem', 'outcome'],
  howto: ['tool_usage', 'process_spec', 'code_snippet', 'best_practice'],
  requirement: ['best_practice', 'pitfall', 'architecture_design', 'process_spec', 'concept'],
  architecture: ['architecture_design', 'concept', 'best_practice', 'pitfall'],
  case: ['problem', 'problem_solution', 'outcome', 'pitfall'],
  general: ['pitfall', 'problem_solution', 'architecture_design', 'process_spec', 'best_practice'],
};

const RULES: Array<[ScenarioIntent, RegExp]> = [
  ['troubleshoot', /报错|失败|踩坑|不生效|异常|崩溃|超时|为空|不一致|误报|漏|挂了|为什么|出错|broken|fail|error|bug/i],
  ['case', /案例|上次|之前怎么|复盘|事故|incident|postmortem/i],
  ['requirement', /需求|评估|该不该|要不要|是否应该|可行性|优先级/],
  ['architecture', /架构|边界|取舍|设计|分层|数据流|依赖关系/],
  ['howto', /怎么|如何|怎样|用法|命令|配置|接入|步骤|初始化|how to|usage/i],
];

/**
 * Route a free-text scenario to an intent and the knowledge types it needs.
 * First matching rule wins; unmatched queries get the general mix so a pack
 * still covers pitfalls and decisions instead of a single card.
 */
export function routeScenario(query: string): ScenarioRoute {
  const q = query.trim();
  for (const [intent, re] of RULES) {
    if (re.test(q)) return { intent, types: ROUTES[intent] };
  }
  return { intent: 'general', types: ROUTES.general };
}
