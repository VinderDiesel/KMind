import type { AssetTypeDef, AssetTypeRule, LegacyQualityProfile } from '@kmind/shared';
import { typeIdToOntologyClass } from '@kmind/shared';

interface BuiltinInput {
  id: string;
  label?: string;
  scaffold?: string;
  guidance?: string;
  requiredSections?: string[];
  rules?: AssetTypeRule[];
  classifyPatterns?: string[];
  ontologyClass?: string;
  kernel?: boolean;
  legacyProfile?: LegacyQualityProfile;
  enabled?: boolean;
}

function def(partial: BuiltinInput): AssetTypeDef {
  return {
    id: partial.id,
    enabled: partial.enabled ?? true,
    label: partial.label,
    scaffold: partial.scaffold ?? '',
    guidance: partial.guidance ?? '',
    requiredSections: partial.requiredSections ?? [],
    rules: partial.rules ?? [],
    classifyPatterns: partial.classifyPatterns ?? [],
    ontologyClass:
      partial.ontologyClass ?? typeIdToOntologyClass(partial.id),
    kernel: partial.kernel,
    legacyProfile: partial.legacyProfile,
  };
}

/**
 * Builtin asset type definitions (ADR-001). Vault YAML deep-merges on top.
 */
export const BUILTIN_ASSET_TYPES: AssetTypeDef[] = [
  def({
    id: 'problem',
    kernel: true,
    label: '问题',
    legacyProfile: 'problem',
    scaffold: `一句话结论：写清未解症状与如何算解决。

## 症状
## 复现
## 验收标准
`,
    guidance:
      '可跟踪的未解问题：先写一句话结论，再写症状/复现/验收。不要把解决方案写进本卡；有方案则另建 problem_solution + links.solves。',
    classifyPatterns: ['未解决', '待排查', 'open issue', '问题跟踪', '症状', '复现步骤'],
  }),
  def({
    id: 'outcome',
    kernel: true,
    label: '实施结果',
    legacyProfile: 'outcome',
    scaffold: `一句话结论：写清验证结果与是否关闭问题。

## 结果
## 证据
## 残留风险
`,
    guidance:
      '方案落地后的验证证据。先写一句话结论。必须 links.verifies → problem；写清命令输出/指标/日期。',
    classifyPatterns: ['实施结果', '验证结果', '上线结果', 'outcome', 'verified', '验证通过'],
  }),
  def({
    id: 'problem_solution',
    kernel: true,
    label: '问题解决方案',
    legacyProfile: 'solution',
    scaffold: `一句话结论：何时套用、做什么、如何核对。

## 适用场景
## 适用边界
## 实现方式
## 注意事项
## 红线规避
## 验证方式
`,
    guidance:
      '针对 problem 的可执行方案。先写一句话结论，再写适用场景/边界便于按场景召回；建议 links.solves → problem。',
    classifyPatterns: ['fix', 'fixed', 'solution', 'resolve', '解决方案'],
  }),
  def({
    id: 'best_practice',
    label: '最佳实践',
    legacyProfile: 'feature',
    scaffold: `一句话结论：何时套用、做什么、如何核对。

## 适用场景
## 适用边界
## 实现方式
## 注意事项
## 红线规避
## 验证方式
`,
    guidance:
      '可复用约定：先写一句话结论，再写适用场景、边界、做法与禁止项（按场景召回）。',
    classifyPatterns: ['best practice', 'recommend', '最佳实践'],
  }),
  def({
    id: 'architecture_design',
    label: '架构设计',
    legacyProfile: 'feature',
    rules: [{ requireCodeCitation: true }],
    scaffold: `一句话结论：何时套用、做什么、如何核对。

## 适用场景
## 适用边界
## 实现方式
## 注意事项
## 红线规避
## 代码锚点
`,
    guidance:
      '架构决策须先写一句话结论与适用场景/边界，并含代码锚点（## 代码锚点 / path+符号 / capture.anchors）。一卡一事。',
    classifyPatterns: ['architect', 'event-driven', 'microservice', '设计架构'],
  }),
  def({
    id: 'tool_usage',
    label: '工具使用',
    legacyProfile: 'feature',
    rules: [{ requireCodeCitation: true }],
    scaffold: `一句话结论：何时套用、做什么、如何核对。

## 适用场景
## 适用边界
## 实现方式
## 注意事项
## 红线规避
## 代码锚点
`,
    guidance: '工具配置/技巧：先写一句话结论与适用场景/边界；含可核对路径或命令与代码锚点。',
    classifyPatterns: ['how to use', 'how to run', 'how to install', 'cli', '工具使用'],
  }),
  def({
    id: 'pitfall',
    label: '踩坑记录',
    legacyProfile: 'solution',
    scaffold: `一句话结论：何时套用、做什么、如何核对。

## 适用场景
## 适用边界
## 现象
## 根因
## 正确做法
## 实现方式
## 注意事项
## 红线规避
## 验证方式
`,
    guidance:
      '写可复现的坑与正确做法：先写一句话结论与适用场景/边界，避免空泛抱怨。',
    classifyPatterns: ['pitfall', '踩坑', 'gotcha', 'bug', 'regression'],
  }),
  def({
    id: 'code_snippet',
    label: '代码片段',
    legacyProfile: 'feature',
    rules: [{ requireCodeCitation: true }],
    scaffold: `一句话结论：何时套用、做什么、如何核对。

## 适用场景
## 适用边界
## 实现方式
## 注意事项
## 红线规避
## 代码锚点
`,
    guidance: '可复用实现：先写一句话结论与适用场景/边界；附代码锚点。',
    classifyPatterns: ['```', 'snippet', 'code sample', '代码片段'],
  }),
  def({
    id: 'process_spec',
    label: '流程规范',
    legacyProfile: 'feature',
    rules: [{ requireCodeCitation: true }],
    scaffold: `一句话结论：何时套用、做什么、如何核对。

## 适用场景
## 适用边界
## 实现方式
## 注意事项
## 红线规避
## 代码锚点
`,
    guidance: '团队流程固化：先写一句话结论与适用场景/边界；步骤可执行，含锚点或清单引用。',
    classifyPatterns: ['process', 'workflow', 'checklist', '流程规范'],
  }),
  def({
    id: 'concept',
    label: '项目概念',
    kernel: false,
    rules: [{ requireCodeCitation: true }],
    scaffold: `一句话结论：这个概念指什么、不指什么。

## 定义
## 易混淆对象
## 状态与作用域
## 工程映射
## 关键约束
## 验证入口
`,
    guidance:
      '领域概念/字段语义/状态作用域：先写一句话结论，再写定义、易混淆对象、作用域边界与工程映射（须代码锚点）；约束要能被测试或运行证据核对。',
    classifyPatterns: ['术语', '概念', '字段含义', '口径', '状态机', '语义'],
  }),
  def({
    id: 'incident',
    label: '事件/故障',
    kernel: false,
    scaffold: `一句话结论：发生了什么、影响什么、如何核对已恢复。

## 事件概述
## 时间线
## 影响面
## 根因
## 证据
## 关联经验
## 验证方式
`,
    guidance:
      '一次性事件/线上故障/事故记录：先写一句话结论，再写时间线、影响面、根因与证据；不写通用教训——可复用教训另建 pitfall/best_practice/problem_solution 并以 links 的 derives_from 指向本事件。',
    classifyPatterns: ['incident', '事故', '故障', 'postmortem', '复盘', '宕机'],
  }),
];
