/**
 * Memory library storage: scanning, budgeted injection text, op application.
 *
 * The library is plain Markdown under one root:
 *   <root>/profile.md, <root>/preferences.md
 *   <root>/<类目>/<条目>.md
 * Plugin-owned state lives beside it in .state.json, .log and .settings.json.
 */

import { promises as fsp } from 'node:fs'
import path from 'node:path'

export const PROFILE_FILE = 'profile.md'
export const PREFERENCES_FILE = 'preferences.md'
export const STATE_FILE = '.state.json'
export const SETTINGS_FILE = '.settings.json'
export const CATEGORY_FILE = '.categories.json'
export const LOG_FILE = '.log'
export const ROOT_FILES = new Set([PROFILE_FILE, PREFERENCES_FILE])

const ILLEGAL_NAME = /[/\\:*?"<>|\u0000-\u001f]/
const BULLET = /^[-*•·]\s*/
const TAG = /^\[([A-Za-z][A-Za-z_-]*)\]\s*[-:：]?\s*/
/** New category directories are ASCII slugs; the Chinese label is display data. */
const CATEGORY_SLUG = /^[a-z0-9][a-z0-9._-]*$/
/** Chinese labels for the categories this plugin creates, used when none is recorded. */
export const DEFAULT_CATEGORY_LABELS = {
  preferences: '偏好',
  projects: '项目',
  people: '人物',
  people_profile: '人物',
  env: '环境',
  topics: '主题',
  areas: '领域',
  tools: '工具',
}

/**
 * Normalise one model-supplied fact line to `- [<tag>] <fact>`.
 *
 * The model often restates the tag it saw in the inventory preview, and some
 * replies carry it twice; repeating tags would otherwise reach the file.
 * @param raw - one line from an op.
 * @returns the canonical line, or '' when nothing is left.
 */
export function normalizeEntryLine(raw) {
  let line = String(raw ?? '').trim().replace(BULLET, '')
  let tag = 'stated'
  for (;;) {
    const match = TAG.exec(line)
    if (match === null) break
    tag = match[1].toLowerCase()
    line = line.slice(match[0].length)
  }
  line = line.trim()
  return line.length === 0 ? '' : `- [${tag}] ${line}`
}

/** Absolute library root for one effective config. */
export function libraryRoot(config) {
  return path.resolve(config.memoryDir)
}

function within(root, candidate) {
  const rel = path.relative(root, candidate)
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))
}

/**
 * Validate one library-relative entry path.
 *
 * Entry file names stay in the user's language; a *new* category directory
 * must be an ASCII slug, while a category that already exists on disk keeps
 * whatever name it has (a hand-made library must not be rejected).
 *
 * @param input - library-relative path such as `preferences/tone.md`.
 * @param options - root-file policy and the category directories that exist.
 * @returns `{ ok: true, rel }` or `{ ok: false, reason }`.
 */
