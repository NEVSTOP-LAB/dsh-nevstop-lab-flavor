/**
 * 备忘录的宿主半侧：配置驱动的启用状态、提示词段落与 `memo_operation` 工具。
 *
 * 设计约束：
 * - 功能关闭时不注册工具，提示词段落返回空串，模型侧完全消失；
 * - 段落即使在关闭时也保持注册，切换开关不需要重载插件；
 * - 所有注册都包在调用方的 effect 里，卸载即移除；任何一步失败都只让该功能缺席，不抛到插件外。
 */
import { appendFile } from 'node:fs/promises'
import { join } from 'node:path'
import { extractCallouts } from './callouts.js'
import { anchorQuotes, extractReminders, locateQuote } from './extract.js'
import { mergeMemoItems } from './merge.js'
import { extractOpenItems } from './openitems.js'
import { stripAssistantPlans } from './plans.js'
import { addMemoItems, captureSignature, closeMemoItemsByIds, confirmStoredMemo, dedupeStoredMemo, memoRoot, openMemoItems, readMemo, reorderMemoGroup, subagentMemoLabel } from './store.js'
import { judgeSemanticRemovals, olderDropIds } from './semantic.js'
import { readTurn } from './turn.js'
import { resolveReviewPrompt } from './prompt.js'
import { createMemoOperationTool } from './tool.js'

const SECTION_NAME = 'dsh-nevstop-lab-flavor:memo'
const SECTION_ORDER = 9000

const settings = { enabled: true, injectPrompt: true, reviewPrompt: '', autoCallouts: true, autoExtract: true, extractProvider: '', extractModel: '', extractPrompt: '', semanticDedupe: true }
const watchers = new Set()
/** 每个会话最近一次「有未完成条目却没复核」的轮次：面板据此提示，进程重启后清空。 */
const reviewGaps = new Map()

/**
 * 复核状态：上一轮收尾时有没有漏掉 memo_operation 的 read/update。
 * @param sessionId - 会话标识。
 * @returns `{ missing, turn }`：`missing` 为真时 `turn` 是漏复核的那一轮。
 */
export function memoReviewState(sessionId) {
  const gap = reviewGaps.get(sessionId)
  if (typeof gap !== 'number') return { missing: false, turn: 0 }
  return { missing: true, turn: gap }
}

/** 由配置读写处调用：同步最新开关并通知已挂载的宿主半侧。 */
export function setMemoSettings(config) {
  const features = config !== null && config !== undefined && config.features !== null && config.features !== undefined ? config.features : {}
  const memo = config !== null && config !== undefined && config.memo !== null && config.memo !== undefined ? config.memo : {}
  settings.enabled = features.memo !== false
  settings.injectPrompt = memo.injectPrompt !== false
  settings.reviewPrompt = typeof memo.reviewPrompt === 'string' ? memo.reviewPrompt : ''
  settings.autoCallouts = memo.autoCallouts !== false
  settings.autoExtract = memo.autoExtract !== false
  settings.extractProvider = typeof memo.extractProvider === 'string' ? memo.extractProvider.trim() : ''
  settings.extractModel = typeof memo.extractModel === 'string' ? memo.extractModel.trim() : ''
  settings.extractPrompt = typeof memo.extractPrompt === 'string' ? memo.extractPrompt : ''
  settings.semanticDedupe = memo.semanticDedupe !== false
  for (const watcher of watchers) {
    try {
      watcher()
    } catch {
      // 单个观察者失败不影响其余功能。
    }
  }
}

export function memoEnabled() {
  return settings.enabled
}

export function memoPromptText() {
  return settings.enabled && settings.injectPrompt ? resolveReviewPrompt(settings.reviewPrompt) : ''
}

const EVENT_SCAN = 200

/** 把助手消息的文本块拼成全文。 */
function textOfContent(content) {
  if (!Array.isArray(content)) return ''
  let text = ''
  for (const block of content) {
    if (block === null || block === undefined || block.type !== 'text' || typeof block.text !== 'string') continue
    text += text === '' ? block.text : '\n' + block.text
  }
  return text
}

/** 取本次回合最后一条助手消息的全文；读不到时返回空串。 */
function lastAssistantText(session) {
  try {
    if (typeof session.snapshotEvents !== 'function' || typeof session.seq !== 'number' || session.seq <= 0) return ''
    const from = Math.max(0, session.seq - EVENT_SCAN)
    const events = session.snapshotEvents(from, session.seq)
    if (!Array.isArray(events)) return ''
    for (let index = events.length - 1; index >= 0; index -= 1) {
      const event = events[index]
      if (event === null || event === undefined || event.type !== 'assistant/message') continue
      const message = event.data !== null && event.data !== undefined ? event.data.message : undefined
      return message !== null && message !== undefined ? textOfContent(message.content) : ''
    }
  } catch {
    // 读取失败时跳过自动捕获，不影响回合。
  }
  return ''
}

