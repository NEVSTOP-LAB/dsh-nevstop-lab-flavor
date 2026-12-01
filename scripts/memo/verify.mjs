#!/usr/bin/env node
/**
 * 备忘录存储校验：新增、去重、父子推导、勾选、分叉复制、坏文件恢复与路径校验。
 *
 * 只依赖 Node 内置模块，在 `.tmp/memo-verify` 下自建 `DSH_HOME`，跑完清理。
 * 任何断言失败打印 `memo verify: <原因>` 并以退出码 1 结束；全部通过输出一行 `memo verified`。
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { addMemoItems, captureSignature, closeMemoItemsByIds, confirmResolvedItems, confirmStoredMemo, copyMemo, countMemo, dedupeMemoItems, emptyMemo, flattenMemoItems, hasMemoData, openMemoItems, readExtractLog, readMemo, readMemoState, reorderMemoGroup, subagentMemoLabel, toggleMemoNode, updateMemoItems, writeMemo, memoRoot } from '../../lib/memo/store.js'
import { normalizeConfig } from '../../lib/config.js'
import { judgeSemanticRemovals, olderDropIds, parseSemanticResult, semanticInput } from '../../lib/memo/semantic.js'
import { memoCaptureTargetOf, orderByReply, shouldLogReviewMissing } from '../../lib/memo/index.js'
import { extractCallouts } from '../../lib/memo/callouts.js'
import { parseExtraction } from '../../lib/memo/extract.js'
import { anchorQuotes, enforceVerbatim, extractReminders, extractionInput, locateQuote, memoQuoteKey, parseExtractionResult } from '../../lib/memo/extract.js'
import { readTurn } from '../../lib/memo/turn.js'
import { DEFAULT_PROMPT as MEMO_DEFAULT_PROMPT } from '../../lib/memo/extract.js'
import { MEMO_PROMPT, resolveReviewPrompt } from '../../lib/memo/prompt.js'
import { supersedesMemoText } from '../../lib/memo/merge.js'
import { collectText } from '../../lib/memo/extract.js'
import { orderByAppearance } from '../../lib/memo/extract.js'
import { extractOpenItems } from '../../lib/memo/openitems.js'
import { isTableRowMemo, mergeMemoItems } from '../../lib/memo/merge.js'
import { assistantPlanSentence, stripAssistantPlans } from '../../lib/memo/plans.js'
import { createMemoOperationTool } from '../../lib/memo/tool.js'

const home = join(process.cwd(), '.tmp', 'memo-verify')
rmSync(home, { recursive: true, force: true })
mkdirSync(home, { recursive: true })
process.env.DSH_HOME = home

const session = 'sess-abc'
const failures = []
const check = (value, message) => {
  if (!value) failures.push(message)
}

try {
  const first = await addMemoItems(session, {
    turn: 1,
    prompt: '第一轮提示词',
    items: [
      { text: '补齐 CHANGELOG', children: ['写明默认值', '补一条示例'] },
      { text: '检查文档链接' },
      { text: '补齐 CHANGELOG' },
    ],
  })
  check(first.added === 2, '新增两条')
  check(first.skipped === 1, '同轮去重')
  check(first.total === 3, '子任务计入、父项不重复计入')
  check(first.unfinished === 3, '初始全部未完成')
  check(first.doc.groups.length === 1, '同轮归入一个分组')

  const again = await addMemoItems(session, { turn: 1, prompt: '第一轮提示词', items: [{ text: '检查文档链接' }] })
  check(again.added === 0 && again.skipped === 1, '跨调用去重')

  const parent = again.doc.groups[0].items.find((item) => item.children.length > 0)
  check(parent !== undefined, '子任务父项存在')
  if (parent !== undefined) {
    await toggleMemoNode(session, parent.children[0].id)
    const afterFirst = await readMemo(session)
    const parentFirst = afterFirst.groups[0].items.find((item) => item.id === parent.id)
    check(parentFirst !== undefined && parentFirst.done === false, '子任务未全勾时父项未完成')
    await toggleMemoNode(session, parent.children[1].id)
    const afterAll = await readMemo(session)
    const parentAfter = afterAll.groups[0].items.find((item) => item.id === parent.id)
    check(parentAfter !== undefined && parentAfter.done === true, '子任务全勾后父项完成')

    // 父项点击整组切换：未全完成时全部标记完成，已全完成时全部取消
    await toggleMemoNode(session, parent.children[0].id)
    const beforeBulk = await readMemo(session)
    const beforeBulkItem = beforeBulk.groups[0].items.find((item) => item.id === parent.id)
    check(beforeBulkItem !== undefined && beforeBulkItem.done === false, '取消一个子任务后父项回到未完成')
    const parentBulk = await toggleMemoNode(session, parent.id)
    check(parentBulk.ok === true, '父项可批量标记')
    const afterBulk = await readMemo(session)
    const afterBulkItem = afterBulk.groups[0].items.find((item) => item.id === parent.id)
    check(
      afterBulkItem !== undefined && afterBulkItem.done === true && afterBulkItem.children.every((child) => child.done === true),
      '父项点击把所有子任务标为完成',
    )
    const parentClear = await toggleMemoNode(session, parent.id)
    check(parentClear.ok === true, '已完成父项仍可点击')
    const afterClear = await readMemo(session)
    const afterClearItem = afterClear.groups[0].items.find((item) => item.id === parent.id)
    check(
      afterClearItem !== undefined && afterClearItem.done === false && afterClearItem.children.every((child) => child.done === false),
      '再次点击父项把所有子任务取消完成',
    )
  }

  const bread = await readMemo(session)
  const leaf = bread.groups[0].items.find((item) => item.children.length === 0)
  check(leaf !== undefined, '独立条目存在')
  if (leaf !== undefined) {
    const leafToggle = await toggleMemoNode(session, leaf.id)
    check(leafToggle.ok === true, '叶子条目可勾选')
  }

  const deep = await addMemoItems('sess-deep', {
    turn: 1,
    prompt: 'p',
    items: [{ text: '一级', children: [{ text: '二级', children: [{ text: '三级' }] }] }],
  })
  check(deep.added === 1 && deep.total === 1, '多层级条目只统计最深一层叶子')
  const deepDoc = await readMemo('sess-deep')
  const level3 = deepDoc.groups[0].items[0].children[0].children[0]
  await toggleMemoNode('sess-deep', level3.id)
  const afterDeep = await readMemo('sess-deep')
  const rootDeep = afterDeep.groups[0].items[0]
  check(rootDeep.done === true && rootDeep.children[0].done === true, '最深一层完成后逐级向上推导')

  const copied = await copyMemo(session, 'sess-fork')
  check(copied.ok === true && copied.copied === true, '分叉复制')
  check(copied.doc.sessionId === 'sess-fork', '复制后改写会话标识')
  const copyAgain = await copyMemo(session, 'sess-fork')
  check(copyAgain.copied === false, '分叉复制幂等')

  // 主文件坏掉但备份可用：读回备份、标记读取状态，写入前把坏文件原样留档。
  const sessionFile = join(memoRoot(), session + '.json')
  const beforeCorrupt = await readMemo(session)
  writeFileSync(sessionFile, '{ not json', 'utf8')
  const brokenState = await readMemoState(session)
  check(brokenState.ok === false && brokenState.backup === true, '坏文件改用备份并标记读取状态')
  check(brokenState.doc.groups.length === beforeCorrupt.groups.length, '备份内容完整读回')
  const recovered = await addMemoItems(session, { turn: 2, prompt: '第二轮', items: [{ text: '恢复后仍可写入' }] })
  check(recovered.added === 1, '坏文件之后仍可写入')
  check(readdirSync(memoRoot()).some((name) => name.startsWith(session + '.json.corrupt-')), '坏文件原样留档')

  const counts = countMemo(recovered.doc)
  check(counts.total === recovered.total, '计数与工具结果一致')

  // 每次成功写入前保留上一份；备份不包含本次新写入的内容。
  await addMemoItems('sess-backup', { turn: 1, prompt: 'p1', items: [{ text: '第一条备份数据' }] })
  await addMemoItems('sess-backup', { turn: 1, prompt: 'p1', items: [{ text: '第二条备份数据' }] })
  const backupDoc = JSON.parse(readFileSync(join(memoRoot(), 'sess-backup.json.bak'), 'utf8'))
  const backupTexts = backupDoc.groups[0].items.map((item) => item.text)
  check(backupTexts.includes('第一条备份数据'), '写入前保留上一份备份')
  check(backupTexts.every((text) => text !== '第二条备份数据'), '备份是上一版而不是当前版')

  // 并发写入串行化：两个批次都不丢。
  await Promise.all([
    addMemoItems('sess-concurrent', { turn: 1, prompt: 'p', items: [{ text: '并发批次 A' }] }),
    addMemoItems('sess-concurrent', { turn: 1, prompt: 'p', items: [{ text: '并发批次 B' }] }),
  ])
  const concurrentTexts = (await readMemo('sess-concurrent')).groups[0].items.map((item) => item.text)
  check(concurrentTexts.includes('并发批次 A') && concurrentTexts.includes('并发批次 B'), '并发写入不互相覆盖')

  // 主文件缺失但备份还在：用备份显示，写入后主文件恢复且旧条目不丢。
  await addMemoItems('sess-missing', { turn: 1, prompt: 'p', items: [{ text: '缺失前的数据' }] })
  await addMemoItems('sess-missing', { turn: 1, prompt: 'p', items: [{ text: '第二次数据' }] })
  rmSync(join(memoRoot(), 'sess-missing.json'), { force: true })
  const missingState = await readMemoState('sess-missing')
  check(missingState.ok === false && missingState.reason === 'missing' && missingState.backup === true, '主文件缺失时改用备份')
  const missingRestore = await addMemoItems('sess-missing', { turn: 2, prompt: 'p', items: [{ text: '恢复后的新条目' }] })
  const missingTexts = missingRestore.doc.groups.flatMap((group) => group.items.map((item) => item.text))
  check(missingTexts.includes('缺失前的数据') && missingTexts.includes('恢复后的新条目'), '写入后主文件恢复且旧条目仍在')

  // 空写保护：有数据时拒绝把文档写成空。
  const emptyRefused = await writeMemo('sess-backup', { groups: [] }).then(() => false, () => true)
  check(emptyRefused, '拒绝用空文档覆盖已有条目')
  check((await readMemo('sess-backup')).groups[0].items.length >= 1, '拒绝空写后原数据仍在')

  // 读失败（路径变成目录）时标记不可读并拒绝写入，绝不覆盖。
  await addMemoItems('sess-unreadable', { turn: 1, prompt: 'p', items: [{ text: '读失败前的数据' }] })
  const unreadableFile = join(memoRoot(), 'sess-unreadable.json')
  rmSync(unreadableFile, { force: true })
  rmSync(unreadableFile + '.bak', { force: true })
  mkdirSync(unreadableFile, { recursive: true })
  const unreadableState = await readMemoState('sess-unreadable')
  check(unreadableState.ok === false && unreadableState.reason === 'read', '读失败被标记为不可读')
  const unreadableWrite = await addMemoItems('sess-unreadable', { turn: 2, prompt: 'p', items: [{ text: '不该写进去' }] }).then(() => false, () => true)
  check(unreadableWrite, '读失败时拒绝写入')
  check(existsSync(unreadableFile), '读失败后原路径仍在')
  rmSync(unreadableFile, { recursive: true, force: true })

  // 坏文件且没有备份：标记损坏，写入时先留档再继续，不直接覆盖。
  writeFileSync(join(memoRoot(), 'sess-corrupt-nobackup.json'), '{ not json', 'utf8')
  const noBackupState = await readMemoState('sess-corrupt-nobackup')
  check(noBackupState.ok === false && noBackupState.reason === 'parse' && noBackupState.backup === false, '坏文件且无备份时标记损坏')
  const afterNoBackup = await addMemoItems('sess-corrupt-nobackup', { turn: 1, prompt: 'p', items: [{ text: '坏文件后的新条目' }] })
  check(afterNoBackup.added === 1, '无备份的坏文件仍可继续写入')
  check(readdirSync(memoRoot()).some((name) => name.startsWith('sess-corrupt-nobackup.json.corrupt-')), '无备份的坏文件也原样留档')

  const traversal = await readMemo('../escape')
  check(traversal.groups.length === 0, '非法会话标识读取为空')
  const writeRejected = await writeMemo('../escape', { groups: [] }).then(() => false, () => true)
  check(writeRejected, '非法会话标识写入被拒')

  const callouts = extractCallouts([    '今天改完了。',
    '',
    '> [!WARNING]',
    '> 升级前先备份 profile。',
    '> 第二步再刷新页面。',
    '',
    '> 普通引用不算 callout。',
    '',
    '> [!NOTE]',
    '> 记得跑 check。',
  ].join('\n'))
  check(callouts.length === 2, '只提取 callout 块')
  check(callouts[0] !== undefined && callouts[0].kind === 'WARNING', '识别 callout 类型')
  check(callouts[0] !== undefined && callouts[0].text.includes('升级前先备份 profile'), '合并标题与正文')
  check(callouts[0] !== undefined && callouts[0].text.includes('第二步再刷新页面'), '合并多行正文')
  check(callouts[0] !== undefined && callouts[0].text === '升级前先备份 profile。\n第二步再刷新页面。', 'callout 正文保留原行结构')
  check(extractCallouts('没有 callout 的正文') .length === 0, '无 callout 时为空')
  const fiveCallouts = extractCallouts(
    ['NOTE', 'TIP', 'IMPORTANT', 'WARNING', 'CAUTION'].map((kind) => `> [!${kind}]\n> ${kind} 正文`).join('\n\n'),
  )
  check(fiveCallouts.length === 5, '五张 callout 全部收录且不截断')
  const twelveCallouts = extractCallouts(
    Array.from({ length: 12 }, (_, index) => `> [!NOTE]\n> 第 ${index + 1} 张`).join('\n\n'),
  )
  check(twelveCallouts.length === 12, 'callout 不按张数截断')
  const manyBullets = extractOpenItems(
    '下一步：\n\n' + Array.from({ length: 12 }, (_, index) => `- 第 ${index + 1} 项`).join('\n'),
  )
  check(manyBullets[0] !== undefined && manyBullets[0].children.length === 12, '清单不按条数截断')
  const seventyBullets = extractOpenItems(
    '下一步：\n\n' + Array.from({ length: 70 }, (_, index) => `- 第 ${index + 1} 项`).join('\n'),
  )
  check(seventyBullets[0] !== undefined && seventyBullets[0].children.length === 70, '清单扫描不按行数截断')
  const thirtyChildren = await addMemoItems('sess-many-children', {
    turn: 1,
    prompt: 'p',
    items: [{ text: '一大批子任务', children: Array.from({ length: 30 }, (_, index) => `第 ${index + 1} 个子任务`) }],
  })
  check(thirtyChildren.doc.groups[0].items[0].children.length === 30, '子任务不按条数截断')

  const withCallout = await addMemoItems('sess-callout', {
    turn: 1,
    prompt: 'p',
    items: [{ text: '备份后再升级', callout: 'WARNING' }, { text: '普通条目', callout: 'bogus' }],
  })
  check(withCallout.added === 2, '带 callout 的条目可写入')
  const storedCallouts = (await readMemo('sess-callout')).groups[0].items
  check(storedCallouts[0] !== undefined && storedCallouts[0].callout === 'WARNING', 'callout 类型持久化')
  check(storedCallouts[1] !== undefined && storedCallouts[1].callout === undefined, '未知 callout 被忽略')

  await addMemoItems('sess-quote', { turn: 2, prompt: 'p', items: [{ text: '升级前先备份 profile', quote: '升级前先备份 profile' }] })
  const storedQuote = (await readMemo('sess-quote')).groups[0].items[0]
  check(storedQuote !== undefined && storedQuote.quote === '升级前先备份 profile', '原文定位持久化')

  const extracted = parseExtraction('Sure:\n{"items":[{"text":"备份后再升级","callout":"warning","children":["导出配置"]},{"text":""}]}\nDone')
  check(extracted.length === 1, '提取器忽略空条目')
  check(extracted[0] !== undefined && extracted[0].callout === 'WARNING', '提取器规范化 callout 类型')
  check(extracted[0] !== undefined && Array.isArray(extracted[0].children) && extracted[0].children[0].text === '导出配置', '提取器保留子任务')
  const nested = parseExtraction('{"items":[{"text":"一级","children":[{"text":"二级","children":["三级"]}]}]}')
  check(
    nested[0] !== undefined && nested[0].children[0].children[0].text === '三级',
    '提取器保留多层级子任务',
  )
  check(parseExtraction('no json here').length === 0, '提取器无 JSON 时为空')
  const many = parseExtraction('{"items":[{"text":"a"},{"text":"b"},{"text":"c"},{"text":"d"},{"text":"e"},{"text":"f"},{"text":"g"}]}')
  check(many.length === 7, '提取器不再截断七条')

  const withExtra = parseExtractionResult(
    '{"items":[{"text":"还有一项没测"}],"resolved":["刷新页面手测自动收起"],"duplicates":["待你处理的仍是两件"]}',
  )
  check(withExtra.items.length === 1, '提取结果保留新条目')
  check(withExtra.resolved === undefined && withExtra.duplicates === undefined, '旧字段不再解析')

  // 原文校验：提取结果只允许逐字摘用的片段
  const quoteReply = [
    '改完了，说明如下：',
    '',
    '- **升级前先备份 profile**',
    '- 第二步再刷新页面',
    '',
    '> [!WARNING]',
    '> 不要跳过回归。',
  ].join('\n')
  const exactQuote = locateQuote('升级前先备份 profile', quoteReply)
  check(exactQuote !== null && exactQuote.text === '升级前先备份 profile', '原文逐字定位命中')
  const markedQuote = locateQuote('**升级前先备份 profile**', quoteReply)
  check(markedQuote !== null && markedQuote.text.includes('升级前先备份 profile'), '带 Markdown 记号的原文照常定位')
  const bulletQuote = locateQuote('- 第二步再刷新页面', quoteReply)
  check(bulletQuote !== null && bulletQuote.text === '第二步再刷新页面', '行首列表符号可去掉后定位')
  const wrappedQuote = locateQuote('升级前先备份 profile 第二步再刷新页面', quoteReply)
  check(wrappedQuote !== null && wrappedQuote.text.includes('升级前先备份 profile') && wrappedQuote.text.includes('第二步'), '跨行原文按空白差异定位')
  check(locateQuote('升级前记得备份配置', quoteReply) === null, '改写后的措辞定位不到')
  check(memoQuoteKey('> [!WARNING]\n> 不要跳过回归。') === '不要跳过回归。', '检索键去掉 callout 标记与行首符号')
  check(memoQuoteKey('- **升级前先备份 profile**') === '升级前先备份profile', '检索键去掉列表符号与强调记号')

  const enforced = enforceVerbatim(
    [{ text: '升级前记得备份配置' }, { text: '第二步再刷新页面', children: ['升级前先备份 profile'] }],
    [quoteReply],
  )
  check(enforced.items.length === 1 && enforced.items[0].text === '第二步再刷新页面', '非原文条目被丢弃、原文条目保留')
  check(enforced.items[0] !== undefined && enforced.items[0].quote === '第二步再刷新页面', '保留的条目带原文定位')
  check(enforced.items[0] !== undefined && enforced.items[0].children[0].quote === '**升级前先备份 profile**', '子任务同样回填原文定位')
  check(enforced.dropped.length === 1 && enforced.dropped[0] === '升级前记得备份配置', '被丢弃的文本进入审计')
  const droppedAll = enforceVerbatim([{ text: '整条改写', children: ['另一个改写'] }], [quoteReply])
  check(droppedAll.items.length === 0 && droppedAll.dropped.length === 2, '定位不到的父子项全部进入审计')

  // 格式跟着原文：普通句子不造 callout，落在 callout 里的条目整块收录并取原类型
  const invented = enforceVerbatim([{ text: '升级前先备份 profile', callout: 'IMPORTANT' }], [quoteReply])
  check(invented.items[0] !== undefined && invented.items[0].callout === undefined, '普通句子上的 callout 被清除')
  check(invented.items[0] !== undefined && invented.items[0].text === '**升级前先备份 profile**', '半句补成完整的原文行')
  const inCallout = enforceVerbatim([{ text: '不要跳过回归' }], [quoteReply])
  check(inCallout.items[0] !== undefined && inCallout.items[0].callout === 'WARNING', '落在 callout 内的条目沿用原类型')
  check(inCallout.items[0] !== undefined && inCallout.items[0].text === '不要跳过回归。', 'callout 正文整块收录')
  const wholeCallout = enforceVerbatim([{ text: '> [!WARNING]\n> 不要跳过回归。' }], [quoteReply])
  check(
    wholeCallout.items[0] !== undefined && wholeCallout.items[0].text === '不要跳过回归。' && wholeCallout.items[0].callout === 'WARNING',
    '整块 callout 去掉标记后按原类型收录',
  )
  const multilineCallout = '回复：\n\n> [!NOTE]\n> 第一条。\n> 第二条。\n'
  const wholeMulti = enforceVerbatim([{ text: '第一条' }], [multilineCallout])
  check(wholeMulti.items[0] !== undefined && wholeMulti.items[0].text === '第一条。\n第二条。', 'callout 多行正文整块收录')
  const promoted = enforceVerbatim([{ text: '自造标题', children: ['第二步再刷新页面'] }], [quoteReply])
  check(promoted.items.length === 1 && promoted.items[0].text === '第二步再刷新页面', '父项非原文时提升子项而不是整棵丢弃')
  check(promoted.dropped.length === 1 && promoted.dropped[0] === '自造标题', '被丢弃的父项进入审计')

  const anchoredQuote = anchorQuotes([{ text: '不要跳过回归' }], [quoteReply])
  check(anchoredQuote[0] !== undefined && anchoredQuote[0].quote === '不要跳过回归', '规则条目回填原文定位且不改正文')
  const idSeed = await addMemoItems('sess-id-update', { turn: 1, prompt: 'p', items: [{ text: '按 id 勾选的条目' }, { text: '另一条' }] })
  const idOpen = openMemoItems(idSeed.doc)
  const byId = await updateMemoItems('sess-id-update', { items: [{ id: idOpen[0].id, reason: 'obsolete' }] })
  const byIdDoc = await readMemo('sess-id-update')
  check(byId.updated === 1, '按 id 勾选一条')
  check(byIdDoc.groups[0].items[0].closeReason === 'agent-obsolete', '按 id 勾选记录关闭来源')
  check(byIdDoc.groups[0].items[1].done === false, '按 id 勾选不影响其他条目')
  const byIdAgain = await updateMemoItems('sess-id-update', { items: [{ id: idOpen[0].id }] })
  check(byIdAgain.updated === 0 && byIdAgain.unchanged === 1, '同一 id 重复勾选是幂等的')
  const byMissingId = await updateMemoItems('sess-id-update', { items: [{ id: 'm_missing' }] })
  check(byMissingId.unmatchedTotal === 1, '不存在的 id 返回未匹配')

  const promptOnly = extractionInput('这轮的提示', '回复正文')
  check(promptOnly.includes('User prompt:\n这轮的提示'), '提取输入带用户提示')
  check(promptOnly.includes('Assistant reply:\n回复正文'), '提取输入带最终回复')
  check(!promptOnly.includes('Open memo items'), '提取输入不再带未完成清单')
  const longReply = 'A'.repeat(20000) + 'TAIL_MARKER'
  const oversized = extractionInput('提示', longReply)
  check(oversized.includes('TAIL_MARKER'), '长回复保留结尾内容')
  check(oversized.includes('…'), '长回复中间用省略号连接')

  check(
    supersedesMemoText('刷新页面手测自动收起', '刷新页面手测自动收起（面板是否收起）'),
    '跨轮取代接受包含关系',
  )
  check(
    !supersedesMemoText(
      '托盘「启动网关」尚未自动拉起网页视图，现在是两步',
      '托盘「启动网关」没有自动拉起网页视图，目前是两步操作。',
    ),
    '跨轮取代不接受换措辞',
  )
  check(
    !supersedesMemoText(
      'job 的 run.jsonl 现在是历史快照，不是运行中的实时事件流；要直播需接 /run/<id>/events',
      'job 的 run.jsonl 现在是历史快照，不是运行中的实时事件流（插件的 /run/<id>/events 已经有了，没接进 job 落盘）。',
    ),
    '跨轮取代不接受覆盖率不足的改写',
  )
  check(supersedesMemoText('备份后再升级。', '备份后再升级'), '跨轮取代接受逐字相同')
  check(
    supersedesMemoText('备份 profile 并导出配置，升级后刷新页面', '备份 profile 并导出配置，升级后刷新页面并验证'),
    '跨轮取代接受信息更多的写法',
  )
  check(
    !supersedesMemoText('托盘「启动网关」要手动点，没有开机自启', '托盘「打开网页视图」要手动点，没有开机自启'),
    '点名不同对象时即使更长也不取代',
  )
  check(MEMO_DEFAULT_PROMPT.includes('逐字复制的连续原文'), '提取指令要求逐字摘用原文')
  check(MEMO_DEFAULT_PROMPT.includes('不要自行归类'), '提取指令要求格式跟随原文')
  check(MEMO_DEFAULT_PROMPT.includes('普通句子、普通引用、普通清单一律不填 callout'), '提取指令禁止自造 callout')
  check(MEMO_DEFAULT_PROMPT.includes('宿主会丢弃定位不到原文的条目'), '提取指令说明定位不到会被丢弃')
  check(MEMO_DEFAULT_PROMPT.includes('直接摘用回复里那句提问或结论本身'), '提取指令要求原样摘用用户决定句')
  check(MEMO_DEFAULT_PROMPT.includes('先问「谁来做」'), '提取指令要求先判断「谁来做」')
  check(MEMO_DEFAULT_PROMPT.includes('用户是否需要做点什么或回答'), '提取指令要求只收用户要动手的事')
  check(MEMO_DEFAULT_PROMPT.includes('不收对已做改动的说明与状态播报'), '提取指令排除陈述与状态播报')
  check(MEMO_DEFAULT_PROMPT.includes('实现内部的上限'), '提取指令排除实现细节的上限')
  check(MEMO_DEFAULT_PROMPT.includes('表格、统计与分类结果不收'), '提取指令排除表格与分类结果')
  check(MEMO_DEFAULT_PROMPT.includes('不整理：两条原文不合并成一条'), '提取指令禁止整理与合并')
  check(!MEMO_DEFAULT_PROMPT.includes('resolved'), '提取指令不再输出 resolved')
  check(!MEMO_DEFAULT_PROMPT.includes('duplicates'), '提取指令不再输出 duplicates')
  check(!MEMO_DEFAULT_PROMPT.includes('## 审查'), '提取指令不再包含审查段')
  check(!MEMO_DEFAULT_PROMPT.includes('0–3 条'), '提取指令取消条数配额')
  check(MEMO_PROMPT.includes('memo_operation') && MEMO_PROMPT.includes('op: read') && MEMO_PROMPT.includes('op: update'), '注入提示讲复核与操作')
  check(MEMO_PROMPT.includes('不要用 op: add 新增条目'), '注入提示禁止新增条目')
  check(MEMO_PROMPT.includes('证据不明确就不勾'), '注入提示写明宁漏勿错')
  check(resolveReviewPrompt('') === MEMO_PROMPT, '没有自定义注入提示词时用内置文本')
  check(resolveReviewPrompt('   ') === MEMO_PROMPT, '空白自定义注入提示词按未设置处理')
  check(resolveReviewPrompt('自定义复核指令') === '自定义复核指令', '自定义注入提示词原样生效')
  check(MEMO_PROMPT.includes('分两次调用'), '注入提示写明 read 与 update 分两次调用')
  const planSentences = [
    '- 下一轮我会看 `_extract.log` 里的 turn fallback',
    '等到下一轮时，观察新组是否标成「(新一轮)」',
    '拿到 reviewer 的 PASS 我再更新 PR #40',
    '如果这一轮结束后面板里出现「(新一轮)」组，就说明新代码在跑',
    'I will check the log next turn',
  ]
  for (const sentence of planSentences) check(assistantPlanSentence(sentence), '助手计划句被识别：' + sentence.slice(0, 14))
  const userSentences = [
    '剩下的两条都需要你动手',
    '如果仍显示成普通「第 N 轮」，需要重启一次 DSH 再看',
    '合并 PR #40 后把本机插件切回 git tag 并打 v0.17.15',
    '如果这一轮结束后面板里出现「(新一轮)」组，你需要刷新页面确认',
  ]
  for (const sentence of userSentences) check(!assistantPlanSentence(sentence), '用户待办不被当成计划：' + sentence.slice(0, 14))
  const mixedPlan = stripAssistantPlans([
    { text: '安装过程中 remove_bundle 返回过一次 not-removable。下一轮我会看 `_extract.log` 是否出现 turn fallback。', callout: 'NOTE' },
    { text: '要不要把相邻的（新一轮）组合并成一个，等你看到实际效果再定。', callout: 'WARNING' },
  ])
  check(mixedPlan.items.length === 2, '混写条目保留用户相关部分')
  check(mixedPlan.items[0].text.includes('remove_bundle') && !mixedPlan.items[0].text.includes('turn fallback'), '混写条目只去掉计划句')
  check(mixedPlan.items[0].callout === 'NOTE', '去噪保留 callout 类型')
  check(mixedPlan.items[1].text.includes('等你看到实际效果'), '用户决定类的句子原样保留')
  const plansOnly = stripAssistantPlans([
    '拿到 reviewer 的 PASS 我再更新 PR #40 与 issue #39 的说明。',
    { text: '等到下一轮时，观察新组是否标成「(新一轮)」', callout: 'NOTE' },
  ])
  check(plansOnly.items.length === 0 && plansOnly.dropped.length === 2, '整条都是助手计划时丢弃并留日志')
  const childPlans = stripAssistantPlans([
    { text: '下一步', children: [{ text: '下一轮我会观察 `_extract.log`' }, { text: '你需要刷新页面确认' }] },
  ])
  check(childPlans.items.length === 1 && childPlans.items[0].children.length === 1, '清单子项里的计划句同样被剔除')
  check(childPlans.items[0].children[0].text === '你需要刷新页面确认', '清单里给用户的子项原样保留')
  const wholeCalloutPlan = stripAssistantPlans([
    { text: '先备份。\n下一轮我会看日志。', callout: 'WARNING', whole: true },
  ])
  check(
    wholeCalloutPlan.items.length === 1 && wholeCalloutPlan.items[0].text.includes('下一轮我会看日志'),
    'callout 整块收录不在块内删句',
  )
  check(wholeCalloutPlan.items[0] !== undefined && wholeCalloutPlan.items[0].whole === undefined, '整块标记不留在条目上')
  const purePlanCallout = stripAssistantPlans([{ text: '下一轮我会看日志。', callout: 'NOTE', whole: true }])
  check(purePlanCallout.items.length === 0 && purePlanCallout.dropped.length === 1, '整块都是计划的 callout 仍被丢弃')
  const planParent = stripAssistantPlans([
    { text: '拿到 PASS 我再更新 PR', children: [{ text: '你需要把插件切回 git tag' }] },
  ])
  check(planParent.items.length === 1 && planParent.items[0].text === '你需要把插件切回 git tag', '父项是计划时子项提升上来')
  check(typeof planParent.items[0] === 'object' && typeof planParent.items[0].text === 'string', '提升的子项统一为对象节点')
  const nestedDrop = stripAssistantPlans([{ text: '你需要处理这些', children: ['下一轮我会看日志'] }])
  check(nestedDrop.items.length === 1 && nestedDrop.items[0].children.length === 0, '子层计划句被剔除')
  check(nestedDrop.dropped.length === 1, '子层被丢弃的计划项计入 dropped')
  check(assistantPlanSentence('下一轮观察 X 是否出现'), '下一轮观察的观察项判为计划')
  check(
    !supersedesMemoText(
      'job 的 run.jsonl 现在是历史快照，不是运行中的实时事件流；要直播需接 /run/<id>/events',
      'job 的 run.jsonl 现在是历史快照，不是运行中的实时事件流（插件的 /run/<id>/events 已经有了，没接进 job 落盘）。',
    ),
    '跨轮取代仍沿用 0.88 的严格门槛',
  )

  const turnStartSession = {
    seq: 3,
    snapshotEvents: () => [
      { type: 'turn/start', data: { turn: 5 } },
      { type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '第五轮提示' }] } },
      { type: 'turn/end', data: { turn: 5 } },
    ],
  }
  const turnStartRead = readTurn(turnStartSession)
  check(turnStartRead.turn === 5 && turnStartRead.prompt === '第五轮提示', '正常回合按 turn/start 归组')
  const compactedSession = {
    seq: 2,
    snapshotEvents: () => [
      { type: 'turn/end', data: { turn: 7 } },
      { type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '压缩后的提示' }] } },
    ],
  }
  const compactedRead = readTurn(compactedSession)
  check(compactedRead.turn === 8 && compactedRead.prompt === '压缩后的提示', '压缩后没有 turn/start 时接在上一轮之后')
  const staleStartSession = {
    seq: 4,
    snapshotEvents: () => [
      { type: 'turn/start', data: { turn: 5 } },
      { type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '旧提示' }] } },
      { type: 'turn/end', data: { turn: 5 } },
      { type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '新提示' }] } },
    ],
  }
  const staleStartRead = readTurn(staleStartSession)
  check(staleStartRead.turn === 6 && staleStartRead.prompt === '新提示', '残留上一轮 turn/start 时仍归到当前轮')
  const emptyTurnSession = { seq: 1, snapshotEvents: () => [{ type: 'turn/end', data: { turn: 0 } }] }
  check(readTurn(emptyTurnSession).turn === 0, '零轮次按未识别处理')

  await addMemoItems('sess-turn-fallback', { turn: 3, prompt: 'p3', items: [{ text: '第三轮事项' }] })
  const fallbackAdd = await addMemoItems('sess-turn-fallback', { turn: 0, prompt: '压缩后的提示', items: [{ text: '压缩后的事项' }] })
  check(fallbackAdd.doc.groups.length === 2, '轮次缺失时新开一组而不是并入旧组')
  const fallbackGroup = fallbackAdd.doc.groups[1]
  check(fallbackGroup.turn === 4, '新一组的编号接在现有最大轮次之后')
  check(fallbackGroup.newTurn === true, '提示词非空时合成组仍带标记')
  check(fallbackGroup.prompt === '压缩后的提示', '合成组保留原提示词，不用标记覆盖')
  check(fallbackGroup.items.some((item) => item.text === '压缩后的事项'), '轮次缺失的条目照常写入')
  check(fallbackAdd.newTurn === true && fallbackAdd.turn === 4, '写入结果带回合成的轮次与标记')
  check(fallbackAdd.doc.groups[0].turn === 3 && fallbackAdd.doc.groups[0].newTurn !== true, '旧的真实轮次不被标成合成组')
  const fallbackReread = await readMemo('sess-turn-fallback')
  check(fallbackReread.groups[1].newTurn === true, '合成标记写入文件并在重读后保留')
  // 真实轮次恰好用到合成组占过的编号：合成组让位，真假轮次不混在一组。
  const reclaimed = await addMemoItems('sess-turn-fallback', { turn: 4, prompt: '真正的第四轮', items: [{ text: '真实第四轮事项' }] })
  const realGroup = reclaimed.doc.groups.find((group) => group.turn === 4)
  check(realGroup !== undefined && realGroup.newTurn !== true, '真实轮次占用同号时新建真实组而不是并入合成组')
  check(realGroup !== undefined && realGroup.items.some((item) => item.text === '真实第四轮事项'), '真实条目落在真实组里')
  const shiftedGroup = reclaimed.doc.groups.find((group) => group.newTurn === true)
  check(shiftedGroup !== undefined && shiftedGroup.turn > 4, '被占号的合成组顺延到更高编号')
  check(shiftedGroup !== undefined && shiftedGroup.items.some((item) => item.text === '压缩后的事项'), '合成组的条目留在合成组里')
  check(flattenMemoItems(reclaimed.doc).filter((row) => row.newTurn === true).length === 1, '摊平列表标出合成组的行')
  check(reclaimed.doc.groups.map((group) => group.turn).join(',') === '3,5,4', '后到的真实轮次追加在末尾，不按编号插队')
  const emptyPromptAdd = await addMemoItems('sess-turn-fallback3', { turn: 0, prompt: '', items: [{ text: '首条事项' }] })
  check(emptyPromptAdd.doc.groups[0].turn === 1 && emptyPromptAdd.doc.groups[0].newTurn === true, '没有历史轮次时从第 1 组开始并标记')
  await writeMemo('sess-turn-legacy', {
    version: 2,
    sessionId: 'sess-turn-legacy',
    groups: [{ turn: 7, prompt: '(新一轮)', items: [{ text: '旧版合成组条目' }] }],
  })
  const legacyDoc = await readMemo('sess-turn-legacy')
  check(legacyDoc.groups[0].newTurn === true && legacyDoc.groups[0].prompt === '', '旧版写进提示词的标记读回时按合成组处理')
  check(flattenMemoItems(legacyDoc)[0].newTurn === true, '旧版合成组的行同样带标记')
  check(captureSignature(4, 'x'.repeat(60)) === captureSignature(4, 'x'.repeat(60)), '同一回复的签名稳定')
  check(captureSignature(4, 'x'.repeat(60)) !== captureSignature(5, 'x'.repeat(60)), '轮次不同则签名不同')
  check(captureSignature(4, 'x'.repeat(60)) !== captureSignature(4, 'y'.repeat(60)), '回复不同则签名不同')
  check(captureSignature(0, 'ab') === '0|2|ab', '签名格式为轮次|长度|前缀')

  // 子代理收录：条目挂在「子代理(<名字>)」节点下，同名节点复用，重复条目跳过。
  check(subagentMemoLabel('reviewer') === '子代理(reviewer)', '子代理节点标题带名字')
  check(subagentMemoLabel('reviewer/checker') === '子代理(checker)', '嵌套名字只取最后一段')
  check(subagentMemoLabel('') === '子代理', '没有名字时标题退回「子代理」')
  check(subagentMemoLabel('x'.repeat(80)).length === '子代理()'.length + 60, '子代理名字按 60 字截断')
  await addMemoItems('sess-sub', { turn: 1, prompt: '主会话', items: [{ text: '旧的待办条目' }] })
  const subFirst = await addMemoItems('sess-sub', {
    turn: 2,
    prompt: '主会话第二轮',
    items: [{ text: '审查项一' }, { text: '审查项二', children: ['子检查'] }],
    parentText: '子代理(reviewer)',
  })
  const subGroup = subFirst.doc.groups[1]
  const subParent = subGroup.items.find((node) => node.text === '子代理(reviewer)')
  check(subParent !== undefined && subParent.children.length === 2, '子代理条目包成一个父节点')
  check(subParent !== undefined && subParent.subagent === true, '子代理父节点带结构性标记')
  const subReread = await readMemo('sess-sub')
  const rereadParent = subReread.groups[1].items.find((node) => node.text === '子代理(reviewer)')
  check(rereadParent !== undefined && rereadParent.subagent === true, '结构性标记写入文件并在重读后保留')
  check(subParent !== undefined && subParent.children[1].children.length === 1, '子代理条目保留自己的子树')
  check(flattenMemoItems(subFirst.doc).some((row) => row.text === '审查项一' && row.depth === 1), '子代理条目在面板里比父节点低一层')
  const subSecond = await addMemoItems('sess-sub', {
    turn: 2,
    prompt: '主会话第二轮',
    items: [{ text: '审查项三' }, { text: '审查项一' }],
    parentText: '子代理(reviewer)',
  })
  const parents = subSecond.doc.groups[1].items.filter((node) => node.text === '子代理(reviewer)')
  check(parents.length === 1, '同一轮同名子代理复用同一个父节点')
  check(parents[0].children.map((node) => node.text).join('|') === '审查项一|审查项二|审查项三', '后到的条目追加为子节点且重复的跳过')
  check(subSecond.added === 1 && subSecond.skipped === 1, '子代理写入的计数只算新增的条目')
  check(subSecond.superseded === 0, '子代理写入不勾掉主会话的旧条目')
  const oldLeaf = subSecond.doc.groups[0].items.find((node) => node.text === '旧的待办条目')
  check(oldLeaf !== undefined && oldLeaf.done === false, '主会话的旧条目保持未完成')
  check(subSecond.doc.groups[1].items.length === 1, '子代理条目没有平铺到轮次里')

  const assertRouted = memoCaptureTargetOf(
    { id: 'child-1', header: { id: 'child-1', origin: 'subagent', parentSession: 'root-1' } },
    { get: (id) => (id === 'child-1' ? { id: 'child-1', session: null } : undefined) },
    { rootOf: () => ({ id: 'root-1', session: { id: 'root-1', header: { id: 'root-1' } } }), namesOf: () => ({ self: 'reviewer' }) },
  )
  check(assertRouted.subagent === true && assertRouted.session.id === 'root-1', '子代理收录归到根会话')
  check(assertRouted.name === 'reviewer', '子代理名字取自 namesOf')
  const plainTarget = memoCaptureTargetOf({ id: 'root-1', header: { id: 'root-1' } }, undefined, undefined)
  check(plainTarget.subagent === false && plainTarget.name === '', '普通会话写自己的文件')
  const noRoot = memoCaptureTargetOf(
    { id: 'child-2', header: { id: 'child-2', origin: 'subagent' } },
    { get: () => undefined },
    { rootOf: () => ({ id: 'root-1', session: { id: 'root-1' } }), namesOf: () => ({ self: 'x' }) },
  )
  check(noRoot.subagent === false, '取不到代理时退回写自己的文件')
  const childWithDescriptor = {
    id: 'child-3',
    header: { id: 'child-3', origin: 'subagent' },
    seq: 3,
    snapshotEvents: () => [{ type: 'subagent/descriptor', data: { label: '审查版本号规则' } }],
  }
  const fallbackTarget = memoCaptureTargetOf(
    childWithDescriptor,
    { get: () => ({ id: 'child-3' }) },
    { rootOf: () => ({ id: 'root-1', session: { id: 'root-1' } }), namesOf: () => { throw new Error('no resident') } },
  )
  check(fallbackTarget.subagent === true && fallbackTarget.name === '审查版本号规则', 'namesOf 不可用时退回会话里的描述')
  check(captureSignature(3, 'ab', 'reviewer') === '3|2|ab|reviewer', '签名可带归属标记')
  check(captureSignature(3, 'x'.repeat(60)) !== captureSignature(3, 'x'.repeat(60), 'reviewer'), '不同子代理的相同回复签名不同')

  // 子代理子树不参与主会话的机械去重、跨轮取代与自动回收候选。
  const subagentDoc = {
    version: 2,
    sessionId: 'sess-subagent-scope',
    groups: [
      {
        turn: 1,
        prompt: '',
        items: [{ id: 'm_main', text: '刷新页面手测「勾完最后一条自动收起面板」', done: false, source: 'agent', children: [] }],
      },
      {
        turn: 2,
        prompt: '',
        items: [{
          id: 'm_sub',
          text: '子代理(reviewer)',
          done: false,
          source: 'agent',
          subagent: true,
          children: [{ id: 'm_child', text: '刷新页面手测「勾完最后一条自动收起面板」（客户端没有浏览器）', done: false, source: 'agent', children: [] }],
        }],
      },
    ],
  }
  const subagentStored = await writeMemo('sess-subagent-scope', subagentDoc)
  const scopedDedupe = dedupeMemoItems(subagentStored)
  check(scopedDedupe.count === 0, '机械去重跳过子代理子树')
  check(subagentStored.groups[0].items[0].done === false, '主会话条目没有被子代理副本勾掉')
  check(subagentStored.groups[1].items[0].children[0].done === false, '子代理条目保持未完成')
  const openAllScopes = openMemoItems(subagentStored)
  const openMainOnly = openMemoItems(subagentStored, { includeSubagents: false })
  check(openAllScopes.length === 2, '默认清单包含子代理条目')
  check(openMainOnly.length === 1 && openMainOnly[0].text.includes('勾完最后一条'), '主会话清单排除子代理叶子')
  const supersededByMain = await addMemoItems('sess-subagent-scope', {
    turn: 3,
    prompt: '第三轮',
    items: [{ text: '刷新页面手测「勾完最后一条自动收起面板」（客户端没有浏览器）' }],
  })
  check(supersededByMain.superseded === 1, '主会话的相似旧条目照常被取代')
  const subLeafAfter = supersededByMain.doc.groups[1].items[0].children[0]
  check(subLeafAfter.done === false, '子代理叶子不参与跨轮取代、仍保持未完成')

  // 子代理子树内部照常回收：同一个 reviewer 多轮重复的同一条发现只留最新一条。
  const reviewerStored = await writeMemo('sess-subagent-inner', {
    version: 2,
    sessionId: 'sess-subagent-inner',
    groups: [
      {
        turn: 1,
        prompt: '',
        items: [{ id: 'r1', text: '子代理(reviewer)', done: false, source: 'agent', subagent: true, children: [{ id: 'r1c', text: '文档第 3 节的默认值写错了', done: false, source: 'agent', children: [] }] }],
      },
      {
        turn: 2,
        prompt: '',
        items: [{ id: 'r2', text: '子代理(reviewer)', done: false, source: 'agent', subagent: true, children: [{ id: 'r2c', text: '文档第 3 节的默认值写错了。', done: false, source: 'agent', children: [] }] }],
      },
    ],
  })
  const reviewerDedupe = dedupeMemoItems(reviewerStored)
  check(reviewerDedupe.count === 1, '子代理子树内部执行机械去重')
  check(reviewerStored.groups[0].items[0].children[0].done === true, '旧发现被标为完成')
  check(reviewerStored.groups[1].items[0].children[0].done === false, '保留最新一条发现')
  check(reviewerStored.groups[0].items[0].children[0].closeReason === 'rule-deduped', '子代理去重记规则来源')
  await writeMemo('sess-subagent-inner', reviewerStored)
  const reviewerSupersede = await addMemoItems('sess-subagent-inner', {
    turn: 3,
    prompt: '第三轮',
    items: [{ text: '文档第 3 节的默认值写错了（第 3 轮复核仍未改）' }],
    parentText: '子代理(reviewer)',
  })
  check(reviewerSupersede.superseded === 1, '子代理新写法取代它自己名下的旧发现')

  // 计数拆分：主会话待办与子代理记录分开，标题栏与「勾完最后一条」只看主待办。
  const splitDoc = await writeMemo('sess-count-split', {
    version: 2,
    sessionId: 'sess-count-split',
    groups: [
      {
        turn: 1,
        prompt: '',
        items: [
          { id: 'c1', text: '主会话待办', done: false, source: 'agent', children: [] },
          { id: 'c2', text: '子代理(reviewer)', done: false, source: 'agent', subagent: true, children: [{ id: 'c2c', text: '子代理记录', done: false, source: 'agent', children: [] }] },
        ],
      },
    ],
  })
  const splitCounts = countMemo(splitDoc)
  check(splitCounts.total === 1 && splitCounts.unfinished === 1, '主计数只数主会话叶子')
  check(splitCounts.subagentTotal === 1 && splitCounts.subagentUnfinished === 1, '子代理记录单独计数')
  check(splitCounts.done === false, '子代理记录不影响主会话完成判定')
  check(await hasMemoData(), '备忘目录有数据时 hasMemoData 为真')
  check(normalizeConfig({}).features.memo === false, '新装默认关闭备忘录')
  check(normalizeConfig({ features: { memo: true } }).features.memo === true, '显式开启后保持开启')
  await writeMemo('sess-sub-only', {
    groups: [{ turn: 1, prompt: '', items: [{ text: '子代理(reviewer)', subagent: true, children: [{ text: '只有子代理记录' }] }] }],
  })
  const subOnlyRefused = await writeMemo('sess-sub-only', { groups: [] }).then(() => false, () => true)
  check(subOnlyRefused, '只有子代理记录时也拒绝空写')

  // 已修复确认：回复同一行点到条目原文且写明已修复，由宿主直接勾掉。
  await addMemoItems('sess-confirm', {
    turn: 1,
    prompt: '第一轮',
    items: [
      { text: '补齐迁移说明', quote: '补齐迁移说明' },
      { text: '更新 README 的默认值表', quote: '更新 README 的默认值表' },
    ],
  })
  const confirmMain = await confirmStoredMemo('sess-confirm', {
    reply: '本轮处理结果：\n- 补齐迁移说明：已修复并验证通过\n- 更新 README 的默认值表：尚未修复',
    scope: '',
  })
  check(confirmMain.count === 1, '只勾同一行写明已修复的那条')
  const confirmedDoc = await readMemo('sess-confirm')
  const confirmedLeaf = flattenMemoItems(confirmedDoc).find((row) => row.text === '补齐迁移说明')
  check(confirmedLeaf !== undefined && confirmedLeaf.done === true && confirmedLeaf.closeReason === 'rule-confirmed', '记下 rule-confirmed 关闭来源')
  const negatedLeaf = flattenMemoItems(confirmedDoc).find((row) => row.text === '更新 README 的默认值表')
  check(negatedLeaf !== undefined && negatedLeaf.done === false, '否定写法不勾选')
  await addMemoItems('sess-confirm', { turn: 1, prompt: '第一轮', items: [{ text: '子代理自己的活', quote: '子代理自己的活' }], parentText: '子代理(reviewer)' })
  const confirmOutside = await confirmStoredMemo('sess-confirm', { reply: '子代理自己的活：已修复', scope: '' })
  check(confirmOutside.count === 0, '主会话确认不动子代理记录')
  const confirmInside = await confirmStoredMemo('sess-confirm', { reply: '子代理自己的活：已修复', scope: '子代理(reviewer)' })
  check(confirmInside.count === 1, '子代理回复能确认它自己名下的条目')
  const confirmDirect = confirmResolvedItems(splitDoc, { reply: '主会话待办：已处理', scope: '' })
  check(confirmDirect.count === 1 && splitDoc.groups[0].items[0].done === true, '纯函数版本就地修改文档')

  // 语义判重：模型输出解析、输入格式、只勾更早轮次的 id。
  const semanticParsed = parseSemanticResult('```json\n{"drop":[{"id":"m_a","reason":"obsolete"},{"id":"m_b","reason":"unknown"},{"id":""}]}\n```')
  check(semanticParsed.failure === '' && semanticParsed.drop.length === 2, '解析语义判重结果')
  check(semanticParsed.drop[0].reason === 'obsolete' && semanticParsed.drop[1].reason === 'duplicate', '未知 reason 按 duplicate 处理')
  check(parseSemanticResult('没有 JSON').failure === 'no json', '没有 JSON 时报告失败')
  const semanticLines = semanticInput([{ id: 'm_a', turn: 1, text: '第一行\n第二行' }, { id: 'm_b', turn: 2, text: 'b' }])
  check(semanticLines.startsWith('1 | m_a | 第一行 第二行'), '语义判重输入按轮次与 id 组装')
  const olderIds = olderDropIds(
    [{ id: 'm_old', turn: 2, text: '旧' }, { id: 'm_new', turn: 3, text: '新' }],
    [{ id: 'm_old', reason: 'duplicate' }, { id: 'm_new', reason: 'duplicate' }, { id: 'm_missing', reason: 'duplicate' }],
    3,
  )
  check(olderIds.length === 1 && olderIds[0] === 'm_old', '语义判重只勾早于本轮的条目')

  await writeMemo('sess-semantic', {
    groups: [
      { turn: 2, prompt: '', items: [{ id: 'm_old', text: '重启 DSH 后再测', done: false, source: 'agent', children: [] }] },
      { turn: 3, prompt: '', items: [{ id: 'm_new', text: '重启 DSH 后测面板折叠', done: false, source: 'agent', children: [] }] },
    ],
  })
  const closedSemantic = await closeMemoItemsByIds('sess-semantic', ['m_old'])
  check(closedSemantic.count === 1, '按 id 勾选命中叶子')
  const semanticAfter = flattenMemoItems(await readMemo('sess-semantic'))
  const closedOld = semanticAfter.find((row) => row.id === 'm_old')
  const keptNew = semanticAfter.find((row) => row.id === 'm_new')
  check(closedOld !== undefined && closedOld.done === true && closedOld.closeReason === 'rule-semantic', '语义勾选记 rule-semantic 来源')
  check(keptNew !== undefined && keptNew.done === false, '本轮新条目保持未完成')
  check(normalizeConfig({}).memo.semanticDedupe === true, '语义判重默认开启')
  check(normalizeConfig({ memo: { semanticDedupe: false } }).memo.semanticDedupe === false, '显式关闭语义判重后保持关闭')

  // 语义判重调用：用假的模型流验证请求参数与结果解析，不联网。
  let semanticCall = null
  const semanticFakeLlm = {
    stream(options) {
      semanticCall = options
      return (async function* () {
        yield { type: 'text-delta', text: '{"drop":[{"id":"m_old","reason":"obsolete"}]}' }
        yield { type: 'finish', reason: { kind: 'stop' } }
      })()
    },
  }
  const judged = await judgeSemanticRemovals({
    llm: semanticFakeLlm,
    selection: { provider: 'p', model: 'm' },
    sessionId: 'sess-semantic',
    items: [{ id: 'm_old', turn: 2, text: '旧条目' }, { id: 'm_new', turn: 3, text: '新条目' }],
  })
  check(judged.failure === '' && judged.drop.length === 1 && judged.drop[0].id === 'm_old', '语义判重解析模型结果')
  check(semanticCall !== null && String(semanticCall.system).includes('备忘录整理器'), '语义判重使用专用指令')
  check(semanticCall !== null && semanticCall.maxTokens === 800, '语义判重限制输出长度')

  // 0.17.15 写入的子代理父节点没有结构标记：读回时按标题与子节点推断，旧数据同样受保护。
  const legacySubagentDoc = {
    version: 2,
    sessionId: 'sess-subagent-legacy',
    groups: [
      { turn: 1, prompt: '', items: [{ id: 'm_main2', text: '刷新页面手测自动收起', done: false, source: 'agent', children: [] }] },
      {
        turn: 2,
        prompt: '',
        items: [{
          id: 'm_sub2',
          text: '子代理(reviewer)',
          done: false,
          source: 'agent',
          children: [{ id: 'm_child2', text: '刷新页面手测自动收起（客户端没有浏览器）', done: false, source: 'agent', children: [] }],
        }],
      },
    ],
  }
  const legacyStored = await writeMemo('sess-subagent-legacy', legacySubagentDoc)
  check(legacyStored.groups[1].items[0].subagent === true, '旧版子代理父节点读回时补上结构标记')
  const legacyDedupe = dedupeMemoItems(legacyStored)
  check(legacyDedupe.count === 0 && legacyStored.groups[0].items[0].done === false, '旧版子代理子树同样不参与机械去重')
  const legacyOpen = openMemoItems(legacyStored)
  check(legacyOpen.some((item) => item.text.includes('客户端没有浏览器') && item.subagent === true), '清单里的子代理条目带归属标记')
  check(legacyOpen.some((item) => item.text === '刷新页面手测自动收起' && item.subagent !== true), '主会话条目不带归属标记')
  const userParentDoc = {
    version: 2,
    sessionId: 'sess-user-parent',
    groups: [{
      turn: 1,
      prompt: '',
      items: [{
        id: 'm_user_parent',
        text: '子代理',
        done: false,
        source: 'agent',
        children: [{ id: 'm_user_child', text: '普通子项', done: false, source: 'agent', children: [] }],
      }],
    }],
  }
  const userParentStored = await writeMemo('sess-user-parent', userParentDoc)
  check(userParentStored.groups[0].items[0].subagent !== true, '用户自建的裸标题父节点不被推断成子代理')
  check(openMemoItems(userParentStored, { includeSubagents: false }).length === 1, '用户自建的裸标题子树仍参与主会话回收')

  const okStream = (async function* () {
    yield { type: 'text-delta', text: 'hello' }
    yield { type: 'finish', reason: { kind: 'stop' } }
  })()
  const okCollected = await collectText(okStream)
  check(okCollected.text === 'hello' && okCollected.failure === '', '正常流收集文本且无失败原因')
  const errStream = (async function* () {
    yield { type: 'finish', reason: { kind: 'error', failure: { code: 'AUTH', message: 'bad key' } } }
  })()
  const errCollected = await collectText(errStream)
  check(errCollected.text === '' && errCollected.failure.includes('AUTH'), '终止分片带出失败代码')
  const abortedStream = (async function* () {
    yield { type: 'finish', reason: { kind: 'aborted', failure: { code: 'CANCELLED' } } }
  })()
  check((await collectText(abortedStream)).failure.includes('aborted'), '终止分片带出 aborted')
  const maxTokenStream = (async function* () {
    yield { type: 'text-delta', text: '{"items":[' }
    yield { type: 'finish', reason: { kind: 'max-tokens' } }
  })()
  check((await collectText(maxTokenStream)).failure === 'max-tokens', '终止分片带出 max-tokens 截断')
  const blockStream = (async function* () {
    yield { type: 'block-end', block: { type: 'text', text: 'from block' } }
  })()
  check((await collectText(blockStream)).text === 'from block', '只发完整块时回落到 block-end')

  const fakeLlm = (text) => ({
    stream: () => (async function* () {
      yield { type: 'text-delta', text }
      yield { type: 'finish', reason: { kind: 'stop' } }
    })(),
  })
  const verbatimExtract = await extractReminders({
    llm: fakeLlm('{"items":[{"text":"备份后再升级"}],"resolved":[],"duplicates":[]}'),
    selection: { provider: 'p', model: 'm' },
    prompt: '用户提示',
    reply: '改完了。\n- 备份后再升级\n',
    open: [],
  })
  check(verbatimExtract.items.length === 1 && verbatimExtract.items[0].text === '备份后再升级', '提取只接受原文条目')
  check(verbatimExtract.items[0] !== undefined && verbatimExtract.items[0].quote === '备份后再升级', '提取条目带原文定位')
  const rewrittenExtract = await extractReminders({
    llm: fakeLlm('{"items":[{"text":"记得先备份"}],"resolved":[],"duplicates":[]}'),
    selection: { provider: 'p', model: 'm' },
    prompt: '用户提示',
    reply: '改完了。\n- 备份后再升级\n',
    open: [],
  })
  check(rewrittenExtract.items.length === 0 && rewrittenExtract.failure === 'items not verbatim', '改写条目被丢弃并判为提取失败')
  check(rewrittenExtract.dropped.length === 1, '被丢弃的条目进入审计')

  const budgeted = extractionInput('提示', 'A'.repeat(30000))
  check(budgeted.length <= 12000, '超长回复被裁到输入预算内')
  check(budgeted.includes('User prompt:'), '长回复下仍带用户提示')

  const fifteen = parseExtraction('{"items":[' + Array.from({ length: 15 }, (_, index) => `{"text":"y${index}"}`).join(',') + ']}')
  check(fifteen.length === 15, '提取器不再截断条目数量')
  const manyMerged = mergeMemoItems(Array.from({ length: 30 }, (_, index) => ({ text: `条目 ${index}` })), [])
  check(manyMerged.length === 30, '合并不再截断条目数量')

  const absorbIdSeed = await addMemoItems('sess-absorb-id', {
    turn: 1,
    prompt: 'p',
    items: [{ text: '备份 profile 并导出配置，升级后刷新页面' }],
  })
  const absorbIdOpen = openMemoItems(absorbIdSeed.doc)
  await addMemoItems('sess-absorb-id', {
    turn: 1,
    prompt: 'p',
    items: [{ text: '还没做的', children: ['备份 profile 并导出配置，升级后刷新页面再验证'] }],
  })
  const absorbIdDoc = await readMemo('sess-absorb-id')
  check(absorbIdDoc.groups[0].items[0].children[0].id === absorbIdOpen[0].id, '被吸收条目的 id 转到新叶子上')
  const absorbIdResolved = await updateMemoItems('sess-absorb-id', {
    items: [{ id: absorbIdOpen[0].id, reason: 'done' }],
  })
  check(absorbIdResolved.updated === 1, '被吸收过的那条仍能按 id 勾掉')

  const reasonSeed = await addMemoItems('sess-reason', {
    turn: 4,
    prompt: 'p',
    items: [{ text: '刷新页面手测自动收起（面板是否收起）' }, { text: '回归 check 脚本' }],
  })
  const reasonOpen = openMemoItems(reasonSeed.doc)
  const reasonApplied = await updateMemoItems('sess-reason', { items: [{ id: reasonOpen[0].id, reason: 'duplicate' }] })
  check(reasonApplied.updated === 1 && reasonApplied.unfinished === 1, '按 id 只勾掉命中的那一条')
  const reasonDoc = await readMemo('sess-reason')
  check(reasonDoc.groups[0].items[0].closeReason === 'agent-duplicate', 'reason 映射成 agent-duplicate')
  const reasonReopen = await updateMemoItems('sess-reason', { items: [{ id: reasonOpen[0].id, done: false }] })
  const reasonReopenDoc = await readMemo('sess-reason')
  check(reasonReopen.updated === 1 && reasonReopenDoc.groups[0].items[0].closeReason === undefined, '取消勾选清空关闭来源')

  // 短引：不足 8 个字符不做包含匹配，只有全表唯一包含它时命中。
  await addMemoItems('sess-short-quote', {
    turn: 1,
    prompt: 'p',
    items: [{ text: '还没做的', children: ['请先补齐孙任务 A1 的说明', '请先补齐孙任务 B2 的说明'] }],
  })
  const shortHit = await updateMemoItems('sess-short-quote', { items: [{ text: '孙任务 A1' }] })
  check(shortHit.updated === 1, '不足 8 个字符的短引在全表唯一时命中')
  const shortMiss = await updateMemoItems('sess-short-quote', { items: [{ text: '孙任务' }] })
  check(shortMiss.updated === 0 && shortMiss.unmatchedTotal === 1, '短引对应多条时不命中')

  const ordered = orderByAppearance([{ text: 'C' }, { text: 'A' }, { text: 'B' }], '先做 A，然后 B，最后 C。')
  check(ordered.map((item) => item.text).join('') === 'ABC', '按文中首次出现位置排序')
  const paraphrased = orderByAppearance([{ text: '乙' }, { text: '甲' }], '甲 与 乙')
  check(paraphrased[0].text === '甲', '能定位原文时排序')
  const unfindable = orderByAppearance([{ text: '不存在' }, { text: '甲' }], '甲')
  check(unfindable[0].text === '不存在', '无法定位时保持模型顺序')

  const openReply = [
    '本轮改动完成。',
    '',
    '仍未覆盖，需要你在界面上手动补测的三项：',
    '',
    '- 完全重复文本：写两条一字不差的备忘，看是否去重。',
    '- 删除与完成态：勾选后父项完成的判定只能在 GUI 里点。',
    '- 跨会话/并发写入：换新会话或两个会话同时写的没有测。',
    '',
    '以上是说明。',
  ].join('\n')
  const open = extractOpenItems(openReply)
  check(open.length === 1, '清单归到一个父项')
  check(open[0] !== undefined && open[0].text.includes('仍未覆盖'), '父项取触发句')
  check(open[0] !== undefined && open[0].children.length === 3, '三条列表项成为子任务')
  check(open[0] !== undefined && open[0].children[0].text.includes('完全重复文本'), '保留清单原文顺序')
  const boldOpen = extractOpenItems('**还没做的：**\n- 手测跳转')
  check(boldOpen[0] !== undefined && boldOpen[0].text === '**还没做的：**', '父项保留原文粗体与冒号')
  check(extractOpenItems('改完了，说明如下：\n\n- 第一条\n- 第二条').length === 0, '无触发词的列表不收录')
  const nestedOpen = extractOpenItems('下一步：\n\n- 一级\n  - 二级\n  - 二级 B')
  check(nestedOpen.length === 1 && nestedOpen[0].children.length === 1, '清单父项只挂一级列表项')
  check(nestedOpen[0] !== undefined && nestedOpen[0].children[0].children.length === 2, '嵌套列表继续成为子任务')

  const merged = mergeMemoItems(
    [{ text: '备份后再升级' }],
    [{ text: '备份后再升级。', callout: 'WARNING' }, { text: '回归 check 脚本', callout: 'NOTE' }],
  )
  check(merged.length === 2, '同一句的重复补充被合并')
  check(merged[0].text === '备份后再升级' && merged[1].text === '回归 check 脚本', '模型条目优先且保持顺序')
  check(mergeMemoItems([], [{ text: 'a' }, { text: 'b' }], 1).length === 1, '合并受上限约束')

  const linkOnly = mergeMemoItems(
    [
      { text: 'https://github.com/NEVSTOP-LAB/dsh-nevstop-lab-flavor/pull/50' },
      { text: '[PR](https://github.com/NEVSTOP-LAB/dsh-nevstop-lab-flavor/pull/50)' },
      { text: '见 https://github.com/NEVSTOP-LAB/dsh-nevstop-lab-flavor/pull/50' },
    ],
    [{ text: 'https://example.com/only-link' }],
  )
  check(linkOnly.length === 1 && linkOnly[0].text.startsWith('见'), '只有链接的条目不收录')
  check(mergeMemoItems([], [{ text: 'https://example.com/parent', children: ['仍要保留的子任务'] }]).length === 1, '带子任务的链接条目保留')
  check(isTableRowMemo('| 点侧栏电源按钮 → 重启 DSH | 需重启加载新代码 |'), '识别 Markdown 表格行')
  check(!isTableRowMemo('shell 里的 a | b 是管道符'), '普通句子不算表格行')
  const tableRows = mergeMemoItems([{ text: '| 点重启 | 需要重启 |' }, { text: '点重启后核对版本' }], [])
  check(tableRows.length === 1 && tableRows[0].text === '点重启后核对版本', '表格行不收录')

  const paraphrasedPair = mergeMemoItems(
    [{ text: 'job 的 run.jsonl 现在是历史快照，不是运行中的实时事件流；要直播需接 /run/<id>/events' }],
    [{ text: 'job 的 run.jsonl 现在是历史快照，不是运行中的实时事件流（插件的 /run/<id>/events 已经有了，没接进 job 落盘）。' }],
  )
  check(paraphrasedPair.length === 1, '换措辞的同一件事只留一条')
  check(paraphrasedPair[0].text.includes('没接进 job 落盘'), '重复时保留信息更全的那条')

  const structuredWins = mergeMemoItems(
    [
      { text: '作业现在依赖网页视图在跑：托盘先「打开网页视图」再启动网关，否则闸门报错' },
      { text: 'job 的 run.jsonl 现在是历史快照，不是运行中的实时事件流；要直播需接 /run/<id>/events', callout: 'WARNING' },
      { text: '托盘「启动网关」尚未自动拉起网页视图，现在是两步' },
    ],
    [
      {
        text: '还没做的',
        children: [
          { text: 'job 的 run.jsonl 现在是历史快照，不是运行中的实时事件流（插件的 /run/<id>/events 已经有了，没接进 job 落盘）。' },
          '托盘「启动网关」没有自动拉起网页视图，目前是两步操作。',
        ],
      },
    ],
  )
  check(structuredWins.length === 2, '平铺条目被子任务清单吸收')
  check(structuredWins[1] !== undefined && structuredWins[1].text === '还没做的', '带子任务的条目挪到最早重复位置')
  check(structuredWins[1] !== undefined && structuredWins[1].children.length === 2, '保留带子任务的那条及其子任务')
  check(structuredWins[1] !== undefined && structuredWins[1].callout === 'WARNING', '被吸收条目的 callout 类型转移到结构化条目')

  const keptApart = mergeMemoItems(
    [{ text: '托盘「打开网页视图」要手动点，没有开机自启' }],
    [{ text: '托盘「启动网关」要手动点，没有开机自启' }],
  )
  check(keptApart.length === 2, '点名对象不同的条目不被合并')

  const dedupeFirst = await addMemoItems('sess-dedupe', {
    turn: 1,
    prompt: 'p',
    items: [{ text: 'job 的 run.jsonl 现在是历史快照，不是运行中的实时事件流；要直播需接 /run/<id>/events' }],
  })
  const dedupeSecond = await addMemoItems('sess-dedupe', {
    turn: 1,
    prompt: 'p',
    items: [{ text: 'job 的 run.jsonl 现在是历史快照，不是运行中的实时事件流（插件的 /run/<id>/events 已经有了，没接进 job 落盘）。' }],
  })
  check(dedupeFirst.added === 1, '首次写入一条')
  check(dedupeSecond.doc.groups[0].items.length === 1, '同一轮换措辞不新增条目')
  check(dedupeSecond.doc.groups[0].items[0].text.includes('没接进 job 落盘'), '同一轮换措辞保留更全的写法')

  await addMemoItems('sess-dedupe', { turn: 2, prompt: 'p', items: [{ text: '回归 check 脚本' }] })
  const upgraded = await addMemoItems('sess-dedupe', { turn: 2, prompt: 'p', items: [{ text: '回归 check 脚本', children: ['跑 npm run check'] }] })
  const upgradedItem = upgraded.doc.groups.find((group) => group.turn === 2).items[0]
  check(upgraded.added === 1 && upgraded.skipped === 0, '替换掉旧写法算作写入而不是跳过')
  check(upgradedItem.children.length === 1, '带子任务的写法替换掉平铺写法')

  const structFirst = await addMemoItems('sess-child-state', {
    turn: 1,
    prompt: 'p',
    items: [{ text: '备份 profile 并导出配置，升级后刷新页面' }],
  })
  await toggleMemoNode('sess-child-state', structFirst.doc.groups[0].items[0].id)
  const structNext = await addMemoItems('sess-child-state', {
    turn: 1,
    prompt: 'p',
    items: [{ text: '还没做的', children: ['备份 profile 并导出配置，升级后刷新页面'] }],
  })
  const structItems = structNext.doc.groups[0].items
  check(structItems.length === 1 && structItems[0].text === '还没做的', '平铺条目被结构化写法吸收')
  check(structItems[0].children[0].done === true && structItems[0].done === true, '吸收后已勾选的子任务保持完成')

  const softFirst = await addMemoItems('sess-soft-state', {
    turn: 1,
    prompt: 'p',
    items: [{ text: '备份 profile 并导出配置，升级后刷新页面' }],
  })
  await updateMemoItems('sess-soft-state', { items: [{ id: softFirst.doc.groups[0].items[0].id, reason: 'obsolete' }] })
  await addMemoItems('sess-soft-state', {
    turn: 1,
    prompt: 'p',
    items: [{ text: '还没做的', children: ['备份 profile 并导出配置，升级后刷新页面再验证'] }],
  })
  const softItems = (await readMemo('sess-soft-state')).groups[0].items
  check(softItems.length === 1 && softItems[0].children[0].done === true, '换措辞吸收时保留勾选状态')
  check(softItems[0].children[0].closeReason === 'agent-obsolete', '吸收时传递原来的关闭来源')

  // 同一个父项追加子任务时，已勾选子项的来源也要跟着改写后的条目走。
  const parentSeed = await addMemoItems('sess-parent-state', {
    turn: 1,
    prompt: 'p',
    items: [{ text: '还没做的', children: ['补齐 CHANGELOG'] }],
  })
  const parentSeedChild = parentSeed.doc.groups[0].items[0].children[0]
  await updateMemoItems('sess-parent-state', { items: [{ id: parentSeedChild.id, reason: 'obsolete' }] })
  const parentNext = await addMemoItems('sess-parent-state', {
    turn: 1,
    prompt: 'p',
    items: [{ text: '还没做的', children: ['补齐 CHANGELOG', '更新 README'] }],
  })
  const parentNextItem = parentNext.doc.groups[0].items[0]
  check(parentNextItem.children.length === 2, '同父项追加子任务')
  check(parentNextItem.children[0].closeReason === 'agent-obsolete', '同父项改写保留关闭来源')

  const sameLeaf = await addMemoItems('sess-same-leaf', {
    turn: 1,
    prompt: 'p',
    items: [
      { text: '清单 A', children: ['跑同一脚本'] },
      { text: '清单 B', children: ['跑同一脚本'] },
    ],
  })
  await toggleMemoNode('sess-same-leaf', sameLeaf.doc.groups[0].items[0].children[0].id)
  await addMemoItems('sess-same-leaf', { turn: 1, prompt: 'p', items: [{ text: '写一条无关的备忘' }] })
  const sameLeafDoc = await readMemo('sess-same-leaf')
  const firstChild = sameLeafDoc.groups[0].items[0].children[0]
  const secondChild = sameLeafDoc.groups[0].items[1].children[0]
  check(firstChild.done === true, '无关写入不会把已勾选的子任务改回未完成')
  check(secondChild.done === false, '同名但未勾选的子任务保持未完成')

  // 阈值边界：没有共同点名对象时，只差一个关键词的条目不能被并成一条。
  const nearMiss = mergeMemoItems(
    [{ text: 'memo 面板按轮次分组显示' }],
    [{ text: 'memo 面板按轮次折叠显示' }],
  )
  check(nearMiss.length === 2, '覆盖率 0.75 的两条不合并')
  const unnamedObjects = mergeMemoItems(
    [{ text: '托盘启动网关要手动点' }],
    [{ text: '托盘打开网页视图要手动点' }],
  )
  check(unnamedObjects.length === 2, '未点名对象时只差关键词的两条不合并')

  const stateFirst = await addMemoItems('sess-state', {
    turn: 1,
    prompt: 'p',
    items: [{ text: '升级前先备份 profile 再重启 DSH', callout: 'WARNING' }],
  })
  const stateItem = stateFirst.doc.groups[0].items[0]
  await toggleMemoNode('sess-state', stateItem.id)
  const longerText = '升级前先备份 profile 再重启 DSH，否则加载的还是旧代码'
  await addMemoItems('sess-state', { turn: 1, prompt: 'p', items: [{ text: longerText }] })
  const stateAfter = (await readMemo('sess-state')).groups[0].items[0]
  check(stateAfter.id === stateItem.id, '替换时保留条目 id')
  check(stateAfter.done === true, '替换时保留勾选状态')
  check(stateAfter.closeReason === 'user', '替换时保留关闭来源')
  check(stateAfter.callout === 'WARNING', '替换时保留 callout 类型')
  check(stateAfter.text === longerText, '替换成信息更全的写法')

  const batch = await addMemoItems('sess-batch', {
    turn: 1,
    prompt: 'p',
    items: [
      { text: 'job 的 run.jsonl 现在是历史快照，不是运行中的实时事件流；要直播需接 /run/<id>/events' },
      { text: 'job 的 run.jsonl 现在是历史快照，不是运行中的实时事件流（插件的 /run/<id>/events 已经有了，没接进 job 落盘）。' },
    ],
  })
  check(batch.added === 1 && batch.skipped === 1, '同批次后面的条目跟替换后的写法比对')
  check(batch.doc.groups[0].items.length === 1, '同批次只留一条')

  const batchLongFirst = await addMemoItems('sess-batch-long', {
    turn: 1,
    prompt: 'p',
    items: [
      { text: 'job 的 run.jsonl 现在是历史快照，不是运行中的实时事件流（插件的 /run/<id>/events 已经有了，没接进 job 落盘）。' },
      { text: 'job 的 run.jsonl 现在是历史快照，不是运行中的实时事件流；要直播需接 /run/<id>/events' },
    ],
  })
  check(batchLongFirst.doc.groups[0].items.length === 1, '同批次先写长版本也只留一条')

  const toolAbsorb = await addMemoItems('sess-tool', {
    turn: 1,
    prompt: 'p',
    items: [
      { text: '还没做的', children: ['备份 profile 并导出配置，升级后刷新页面再验证'] },
      { text: '备份 profile 并导出配置，升级后刷新页面' },
    ],
  })
  check(toolAbsorb.doc.groups[0].items.length === 1, '工具写入路径同样让子任务吸收平铺条目')
  check(toolAbsorb.doc.groups[0].items[0].text === '还没做的', '工具写入路径保留带子任务的条目')

  const limited = mergeMemoItems(
    [{ text: '备份 profile 并导出配置，升级后刷新页面' }, { text: '回归 check 脚本' }],
    [{ text: '还没做的', children: ['备份 profile 并导出配置，升级后刷新页面再验证'] }],
    2,
  )
  check(limited.length === 2 && limited[0].text === '还没做的', '先吸收再截断，结构化条目不被截掉')

  await addMemoItems('sess-update', {
    turn: 3,
    prompt: '第 3 轮',
    items: [
      { text: '还没做的', children: ['备份 profile 并导出配置，升级后刷新页面', '补齐 CHANGELOG'] },
    ],
  })
  const updateOne = await updateMemoItems('sess-update', { items: [{ text: '备份 profile 并导出配置，升级后刷新页面再验证' }] })
  check(updateOne.updated === 1 && updateOne.unfinished === 1 && updateOne.total === 2, '按相似文本勾选已有子任务')
  check(updateOne.doc.groups[0].items[0].done === false, '勾一个子任务后父项仍未完成')
  check(updateOne.open.length === 1 && updateOne.open[0].text === '补齐 CHANGELOG' && updateOne.open[0].turn === 3, '未完成清单带轮次')
  const updateOpen = openMemoItems(updateOne.doc)
  check(updateOpen.length === 1 && updateOpen[0].text === '补齐 CHANGELOG', 'openMemoItems 只列未完成的叶子')

  const updateSecond = await updateMemoItems('sess-update', { items: [{ text: '补齐 CHANGELOG' }] })
  check(updateSecond.updated === 1 && updateSecond.unfinished === 0 && updateSecond.open.length === 0, '勾完最后一条后全部完成')
  check(updateSecond.doc.groups[0].items[0].done === true, '父项随子任务全部完成')

  const updateAgain = await updateMemoItems('sess-update', { items: [{ text: '补齐 CHANGELOG' }] })
  check(updateAgain.updated === 0 && updateAgain.unchanged === 1, '重复勾选计入已是最新状态')

  const updateMiss = await updateMemoItems('sess-update', { items: [{ text: '完全无关的一条' }] })
  check(updateMiss.updated === 0 && updateMiss.unmatched.length === 1, '匹配不到时返回未匹配文本')
  check(updateMiss.unmatchedTotal === 1, '未匹配条数给出总数')
  const manyMisses = await updateMemoItems('sess-update', {
    items: Array.from({ length: 9 }, (_, index) => `完全无关的第 ${index + 1} 条`),
  })
  check(manyMisses.unmatched.length === 8 && manyMisses.unmatchedTotal === 9, '未匹配文本最多回 8 条并给出总数')

  const updateReopen = await updateMemoItems('sess-update', { items: [{ text: '补齐 CHANGELOG', done: false }] })
  check(updateReopen.updated === 1 && updateReopen.unfinished === 1, 'done: false 可重新打开')

  const readOnlyFile = join(memoRoot(), 'sess-update.json')
  const readOnlyBefore = readFileSync(readOnlyFile, 'utf8')
  const readOnly = await updateMemoItems('sess-update', { items: [] })
  check(readOnly.updated === 0 && readOnly.open.length === 1, '只读调用返回未完成清单')
  check(readFileSync(readOnlyFile, 'utf8') === readOnlyBefore, '只读调用不写盘')

  const crossFirst = await addMemoItems('sess-cross', { turn: 1, prompt: 'p1', items: [{ text: '整理提交说明与 PR 描述' }] })
  const crossSecond = await addMemoItems('sess-cross', { turn: 2, prompt: 'p2', items: [{ text: '整理提交说明与 PR 描述' }] })
  check(crossFirst.superseded === 0 && crossSecond.superseded === 1, '更早轮次的同一条被新写法取代')
  const crossDoc = await readMemo('sess-cross')
  check(crossDoc.groups[0].items[0].done === true && crossDoc.groups[1].items[0].done === false, '跨轮重复只留最新一条未完成')
  check(crossDoc.groups[0].items[0].closeReason === 'rule-superseded', '跨轮取代记录 rule-superseded')
  const cross = await updateMemoItems('sess-cross', { items: [{ text: '整理提交说明与 PR 描述' }] })
  check(cross.updated === 1 && cross.unfinished === 0, '再勾一次把最新那条也勾掉')

  // 换措辞的近似说法不触发跨轮取代，避免误勾。
  await addMemoItems('sess-supersede-keep', {
    turn: 1,
    prompt: 'p1',
    items: [{ text: '托盘「启动网关」尚未自动拉起网页视图，现在是两步' }],
  })
  const superKeep = await addMemoItems('sess-supersede-keep', {
    turn: 2,
    prompt: 'p2',
    items: [{ text: '托盘「启动网关」没有自动拉起网页视图，目前是两步操作。' }],
  })
  check(superKeep.superseded === 0, '换措辞不触发跨轮取代')
  check((await readMemo('sess-supersede-keep')).groups[0].items[0].done === false, '旧条目保持未完成')

  await addMemoItems('sess-sup-keep-long', {
    turn: 1,
    prompt: 'p1',
    items: [{ text: '备份 profile 并导出配置，升级后刷新页面' }],
  })
  const shortNew = await addMemoItems('sess-sup-keep-long', {
    turn: 2,
    prompt: 'p2',
    items: [{ text: '备份 profile 并导出配置' }],
  })
  check(shortNew.superseded === 0, '更短的新写法不取代旧条目')
  check((await readMemo('sess-sup-keep-long')).groups[0].items[0].done === false, '长版旧条目保持未完成')

  await addMemoItems('sess-sup-parent', {
    turn: 1,
    prompt: 'p1',
    items: [{ text: '还没做的', children: ['补齐 CHANGELOG', '跑 npm run check'] }],
  })
  const bareNew = await addMemoItems('sess-sup-parent', { turn: 2, prompt: 'p2', items: [{ text: '还没做的' }] })
  check(bareNew.superseded === 0, '裸标题不取代带子任务的旧父项')
  const supParentDoc = await readMemo('sess-sup-parent')
  check(
    supParentDoc.groups[0].items[0].done === false && supParentDoc.groups[0].items[0].children.every((child) => child.done === false),
    '旧父项与子任务都保持未完成',
  )

  await addMemoItems('sess-sup-leaf', {
    turn: 1,
    prompt: 'p1',
    items: [{ text: '还没做的', children: ['刷新页面手测自动收起面板', '跑 npm run check'] }],
  })
  const leafNew = await addMemoItems('sess-sup-leaf', {
    turn: 2,
    prompt: 'p2',
    items: [{ text: '刷新页面手测自动收起面板' }],
  })
  check(leafNew.superseded === 1, '子任务级重复也能被取代')
  const supLeafDoc = await readMemo('sess-sup-leaf')
  check(
    supLeafDoc.groups[0].items[0].children[0].done === true && supLeafDoc.groups[0].items[0].done === false,
    '只勾被取代的子任务，父项仍未完成',
  )

  await addMemoItems('sess-dup-pass', {
    turn: 1,
    prompt: 'p1',
    items: [{ text: '备份 profile 并导出配置，升级后刷新页面并验证' }],
  })
  const dupSecond = await addMemoItems('sess-dup-pass', {
    turn: 2,
    prompt: 'p2',
    items: [{ text: '备份 profile 并导出配置，升级后刷新页面' }],
  })
  check(dupSecond.superseded === 0, '短版不会在写入时取代旧条目')
  const dupDoc = await readMemo('sess-dup-pass')
  const dupResult = dedupeMemoItems(dupDoc)
  check(dupResult.count === 1, '复查去重把同义改写的重复标为完成')
  check(dupDoc.groups[0].items[0].closeReason === 'rule-deduped', '复查去重记录 rule-deduped')
  const dupOpen = [dupDoc.groups[0].items[0], dupDoc.groups[1].items[0]].filter((item) => item.done !== true)
  check(dupOpen.length === 1 && !dupOpen[0].text.includes('并验证'), '复查去重保留最新的那条')
  check(dupResult.merges[0].dropped.includes('并验证'), '复查去重记录被合并的旧条目原文')

  await addMemoItems('sess-dup-pass2', {
    turn: 1,
    prompt: 'p',
    items: [{ text: '托盘「启动网关」要手动点，没有开机自启' }],
  })
  await addMemoItems('sess-dup-pass2', {
    turn: 2,
    prompt: 'p',
    items: [{ text: '托盘「打开网页视图」要手动点，没有开机自启' }],
  })
  check(dedupeMemoItems(await readMemo('sess-dup-pass2')).count === 0, '点名对象不同的条目不被复查去重')

  const sameTurnDoc = emptyMemo('sess-dup-same-turn')
  sameTurnDoc.groups.push({
    turn: 5,
    prompt: 'p',
    items: [
      { id: 'm_same_short', text: '备份 profile 并导出配置，升级后刷新页面', done: false, source: 'agent', children: [] },
      { id: 'm_same_long', text: '备份 profile 并导出配置，升级后刷新页面并验证回滚', done: false, source: 'agent', children: [] },
    ],
  })
  const sameTurnResult = dedupeMemoItems(sameTurnDoc)
  check(sameTurnResult.count === 1 && sameTurnResult.merges[0].kept.includes('并验证回滚'), '同轮并列时保留信息更全的那条')

  await addMemoItems('sess-deep-update', {
    turn: 1,
    prompt: 'p',
    items: [{ text: '一级', children: [{ text: '二级', children: ['三级'] }] }],
  })
  const deepUpdate = await updateMemoItems('sess-deep-update', { items: [{ text: '三级' }] })
  const deepRoot = deepUpdate.doc.groups[0].items[0]
  check(deepUpdate.updated === 1 && deepRoot.done === true && deepRoot.children[0].done === true, '三层子任务勾选后逐级重算')

  const manyItems = Array.from({ length: 25 }, (_, index) => `待办 ${index + 1}`)
  await addMemoItems('sess-open-cap', { turn: 1, prompt: 'p', items: [{ text: '一大批', children: manyItems }] })
  const capped = await updateMemoItems('sess-open-cap', { items: [] })
  check(capped.open.length === 25 && capped.openTotal === 25, '未完成清单不截断并给出总数')

  const allowSeed = await addMemoItems('sess-allow', {
    turn: 1,
    prompt: 'p',
    items: [{ text: '刷新页面手测自动收起（面板是否收起）' }],
  })
  const allowOpen = openMemoItems(allowSeed.doc)
  check(typeof allowOpen[0].id === 'string' && allowOpen[0].id !== '', '未完成清单带条目 id')
  const panelToggle = await toggleMemoNode('sess-allow', allowOpen[0].id)
  check(panelToggle.ok === true, '面板勾选成功')
  const panelDoc = await readMemo('sess-allow')
  check(panelDoc.groups[0].items[0].closeReason === 'user', '面板勾选记 user 来源')
  await toggleMemoNode('sess-allow', allowOpen[0].id)
  check((await readMemo('sess-allow')).groups[0].items[0].closeReason === undefined, '面板取消勾选清空来源')

  const flatSeed = await addMemoItems('sess-flat', {
    turn: 1,
    prompt: 'p',
    items: [{ text: '父项', children: ['子项一', '子项二'] }, { text: '独立项' }],
  })
  const flatRows = flattenMemoItems(flatSeed.doc)
  check(flatRows.length === 4, '摊平列表含父项与子项')
  check(flatRows[0].depth === 0 && flatRows[0].text === '父项', '父项在前、深度为 0')
  check(flatRows[1].depth === 1 && flatRows[1].text === '子项一', '子项深度为 1')
  check(typeof flatRows[0].id === 'string' && flatRows[0].id !== '', '摊平列表带条目 id')

  writeFileSync(join(memoRoot(), '_extract.log'), 'a\nb\nc\n', 'utf8')
  const tailLog = await readExtractLog(2)
  check(tailLog.length === 2 && tailLog[1] === 'c', '读取诊断日志尾部')
  check((await readExtractLog(0)).length === 0, '不传行数时不读日志')

  const operationTool = createMemoOperationTool({})
  check(operationTool.name === 'memo_operation', '单一工具名')
  check(operationTool.parameters.required.includes('operations'), '工具参数为批量操作')
  check(operationTool.output.schema.required.includes('open'), '工具返回未完成清单')
  check(operationTool.output.schema.required.includes('openTotal'), '工具返回未完成总数')

  const opExec = { agent: { session: { id: 'sess-flat', seq: 0, snapshotEvents: () => [] } } }
  const readDefault = await operationTool.execute({ operations: [{ op: 'read', limit: 2 }] }, opExec)
  check(readDefault.results[0].rowTotal === 4 && readDefault.results[0].rows.length === 2, 'read 默认只列未勾选并按 limit 截断')
  const readRender = operationTool.output.render({}, readDefault)
  check(readRender[0].text.includes('显示 2/4'), 'read 渲染给出已显示/总数')
  check(readRender[0].text.includes('还有 2 行未显示'), 'read 渲染提示未显示的行数')

  await addMemoItems('sess-flat', { turn: 2, prompt: 'p2', items: [{ text: '第二轮独立项' }] })
  const readTurn1 = await operationTool.execute({ operations: [{ op: 'read', turn: 1 }] }, opExec)
  const readTurn2 = await operationTool.execute({ operations: [{ op: 'read', turn: 2 }] }, opExec)
  check(readTurn1.results[0].rowTotal === 4 && readTurn2.results[0].rowTotal === 1, '按轮次筛选真的生效')
  const readCountsOnly = await operationTool.execute({ operations: [{ op: 'read', limit: 0 }] }, opExec)
  check(readCountsOnly.results[0].rowTotal === 5 && readCountsOnly.results[0].rows.length === 0, 'limit 为 0 时只回计数')
  const readDone = await operationTool.execute({ operations: [{ op: 'read', includeDone: true }] }, opExec)
  check(readDone.results[0].rowTotal === 5, 'includeDone 返回全部条目')

  const longText = '很长的一条备忘'.repeat(40)
  await addMemoItems('sess-flat', { turn: 3, prompt: 'p3', items: [{ text: longText }] })
  const readClipped = await operationTool.execute({ operations: [{ op: 'read', turn: 3 }] }, opExec)
  check(readClipped.results[0].rows[0] !== undefined && readClipped.results[0].rows[0].text.length <= 201, '工具回灌的文本截成短引')

  const batchAdd = await operationTool.execute({ operations: [{ op: 'add', items: [{ text: '批量写入的条目' }] }, { op: 'read' }] }, opExec)
  check(batchAdd.results[0].added === 1, '同一个调用里 add 生效')
  check(batchAdd.results[1].rows.some((row) => row.text === '批量写入的条目'), '同一个调用里后面的 read 能看到刚写入的条目')
  const batchUpdate = await operationTool.execute({ operations: [{ op: 'update', items: [{ text: '批量写入的条目', reason: 'obsolete' }] }] }, opExec)
  check(batchUpdate.results[0].updated === 1, '同一个调用里 update 生效')
  const batchLeaf = flattenMemoItems(await readMemo('sess-flat')).find((row) => row.text === '批量写入的条目')
  check(batchLeaf !== undefined && batchLeaf.closeReason === 'agent-obsolete', '工具勾选记录 agent-obsolete')
  const readClosed = await operationTool.execute({ operations: [{ op: 'read', includeDone: true }] }, opExec)
  check(readClosed.results[0].rows.some((row) => row.closeReason === 'agent-obsolete'), 'read 行带关闭来源')
  check(operationTool.output.render({}, readClosed)[0].text.includes('{agent-obsolete}'), 'read 渲染显示关闭来源')
  const badBatch = await operationTool.execute({ operations: [{ op: 'add', items: [] }] }, opExec).then(() => false, () => true)
  check(badBatch, '参数非法时整批拒绝')
  const badOp = await operationTool.execute({ operations: [{ op: 'delete' }] }, opExec).then(() => false, () => true)
  check(badOp, '未知 op 被拒绝')
  const emptyRead = await operationTool.execute({ operations: [{ op: 'read' }] }, { agent: { session: { id: 'sess-none', seq: 0, snapshotEvents: () => [] } } })
  check(emptyRead.results[0].rowTotal === 0 && emptyRead.openTotal === 0, '空会话返回空明细')

  // 默认 read 会带回未完成叶子的祖先节点：rowTotal 数的是行数，不是叶子数。
  await addMemoItems('sess-read-tree', { turn: 1, prompt: 'p', items: [{ text: '父任务', children: ['子任务 B'] }] })
  const readTree = await operationTool.execute(
    { operations: [{ op: 'read', limit: 0 }] },
    { agent: { session: { id: 'sess-read-tree', seq: 0, snapshotEvents: () => [] } } },
  )
  check(readTree.results[0].rowTotal === 2, 'read 的 rowTotal 含未完成祖先节点')
  check(readTree.openTotal === 1, 'open 仍只数叶子')

  // 未完成清单要标出子代理归属：否则复核时会把子代理的工作记录当成主会话待办。
  await addMemoItems('sess-sub-open', { turn: 1, prompt: 'p', items: [{ text: '主会话待办' }] })
  await addMemoItems('sess-sub-open', { turn: 1, prompt: 'p', items: [{ text: '子代理自己的活' }], parentText: '子代理(reviewer)' })
  const subOpenRun = await operationTool.execute(
    { operations: [{ op: 'read' }] },
    { agent: { session: { id: 'sess-sub-open', seq: 0, snapshotEvents: () => [] } } },
  )
  const subOpenRow = subOpenRun.open.find((item) => item.text === '子代理自己的活')
  check(subOpenRow === undefined, '未完成清单不混入子代理记录')
  check(subOpenRun.openTotal === 1, '主计数不算子代理记录')
  check(subOpenRun.subagentOpenTotal === 1, '子代理记录单独计数')
  const subOpenRender = operationTool.output.render({}, subOpenRun)[0].text
  check(subOpenRender.includes('子代理记录 1 条'), '渲染说明子代理记录未计入计数')
  check(subOpenRender.includes('(m_'), '主待办每行带 id')
  check(subOpenRender.includes('[第 1 轮]'), '主待办按轮分组显示')
  const subOpenRows = subOpenRun.results.find((item) => item.op === 'read').rows
  check(subOpenRows.some((row) => row.subagent === true && row.text === '子代理自己的活'), 'read 明细标出子代理归属')
  check(subOpenRender.includes('[子代理] (m_'), '渲染明细带子代理前缀')

  // 整批校验前移：合法操作后跟一个非法操作时，前一条也不能落库。
  const atomicRejected = await operationTool.execute(
    { operations: [{ op: 'add', items: [{ text: '不该写入的条目' }] }, { op: 'delete' }] },
    opExec,
  ).then(() => false, () => true)
  check(atomicRejected, '合法操作后跟非法操作时整批拒绝')
  check(!flattenMemoItems(await readMemo('sess-flat')).some((row) => row.text === '不该写入的条目'), '整批拒绝时前一条没有落库')

  const badDone = await operationTool.execute(
    { operations: [{ op: 'update', items: [{ text: '任意条目', done: 'false' }] }] },
    opExec,
  ).then(() => false, () => true)
  check(badDone, '非布尔 done 被拒绝')

  const tooMany = await operationTool.execute(
    { operations: Array.from({ length: 21 }, () => ({ op: 'read' })) },
    opExec,
  ).then(() => false, () => true)
  check(tooMany, '超过 20 个操作整批拒绝')

  const orderDoc = {
    version: 1,
    sessionId: 'sess-order-fn',
    groups: [{
      turn: 2,
      prompt: '',
      items: [
        { id: 'm_b', text: '第二条', quote: '第二条', done: false, source: 'agent', children: [] },
        { id: 'm_a', text: '第一条', quote: '第一条', done: false, source: 'agent', children: [] },
        { id: 'm_sub', text: '子代理(reviewer)', done: false, source: 'agent', subagent: true, children: [{ id: 'm_c', text: '子代理的活', done: false, source: 'agent', children: [] }] },
      ],
    }],
  }
  const orderedIds = orderByReply(orderDoc, 2, '第一条写在前面。第二条写在后面。')
  check(orderedIds.join(',') === 'm_a,m_b', '按 quote 在回复中的位置排序并跳过子代理节点')
  check(orderByReply(orderDoc, 2, '没有原文').length === 0, '全部定位不到时不排序')
  check(shouldLogReviewMissing(2, undefined, 3) === true, '没有复核时记 review missing')
  check(shouldLogReviewMissing(2, 3, 3) === false, '本轮复核过时不记')
  check(shouldLogReviewMissing(0, undefined, 3) === false, '没有未完成条目时不记')

  const reorderSeed = await addMemoItems('sess-order', {
    turn: 1,
    prompt: 'p',
    items: [{ text: '第二件事' }, { text: '第一件事' }, { text: '第三件事' }],
  })
  const reorderIds = flattenMemoItems(reorderSeed.doc).map((row) => row.id)
  const reorderApplied = await reorderMemoGroup('sess-order', { turn: 1, orderedIds: [reorderIds[1], reorderIds[2], reorderIds[0]] })
  const reorderedDoc = await readMemo('sess-order')
  check(reorderApplied.moved === 3, '按位置重排统计变动的条目数')
  check(reorderedDoc.groups[0].items.map((node) => node.text).join(',') === '第一件事,第三件事,第二件事', '按给定 id 顺序重排顶层条目')
  const reorderNoop = await reorderMemoGroup('sess-order', { turn: 1, orderedIds: reorderedDoc.groups[0].items.map((node) => node.id) })
  check(reorderNoop.moved === 0, '顺序未变时不写盘')

  rmSync(join(memoRoot(), '_extract.log'), { force: true })
  check((await readExtractLog(3)).length === 0, '日志文件不存在时返回空数组')
  check(flattenMemoItems(emptyMemo('sess-empty')).length === 0, '空文档摊平为空数组')
} finally {
  rmSync(home, { recursive: true, force: true })
}

if (failures.length > 0) {
  for (const failure of failures) console.error(`memo verify: ${failure}`)
  process.exit(1)
}
console.log('memo verified')