export function validateEntryPath(input, { allowRootFiles = true, knownCategories, requireSlugCategory = true } = {}) {
  if (typeof input !== 'string') return { ok: false, reason: 'not-a-string' }
  const trimmed = input.trim().replaceAll('\\', '/').replace(/^\.\//, '')
  if (trimmed.length === 0) return { ok: false, reason: 'empty' }
  if (trimmed.startsWith('/') || /^[a-z]:/i.test(trimmed)) return { ok: false, reason: 'absolute' }
  if (trimmed.split('/').some(part => part === '..' || part === '.' || part === '')) {
    return { ok: false, reason: 'unsafe-segment' }
  }
  if (!trimmed.endsWith('.md')) return { ok: false, reason: 'not-markdown' }
  const parts = trimmed.split('/')
  if (parts.length > 2) return { ok: false, reason: 'too-deep' }
  const file = parts.at(-1)
  const stem = file.slice(0, -3)
  if (parts.length === 1 && !ROOT_FILES.has(file)) return { ok: false, reason: 'needs-category' }
  if (parts.length === 1 && !allowRootFiles) return { ok: false, reason: 'root-file' }
  if (!ROOT_FILES.has(file)) {
    if (ILLEGAL_NAME.test(stem)) return { ok: false, reason: 'illegal-character' }
    if (stem.trim().length < 2) return { ok: false, reason: 'too-short' }
    if (stem.length > 60) return { ok: false, reason: 'too-long' }
  }
  if (parts.length === 2) {
    const category = parts[0]
    if (ILLEGAL_NAME.test(category)) return { ok: false, reason: 'illegal-category' }
    if (category.trim().length === 0 || category.startsWith('.')) return { ok: false, reason: 'illegal-category' }
    const known = knownCategories !== undefined && knownCategories.has(category)
    if (requireSlugCategory && !known && !CATEGORY_SLUG.test(category)) return { ok: false, reason: 'category-not-slug' }
  }
  return { ok: true, rel: parts.join('/') }
}

const CHINESE_ID = /(?<!\d)[1-9]\d{5}(?:19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\d{3}[\dXx](?!\d)/g
const CARD_NUMBER = /(?<![\d-])\d(?:[ -]?\d){14,18}(?![\d-])/g
const SSN = /(?<![\d-])(?!000|666|9\d\d)\d{3}-(?!00)\d{2}-(?!0000)\d{4}(?![\d-])/
const CHINESE_ID_WEIGHTS = [7, 9, 10, 5, 8, 4, 2, 1, 6, 3, 7, 9, 10, 5, 8, 4, 2]
const CHINESE_ID_CHECK = '10X98765432'

function isValidChineseId(id) {
  const sum = CHINESE_ID_WEIGHTS.reduce((total, weight, index) => total + (id[index] - '0') * weight, 0)
  return CHINESE_ID_CHECK[sum % 11] === id.at(-1).toUpperCase()
}

function isLuhnValid(digits) {
  let sum = 0
  for (let index = 0; index < digits.length; index += 1) {
    let digit = Number(digits[digits.length - 1 - index])
    if (index % 2 === 1) {
      digit *= 2
      if (digit > 9) digit -= 9
    }
    sum += digit
  }
  return sum % 10 === 0
}

/**
 * Category of content that must never enter the library, or null.
 *
 * The model is told these rules too; this guard is the last line, not the only
 * one. Card numbers are checked with Luhn so an ordinary 16-digit count is not
 * rejected by mistake.
 */
export function findForbiddenContent(text) {
  if (typeof text !== 'string' || text.length === 0) return null
  for (const match of text.matchAll(CHINESE_ID)) {
    if (isValidChineseId(match[0])) return '证件号'
  }
  if (SSN.test(text)) return '社会安全号'
  for (const match of text.matchAll(CARD_NUMBER)) {
    if (isLuhnValid(match[0].replace(/\D/g, ''))) return '银行卡号'
  }
  if (/(密码|口令)\s*[:：=]\s*\S+/.test(text)) return '密码'
  return null
}

/** True when text carries something that must never be stored. */
export function containsSensitiveInfo(text) {
  return findForbiddenContent(text) !== null
}

const KEY_NOISE = /[\s，。；：、！？,.;:!?"'“”‘’（）()【】\[\]《》<>·—–-]/g

/** Comparison form of one entry line, used to refuse rephrased duplicates. */
export function normalizeKey(line) {
  return String(line ?? '')
    .replace(BULLET, '')
    .replace(TAG, '')
    .replace(KEY_NOISE, '')
    .toLowerCase()
}

async function statOrNull(file) {
  try { return await fsp.stat(file) } catch { return null }
}

async function readTextOrNull(file) {
  try { return await fsp.readFile(file, 'utf8') } catch { return null }
}

/** Create the root, the two fixed files, and nothing else. Never overwrites. */
export async function ensureLibrary(root) {
  const created = []
  await fsp.mkdir(root, { recursive: true })
  for (const [file, title] of [[PROFILE_FILE, '关于你'], [PREFERENCES_FILE, '回复偏好']]) {
    const full = path.join(root, file)
    if ((await statOrNull(full)) !== null) continue
    await fsp.writeFile(full, `# ${title}\n\n`, 'utf8')
    created.push(file)
  }
  return created
}

/**
 * Read the whole library inventory.
 * @returns {Promise<{ root: string, categories: string[], entries: Array<{ path: string, category: string, name: string, size: number, mtime: number }>, profile: string, preferences: string, profileMtime: number, preferencesMtime: number }>}
 */
export async function scanLibrary(root) {
  const profileStat = await statOrNull(path.join(root, PROFILE_FILE))
  const preferencesStat = await statOrNull(path.join(root, PREFERENCES_FILE))
  const profile = (await readTextOrNull(path.join(root, PROFILE_FILE))) ?? ''
  const preferences = (await readTextOrNull(path.join(root, PREFERENCES_FILE))) ?? ''
  let dirents = []
  try { dirents = await fsp.readdir(root, { withFileTypes: true }) } catch { dirents = [] }
  const categories = []
  const entries = []
  for (const dirent of dirents) {
    if (!dirent.isDirectory()) continue
    if (dirent.name.startsWith('.')) continue
    const category = dirent.name
    let files = []
    try { files = await fsp.readdir(path.join(root, category), { withFileTypes: true }) } catch { files = [] }
    let used = false
    for (const file of files) {
      if (!file.isFile() || !file.name.endsWith('.md') || file.name.startsWith('.')) continue
      const full = path.join(root, category, file.name)
      const stat = await statOrNull(full)
      if (stat === null) continue
      used = true
      entries.push({
        path: `${category}/${file.name}`,
        category,
        name: file.name.slice(0, -3),
        size: stat.size,
        mtime: stat.mtimeMs,
      })
    }
    if (used) categories.push(category)
  }
  entries.sort((left, right) => right.mtime - left.mtime)
  return {
    root,
    categories: categories.sort((left, right) => left.localeCompare(right, 'zh')),
    entries,
    profile,
    preferences,
    profileMtime: profileStat?.mtimeMs ?? 0,
    preferencesMtime: preferencesStat?.mtimeMs ?? 0,
    labels: await readCategoryLabels(root),
  }
}

/**
 * List every entry path without stat().
 *
 * Cheap enough to run before each step: it is how the injection decides
 * whether the catalog grew since it was last published.
 * @param root - library root.
 * @returns sorted library-relative paths.
 */
export async function listEntryPaths(root) {
  const paths = []
  let dirents = []
  try { dirents = await fsp.readdir(root, { withFileTypes: true }) } catch { return paths }
  for (const dirent of dirents) {
    if (!dirent.isDirectory() || dirent.name.startsWith('.')) continue
    let files = []
    try { files = await fsp.readdir(path.join(root, dirent.name), { withFileTypes: true }) } catch { continue }
    for (const file of files) {
      if (file.isFile() && file.name.endsWith('.md') && !file.name.startsWith('.')) {
        paths.push(`${dirent.name}/${file.name}`)
      }
    }
  }
  return paths.sort()
}

/** Read one entry, or undefined when it does not exist. */export async function readEntry(root, rel) {
  // Reads never enforce the new-category slug rule: a hand-made Chinese
  // directory must stay readable.
  const validated = validateEntryPath(rel, { requireSlugCategory: false })
  if (!validated.ok) return undefined
  return (await readTextOrNull(path.join(root, validated.rel))) ?? undefined
}

function clampBody(text, limit) {
  if (text.length <= limit) return { text, truncated: false }
  return { text: `${text.slice(0, Math.max(0, limit))}\n（已省略 ${text.length - limit} 字符）`, truncated: true }
}

/** Whole days between a timestamp and now, used by the fresh-status line. */
export function daysAgo(timestamp, now = Date.now()) {
  if (!timestamp) return null
  return Math.floor(Math.max(0, now - timestamp) / 86_400_000)
}

function freshnessLine(lastConsolidatedAt) {
  if (!lastConsolidatedAt) return '上次整理：从未'
  const days = daysAgo(lastConsolidatedAt)
  if (days === 0) return '上次整理：今天'
  return `上次整理：${days} 天前`
}

const READ_RULES = [
  '## 读取规则',
  '1. 目录里有文件名与当前问题相关，先 `read` 再回答。',
  '2. 一次最多读 3 个条目。',
  '3. 不为「了解一下」读无关条目。',
  '4. profile 与 preferences 已经在上面，不要再读。',
  '5. 读条目正文用 `read` 工具；不要用 `pwsh` + `Get-Content`——GBK 控制台会把 UTF-8 正文读成乱码（路径本身不受影响）。',
  '6. 涉及用户本人、历史决定或既往项目的问题，先看这份清单有没有相关条目；本会话中途才积累的条目可能不在清单里（会另发一条 `<memory_update>`），必要时 `glob` 一次记忆目录再答。',
]

function writeRules(root, singleEntryLimitBytes) {
  const kb = Math.round(singleEntryLimitBytes / 1024)
  return [
    '## 写入规则',
    '只有两种情况写：用户明确说记住、存一下、改一下、忘掉；用户说「以后都这样」。其余一律不写，交给记忆整理。',
    '固定五步，不许跳：',
    `1. 先列一次记忆库顶层类目（\`glob\` 或 \`pwsh\` 列 ${root}）。`,
    '2. 找最接近的类目，能放就放，不为整齐新建。',
    '3. 没有合适的才新建类目：类目目录名只用英文小写短词（如 preferences、projects、people、env、topics），新建后立刻写条目；条目文件名用用户的语言。',
    '4. 在类目里找同名或同义条目：有就 `edit` 追加或改写，没有就 `write` 新文件。',
    `5. 写完查大小，超过 ${kb} KB 就拆成两条。`,
    '条目命名：用用户的语言；名词短语，不用句子、不用动词开头；不看正文也能判断内容；6 至 40 字符；不含 / \\ : * ? " < > |。',
    '内容规则：只记用户亲口说的；稳定事实首次就记，一次性提到的先不记；敏感信息既不进文件名也不进正文；改前先读、保留旧状态（写「之前…」，不抹掉）；一个条目一个主题。',
    '用户说「忘掉」时删掉对应的行或文件，不要改写成「以前…」。',
  ]
}

/**
 * Build the injected block plus budget statistics.
 * @param scan - result of {@link scanLibrary}
 * @param config - effective config
 * @param state - library state (for the freshness line)
 */
export function buildInjection(scan, config, state) {
  const profile = clampBody(scan.profile.trim(), config.injectFileChars)
  const preferences = clampBody(scan.preferences.trim(), config.injectFileChars)

  const header = '<memory>'
  const sections = [
    '<memory>',
    '## 关于你',
    profile.text.length > 0 ? profile.text : '（尚无记录）',
    '',
    '## 回复偏好',
    preferences.text.length > 0 ? preferences.text : '（尚无记录）',
    '',
  ]

  // Catalog: paths only, most recently touched first, bounded by the list budget.
  const catalogLines = []
  let catalogChars = 0
  let omitted = 0
  for (const entry of scan.entries) {
    const line = entry.path
    if (catalogChars + line.length + 1 > config.injectListChars) { omitted += 1; continue }
    catalogChars += line.length + 1
    catalogLines.push(line)
  }
  sections.push('## 记忆目录')
  if (catalogLines.length === 0) sections.push('（空）')
  else sections.push(...catalogLines)
  if (omitted > 0) sections.push(`（已省略 ${omitted} 条，用 glob 列全库）`)
  sections.push('')

  if (config.injectFreshness) {
    sections.push('## 整理状态')
    sections.push(freshnessLine(state.lastConsolidatedAt))
    sections.push('')
  }

  sections.push(...READ_RULES, '')
  sections.push(...writeRules(scan.root, config.singleEntryLimitBytes))
  sections.push('</memory>')

  let text = sections.join('\n')
  let truncated = false
  if (text.length > config.injectChars) {
    text = `${text.slice(0, config.injectChars)}\n（注入已达上限 ${config.injectChars} 字符，后续内容省略）\n</memory>`
    truncated = true
  }
  return {
    text,
    chars: text.length,
    entries: scan.entries.length,
    catalogChars,
    omitted,
    truncated,
    profileTruncated: profile.truncated,
    preferencesTruncated: preferences.truncated,
    header,
  }
}

/** Append lines to the change log, keeping the newest `keep` entries. */
export async function appendLog(root, lines, keep) {
  const file = path.join(root, LOG_FILE)
  const existing = (await readTextOrNull(file)) ?? ''
  const merged = [...existing.split('\n').filter(line => line.length > 0), ...lines]
  const bounded = merged.slice(Math.max(0, merged.length - keep))
  await fsp.writeFile(file, `${bounded.join('\n')}\n`, 'utf8')
}

/** Read the newest log lines. */
export async function readLog(root, limit = 60) {
  const text = (await readTextOrNull(path.join(root, LOG_FILE))) ?? ''
  const lines = text.split('\n').filter(line => line.length > 0)
  return lines.slice(Math.max(0, lines.length - limit))
}

const EMPTY_STATE = { version: 1, sessions: {}, lastConsolidatedAt: null, running: null, lastResult: null }

/** Read plugin state; a missing or unreadable file yields an empty state. */
export async function readState(root) {
  const raw = await readTextOrNull(path.join(root, STATE_FILE))
  if (raw === null) return { ...EMPTY_STATE, sessions: {} }
  try {
    const parsed = JSON.parse(raw)
    return {
      version: 1,
      sessions: typeof parsed.sessions === 'object' && parsed.sessions !== null ? parsed.sessions : {},
      lastConsolidatedAt: typeof parsed.lastConsolidatedAt === 'number' ? parsed.lastConsolidatedAt : null,
      running: typeof parsed.running === 'object' && parsed.running !== null ? parsed.running : null,
      lastResult: typeof parsed.lastResult === 'object' && parsed.lastResult !== null ? parsed.lastResult : null,
    }
  } catch {
    return { ...EMPTY_STATE, sessions: {} }
  }
}

/** Write plugin state atomically enough for a single writer. */
export async function writeState(root, state) {
  await fsp.mkdir(root, { recursive: true })
  const file = path.join(root, STATE_FILE)
  const temporary = `${file}.tmp`
  await fsp.writeFile(temporary, `${JSON.stringify(state, null, 2)}\n`, 'utf8')
  await fsp.rename(temporary, file)
}

/** Read the settings file written by the Memory page. */
export async function readSettings(root) {
  const raw = await readTextOrNull(path.join(root, SETTINGS_FILE))
  if (raw === null) return {}
  try {
    const parsed = JSON.parse(raw)
    return typeof parsed === 'object' && parsed !== null ? parsed : {}
  } catch { return {} }
}

/** Persist the settings file written by the Memory page. */
export async function writeSettings(root, settings) {
  await fsp.mkdir(root, { recursive: true })
  await fsp.writeFile(path.join(root, SETTINGS_FILE), `${JSON.stringify(settings, null, 2)}\n`, 'utf8')
}

function entryFile(root, rel) {
  const full = path.resolve(root, rel)
  return within(root, full) ? full : undefined
}

/** Read the ASCII-slug → Chinese-label map used by the Memory page. */
export async function readCategoryLabels(root) {
  const raw = await readTextOrNull(path.join(root, CATEGORY_FILE))
  if (raw === null) return {}
  try {
    const parsed = JSON.parse(raw)
    if (typeof parsed !== 'object' || parsed === null) return {}
    const labels = {}
    for (const [key, value] of Object.entries(parsed)) {
      if (typeof value === 'string' && value.length > 0) labels[key] = value
    }
    return labels
  } catch { return {} }
}

/** Persist the slug → label map, sorted so the file stays diff-friendly. */
export async function writeCategoryLabels(root, labels) {
  const sorted = Object.fromEntries(Object.entries(labels).sort(([left], [right]) => left.localeCompare(right)))
  await fsp.mkdir(root, { recursive: true })
  await fsp.writeFile(path.join(root, CATEGORY_FILE), `${JSON.stringify(sorted, null, 2)}\n`, 'utf8')
}

/** Display label for one category directory: recorded, default, or the slug. */
export function categoryLabel(name, labels) {
  return labels?.[name] ?? DEFAULT_CATEGORY_LABELS[name] ?? name
}

/**
 * Apply one batch of consolidation ops.
 *
 * Every op is validated independently: a rejected op never aborts the batch,
 * because one bad model suggestion must not lose the rest of the round.
 *
 * @returns {{ applied: string[], rejected: Array<{ path: string, reason: string }>, rejectedSensitive: number }}
 */
export async function applyOps(root, ops, config) {
  const applied = []
  const rejected = []
  let rejectedSensitive = 0
  const entryLimit = config.singleEntryLimitBytes
  const scan = await scanLibrary(root)
  const knownCategories = new Set(scan.categories)
  const labels = { ...scan.labels }
  let labelsChanged = false

  for (const op of ops) {
    const kind = op?.op
    if (kind === 'delete') {
      const validated = validateEntryPath(op.path, { knownCategories })
      if (!validated.ok) { rejected.push({ path: String(op.path), reason: validated.reason }); continue }
      if (!config.allowDelete) { rejected.push({ path: validated.rel, reason: 'delete-disabled' }); continue }
      const full = entryFile(root, validated.rel)
      if (full === undefined) { rejected.push({ path: validated.rel, reason: 'escape' }); continue }
      try {
        await fsp.unlink(full)
        applied.push(`删除 ${validated.rel}`)
      } catch { rejected.push({ path: validated.rel, reason: 'missing' }) }
      continue
    }

    if (kind === 'rename') {
      const from = validateEntryPath(op.from, { knownCategories })
      const to = validateEntryPath(op.to, { knownCategories })
      if (!from.ok) { rejected.push({ path: String(op.from), reason: from.reason }); continue }
      if (!to.ok) { rejected.push({ path: String(op.to), reason: to.reason }); continue }
      if (!config.allowNewCategory && from.rel.split('/')[0] !== to.rel.split('/')[0]) {
        rejected.push({ path: to.rel, reason: 'new-category-disabled' }); continue
      }
      const source = entryFile(root, from.rel)
      const target = entryFile(root, to.rel)
      if (source === undefined || target === undefined) { rejected.push({ path: to.rel, reason: 'escape' }); continue }
      const body = await readTextOrNull(source)
      if (body === null) { rejected.push({ path: from.rel, reason: 'missing' }); continue }
      if ((await statOrNull(target)) !== null) { rejected.push({ path: to.rel, reason: 'target-exists' }); continue }
      await fsp.mkdir(path.dirname(target), { recursive: true })
      await fsp.writeFile(target, body, 'utf8')
      await fsp.unlink(source)
      applied.push(`改名 ${from.rel} → ${to.rel}`)
      continue
    }

    if (kind === 'str_replace') {
      const validated = validateEntryPath(op.path, { knownCategories })
      if (!validated.ok) { rejected.push({ path: String(op.path), reason: validated.reason }); continue }
      const full = entryFile(root, validated.rel)
      if (full === undefined) { rejected.push({ path: validated.rel, reason: 'escape' }); continue }
      const existing = await readTextOrNull(full)
      if (existing === null) { rejected.push({ path: validated.rel, reason: 'missing' }); continue }
      const oldText = typeof op.old === 'string' ? op.old : ''
      const newText = typeof op.new === 'string' ? op.new : ''
      if (oldText.length === 0) { rejected.push({ path: validated.rel, reason: 'empty-old' }); continue }
      const occurrences = existing.split(oldText).length - 1
      if (occurrences === 0) { rejected.push({ path: validated.rel, reason: 'not-found' }); continue }
      if (occurrences > 1) { rejected.push({ path: validated.rel, reason: 'ambiguous' }); continue }
      const forbidden = config.sensitiveGuard ? findForbiddenContent(newText) : null
      if (forbidden !== null) {
        rejectedSensitive += 1
        rejected.push({ path: validated.rel, reason: `sensitive:${forbidden}` })
        continue
      }
      const body = existing.replace(oldText, newText)
      if (Buffer.byteLength(body, 'utf8') > entryLimit) {
        rejected.push({ path: validated.rel, reason: 'entry-too-large' })
        continue
      }
      await fsp.writeFile(full, body, 'utf8')
      applied.push(`改写 ${validated.rel}（1 处）`)
      continue
    }

    if (kind !== 'write' && kind !== 'append') {
      rejected.push({ path: String(op?.path), reason: 'unknown-op' })
      continue
    }

    const validated = validateEntryPath(op.path, { knownCategories })
    if (!validated.ok) { rejected.push({ path: String(op.path), reason: validated.reason }); continue }
    const category = validated.rel.includes('/') ? validated.rel.split('/')[0] : undefined
    if (category !== undefined && !knownCategories.has(category)) {
      if (!config.allowNewCategory) { rejected.push({ path: validated.rel, reason: 'new-category-disabled' }); continue }
      const label = typeof op.categoryLabel === 'string' && op.categoryLabel.trim().length > 0
        ? op.categoryLabel.trim().slice(0, 12)
        : categoryLabel(category, labels)
      if (labels[category] !== label) {
        labels[category] = label
        labelsChanged = true
      }
      knownCategories.add(category)
    }
    const full = entryFile(root, validated.rel)
    if (full === undefined) { rejected.push({ path: validated.rel, reason: 'escape' }); continue }
    // A full-file write is only allowed for a new file or an explicit
    // overwrite. Otherwise it becomes an append-style merge: a single-shot
    // model has no chance to retry, and dropping lines is worse than keeping
    // a few stale ones. Removing old lines still requires str_replace.
    const exists = (await statOrNull(full)) !== null
    const merge = kind === 'write' && exists && op.overwrite !== true

    const rawLines = Array.isArray(op.lines) ? op.lines : []
    const kept = []
    for (const raw of rawLines) {
      const text = normalizeEntryLine(raw)
      if (text.length === 0) continue
      if (config.sensitiveGuard && findForbiddenContent(text) !== null) { rejectedSensitive += 1; continue }
      kept.push(text)
    }
    if (kept.length === 0) { rejected.push({ path: validated.rel, reason: 'empty' }); continue }

    const existing = (kind === 'append' || merge ? await readTextOrNull(full) : null) ?? null
    let body
    if ((kind === 'append' || merge) && existing !== null) {
      const seen = new Set(existing.split('\n').map(line => normalizeKey(line)).filter(Boolean))
      const fresh = kept.filter(line => !seen.has(normalizeKey(line)))
      if (fresh.length === 0) { rejected.push({ path: validated.rel, reason: 'duplicate' }); continue }
      body = `${existing.replace(/\s+$/, '')}\n${fresh.join('\n')}\n`
      if (Buffer.byteLength(body, 'utf8') > entryLimit) { rejected.push({ path: validated.rel, reason: 'entry-too-large' }); continue }
      await fsp.writeFile(full, body, 'utf8')
      applied.push(`${merge ? '合并写入' : '追加'} ${validated.rel}（+${fresh.length} 行）`)
      continue
    }

    const title = typeof op.title === 'string' && op.title.trim().length > 0
      ? op.title.trim()
      : validated.rel.split('/').at(-1).slice(0, -3)
    body = `# ${title}\n\n${kept.join('\n')}\n`
    if (Buffer.byteLength(body, 'utf8') > entryLimit) { rejected.push({ path: validated.rel, reason: 'entry-too-large' }); continue }
    await fsp.mkdir(path.dirname(full), { recursive: true })
    await fsp.writeFile(full, body, 'utf8')
    applied.push(`${kind === 'write' ? '写入' : '新建'} ${validated.rel}（${kept.length} 行）`)
  }

  if (labelsChanged) await writeCategoryLabels(root, labels)
  return { applied, rejected, rejectedSensitive }
}

/** Remove category directories that hold no Markdown entry. */
export async function pruneEmptyCategories(root) {
  const removed = []
  let dirents = []
  try { dirents = await fsp.readdir(root, { withFileTypes: true }) } catch { return removed }
  for (const dirent of dirents) {
    if (!dirent.isDirectory() || dirent.name.startsWith('.')) continue
    const full = path.join(root, dirent.name)
    try {
      const files = await fsp.readdir(full)
      if (files.some(file => file.endsWith('.md'))) continue
      await fsp.rmdir(full)
      removed.push(dirent.name)
    } catch { /* a directory that cannot be read stays untouched */ }
  }
  return removed
}
