/**
 * DSH Memory plugin (Host half).
 *
 * Two responsibilities:
 *  1. Inject one budgeted memory block as a synthetic user message before the
 *     first request of each Session (source.kind = 'memory').
 *  2. Serve the Memory panel's HTTP API and run whole-library consolidation as
 *     a background task inside this process.
 *
 * Configuration precedence: built-in defaults, then the bundle row's `config`
 * (patch layer), then .settings.json written by the Memory panel.
 */

import { randomUUID } from 'node:crypto'
import { spawn } from 'node:child_process'
import path from 'node:path'
import os from 'node:os'

import { estimateConsolidation, runConsolidation } from './lib/consolidate.js'
import { migrateLibrary } from './lib/migrate.js'
import {
  appendLog,
  buildInjection,
  categoryLabel,
  ensureLibrary,
  libraryRoot,
  listEntryPaths,
  readLog,
  readSettings,
  readState,
  scanLibrary,
  writeSettings,
  writeState,
} from './lib/store.js'

export const name = 'memory'
/** No hard service dependency: every optional service is read with ctx.get(). */
export const inject = []

const API_PREFIX = '/memory-plugin/api'
/** Upper bound for one JSON request body. */
const MAX_BODY_BYTES = 262_144
/** Entry paths carried by one injected message, used to detect a grown catalog. */
const MAX_TRACKED_PATHS = 400
/** Entry paths named in one delta message. */
const MAX_DELTA_PATHS = 40

const DEFAULTS = {
  // 整理
  enabled: true,
  consolidateModel: '',
  batchSessions: 8,
  perSessionTurns: 12,
  onlyRecentDays: 30,
  perSessionChars: 60000,
  totalChars: 500000,
  maxToolSteps: 32,
  allowDelete: false,
  allowNewCategory: true,
  maintenance: true,
  // 注入
  injectChars: 20000,
  injectListChars: 6000,
  injectFileChars: 3000,
  injectFreshness: true,
  singleEntryLimitBytes: 8192,
  // 存储
  memoryDir: '',
  logRetain: 200,
  // 安全
  sensitiveGuard: true,
  reportRejected: true,
}

const SETTING_KINDS = {
  enabled: 'boolean',
  consolidateModel: 'string',
  batchSessions: 'number',
  perSessionTurns: 'number',
  onlyRecentDays: 'number',
  perSessionChars: 'number',
  totalChars: 'number',
  maxToolSteps: 'number',
  allowDelete: 'boolean',
  allowNewCategory: 'boolean',
  maintenance: 'boolean',
  injectChars: 'number',
  injectListChars: 'number',
  injectFileChars: 'number',
  injectFreshness: 'boolean',
  singleEntryLimitBytes: 'number',
  memoryDir: 'string',
  logRetain: 'number',
  sensitiveGuard: 'boolean',
  reportRejected: 'boolean',
}

const LIMITS = {
  batchSessions: [1, 50],
  perSessionTurns: [0, 500], // 0 = 全部
  onlyRecentDays: [0, 3650],
  perSessionChars: [2000, 400000],
  totalChars: [10000, 5000000],
  maxToolSteps: [1, 200],
  injectChars: [2000, 200000],
  injectListChars: [200, 100000],
  injectFileChars: [200, 50000],
  singleEntryLimitBytes: [1024, 65536],
  logRetain: [20, 2000],
}

function dshHome() {
  const fromEnv = process.env.DSH_HOME
  return fromEnv !== undefined && fromEnv.length > 0 ? fromEnv : path.join(os.homedir(), '.dsh')
}

function coerce(key, value) {
  const kind = SETTING_KINDS[key]
  if (kind === 'boolean') {
    if (typeof value === 'boolean') return value
    if (value === 'true') return true
    if (value === 'false') return false
    return undefined
  }
  if (kind === 'number') {
    const number = typeof value === 'number' ? value : Number(value)
    if (!Number.isFinite(number)) return undefined
    const range = LIMITS[key]
    const bounded = range === undefined ? number : Math.min(range[1], Math.max(range[0], number))
    return Math.round(bounded)
  }
  if (kind === 'string') return typeof value === 'string' ? value : undefined
  return undefined
}

