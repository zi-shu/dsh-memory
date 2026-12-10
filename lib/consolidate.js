/**
 * Whole-library consolidation: pick pending Sessions from the live-preferred
 * session log, summarize each with one model call, apply the returned ops.
 *
 * Sessions are read through `ctx.sessionQuery` only; this module never parses
 * the on-disk session format.
 */

import {
  applyOps,
  pruneEmptyCategories,
  readEntry,
  scanLibrary,
  validateEntryPath,
} from './store.js'

const TEXT_EVENT_TYPES = new Set(['user/message', 'assistant/message'])
const USER_KIND = 'user'

/** Text blocks of one message payload. */
function messageText(payload) {
  const content = Array.isArray(payload?.content) ? payload.content : []
  return content
    .filter(block => block?.type === 'text' && typeof block.text === 'string')
    .map(block => block.text)
    .join('\n')
    .trim()
}

function isHumanPrompt(event) {
  return event.type === 'user/message' && event.data?.source?.kind === USER_KIND
}

/** True when the log tail leaves a turn open, which means the Session is generating. */
function hasOpenTurn(events) {
  let open = false
  for (const event of events) {
    if (event.type === 'turn/start') open = true
    else if (event.type === 'turn/end') open = false
  }
  return open
}

/**
 * List Sessions that carry something the library has not seen yet.
 *
 * Reads each Session through `readSession()`, not `listEvents()`: the latter
 * returns lightweight records without event payloads, so it cannot tell a
 * human prompt from injected context. Events inherited from a fork parent are
 * dropped, because the parent's own turn is consolidated there.
 *
 * @returns {Promise<{ sessions: Array<{ id: string, title: string, lastSeq: number, latestTime: number, events: unknown[] }>, unreadable: Array<{ id: string, message: string }>, reason: string | null }>}
 */
export async function collectPendingSessions(ctx, config, state) {
  const query = ctx.get('sessionQuery')
  if (query === undefined) return { sessions: [], unreadable: [], reason: 'sessionQuery-unavailable' }
  const records = await query.listSessions()
  const cutoff = config.onlyRecentDays > 0 ? Date.now() - config.onlyRecentDays * 86_400_000 : 0
  const pending = []
  const unreadable = []
  const quiet = []
  for (const record of records) {
    const id = record.header.id
    if (record.header.createdAt < cutoff && cutoff > 0) continue
    // Tier 1: lightweight records carry seq/type/time/surface but no payload.
    // They are enough to decide whether anything new exists at all.
    let lightweight
    try { lightweight = await query.listEvents(id) } catch (error) {
      unreadable.push({ id, message: error instanceof Error ? error.message : String(error) })
      continue
    }
    if (lightweight.length === 0) continue
    const maxSeq = Number(lightweight.at(-1)?.seq ?? 0)
    const watermark = state.sessions[id]
    const lastSeen = typeof watermark?.lastSeq === 'number' ? watermark.lastSeq : -1
    if (maxSeq <= lastSeen) continue
    // A live Session with an unfinished turn is still generating; a persisted
    // one with an open turn was interrupted and is safe to consolidate.
    if (record.live === true && hasOpenTurn(lightweight)) continue

    // Tier 2: read the real events, because only they carry `data`. Events
    // inherited from a fork parent belong to the parent's own consolidation,
    // and replaced events must not be summarised twice.
    let events
    try {
      const snapshot = await query.readSession(id)
      const inherited = Number(snapshot.inheritedEventCount ?? 0)
      const shadowed = new Set(
        lightweight.filter(item => item.surface === 'shadowed').map(item => Number(item.seq)),
      )
      events = (snapshot.events ?? []).filter(event => {
        const seq = Number(event.seq)
        return seq >= inherited && !shadowed.has(seq)
      })
    } catch (error) {
      unreadable.push({ id, message: error instanceof Error ? error.message : String(error) })
      continue
    }
    if (events.length === 0) continue
    const fresh = events.filter(event => Number(event.seq) > lastSeen)
    if (fresh.length === 0) continue
    if (!fresh.some(isHumanPrompt)) {
      // Nothing the user said: only injected context or model turns arrived.
      // Record the watermark so the next click does not read this Session again.
      quiet.push({ id, lastSeq: events.at(-1)?.seq ?? maxSeq })
      continue
    }
    let title = ''
    try { title = (await query.readTitle(id))?.title ?? '' } catch { title = '' }
    pending.push({
      id,
      title: title.length > 0 ? title : `会话 ${String(id).slice(0, 8)}`,
      lastSeq: events.at(-1)?.seq ?? lastSeen,
      latestTime: events.at(-1)?.time ?? record.header.createdAt,
      events,
    })
  }
  pending.sort((left, right) => right.latestTime - left.latestTime)
  return { sessions: pending, unreadable, quiet, reason: null }
}

