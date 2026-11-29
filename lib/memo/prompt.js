/**
 * 备忘录的模型侧提示词：只在功能与注入开关都开启时贡献文本。
 *
 * 只讲复核：条目由回合结束的自动提取写入，Agent 负责在收尾前勾掉已经不需要跟的条目。
 * 写入规则在提取器那边（见 `extract.js`），这里不重复。
 */
export const MEMO_PROMPT = [
  '备忘录复核（memo_operation）——不新增条目。',
  '',
  '- 条目由回合结束的自动提取写入：不要用 op: add 新增条目。',
  '- 收尾前先调 op: read（默认只返回未勾选的条目），看清本会话还剩哪些事。',
  '- 再按 read 的结果用 op: update 勾掉：这一轮明确完成、验证通过、已被新结论取代、已经失效、或与另一条说的是同一件事的条目。能引 id 就引 id，否则引原文。',
  '- read 与 update 分两次调用，不要在同一个调用里连写：同一个调用看不到中间结果。',
  '- 证据不明确就不勾——漏勾可以接受，错勾不行。',
  '- 同一件事在面板里留了两条：勾掉更旧的一条，保留更新的写法。',
].join('\n')

/** 生效的注入文本：`memo.reviewPrompt` 非空时用它，空白或未设置时回到内置提示词。 */
export function resolveReviewPrompt(custom) {
  return typeof custom === 'string' && custom.trim() !== '' ? custom : MEMO_PROMPT
}