/**
 * 一轮的顶层条目按它在本轮回复里首次出现的位置排序；定位不到的排在最后并保持写入顺序。
 * 子代理节点不是本轮回复里的原文，不参与排序：它们保持原有相对顺序、排在已定位条目之后。
 * 定位键用条目的原文 `quote`。
 */
export function orderByReply(doc, turn, reply) {
  const group = doc.groups.find((entry) => entry.turn === turn)
  if (group === undefined) return []
  const keyed = []
  group.items.forEach((node, index) => {
    if (node.subagent === true) return
    const quote = typeof node.quote === 'string' && node.quote !== '' ? node.quote : node.text
    const located = locateQuote(quote, reply)
    keyed.push({ id: node.id, index, at: located === null ? Number.POSITIVE_INFINITY : located.start })
  })
  if (!keyed.some((entry) => Number.isFinite(entry.at))) return []
  keyed.sort((left, right) => (left.at === right.at ? left.index - right.index : left.at - right.at))
  return keyed.map((entry) => entry.id)
}

/**
 * 复核诊断：本轮开始前有未完成条目，但 Agent 这一轮既没 `read` 也没 `update`。
 * @param openBefore - 本轮开始前的未完成条目数。
 * @param reviewedTurn - 本会话最近一次复核（read/update）的轮次；没有时是 `undefined`。
 * @param turn - 当前轮次。
 */
export function shouldLogReviewMissing(openBefore, reviewedTurn, turn) {
  return openBefore > 0 && reviewedTurn !== turn
}

/**
 * 子代理名字：优先取 `subagents.namesOf(agent).self`（如 `reviewer`），
 * 取不到时退回子代理会话里的 `subagent/descriptor` 描述，都没有则为空。
 */
function subagentNameOf(session, agent, subagents) {
  try {
    const names = subagents.namesOf(agent)
    if (names !== null && names !== undefined && typeof names.self === 'string' && names.self !== '') return names.self
  } catch {
    // 没有常驻激活时（例如一次性子代理已收尾）退回会话里的描述。
  }
  try {
    if (typeof session.snapshotEvents !== 'function' || typeof session.seq !== 'number' || session.seq <= 0) return ''
    const from = Math.max(0, session.seq - EVENT_SCAN)
    const events = session.snapshotEvents(from, session.seq)
    if (!Array.isArray(events)) return ''
    for (let index = events.length - 1; index >= 0; index -= 1) {
      const event = events[index]
      if (event === null || event === undefined || event.type !== 'subagent/descriptor') continue
      const label = event.data !== null && event.data !== undefined ? event.data.label : undefined
      if (typeof label === 'string' && label !== '') return label
    }
  } catch {
    // 读不到描述就算了，节点标题退回「子代理」。
  }
  return ''
}

/**
 * 自动收录的落点：普通会话写自己的文件；子代理的回合结束并入根会话的当前轮次，
 * 条目挂在「子代理(<名字>)」节点下，用户只需要看一个面板。
 * @param session - 回合结束的会话，可能是子代理。
 * @param agents - `agents` 服务，按会话取回代理。
 * @param subagents - `subagents` 服务，取根代理与名字。
 * @returns `{ session, name, subagent }`；解析失败时退回写自己的文件。
 */
export function memoCaptureTargetOf(session, agents, subagents) {
  const own = { session, name: '', subagent: false }
  try {
    if (session === null || session === undefined || typeof session.id !== 'string') return own
    const header = session.header
    if (header === null || header === undefined || header.origin !== 'subagent') return own
    if (agents === null || agents === undefined || subagents === null || subagents === undefined) return own
    if (typeof agents.get !== 'function' || typeof subagents.rootOf !== 'function') return own
    const agent = agents.get(session.id)
    if (agent === null || agent === undefined) return own
    const root = subagents.rootOf(agent)
    if (root === null || root === undefined || root === agent) return own
    const rootSession = root.session
    if (rootSession === null || rootSession === undefined || typeof rootSession.id !== 'string' || rootSession.id === '') return own
    return { session: rootSession, name: subagentNameOf(session, agent, subagents), subagent: true }
  } catch {
    return own
  }
}