/**
 * Render the newest part of one Session as a transcript.
 * @returns {{ text: string, chars: number, turns: number }}
 */
export function buildTranscript(events, config) {
  // Turn boundaries, newest last; "-1" keeps prompts that precede the first boundary.
  const turnStarts = []
  for (const event of events) if (event.type === 'turn/start') turnStarts.push(event.seq)
  const wanted = config.perSessionTurns > 0 ? config.perSessionTurns : Number.POSITIVE_INFINITY
  const fromSeq = Number.isFinite(wanted) && turnStarts.length > wanted
    ? turnStarts[turnStarts.length - wanted]
    : -1

  const lines = []
  for (const event of events) {
    if (event.seq < fromSeq) continue
    if (!TEXT_EVENT_TYPES.has(event.type)) continue
    // Only what the human typed and what the model answered: injected context
    // (instructions, skills, memory blocks) is never a memory source.
    if (event.type === 'user/message' && !isHumanPrompt(event)) continue
    const payload = event.type === 'user/message' ? event.data : event.data?.message
    const text = messageText(payload)
    if (text.length === 0) continue
    const role = event.type === 'user/message' ? '用户' : '助手'
    lines.push(`${role}：${text}`)
  }

  // Keep the newest content when the Session exceeds its char budget.
  let budget = config.perSessionChars
  const kept = []
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const line = lines[index]
    if (line.length + 1 > budget) {
      if (kept.length === 0) kept.unshift(`${line.slice(0, Math.max(0, budget))}…`)
      break
    }
    budget -= line.length + 1
    kept.unshift(line)
  }
  const text = kept.join('\n')
  return { text, chars: text.length, turns: Math.min(turnStarts.length, wanted) }
}

const SESSION_SYSTEM_PROMPT = [
  '你是 DSH 记忆库的整理器。输入是一段真实的用户与助手对话。',
  '任务：只从「用户亲口说的话」里提取值得长期保留的事实与偏好，写成记忆条目。',
  '规则：',
  '1. 只收用户亲口说的。助手的话、你的推断、待办、搜索结果一律不收。',
  '2. 稳定事实首次出现就记；一次性的临时提及先不记。',
  '3. 敏感信息（证件号、银行卡号、密码）绝不记录。',
  '4. 一个条目一个主题，互不相干的事实不放同一个文件。',
  '5. 条目路径形如 类目/文件名.md：类目目录名只用英文小写短词（existing 优先复用，新建时可选 preferences、projects、people、env、topics、areas、tools 这一类名词）；文件名是 6 至 40 字符的名词短语，用用户的语言，承载语义，不含 / \\ : * ? " < > |。',
  '6. 优先复用已有类目与条目：能追加就不要新建。新建类目时，在 op 里加 "categoryLabel" 给出它的中文显示名（2 至 6 字）。',
  '7. 已经不存在的旧事实不要臆造；只记录对话里明确出现的内容。',
  '只输出 JSON，不要解释，不要代码块以外的文字：',
  '{"ops":[{"op":"append|write|delete|rename","path":"category/文件名.md","title":"标题","lines":["一句话事实"],"categoryLabel":"中文显示名","from":"旧路径","to":"新路径"}],"note":"一句话说明本次记了什么，没有就写无"}',
  'lines 里每项只写事实本身，不要带 `- ` 或 `[stated]` 前缀，落盘时由程序补。',
].join('\n')

const MAINTENANCE_SYSTEM_PROMPT = [
  '你是 DSH 记忆库的维护器。输入是整个记忆库的清单（路径、大小、开头几行）。',
  '只做四件事：合并同义条目、拆分超过大小上限的条目、修正失效或含糊的文件名、删掉空条目。',
  '规则：',
  '1. 只在确有把握时动手；不确定就不输出该条。',
  '2. 合并用 append 到保留条目 + delete 被合并条目。',
  '3. 改名用 rename；删空条目用 delete。',
  '4. 条目文件名 6 至 40 字符名词短语，用用户的语言，不含 / \\ : * ? " < > |；类目目录名只用英文小写短词，改名时不要动类目。',
  '只输出 JSON：',
  '{"ops":[...],"note":"一句话说明改了什么"}',
].join('\n')

/** Pull the first JSON object out of a model reply. */
export function parseOps(reply) {
  if (typeof reply !== 'string') return { ops: [], note: '' }
  const fenced = reply.match(/```(?:json)?\s*([\s\S]*?)```/)
  const candidates = [fenced?.[1], reply]
  for (const candidate of candidates) {
    if (typeof candidate !== 'string') continue
    const start = candidate.indexOf('{')
    const end = candidate.lastIndexOf('}')
    if (start === -1 || end <= start) continue
    try {
      const parsed = JSON.parse(candidate.slice(start, end + 1))
      const ops = Array.isArray(parsed?.ops) ? parsed.ops : []
      return { ops, note: typeof parsed?.note === 'string' ? parsed.note : '' }
    } catch { /* try the next candidate */ }
  }
  return { ops: [], note: '', unparsed: reply.slice(0, 200) }
}

