/**
 * Default auto-review rubric for project bootstrap and personal mine.
 * Hierarchical, LLM-judge friendly; keep focused — no prose padding.
 * Wizards adopt this on Enter; users may replace with a custom standard.
 */
export const DEFAULT_AUTO_REVIEW_RUBRIC = [
  '# 升知识审稿标准',
  '',
  '## 角色',
  '判定本卡是否升为默认可检索知识。borderline → 拒绝。',
  '',
  '## 通过（须同时满足）',
  '1. 可独立复用：不依赖会话上下文，他人只读本卡即可执行或决策',
  '2. 可核验证据：含代码路径/符号、命令、复现步骤或明确前提',
  '3. 一卡一事：单一主题；禁止目录堆砌、总览冒充明细',
  '4. 类型匹配：正文符合声明的 type（架构≠踩坑≠工具用法≠未解问题）',
  '5. 结构完整：有实现/步骤 + 注意点 + 红线（或等价信息密度）',
  '6. 无敏感信息：无密钥、token、密码、隐私数据',
  '',
  '## 拒绝（命中任一即拒）',
  '- 空话、正确的废话、无步骤流水账、纯格式化/无结论的 diff 叙述',
  '- 编造 API/路径/数据；锚点与正文矛盾或锚点不可信',
  '- 多模块清单、浅层总览、未深挖的目录卡',
  '- 仅粘贴代码而无取舍、边界或失败处理说明',
  '',
  '## 输出约束',
  '只输出 JSON：{"accept":boolean,"reason":string}；reason 一句中文主因。',
].join('\n');
