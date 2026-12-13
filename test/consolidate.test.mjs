import test from 'node:test'
import assert from 'node:assert/strict'
import { promises as fsp } from 'node:fs'
import path from 'node:path'

import {
  buildConsolidationInput,
  buildTurns,
  callModel,
  collectPendingSessions,
  initialWatermark,
  parseOps,
  planSession,
  renderTurn,
  runConsolidation,
} from '../lib/consolidate.js'
import {
  applyOps,
  findForbiddenContent,
  normalizeKey,
} from '../lib/store.js'
import { projectModelCatalog } from '../lib/catalog.js'

const CONFIG = {
  perSessionTurns: 12,
  perSessionChars: 60_000,
  batchSessions: 8,
  totalChars: 500_000,
}

function user(seq, text, kind = 'user') {
  return {
    seq,
    type: 'user/message',
    time: seq * 1000,
    data: { content: [{ type: 'text', text }], source: { kind } },
  }
}

function assistant(seq, text) {
  return {
    seq,
    type: 'assistant/message',
    time: seq * 1000,
    data: { message: { content: [{ type: 'text', text }] } },
  }
}

function turn(seq, text = `问题 ${seq}`, reply = `回答 ${seq}`) {
  return [user(seq, text), assistant(seq + 1, reply)]
}

function conversation(count) {
  const events = []
  for (let index = 1; index <= count; index += 1) {
    events.push(...turn(index * 2 - 1, `问题 ${index}`, `回答 ${index}`))
  }
  return events
}