/** One model call that returns the assistant's plain text and its token usage. */
export async function callModel(ctx, { provider, model, system, user, signal }) {
  const llm = ctx.get('llm')
  if (llm === undefined) throw new Error('llm-unavailable')
  const route = `${provider}/${model}`
  let prepared
  try {
    prepared = await llm.prepareCall({ provider, model }, signal)
  } catch (error) {
    throw new Error(`${route}: ${error instanceof Error ? error.message : String(error)}`)
  }
  let text = ''
  let finish
  const usage = { inputTokens: 0, outputTokens: 0 }
  // A prepared handle refuses a dispatch whose config differs in any field
  // (provider, model, reasoningEffort, temperature, maxTokens, stop), so the
  // request restates exactly the resolved config it was prepared with.
  const stream = prepared.stream({
    ...prepared.config,
    system,
    messages: [{ role: 'user', content: [{ type: 'text', text: user }] }],
    signal,
  })
  for await (const chunk of stream) {
    if (chunk.type === 'text-delta') text += chunk.text
    else if (chunk.type === 'usage') {
      usage.inputTokens += Number(chunk.usage?.inputTokens ?? 0)
      usage.outputTokens += Number(chunk.usage?.outputTokens ?? 0)
    } else if (chunk.type === 'finish') finish = chunk.reason
  }
  if (finish?.kind === 'error') throw new Error(`${route}: ${finish.failure?.message ?? 'model error'}`)
  if (finish?.kind === 'aborted') throw new Error(`${route}: aborted`)
  return { text, usage }
}

/** Render the library inventory the maintenance prompt consumes. */
export async function buildInventory(root, config) {
  const scan = await scanLibrary(root)
  const lines = []
  let used = 0
  for (const entry of scan.entries) {
    if (used > config.maintenanceInventoryChars) { lines.push('（清单已截断）'); break }
    const head = (await readEntry(root, entry.path)) ?? ''
    const preview = head.split('\n').slice(0, 4).join(' / ').slice(0, 120)
    const line = `- ${entry.path} （${entry.size} 字节，${new Date(entry.mtime).toISOString().slice(0, 10)}）${preview}`
    lines.push(line)
    used += line.length
  }
  return { text: lines.join('\n'), count: scan.entries.length, categories: scan.categories }
}

const FATAL_WRITE_CODES = new Set(['EACCES', 'EPERM', 'ENOSPC', 'EROFS', 'EBUSY'])

function isFatalWrite(error) {
  return error !== null && typeof error === 'object' && FATAL_WRITE_CODES.has(error.code)
}

/**
 * Run one consolidation pass.
 *
 * The caller owns progress publication and cancellation; this function reports
 * every outcome it decides and never throws for one Session's failure.
 */