/**
 * 在 `tools` 与 `systemPrompt` 都可用的 scope 上挂载模型侧。
 * @param scope - 已注入 `tools`、`systemPrompt` 的 Cordis scope。
 * @returns 释放函数；调用方的 effect 负责调用。
 */
export function mountMemo(scope) {
  const tools = scope.get('tools')
  const systemPrompt = scope.get('systemPrompt')
  let subagents
  try {
    subagents = scope.get('subagents')
  } catch {
    subagents = undefined
  }
  // 子代理收录需要按会话找回代理与根会话；服务缺席时退回各写各的文件。
  let agents
  try {
    agents = scope.get('agents')
  } catch {
    agents = undefined
  }
  const disposers = []
  if (systemPrompt !== null && systemPrompt !== undefined && typeof systemPrompt.section === 'function') {
    disposers.push(
      systemPrompt.section({
        name: SECTION_NAME,
        order: SECTION_ORDER,
        text: () => memoPromptText(),
      }),
    )
  }
  let disposeTools = []
  let llm = null
  let defaultModel = null
  // 这两个服务必须经 inject 才可访问；直接 get 会抛错并被吞掉，提取器就永远不跑。
  if (typeof scope.inject === 'function') {
    disposers.push(scope.inject(['llm', 'agentDefaultModel'], (injected) => {
      llm = injected.get('llm')
      defaultModel = injected.get('agentDefaultModel')
    }))
    // 同上：`agents` 也要经 inject 才稳定可取，否则子代理收录会一直退回各写各的文件。
    disposers.push(scope.inject(['agents'], (injected) => {
      agents = injected.get('agents')
    }))
  }
  /** 每个会话最近一次捕获的签名：同一次回复只提取一次。 */
  const lastCapture = new Map()
  /** 每个会话最近一次由 Agent 执行复核的轮次：只用于诊断「本轮没有复核」。 */
  const lastReview = new Map()

  const logExtract = (message) => {    try {
      void appendFile(join(memoRoot(), '_extract.log'), new Date().toISOString() + ' ' + message + '\n', 'utf8').catch(() => {})
    } catch {
      // 诊断日志失败不影响提取。
    }
  }
  // 回合结束自动收录：先用轻量提取器判断「这一轮回复里有什么值得记住」，
  // 不可用时回退到 callout 规则；失败不影响回合与会话。
  if (typeof scope.on === 'function') {
    disposers.push(scope.on('session/event', (session, event) => {
      if (!settings.enabled) return
      try {
        if (event === null || event === undefined || event.type !== 'turn/end') return
        const turn = event.data !== null && event.data !== undefined && typeof event.data.turn === 'number' ? event.data.turn : undefined
        if (turn === undefined) return
        // 压缩等合成事件可能带 0 或负数轮次：不跳过，记一行日志后交给写入侧新开「(新一轮)」。
        if (turn < 1) logExtract('turn fallback: event=' + turn + ' | session=' + (typeof session.id === 'string' ? session.id : ''))
        const reply = lastAssistantText(session)
        if (reply === '') return
        // 子代理的收录并入根会话：轮次、提示词与清单都按根会话读，条目挂到「子代理(<名字>)」节点下。
        const target = memoCaptureTargetOf(session, agents, subagents)
        const targetSession = target.session
        const sessionId = targetSession !== null && targetSession !== undefined && typeof targetSession.id === 'string' ? targetSession.id : ''
        if (sessionId === '') return
        const label = target.subagent ? subagentMemoLabel(target.name) : ''
        const route = target.subagent ? ' | sub=' + (target.name === '' ? '?' : target.name) : ''
        const read = readTurn(targetSession)
        // 同一次回复可能被真实回合与压缩产生的合成事件各触发一次：按「轮次 + 回复特征」去重，避免重复提取。
        const signature = captureSignature(read.turn, reply, target.subagent ? target.name : '')
        if (lastCapture.get(sessionId) === signature) return
        if (lastCapture.size > 200) lastCapture.clear()
        lastCapture.set(sessionId, signature)
        const prompt = read.prompt
        void (async () => {
          let extracted = { items: [], dropped: [], failure: '' }
          let raw = ''
          let failure = ''
          // 复核诊断：本条回复之前仍未完成的主会话条目，只用于日志，不参与提取。
          const openBefore = target.subagent ? [] : openMemoItems(await readMemo(sessionId), { includeSubagents: false })
          // 提取与语义判重共用同一个模型选择：显式配置优先，留空跟随默认模型。
          const current = defaultModel !== null && defaultModel !== undefined && typeof defaultModel.currentSelection === 'function' ? defaultModel.currentSelection() : undefined
          const selection = {
            provider: settings.extractProvider !== '' ? settings.extractProvider : (current !== null && current !== undefined ? current.provider : ''),
            model: settings.extractModel !== '' ? settings.extractModel : (current !== null && current !== undefined ? current.model : ''),
          }
          if (settings.autoExtract) {
            if (llm === null || llm === undefined || defaultModel === null || defaultModel === undefined) {
              failure = 'llm or agentDefaultModel not injected'
            } else {
              try {
                extracted = await extractReminders({
                  llm,
                  selection,
                  prompt,
                  reply,
                  sessionId,
                  promptText: settings.extractPrompt,
                  signal: AbortSignal.timeout(25000),
                  onRaw: (value) => {
                    raw = value
                  },
                })
                if (extracted.failure !== '') failure = 'extract: ' + extracted.failure
                else if (extracted.items.length === 0) failure = 'model returned nothing'
              } catch (error) {
                const message = error !== null && error !== undefined && typeof error.message === 'string' ? error.message : String(error)
                failure = 'call failed: ' + message
              }
            }
          }
          // callout 与待办清单按原文确定性收录：整块 callout、整段清单（父项 + 全部子项）
          // 不依赖模型是否成功，模型只补充清单之外的提醒；两者走同一套合并与去重。
          const extras = []
          if (settings.autoCallouts) {
            for (const callout of extractCallouts(reply)) extras.push({ text: callout.text, callout: callout.kind, whole: true })
            for (const item of extractOpenItems(reply)) extras.push(item)
          }
          const rule = stripAssistantPlans(extras)
          if (rule.dropped.length > 0) {
            const shortDrop = rule.dropped.map((text) => String(text).replace(/\s+/g, ' ').slice(0, 40)).join(' | ').slice(0, 200)
            logExtract('skipped own-plan ' + rule.dropped.length + ' | ' + shortDrop + ' | session=' + sessionId + route)
          }
          // 模型条目已按原文校验；规则兜底条目取自回复但去掉过记号，这里回填原文定位供面板跳转。
          const items = anchorQuotes(mergeMemoItems(extracted.items, rule.items), [reply])
          if (failure !== '') logExtract(failure + ' | items=' + items.length + ' | raw=' + String(raw).replace(/\s+/g, ' ').slice(0, 240) + ' | session=' + sessionId + route)
          if (items.length > 0) {
            const added = await addMemoItems(sessionId, { turn: read.turn, prompt, items, ...(label === '' ? {} : { parentText: label }) })
            if (label !== '') {
              logExtract('subagent merged ' + items.length + ' item(s) | ' + label + route + ' | session=' + sessionId)
            } else {
              // 模型条目与规则兜底条目各自追加，这里按回复原文位置把本轮分组摆正。
              const orderedIds = orderByReply(added.doc, added.turn, reply)
              if (orderedIds.length > 0) {
                const reordered = await reorderMemoGroup(sessionId, { turn: added.turn, orderedIds }).catch(() => ({ moved: 0 }))
                if (reordered.moved > 0) logExtract('ordered ' + reordered.moved + ' item(s) | turn=' + added.turn + ' | session=' + sessionId)
              }
            }
          }
          // 日志里只放短引：压掉换行，避免一条日志被拆行或伪造字段。
          const shortList = (list) => list.map((text) => String(text).replace(/\s+/g, ' ').slice(0, 60)).join(' | ').slice(0, 200)
          const droppedList = Array.isArray(extracted.dropped) ? extracted.dropped : []
          if (droppedList.length > 0) logExtract('dropped not-verbatim ' + droppedList.length + ' | ' + shortList(droppedList) + ' | session=' + sessionId + route)
          // 语义判重：用提取模型判断未完成条目里哪些是同一件事，保留最新的一条、勾掉更早的。
          // 只勾掉早于本轮的 id，本轮新写入的永远保留；成功时不再跑机械去重。
          // 模型不可用或失败时退回机械去重；子代理记录仍用它自己作用域内的机械去重。
          let semanticDone = false
          if (label === '' && settings.semanticDedupe && llm !== null && llm !== undefined && read.turn >= 1) {
            try {
              const doc = await readMemo(sessionId)
              const open = openMemoItems(doc, { includeSubagents: false })
              const olderIds = new Set(open.filter((item) => item.turn < read.turn).map((item) => item.id))
              if (open.length < 2 || olderIds.size === 0) {
                semanticDone = true
              } else {
                const judged = await judgeSemanticRemovals({ llm, selection, sessionId, signal: AbortSignal.timeout(20000), items: open })
                if (judged.failure === '') {
                  semanticDone = true
                  const ids = olderDropIds(open, judged.drop, read.turn)
                  if (ids.length > 0) {
                    const closed = await closeMemoItemsByIds(sessionId, ids).catch(() => ({ count: 0, texts: [] }))
                    if (closed.count > 0) logExtract('semantic closed ' + closed.count + ' | ' + shortList(closed.texts) + ' | session=' + sessionId + route)
                  }
                } else {
                  logExtract('semantic failed ' + judged.failure + ' | session=' + sessionId + route)
                }
              }
            } catch (error) {
              const message = error !== null && error !== undefined && typeof error.message === 'string' ? error.message : String(error)
              logExtract('semantic failed ' + message + ' | session=' + sessionId + route)
            }
          }
          if (!semanticDone) {
            // 机械去重：确定性检查、不调用模型；只在语义判重没有完成时兜底。
            const dedupeResult = await dedupeStoredMemo(sessionId).catch(() => ({ count: 0, merges: [] }))
            if (dedupeResult.count > 0) {
              const pairs = dedupeResult.merges
                .slice(0, 3)
                .map((merge) => 'kept=' + String(merge.kept).replace(/\s+/g, ' ').slice(0, 40) + ' dropped=' + String(merge.dropped).replace(/\s+/g, ' ').slice(0, 40))
                .join(' | ')
              logExtract('deduped ' + dedupeResult.count + ' | ' + pairs + ' | session=' + sessionId + route)
            }
          }
          // 已修复确认：本轮回复点到条目原文、且同一行写明「已修复 / 已通过」，由宿主直接勾掉。
          const confirmed = await confirmStoredMemo(sessionId, { reply, scope: label === '' ? '' : label }).catch(() => ({ count: 0, pairs: [] }))
          if (confirmed.count > 0) {
            const shortConfirm = confirmed.pairs.map((text) => String(text).replace(/\s+/g, ' ').slice(0, 40)).join(' | ').slice(0, 200)
            logExtract('confirmed ' + confirmed.count + ' | ' + shortConfirm + ' | session=' + sessionId + route)
          }
          if (label === '') {
            // 复核诊断：此前有未完成条目、但本轮既没 read 也没 update 时记一行，并在面板里留一句提醒。
            if (shouldLogReviewMissing(openBefore.length, lastReview.get(sessionId), read.turn)) {
              logExtract('review missing | open=' + openBefore.length + ' | turn=' + read.turn + ' | session=' + sessionId)
              reviewGaps.set(sessionId, read.turn)
              if (reviewGaps.size > 200) reviewGaps.clear()
            }
          }
        })().catch(() => {})
      } catch {
        // 自动收录是尽力而为：任何失败都不影响回合与会话。
      }
    }))
  }
  const syncTools = () => {
    if (settings.enabled && disposeTools.length === 0) {
      if (tools === null || tools === undefined || typeof tools.register !== 'function') return
      try {
        disposeTools = [tools.register(createMemoOperationTool({
          subagents,
          onOperation: (entry) => {
            if (entry.op !== 'read' && entry.op !== 'update') return
            lastReview.set(entry.sessionId, entry.turn)
            // 已经复核过就把提醒清掉：面板提示的是「上一轮收尾没复核」。
            reviewGaps.delete(entry.sessionId)
            if (lastReview.size > 200) lastReview.clear()
            if (entry.op === 'update' && entry.updated > 0) {
              logExtract('agent ticked ' + entry.updated + ' | turn=' + entry.turn + ' | session=' + entry.sessionId)
            }
          },
        }))]
      } catch (error) {
        // 注册失败让工具缺席，但留下可排查的痕迹，不静默吞掉；下一次同步会重试。
        console.warn('dsh-nevstop-lab-flavor: memo_operation registration failed:', error)
      }
      return
    }
    if (!settings.enabled && disposeTools.length > 0) {
      for (const dispose of disposeTools) {
        try {
          dispose()
        } catch {
          // 反注册失败时保持原状，下一次同步再试。
        }
      }
      disposeTools = []
    }
  }
  watchers.add(syncTools)
  syncTools()
  scope.effect(
    () => () => {
      watchers.delete(syncTools)
      for (const dispose of disposeTools) {
        try {
          dispose()
        } catch {
          // 卸载路径不抛错。
        }
      }
      disposeTools = []
      for (const dispose of disposers) {
        try {
          dispose()
        } catch {
          // 同上。
        }
      }
    },
    'dsh-nevstop-lab-flavor: memo model surface',
  )
}

