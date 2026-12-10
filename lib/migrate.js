/**
 * Library migrations run by the Host at startup, in this process.
 *
 * They exist because the plugin's own output changed shape once: category
 * directories were created with Chinese names, and fact lines could carry a
 * duplicated `[stated]` tag. Both are repaired here, idempotently, so a library
 * created by the earlier build keeps working and the on-disk names stay ASCII
 * while the Memory page still shows Chinese labels.
 */

import { promises as fsp } from 'node:fs'
import path from 'node:path'

import {
  readCategoryLabels,
  readState,
  writeCategoryLabels,
  writeState,
} from './store.js'

/** Category directories the earlier build created from Chinese names. */
const LEGACY_CATEGORIES = {
  偏好: 'preferences',
  项目: 'projects',
  用户: 'people',
  人物: 'people',
  环境: 'env',
  主题: 'topics',
  领域: 'areas',
  工具: 'tools',
}

const BROKEN_PREFIX = '- [stated] [stated] '
const FIXED_PREFIX = '- [stated] '

async function readTextOrNull(file) {
  try { return await fsp.readFile(file, 'utf8') } catch { return null }
}

async function isDirectory(target) {
  try { return (await fsp.stat(target)).isDirectory() } catch { return false }
}

async function isFile(target) {
  try { return (await fsp.stat(target)).isFile() } catch { return false }
}

/**
 * Rename legacy Chinese category directories to their ASCII slug, merging into
 * an existing slug directory instead of overwriting it.
 * @returns {Promise<string[]>} human-readable lines for the change log.
 */
async function migrateCategoryDirectories(root, labels) {
  const lines = []
  let dirents = []
  try { dirents = await fsp.readdir(root, { withFileTypes: true }) } catch { return lines }
  for (const dirent of dirents) {
    if (!dirent.isDirectory()) continue
    const target = LEGACY_CATEGORIES[dirent.name]
    if (target === undefined) continue
    const source = path.join(root, dirent.name)
    const destination = path.join(root, target)
    if (await isDirectory(destination)) {
      // Merge file by file; never overwrite a name that already exists.
      let files = []
      try { files = await fsp.readdir(source, { withFileTypes: true }) } catch { continue }
      for (const file of files) {
        if (!file.isFile()) continue
        const to = path.join(destination, file.name)
        if (await isFile(to)) continue
        await fsp.rename(path.join(source, file.name), to)
        lines.push(`合并类目 ${dirent.name}/${file.name} → ${target}/${file.name}`)
      }
      try {
        await fsp.rmdir(source)
        lines.push(`删除空类目目录 ${dirent.name}`)
      } catch { /* still holds files; leave it in place */ }
    } else {
      await fsp.rename(source, destination)
      lines.push(`类目改名 ${dirent.name} → ${target}`)
    }
    if (labels[target] === undefined) {
      // Keep the label the user actually saw, not a generic default.
      labels[target] = dirent.name
    }
  }
  return lines
}

/** Collapse the duplicated `[stated]` prefix this plugin used to write. */
async function migrateFactLines(root) {
  const lines = []
  const targets = [path.join(root, 'profile.md'), path.join(root, 'preferences.md')]
  let dirents = []
  try { dirents = await fsp.readdir(root, { withFileTypes: true }) } catch { dirents = [] }
  for (const dirent of dirents) {
    if (!dirent.isDirectory() || dirent.name.startsWith('.')) continue
    let files = []
    try { files = await fsp.readdir(path.join(root, dirent.name), { withFileTypes: true }) } catch { continue }
    for (const file of files) {
      if (file.isFile() && file.name.endsWith('.md')) targets.push(path.join(root, dirent.name, file.name))
    }
  }
  let repaired = 0
  for (const file of targets) {
    const body = await readTextOrNull(file)
    if (body === null || !body.includes(BROKEN_PREFIX)) continue
    const next = body.split('\n').map(line => (line.startsWith(BROKEN_PREFIX) ? `${FIXED_PREFIX}${line.slice(BROKEN_PREFIX.length)}` : line)).join('\n')
    await fsp.writeFile(file, next, 'utf8')
    repaired += 1
  }
  if (repaired > 0) lines.push(`清理重复标签前缀：${repaired} 个文件`)
  return lines
}

/**
 * Run every library migration.
 *
 * A bare `[stated]` collapse runs once (recorded in the state file); directory
 * slugs are checked on every start because they are cheap and a hand-made
 * library may still carry a Chinese name.
 *
 * @returns {Promise<string[]>} change-log lines for what actually happened.
 */
export async function migrateLibrary(root) {
  const state = await readState(root)
  const migrations = typeof state.migrations === 'object' && state.migrations !== null ? state.migrations : {}
  const labels = await readCategoryLabels(root)
  const lines = []

  const renamed = await migrateCategoryDirectories(root, labels)
  lines.push(...renamed)
  if (renamed.length > 0) {
    await writeCategoryLabels(root, labels).catch(() => undefined)
  }

  if (migrations.duplicateTags !== 1) {
    const repaired = await migrateFactLines(root)
    lines.push(...repaired)
    state.migrations = { ...migrations, duplicateTags: 1 }
    await writeState(root, state).catch(() => undefined)
  }

  return lines
}