test('a first sight Session looks back one batch, not the whole history', () => {
  const events = conversation(15)
  const watermark = initialWatermark(events, CONFIG)
  // The last 12 turns start at turn 4, whose user message is seq 7.
  assert.equal(watermark, 6)

  const plan = planSession({ events, watermark }, CONFIG)
  assert.equal(plan.turns, 12)
  assert.equal(plan.totalPending, 12)
  assert.match(plan.transcript, /\[USER #7\]: 问题 4/)
  assert.equal(plan.consolidatedThrough, 29)

  assert.equal(planSession({ events, watermark: plan.consolidatedThrough }, CONFIG).turns, 0)
})

test('a backlog is processed oldest first and nothing is skipped', () => {
  const events = conversation(30)
  const first = planSession({ events, watermark: -1 }, CONFIG)
  assert.equal(first.turns, 12)
  assert.equal(first.totalPending, 30)
  assert.match(first.transcript, /\[USER #1\]: 问题 1/)
  assert.equal(first.consolidatedThrough, 23)

  const second = planSession({ events, watermark: first.consolidatedThrough }, CONFIG)
  assert.equal(second.turns, 12)
  assert.match(second.transcript, /\[USER #25\]: 问题 13/)
  assert.equal(second.consolidatedThrough, 47)

  const third = planSession({ events, watermark: second.consolidatedThrough }, CONFIG)
  assert.equal(third.turns, 6)
  assert.equal(third.consolidatedThrough, 59)
  assert.equal(planSession({ events, watermark: third.consolidatedThrough }, CONFIG).turns, 0)
})

test('a regenerated reply does not make its turn pending again', () => {
  const events = [...turn(1), ...turn(3)]
  const watermark = 1
  assert.equal(planSession({ events, watermark }, CONFIG).turns, 1)
  // A regenerated assistant reply is appended after the user message.
  events.push(assistant(5, '重新生成的回答'))
  const plan = planSession({ events, watermark: 3 }, CONFIG)
  assert.equal(plan.turns, 0)
})

test('the transcript caps a user message at 8000 and an assistant reply at 2000', () => {
  const events = [user(1, 'u'.repeat(9000)), assistant(2, 'a'.repeat(3000))]
  const turn = buildTurns(events)[0]
  const rendered = renderTurn(turn)
  assert.match(rendered, /^\[USER #1\]: u{8000}\.\.\./)
  assert.match(rendered, /\[ASSISTANT #2\]: a{2000}\.\.\./)
})

test('recent context keeps only the six messages before the pending turn', () => {
  const events = conversation(12)
  events.push(...turn(25, '新问题', '新回答'))
  const plan = planSession({ events, watermark: 24 }, CONFIG)
  assert.equal(plan.turns, 1)
  assert.match(plan.recentContext, /\[USER #19\]: 问题 10/)
  assert.doesNotMatch(plan.recentContext, /\[USER #1\]: 问题 1/)
  assert.equal(plan.recentContext.split('\n\n').length, 6)
})

test('a turn with no user text is skipped but the watermark moves past it', () => {
  const imageOnly = {
    seq: 1,
    type: 'user/message',
    time: 1000,
    data: { content: [{ type: 'image', attachment: {} }], source: { kind: 'user' } },
  }
  const events = [imageOnly, ...turn(2)]
  const plan = planSession({ events, watermark: -1 }, CONFIG)
  assert.equal(plan.turns, 1)
  assert.equal(plan.consolidatedThrough, 2)
})

test('the character budget stops at a turn boundary and leaves the rest pending', () => {
  const events = []
  for (let index = 1; index <= 5; index += 1) {
    events.push(...turn(index * 2 - 1, 'x'.repeat(200), 'y'.repeat(10)))
  }
  const config = { ...CONFIG, perSessionChars: 500 }
  const first = planSession({ events, watermark: -1 }, config)
  assert.equal(first.turns, 2)
  assert.equal(first.consolidatedThrough, 3)

  const second = planSession({ events, watermark: first.consolidatedThrough }, config)
  assert.match(second.transcript, /\[USER #5\]: x{200}/)
})

test('the consolidation input names each conversation and keeps context separate', () => {
  const events = conversation(2)
  const plan = planSession({ events, watermark: -1 }, CONFIG)
  const input = buildConsolidationInput('<memory></memory>', [{
    session: { id: 'c1', title: '移动 <到> "杭州"' },
    plan,
  }])
  assert.match(input, /<conversation id="c1" title="移动  到   杭州">/)
  assert.match(input, /<recent_context>/)
  assert.match(input, /<new_turns>/)
  assert.match(input, /\[USER #1\]: 问题 1/)
})

test('parseOps accepts fenced JSON and reports a broken reply', () => {
  assert.deepEqual(parseOps('```json\n{"ops":[{"op":"append","path":"a/b.md"}],"note":"x"}\n```'), {
    ops: [{ op: 'append', path: 'a/b.md' }],
    note: 'x',
  })
  const broken = parseOps('not json')
  assert.deepEqual(broken.ops, [])
  assert.equal(typeof broken.unparsed, 'string')
})

test('the model catalog projection carries adapter-owned reasoning efforts', () => {
  const view = projectModelCatalog({
    groups: [{
      id: 'route',
      name: 'Route',
      models: [{
        id: 'm',
        name: 'M',
        reasoning: { efforts: [{ id: 'low', name: '低' }, { id: 'high', name: '高' }], defaultEffort: 'high' },
      }],
    }],
  }, null, 0)
  assert.deepEqual(view.groups[0].models[0].efforts, [
    { id: 'low', name: '低', description: '' },
    { id: 'high', name: '高', description: '' },
  ])
  assert.equal(view.groups[0].models[0].defaultEffort, 'high')
  assert.equal(view.groups[0].models[0].reasoningKnown, true)

  // An older Host catalog carries no `reasoning` field at all. That is not the
  // same as "the model supports no effort"; the page must be able to tell them
  // apart and offer a manual field.
  const legacy = projectModelCatalog({
    groups: [{ id: 'route', name: 'Route', models: [{ id: 'm', name: 'M' }] }],
  }, null, 0)
  assert.equal(legacy.groups[0].models[0].reasoningKnown, false)
  assert.deepEqual(legacy.groups[0].models[0].efforts, [])
})

test('callModel passes the reasoning effort and falls back when unsupported', async () => {
  const seen = []
  let rejectEffort = true
  const llm = {
    async prepareCall(config) {
      seen.push(config)
      if (rejectEffort && config.reasoningEffort !== undefined) {
        const error = new Error('unsupported')
        error.code = 'UNSUPPORTED_REASONING_EFFORT'
        throw error
      }
      return {
        config: { provider: config.provider, model: config.model, ...config.reasoningEffort === undefined ? {} : { reasoningEffort: config.reasoningEffort } },
        stream() {
          return (async function* generate() {
            yield { type: 'text-delta', text: '{"ops":[]}' }
            yield { type: 'finish', reason: { kind: 'stop' } }
          })()
        },
      }
    },
  }
  const ctx = { get: name => (name === 'llm' ? llm : undefined) }
  const answer = await callModel(ctx, {
    provider: 'p', model: 'm', reasoningEffort: 'high', system: 's', user: 'u',
  })
  assert.equal(seen[0].reasoningEffort, 'high')
  assert.equal(seen[1].reasoningEffort, undefined)
  assert.match(answer.warning, /不支持思考强度/)
  assert.equal(answer.text, '{"ops":[]}')

  rejectEffort = false
  seen.length = 0
  const direct = await callModel(ctx, {
    provider: 'p', model: 'm', reasoningEffort: 'high', system: 's', user: 'u',
  })
  assert.equal(seen.length, 1)
  assert.equal(seen[0].reasoningEffort, 'high')
  assert.equal(direct.warning, '')
})

test('applyOps merges an unversioned full-file write, edits one line, and refuses duplicates', async () => {
  const root = await fsp.mkdtemp(path.join(process.cwd(), 'test', '.tmp-store-'))
  const config = {
    allowDelete: true,
    allowNewCategory: true,
    sensitiveGuard: true,
    singleEntryLimitBytes: 8192,
  }
  try {
    await fsp.mkdir(root, { recursive: true })
    const first = await applyOps(root, [{
      op: 'write',
      path: 'topics/测试条目.md',
      title: '测试条目',
      lines: ['用户喜欢 A'],
    }], config)
    assert.equal(first.applied.length, 1)
    const file = path.join(root, 'topics', '测试条目.md')
    assert.match(await fsp.readFile(file, 'utf8'), /- \[stated\] 用户喜欢 A/)

    const merged = await applyOps(root, [{
      op: 'write',
      path: 'topics/测试条目.md',
      title: '测试条目',
      lines: ['新增的另一条事实'],
    }], config)
    assert.equal(merged.applied.length, 1)
    const mergedBody = await fsp.readFile(file, 'utf8')
    assert.match(mergedBody, /用户喜欢 A/)
    assert.match(mergedBody, /新增的另一条事实/)

    const explicit = await applyOps(root, [{
      op: 'write',
      path: 'topics/测试条目.md',
      title: '测试条目',
      lines: ['覆盖后的内容'],
      overwrite: true,
    }], config)
    assert.equal(explicit.applied.length, 1)
    assert.match(await fsp.readFile(file, 'utf8'), /覆盖后的内容/)

    const duplicate = await applyOps(root, [{
      op: 'append',
      path: 'topics/测试条目.md',
      lines: ['覆盖后的内容。'],
    }], config)
    assert.deepEqual(duplicate.rejected, [{ path: 'topics/测试条目.md', reason: 'duplicate' }])

    const replaced = await applyOps(root, [{
      op: 'str_replace',
      path: 'topics/测试条目.md',
      old: '覆盖后的内容',
      new: '改写后的内容',
    }], config)
    assert.equal(replaced.applied.length, 1)
    assert.match(await fsp.readFile(file, 'utf8'), /改写后的内容/)

    await applyOps(root, [{
      op: 'append',
      path: 'topics/测试条目.md',
      lines: ['另一条内容'],
    }], config)
    const ambiguous = await applyOps(root, [{
      op: 'str_replace',
      path: 'topics/测试条目.md',
      old: '内容',
      new: '东西',
    }], config)
    assert.deepEqual(ambiguous.rejected, [{ path: 'topics/测试条目.md', reason: 'ambiguous' }])
  } finally {
    await fsp.rm(root, { recursive: true, force: true })
  }
})

test('the sensitive guard validates checksums instead of digit length alone', () => {
  assert.equal(findForbiddenContent('身份证 11010519491231002X'), '证件号')
  assert.equal(findForbiddenContent('卡号 4111 1111 1111 1111'), '银行卡号')
  assert.equal(findForbiddenContent('订单号 1234567890123456'), null)
  assert.equal(findForbiddenContent('没有敏感信息'), null)
  assert.equal(normalizeKey('- [stated] 用户喜欢 A。'), normalizeKey('- [stated] 用户喜欢 a'))
})

test('a full run writes the fact, advances to the last turn, and does not repeat', async () => {
  const root = await fsp.mkdtemp(path.join(process.cwd(), 'test', '.tmp-run-'))
  const events = [...turn(1, '我在做一个测试项目，记住'), ...turn(3, '继续聊别的')]
  const records = [{ header: { id: 's1', createdAt: Date.now() }, live: false }]
  const prompts = []
  const ctx = {
    get(name) {
      if (name === 'sessionQuery') {
        return {
          async listSessions() { return records },
          async listEvents() { return events.map(event => ({ seq: event.seq, type: event.type, time: event.time })) },
          async readSession() { return { inheritedEventCount: 0, events } },
          async readTitle() { return { title: '测试会话' } },
        }
      }
      if (name === 'llm') {
        return {
          async prepareCall(config) {
            return {
              config: { provider: config.provider, model: config.model },
              stream(options) {
                prompts.push(options.messages[0].content[0].text)
                return (async function* generate() {
                  yield { type: 'text-delta', text: JSON.stringify({
                    ops: [{ op: 'append', path: 'projects/测试项目.md', lines: ['用户在做测试项目'] }],
                    note: '记一条',
                  }) }
                  yield { type: 'finish', reason: { kind: 'stop' } }
                })()
              },
            }
          },
        }
      }
      return undefined
    },
  }
  const config = {
    perSessionTurns: 12,
    perSessionChars: 60_000,
    batchSessions: 8,
    totalChars: 500_000,
    maxToolSteps: 32,
    allowDelete: false,
    allowNewCategory: true,
    maintenance: false,
    singleEntryLimitBytes: 8192,
    sensitiveGuard: true,
    onlyRecentDays: 0,
  }
  const state = { version: 1, sessions: {}, lastConsolidatedAt: null, running: null, lastResult: null }
  let saves = 0
  const options = {
    ctx,
    config,
    state,
    root,
    signal: new AbortController().signal,
    modelRoute: { provider: 'fake', model: 'fake' },
    report: () => undefined,
    persistState: async () => { saves += 1 },
  }
  try {
    await fsp.writeFile(path.join(root, 'profile.md'), '# 关于你\n\n', 'utf8')
    await fsp.writeFile(path.join(root, 'preferences.md'), '# 回复偏好\n\n', 'utf8')
    const first = await runConsolidation(options)
    assert.equal(first.outcome, 'completed')
    assert.equal(first.succeeded, 1)
    assert.equal(first.failures.length, 0)
    assert.equal(state.sessions.s1.lastSeq, 3)
    assert.ok(saves > 0)
    assert.match(prompts[0], /我在做一个测试项目，记住/)
    assert.match(prompts[0], /<memory>/)
    const body = await fsp.readFile(path.join(root, 'projects', '测试项目.md'), 'utf8')
    assert.match(body, /- \[stated\] 用户在做测试项目/)

    // Only the assistant reply is new: it must not be mined again, and the
    // watermark should move past it.
    events.push(assistant(5, '继续聊别的'))
    const second = await runConsolidation(options)
    assert.equal(second.succeeded, 0)
    assert.equal(second.skipped, 1)
    assert.equal(second.outcome, 'completed')
    assert.equal(state.sessions.s1.lastSeq, 5)
    assert.equal(prompts.length, 1)
  } finally {
    await fsp.rm(root, { recursive: true, force: true })
  }
})

test('the recent-days filter follows the last event, not the creation date', async () => {
  const now = Date.now()
  const old = now - 60 * 86_400_000
  const events = [...turn(1, '很久以前开的话题')]
  const activeEvents = events.map((event, index) => ({
    ...event,
    time: index === events.length - 1 ? now : old,
  }))
  const records = [
    { header: { id: 'old-active', createdAt: old }, live: false },
    { header: { id: 'old-idle', createdAt: old }, live: false },
  ]
  const query = {
    async listSessions() { return records },
    async listEvents(id) {
      return (id === 'old-active' ? activeEvents : events).map(event => ({
        seq: event.seq, type: event.type, time: event.time,
      }))
    },
    async readSession(id) {
      return { inheritedEventCount: 0, events: id === 'old-active' ? activeEvents : events }
    },
    async readTitle(id) { return { title: id } },
  }
  const ctx = { get: name => (name === 'sessionQuery' ? query : undefined) }
  const collected = await collectPendingSessions(ctx, { onlyRecentDays: 30 }, { sessions: {} })
  assert.deepEqual(collected.sessions.map(session => session.id), ['old-active'])
})