/** Merge one layer over the accumulated config, ignoring unknown keys. */
function layer(base, source) {
  const next = { ...base }
  if (typeof source !== 'object' || source === null) return next
  for (const key of Object.keys(SETTING_KINDS)) {
    if (!(key in source)) continue
    const coerced = coerce(key, source[key])
    if (coerced !== undefined) next[key] = coerced
  }
  return next
}

/** Effective config for the panel and for the injection path. */
function resolveConfig(patchConfig, settings) {
  const merged = layer(layer({ ...DEFAULTS, memoryDir: path.join(dshHome(), 'memory') }, patchConfig), settings)
  if (merged.memoryDir.trim().length === 0) merged.memoryDir = path.join(dshHome(), 'memory')
  merged.memoryDir = path.resolve(merged.memoryDir)
  if (merged.consolidateModel.trim().length === 0) merged.consolidateModel = ''
  return merged
}

function freezeMessage(text, extra) {
  const message = {
    id: randomUUID(),
    role: 'user',
    content: Object.freeze([Object.freeze({ type: 'text', text })]),
    source: Object.freeze({ kind: 'memory', form: 'instructions', ...extra }),
  }
  return Object.freeze(message)
}

function isMemoryMessage(message) {
  return message?.source?.kind === 'memory'
}

async function openInFileManager(target) {
  const command = process.platform === 'win32' ? 'explorer'
    : process.platform === 'darwin' ? 'open'
      : 'xdg-open'
  await new Promise((resolve, reject) => {
    const child = spawn(command, [target], { detached: true, stdio: 'ignore' })
    child.once('error', reject)
    child.once('spawn', () => { child.unref(); resolve() })
  })
}

