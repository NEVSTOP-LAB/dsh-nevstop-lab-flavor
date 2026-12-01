/**
 * 语义判重：回合结束时用一次小请求判断未完成条目里哪些是同一件事，
 * 保留最新的一条、把更早的标为完成。与按文本相似度的机械去重不同，改写措辞也能识别。
 *
 * 只由宿主读结果并勾选：模型不新增条目、不改文本；调用方只接受「早于本轮」的 id。
 */
import { collectText } from './extract.js'

export const SEMANTIC_PROMPT = [
  '你是备忘录整理器。输入是本会话仍未完成的条目，每行格式：轮次 | id | 文本。',
  '找出表达同一件事、同一个待办的条目组：每组只保留最新的一条（轮次最大；同轮保留信息最全的），其余列入 drop。',
  '被更新结论明确取代、或已经失效的旧条目也列入 drop。',
  '措辞相近但对象、动作或范围不同的不要合并；证据不明确就不要列入。',
  '只输出 JSON，形如 {"drop":[{"id":"m_xxx","reason":"duplicate"}]}；reason 取 duplicate 或 obsolete；没有可去掉的就输出 {"drop":[]}。',
  '不要输出说明文字，也不要改写输入里的文本。',
].join('\n')

/** 一次判重最多看多少条：只取最近的，避免长会话把输入撑爆。 */
export const SEMANTIC_MAX_ITEMS = 60
const SEMANTIC_TEXT_LIMIT = 160
const SEMANTIC_REASONS = ['duplicate', 'obsolete']

/**
 * 组装判重输入：`轮次 | id | 文本`，按轮次升序，文本压成一行并截短。
 * @param items - `openMemoItems` 返回的条目。
 * @returns 多行文本。
 */
export function semanticInput(items) {
  const list = Array.isArray(items) ? items.slice(-SEMANTIC_MAX_ITEMS) : []
  return list
    .map((item) => item.turn + ' | ' + item.id + ' | ' + String(item.text).replace(/\s+/g, ' ').slice(0, SEMANTIC_TEXT_LIMIT))
    .join('\n')
}

/**
 * 解析模型输出：允许 ```json 围栏与前后说明文字，只保留合法 id 与 reason。
 * @param text - 模型原始输出。
 * @returns `{ drop, failure }`。
 */
export function parseSemanticResult(text) {
  const source = typeof text === 'string' ? text : ''
  const start = source.indexOf('{')
  const end = source.lastIndexOf('}')
  if (start < 0 || end <= start) return { drop: [], failure: 'no json' }
  let parsed
  try {
    parsed = JSON.parse(source.slice(start, end + 1))
  } catch {
    return { drop: [], failure: 'invalid json' }
  }
  const list = parsed !== null && parsed !== undefined && Array.isArray(parsed.drop) ? parsed.drop : []
  const drop = []
  for (const entry of list) {
    if (entry === null || entry === undefined || typeof entry.id !== 'string' || entry.id === '') continue
    const reason = SEMANTIC_REASONS.includes(entry.reason) ? entry.reason : 'duplicate'
    drop.push({ id: entry.id, reason })
  }
  return { drop, failure: '' }
}

/**
 * 只保留「早于本轮、且真实存在」的 id：本轮新写入的条目永远保留，避免把刚收录的内容勾掉。
 * @param items - 当前未完成条目（含本轮新增）。
 * @param drop - 模型给出的待勾选条目。
 * @param currentTurn - 当前轮次。
 * @returns id 数组。
 */
export function olderDropIds(items, drop, currentTurn) {
  const older = new Set((Array.isArray(items) ? items : []).filter((item) => item.turn < currentTurn).map((item) => item.id))
  return (Array.isArray(drop) ? drop : []).map((entry) => entry.id).filter((id) => typeof id === 'string' && older.has(id))
}

/**
 * 执行一次语义判重调用。
 * @param options - `llm` 服务、模型选择、会话标识、取消信号与待判定的条目。
 * @returns `{ drop, failure }`；失败时 `drop` 为空，调用方回退到机械去重。
 */
export async function judgeSemanticRemovals(options) {
  const source = options !== null && options !== undefined ? options : {}
  const { llm, selection, sessionId, signal, items } = source
  const empty = { drop: [], failure: '' }
  if (!Array.isArray(items) || items.length < 2) return { ...empty, failure: 'not enough items' }
  if (llm === null || llm === undefined || typeof llm.stream !== 'function') return { ...empty, failure: 'llm service unavailable' }
  const provider = selection !== null && selection !== undefined && typeof selection.provider === 'string' ? selection.provider : ''
  const model = selection !== null && selection !== undefined && typeof selection.model === 'string' ? selection.model : ''
  if (provider === '' || model === '') return { ...empty, failure: 'no provider or model' }
  const stream = llm.stream({
    provider,
    model,
    system: SEMANTIC_PROMPT,
    messages: [{ role: 'user', content: [{ type: 'text', text: semanticInput(items) }] }],
    ...(typeof sessionId === 'string' && sessionId !== '' ? { sessionId } : {}),
    maxTokens: 800,
    signal,
  })
  const collected = await collectText(stream)
  if (collected.text.trim() === '') return { ...empty, failure: collected.failure !== '' ? collected.failure : 'empty reply' }
  const parsed = parseSemanticResult(collected.text)
  if (parsed.failure !== '') return { ...empty, failure: parsed.failure }
  return parsed
}