export async function runConsolidation(options) {
  const {
    ctx, config, state, root, signal, report, modelRoute, persistState,
  } = options
  const collected = await collectPendingSessions(ctx, config, state)
  const batch = collected.sessions.slice(0, config.batchSessions)
  const total = batch.length
  // Sessions with nothing the user said still get their watermark advanced, so
  // a second click does not read their logs again.
  if ((collected.quiet ?? []).length > 0) {
    for (const item of collected.quiet) {
      state.sessions[item.id] = {
        ...(state.sessions[item.id] ?? {}),
        lastSeq: item.lastSeq,
        consolidatedAt: Date.now(),
        error: null,
        applied: 0,
      }
    }
    await persistState()
  }
  let done = 0
  let succeeded = 0
  let skipped = 0
  const failures = []
  const changes = []
  let rejectedSensitive = 0
  let aborted = false
  let fatal = null
  let budgetHit = false
  let charsUsed = 0
  const tokens = { inputTokens: 0, outputTokens: 0, calls: 0 }
  const addUsage = (usage) => {
    if (usage === undefined) return
    tokens.inputTokens += usage.inputTokens
    tokens.outputTokens += usage.outputTokens
    tokens.calls += 1
  }

  report({ phase: 'sessions', done, total })

  for (const session of batch) {
    if (signal.aborted) { aborted = true; break }
    if (charsUsed >= config.totalChars) { budgetHit = true; break }
    const transcript = buildTranscript(session.events, config)
    if (transcript.text.length === 0) {
      skipped += 1
      done += 1
      report({ phase: 'sessions', done, total, current: session.title })
      continue
    }
    charsUsed += transcript.chars
    report({ phase: 'sessions', done, total, current: session.title })
    try {
      const inventory = await buildInventory(root, config)
      const answer = await callModel(ctx, {
        provider: modelRoute.provider,
        model: modelRoute.model,
        system: SESSION_SYSTEM_PROMPT,
        user: [
          `已有类目：${inventory.categories.join('、') || '（无）'}`,
          '已有条目：',
          inventory.text.length > 0 ? inventory.text : '（无）',
          '',
          `会话标题：《${session.title}》`,
          '对话：',
          transcript.text,
        ].join('\n'),
        signal,
      })
      addUsage(answer.usage)
      const parsed = parseOps(answer.text)
      if (parsed.unparsed !== undefined) {
        failures.push({ id: session.id, title: session.title, reason: '模型回复不是有效 JSON' })
        state.sessions[session.id] = { ...state.sessions[session.id], error: 'parse', consolidatedAt: Date.now() }
        await persistState()
      } else {
        // The step cap bounds how much one model reply may change on disk.
        const bounded = parsed.ops.slice(0, Math.max(1, config.maxToolSteps))
        const result = await applyOps(root, bounded, config)
        rejectedSensitive += result.rejectedSensitive
        changes.push(...result.applied.map(line => `[${session.title}] ${line}`))
        for (const rejection of result.rejected) {
          changes.push(`[${session.title}] 拒绝 ${rejection.path}（${rejection.reason}）`)
        }
        state.sessions[session.id] = {
          lastSeq: session.lastSeq,
          consolidatedAt: Date.now(),
          error: null,
          applied: result.applied.length,
        }
        await persistState()
        succeeded += 1
      }
    } catch (error) {
      if (signal.aborted) { aborted = true; break }
      if (isFatalWrite(error)) { fatal = error; break }
      failures.push({ id: session.id, title: session.title, reason: error instanceof Error ? error.message : String(error) })
      state.sessions[session.id] = { ...state.sessions[session.id], error: 'failed', consolidatedAt: Date.now() }
      await persistState()
    }
    done += 1
    report({ phase: 'sessions', done, total, current: session.title })
  }

  // Whole-library maintenance only runs when the batch finished and nothing is pending.
  if (fatal === null && !aborted && collected.sessions.length <= batch.length && config.maintenance) {
    report({ phase: 'maintenance', done, total })
    try {
      const inventory = await buildInventory(root, config)
      if (inventory.count > 1) {
        const answer = await callModel(ctx, {
          provider: modelRoute.provider,
          model: modelRoute.model,
          system: MAINTENANCE_SYSTEM_PROMPT,
          user: [`记忆库共 ${inventory.count} 条：`, inventory.text].join('\n'),
          signal,
        })
        addUsage(answer.usage)
        const parsed = parseOps(answer.text)
        const bounded = parsed.ops.slice(0, Math.max(1, config.maxToolSteps))
        const result = await applyOps(root, bounded, config)
        rejectedSensitive += result.rejectedSensitive
        changes.push(...result.applied.map(line => `[全库维护] ${line}`))
        if (parsed.note.length > 0) changes.push(`[全库维护] ${parsed.note}`)
      }
    } catch (error) {
      if (isFatalWrite(error)) fatal = error
      else if (!signal.aborted) changes.push(`[全库维护] 跳过：${error instanceof Error ? error.message : String(error)}`)
    }
  }

  const pruned = fatal === null && config.maintenance ? await pruneEmptyCategories(root) : []
  changes.push(...pruned.map(name => `[全库维护] 删除空类目 ${name}`))

  const outcome = aborted ? 'cancelled'
    : fatal !== null ? 'failed'
      : budgetHit ? 'budget'
        : collected.sessions.length > batch.length ? 'partial'
          : 'completed'

  return {
    outcome,
    done,
    total,
    remaining: Math.max(0, collected.sessions.length - batch.length),
    succeeded,
    skipped,
    failures,
    changes,
    rejectedSensitive,
    charsUsed,
    tokens,
    unreadable: collected.unreadable,
    fatal: fatal === null ? null : String(fatal.code ?? fatal.message ?? fatal),
  }
}

/**
 * Estimate what one click costs before it runs.
 * @returns {Promise<{ sessions: number, chars: number, names: string[] }>}
 */
export async function estimateConsolidation(ctx, config, state) {
  const collected = await collectPendingSessions(ctx, config, state)
  const batch = collected.sessions.slice(0, config.batchSessions)
  let chars = 0
  const names = []
  for (const session of batch) {
    const transcript = buildTranscript(session.events, config)
    chars += transcript.chars
    names.push(session.title)
  }
  return {
    sessions: collected.sessions.length,
    planned: batch.length,
    chars,
    names,
    unreadable: collected.unreadable,
    quiet: collected.quiet ?? [],
    reason: collected.reason,
  }
}

/** Validate one file path the UI may open from the page. */
export function safeEntryPath(input) {
  return validateEntryPath(input)
}