export function apply(ctx, rawConfig) {
  const patchConfig = typeof rawConfig === 'object' && rawConfig !== null ? rawConfig : {}
  let settings = {}
  let config = resolveConfig(patchConfig, settings)
  let root = libraryRoot(config)
  let ready = Promise.resolve()

  const controller = {
    abort: null,
    startedAt: 0,
    phase: 'idle',
    done: 0,
    total: 0,
    current: '',
    estimate: null,
  }

  const snapshot = () => {
    if (controller.abort === null) return null
    return {
      startedAt: controller.startedAt,
      phase: controller.phase,
      done: controller.done,
      total: controller.total,
      current: controller.current,
    }
  }

  const reloadConfig = async () => {
    settings = await readSettings(root).catch(() => ({}))
    config = resolveConfig(patchConfig, settings)
    root = libraryRoot(config)
  }

  const modelRoute = () => {
    const configured = config.consolidateModel.trim()
    if (configured.includes('/')) {
      const at = configured.indexOf('/')
      return { provider: configured.slice(0, at), model: configured.slice(at + 1), source: 'config' }
    }
    const selection = ctx.get('agentDefaultModel')?.currentSelection()
    if (selection !== undefined && typeof selection.provider === 'string' && typeof selection.model === 'string') {
      return { provider: selection.provider, model: selection.model, source: 'default-selection' }
    }
    return undefined
  }

  // The catalog the composer's model picker uses: provider groups that are
  // currently routable (credentials present), plus the routes that are not.
  const catalogCache = { at: 0, value: null }
  const loadModelCatalog = async (refresh = false) => {
    const now = Date.now()
    if (!refresh && catalogCache.value !== null && now - catalogCache.at < 60_000) return catalogCache.value
    const controllerService = ctx.get('sessionController')
    let catalog = null
    let error = null
    if (controllerService === undefined || typeof controllerService.modelCatalog !== 'function') {
      error = 'session-controller-unavailable'
    } else {
      try { catalog = await controllerService.modelCatalog() } catch (cause) {
        error = cause instanceof Error ? cause.message : String(cause)
      }
    }
    if (error !== null) {
      // One line, so a page that shows only "follow the default" leaves a trace
      // of why in the change log instead of failing silently.
      await appendLog(root, [`[${new Date().toISOString()}] 读取供应商目录失败：${error}`], config.logRetain)
        .catch(() => undefined)
    }
    const value = {
      available: catalog !== null,
      error,
      default: catalog?.default === undefined || catalog?.default === null
        ? null
        : { provider: catalog.default.provider, model: catalog.default.model },
      groups: (catalog?.groups ?? []).map(group => ({
        id: group.id,
        name: group.name ?? group.id,
        models: (group.models ?? []).map(model => ({ id: model.id, name: model.name ?? model.id })),
      })),
      failures: (catalog?.failures ?? []).map(failure => ({
        id: failure.id,
        name: failure.name ?? failure.id,
        message: failure.message ?? '',
      })),
      at: now,
    }
    catalogCache.at = now
    catalogCache.value = value
    return value
  }

  /** Startup recovery: a leftover `running` record means the last run was interrupted. */
  const recover = async () => {
    const state = await readState(root)
    if (state.running === null) return state
    const interrupted = {
      at: Date.now(),
      outcome: 'interrupted',
      succeeded: 0,
      skipped: 0,
      failures: [],
      changes: [],
      rejectedSensitive: 0,
      remaining: 0,
      fatal: null,
      finished: typeof state.running.finished === 'number' ? state.running.finished : 0,
    }
    const next = { ...state, running: null, lastResult: interrupted }
    await writeState(root, next).catch(() => undefined)
    await appendLog(root, [`[${new Date().toISOString()}] 上次整理意外中断，已完成 ${interrupted.finished} 个`], config.logRetain)
      .catch(() => undefined)
    return next
  }

  ready = (async () => {
    await ensureLibrary(root)
    await reloadConfig()
    try {
      const migrated = await migrateLibrary(root)
      if (migrated.length > 0) {
        await appendLog(
          root,
          migrated.map(line => `[${new Date().toISOString()}] 迁移：${line}`),
          config.logRetain,
        )
      }
    } catch (error) {
      ctx.logger?.warn?.('memory: library migration failed: %o', error)
    }
    await recover()
  })()

  // ---------------------------------------------------------------- injection

  const buildBlock = async () => {
    const scan = await scanLibrary(root)
    const state = await readState(root)
    return {
      ...buildInjection(scan, config, state),
      paths: scan.entries.map(entry => entry.path).sort(),
    }
  }

  /** Paths recorded by the newest memory message already in this Session. */
  const lastMemorySource = (agent) => {
    const session = agent?.session
    if (session === undefined) return undefined
    let found
    for (const seq of session.surface.nodes) {
      // oxlint-disable-next-line typescript/no-deprecated -- reading existing Session history
      const event = session.eventAt(seq)
      if (event?.type === 'user/message' && isMemoryMessage(event.data)) found = event.data.source
    }
    return found
  }

  /** One short block naming entries that appeared after the first injection. */
  const buildDeltaBlock = (added) => {
    const shown = added.slice(0, MAX_DELTA_PATHS)
    const lines = [
      '<memory_update>',
      '记忆库自上次注入后新增了条目：',
      ...shown,
    ]
    if (added.length > shown.length) lines.push(`（还有 ${added.length - shown.length} 条，用 glob 列全库）`)
    lines.push('', '涉及用户本人、历史决定或既往项目的问题，先 read 相关条目再回答。', '</memory_update>')
    return lines.join('\n')
  }

  ctx.on('agent/pre-step', async (payload, next) => {
    const decision = await next()
    if (!config.enabled) return decision
    if (decision.kind === 'reject') return decision
    const agent = payload.agent
    const pending = agent.inbox.nextStep.filter(isMemoryMessage)
    for (const message of pending) agent.inbox.remove(message.id)
    await ready

    const source = lastMemorySource(agent)
    let text
    let extra
    if (source !== undefined && Array.isArray(source.paths)) {
      // Already published once: only a grown catalog is news. Appending it
      // keeps every message before the insertion point byte-identical, so the
      // prompt-cache prefix survives.
      let current
      try { current = await listEntryPaths(root) } catch { return decision }
      const known = new Set(source.paths)
      const added = current.filter(entry => !known.has(entry))
      if (added.length === 0) return decision
      text = buildDeltaBlock(added)
      extra = { delta: true, paths: current.slice(0, MAX_TRACKED_PATHS) }
    } else if (source !== undefined) {
      // An older message recorded no path baseline; stay quiet this step.
      return decision
    } else {
      let block
      try { block = await buildBlock() } catch (error) {
        ctx.logger?.warn?.('memory: injection skipped: %o', error)
        return decision
      }
      if (block.text.length === 0) return decision
      text = block.text
      extra = { paths: block.paths.slice(0, MAX_TRACKED_PATHS) }
    }

    const message = freezeMessage(text, extra)
    if (payload.step === 1 && decision.messages.length === 0) {
      // A no-step turn would turn this context into a standalone request; keep it pending.
      agent.inbox.prepend('next-step', message)
      return decision
    }
    if (decision.messages.some(candidate => isMemoryMessage(candidate))) return decision
    const lastClaimed = decision.messages.findLastIndex(candidate => payload.messages.includes(candidate))
    const inserted = decision.messages.toSpliced(lastClaimed + 1, 0, message)
    return { ...decision, messages: inserted }
  })

  // ---------------------------------------------------------------- status API

  const statusPayload = async () => {
    await ready
    const state = await readState(root)
    const scan = await scanLibrary(root)
    const route = modelRoute()
    const selection = ctx.get('agentDefaultModel')?.currentSelection()
    const defaultModel = selection !== undefined
      && typeof selection.provider === 'string'
      && typeof selection.model === 'string'
      ? `${selection.provider}/${selection.model}`
      : ''
    return {
      enabled: config.enabled,
      memoryDir: root,
      categories: scan.categories.map(name => ({
        name,
        label: categoryLabel(name, scan.labels),
        entries: scan.entries.filter(entry => entry.category === name).length,
      })),
      entryCount: scan.entries.length,
      entries: scan.entries.slice(0, 200).map(entry => ({
        path: entry.path,
        size: entry.size,
        mtime: entry.mtime,
      })),
      lastConsolidatedAt: state.lastConsolidatedAt,
      lastResult: state.lastResult,
      run: snapshot(),
      settings: config,
      model: route === undefined
        ? { provider: '', model: '', source: 'unresolved' }
        : { provider: route.provider, model: route.model, source: route.source },
      defaultModel,
      log: await readLog(root, 40),
    }
  }

  const startRun = async (confirm) => {
    if (controller.abort !== null) return { started: false, reason: 'already-running' }
    await ready
    const state = await readState(root)
    const estimate = await estimateConsolidation(ctx, config, state)
    if (estimate.unreadable.length > 0) {
      await appendLog(root, estimate.unreadable.map(item => `[${new Date().toISOString()}] 跳过读不出的会话 ${item.id}：${item.message}`), config.logRetain)
        .catch(() => undefined)
    }
    if (estimate.reason === 'sessionQuery-unavailable') {
      return { started: false, reason: 'no-session-query', estimate }
    }
    // Advance the watermark for Sessions that only gained injected context, so
    // the next click does not read their logs again.
    if ((estimate.quiet ?? []).length > 0) {
      for (const item of estimate.quiet) {
        state.sessions[item.id] = {
          ...(state.sessions[item.id] ?? {}),
          lastSeq: item.lastSeq,
          consolidatedAt: Date.now(),
          error: null,
          applied: 0,
        }
      }
      await writeState(root, state).catch(() => undefined)
    }
    if (estimate.sessions === 0) {
      return { started: false, reason: 'nothing-pending', estimate }
    }
    if (estimate.chars > config.totalChars && !confirm) {
      return { started: false, reason: 'needs-confirm', estimate }
    }
    const route = modelRoute()
    if (route === undefined) return { started: false, reason: 'no-model', estimate }

    const abort = new AbortController()
    controller.abort = abort
    controller.startedAt = Date.now()
    controller.phase = 'sessions'
    controller.done = 0
    controller.total = estimate.planned
    controller.current = ''
    controller.estimate = estimate

    const running = { ...state, running: { startedAt: controller.startedAt, finished: 0 } }
    await writeState(root, running).catch(() => undefined)

    const persistState = async () => {
      await writeState(root, running)
    }

    void (async () => {
      let result
      let failure = null
      try {
        result = await runConsolidation({
          ctx,
          config,
          state: running,
          root,
          signal: abort.signal,
          modelRoute: route,
          persistState,
          report: (progress) => {
            controller.phase = progress.phase
            controller.done = progress.done ?? controller.done
            controller.total = progress.total ?? controller.total
            controller.current = progress.current ?? controller.current
            running.running.finished = controller.done
          },
        })
      } catch (error) {
        failure = error
      }
      const finishedAt = Date.now()
      const lastResult = result === undefined
        ? {
          at: finishedAt,
          outcome: 'failed',
          succeeded: 0,
          skipped: 0,
          failures: [],
          changes: [],
          rejectedSensitive: 0,
          remaining: 0,
          fatal: failure instanceof Error ? failure.message : String(failure),
        }
        : {
          at: finishedAt,
          outcome: result.outcome,
          done: result.done,
          total: result.total,
          succeeded: result.succeeded,
          skipped: result.skipped,
          failures: result.failures,
          changes: result.changes,
          rejectedSensitive: result.rejectedSensitive,
          remaining: result.remaining,
          tokens: result.tokens,
          unreadable: Array.isArray(result.unreadable) ? result.unreadable : [],
          fatal: result.fatal,
        }
      running.running = null
      running.lastResult = lastResult
      running.lastConsolidatedAt = finishedAt
      const tokens = lastResult.tokens
      const usageLine = tokens === undefined || tokens.inputTokens + tokens.outputTokens === 0
        ? ''
        : `，模型 ${tokens.calls} 次，输入 ${tokens.inputTokens} / 输出 ${tokens.outputTokens} tokens`
      const logLines = [
        `[${new Date(finishedAt).toISOString()}] 整理结束：${lastResult.outcome} 成功 ${lastResult.succeeded} 跳过 ${lastResult.skipped} 失败 ${lastResult.failures.length} 剩 ${lastResult.remaining}${usageLine}`,
        ...lastResult.changes.map(line => `  ${line}`),
      ]
      if (lastResult.fatal !== null && lastResult.fatal !== undefined) logLines.push(`  终止：${lastResult.fatal}`)
      const unreadable = Array.isArray(lastResult.unreadable) ? lastResult.unreadable : []
      for (const item of unreadable.slice(0, 20)) logLines.push(`  读不出 ${item.id}：${item.message}`)
      await writeState(root, running).catch(() => undefined)
      await appendLog(root, logLines, config.logRetain).catch(() => undefined)
      controller.abort = null
      controller.phase = 'idle'
    })()

    return { started: true, estimate }
  }

  /** Read one JSON request body, bounded so a runaway client cannot exhaust memory. */
  const readJsonBody = async (req) => {
    const chunks = []
    let size = 0
    for await (const chunk of req) {
      size += chunk.length
      if (size > MAX_BODY_BYTES) throw new Error('body-too-large')
      chunks.push(chunk)
    }
    if (size === 0) return {}
    return JSON.parse(Buffer.concat(chunks).toString('utf8'))
  }

  /**
   * Answer one request. Returns a status and a JSON-ready body instead of a
   * Response, because a resource route only serves GET/HEAD: every mutating
   * action here needs the raw Node pair of a handler route.
   */
  const dispatch = async (action, method, url, req) => {
    if (method === 'GET' && (action === 'status' || action === '')) {
      return { status: 200, body: await statusPayload() }
    }

    if (method === 'GET' && action === 'models') {
      return { status: 200, body: await loadModelCatalog(url.searchParams.get('refresh') === '1') }
    }

    if (method === 'POST' && action === 'settings') {
      let body
      try { body = await readJsonBody(req) } catch { return { status: 400, body: { error: 'invalid-body' } } }
      const requested = {}
      for (const key of Object.keys(SETTING_KINDS)) {
        if (body?.settings === undefined || !(key in body.settings)) continue
        const coerced = coerce(key, body.settings[key])
        if (coerced !== undefined) requested[key] = coerced
      }
      const merged = { ...settings, ...requested }
      // Resolve through the same path as runtime so an emptied library path
      // falls back to the default instead of the process directory.
      const nextConfig = resolveConfig(patchConfig, merged)
      const previousRoot = root
      const nextRoot = nextConfig.memoryDir
      if (nextRoot !== previousRoot) merged.memoryDir = nextRoot
      try {
        await ensureLibrary(nextRoot)
      } catch (error) {
        return { status: 500, body: { error: 'library-not-writable', detail: String(error?.message ?? error) } }
      }
      try {
        // The authoritative copy lives at the new root; the old one keeps a
        // record so a reload that still resolves the old path agrees.
        await writeSettings(nextRoot, merged)
        if (nextRoot !== previousRoot) await writeSettings(previousRoot, merged).catch(() => undefined)
      } catch (error) {
        return { status: 500, body: { error: 'settings-not-writable', detail: String(error?.message ?? error) } }
      }
      await reloadConfig()
      return { status: 200, body: { ok: true, settings: config } }
    }

    if (method === 'POST' && action === 'consolidate') {
      let body = {}
      try { body = await readJsonBody(req) } catch { body = {} }
      if (config.enabled === false) return { status: 200, body: { started: false, reason: 'disabled' } }
      const outcome = await startRun(body?.confirm === true)
      return { status: 200, body: outcome }
    }

    if (method === 'POST' && action === 'cancel') {
      if (controller.abort === null) return { status: 200, body: { cancelled: false } }
      controller.abort.abort(new Error('user cancelled'))
      return { status: 200, body: { cancelled: true } }
    }

    if (method === 'POST' && action === 'open') {
      try {
        await openInFileManager(root)
        return { status: 200, body: { opened: true, path: root } }
      } catch (error) {
        return { status: 200, body: { opened: false, path: root, detail: String(error?.message ?? error) } }
      }
    }

    if (method === 'GET' && action === 'log') {
      return { status: 200, body: { lines: await readLog(root, 200) } }
    }

    return { status: 404, body: { error: 'not-found' } }
  }

  const sendJson = (res, status, payload) => {
    const text = JSON.stringify(payload)
    res.writeHead(status, {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'content-length': Buffer.byteLength(text, 'utf8'),
    })
    res.end(text)
  }

  const handler = async (req, res) => {
    try {
      await ready
      const url = new URL(req.url ?? '/', `http://${req.headers?.host ?? '127.0.0.1'}`)
      const action = url.pathname.slice(`${API_PREFIX}/`.length)
      const method = (req.method ?? 'GET').toUpperCase()
      const result = await dispatch(action, method, url, req)
      sendJson(res, result.status, result.body)
    } catch (error) {
      ctx.logger?.warn?.('memory: API failure: %o', error)
      try { sendJson(res, 500, { error: 'internal', detail: String(error?.message ?? error) }) } catch { /* socket already closed */ }
    }
  }

  // A handler route, not a resource route: resource routes answer only
  // GET and HEAD, and every action that changes state here is a POST.
  // The Web profile always provides webServer; ctx.inject keeps the plugin
  // usable in a profile that does not.
  ctx.inject(['webServer'], (scoped) => {
    const server = scoped.webServer ?? scoped.get?.('webServer')
    if (server === undefined) return
    scoped.effect(() => server.register({
      kind: 'prefix',
      path: API_PREFIX,
      auth: 'required',
      handler,
    }), 'memory.http-api')
  })
}
