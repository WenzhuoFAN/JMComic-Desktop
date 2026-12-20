const fs = require('node:fs/promises')
const { constants, createReadStream } = require('node:fs')
const { createHash } = require('node:crypto')
const { homedir } = require('node:os')
const path = require('node:path')

const book = /^(JM|Chapter-)[0-9]+(?:-(?:jpg|png|webp))?$/
const downloaded = /^(?:cover|\d+|\.jm-[\w-]+)\.(?:jpe?g|png|gif|webp)$/i
const changed = '目录或文件已发生变化，请重新选择迁移位置'
const conflict = '目标目录已存在，请另选位置，避免覆盖已有文件'
const unsafe = '无法移动链接、特殊文件或不安全的目录，请检查下载目录'
const windows = process.platform === 'win32'

function absolute(input) {
  if (typeof input !== 'string' || !path.isAbsolute(input) || input.includes('\0') ||
      input.split(/[\\/]/).includes('..') || (windows && !/^[a-z]:[\\/]/i.test(input))) throw Error(unsafe)
  const value = path.resolve(input)
  if (value === path.parse(value).root || path.relative(homedir(), value) === '' ||
      (windows && /[:*?"<>|]|[. ](?:\\|$)/.test(value.slice(3)))) throw Error(unsafe)
  return value
}

// Directory timestamps change as files are added and removed. For files, also
// remember the version so a replacement or edit never becomes a cleanup target.
async function inspect(file) {
  const stat = await fs.lstat(file, { bigint: true })
  const id = [stat.dev, stat.ino, stat.birthtimeNs].join(':')
  if (stat.isDirectory()) return { id, dir: true }
  if (!stat.isFile() || stat.nlink !== 1n) throw Error(unsafe)
  return { id: [id, stat.size, stat.mtimeNs, stat.ctimeNs].join(':'), size: Number(stat.size) }
}

async function directory(file, missing = false) {
  // macOS exposes the system temp directory through /var or /tmp.
  if (process.platform === 'darwin') file = file.replace(/^\/(tmp|var)(?=\/|$)/, '/private/$1')
  const root = path.parse(file).root
  let current = root, info = await inspect(root)
  for (const part of file.slice(root.length).split(path.sep).filter(Boolean)) {
    current = path.join(current, part)
    try { info = await inspect(current) }
    catch (err) {
      if (missing && err.code === 'ENOENT' && current === file) return null
      throw err
    }
    if (!info.dir) throw Error(unsafe)
  }
  return info
}

async function roots(source, destination) {
  const parent = path.dirname(destination)
  const dir = await directory(source, true)
  const targetParent = await directory(parent)
  if (dir) {
    const relative = path.relative(await fs.realpath(source), await fs.realpath(parent))
    if (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep)) {
      throw Error('目标不能位于原下载目录内')
    }
  }
  const existing = await fs.lstat(destination).catch(err => {
    if (err.code !== 'ENOENT') throw err
  })
  if (existing) throw Error(conflict)
  return { dir, parentId: targetParent.id }
}

async function children(folder) {
  const names = await fs.readdir(folder)
  const distinct = new Set(names.map(name => name.normalize('NFC').toLowerCase()))
  if (distinct.size !== names.length) throw Error('目录存在同名文件，请先处理大小写或名称冲突')
  return names
}

// A name alone does not prove that an unlisted book belongs to us. Leave
// other folders named e.g. JM123 alone if they contain unrelated material.
async function scanBook(source, relative, managed, results) {
  for (const name of await children(path.join(source, relative))) {
    const child = path.join(relative, name)
    const info = await inspect(path.join(source, child))
    if (!managed && name !== '.DS_Store' && !(info.dir ? /^\d+$/.test(name) : downloaded.test(name))) return false
    results.set(child, info)
    if (info.dir && !await scanBook(source, child, managed, results)) return false
  }
  return true
}

async function planMove(source, destination, managedDirs = []) {
  source = absolute(source)
  destination = absolute(destination)
  if (!path.relative(source, destination) || !Array.isArray(managedDirs) ||
      managedDirs.some(name => typeof name !== 'string' || !book.test(name))) throw Error(unsafe)
  const { dir, parentId } = await roots(source, destination)
  const entries = new Map()
  const plan = { source, destination, parentId, entries, count: 0, bytes: 0, whole: true }
  if (!dir) return plan
  entries.set('.', dir)
  const managed = new Set(managedDirs)
  const keys = new Set(managedDirs.map(name => name.toLowerCase()))
  const names = await children(source)
  // Never remove the user's standard Downloads, Desktop or Documents folder.
  if (/^(Downloads|Desktop|Documents|Pictures)$/i.test(path.relative(homedir(), source))) plan.whole = false
  for (const name of names) {
    if (name === '.DS_Store') continue
    if (keys.has(name.toLowerCase()) && !managed.has(name)) throw Error('作品目录名称大小写冲突')
    if (!book.test(name)) { plan.whole = false; continue }
    const info = await inspect(path.join(source, name))
    if (!info.dir && managed.has(name)) throw Error(unsafe)
    const selected = new Map([[name, info]])
    if (!info.dir || !await scanBook(source, name, managed.has(name), selected)) {
      plan.whole = false
      continue
    }
    plan.count++
    for (const [file, meta] of selected) entries.set(file, meta)
  }
  if (plan.whole && names.includes('.DS_Store')) {
    const finder = await inspect(path.join(source, '.DS_Store'))
    if (finder.dir) throw Error(unsafe)
    entries.set('.DS_Store', finder)
  }
  for (const info of entries.values()) if (!info.dir) plan.bytes += info.size
  return plan
}

// Recheck every ancestor. A chapter can have been replaced by a junction
// during the confirmation dialog or while copying a different book.
async function checked(tree, name) {
  if (name !== '.') await checked(tree, path.dirname(name))
  const file = path.join(tree.root, name)
  if ((await inspect(file)).id !== tree.entries.get(name).id) throw Error(changed)
  return file
}

async function digest(file) {
  const hash = createHash('sha256')
  const flags = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0)
  for await (const data of createReadStream(file, { flags })) hash.update(data)
  return hash.digest('hex')
}

// Never use recursive removal, even on rollback. Only remove the exact files
// we own, and only empty directories. An unexpected file stays where it is.
async function cleanup(tree, copy, whole = true) {
  let retained = false
  for (const [name, info] of [...tree.entries].reverse()) {
    if (name === '.' && !whole) continue
    try {
      const file = await checked(tree, name)
      if (copy) {
        const other = await checked(copy, name)
        if (!info.dir) {
          const hash = copy.entries.get(name).hash
          if (await digest(other) !== hash || await digest(file) !== hash) throw Error(changed)
          await checked(copy, name)
          await checked(tree, name)
        }
      }
      if (info.dir) await fs.rmdir(file)
      else await fs.unlink(file)
    } catch { retained = true }
  }
  return retained
}

async function moveLibrary(plan, commit, onProgress = () => {}) {
  const { source, destination, entries, whole, bytes } = plan
  const { dir, parentId } = await roots(source, destination)
  if (parentId !== plan.parentId || dir?.id !== entries.get('.')?.id) throw Error(changed)
  const original = { root: source, entries }
  const copy = { root: destination, entries: new Map() }
  let done = 0
  // Reserve the final name exclusively. A concurrent creator must not be
  // merged with or become the target of rollback.
  await fs.mkdir(destination, { mode: 0o700 })
  try {
    copy.entries.set('.', await inspect(destination))
    await onProgress(0, bytes)
    for (const [name, info] of entries) {
      if (name === '.') continue
      const from = await checked(original, name)
      await checked(copy, path.dirname(name))
      const to = path.join(destination, name)
      if (info.dir) await fs.mkdir(to, { mode: 0o700 })
      else await fs.copyFile(from, to, constants.COPYFILE_EXCL)
      const target = await inspect(to)
      copy.entries.set(name, target)
      if (info.dir) continue
      target.hash = await digest(from)
      if (target.size !== info.size || await digest(to) !== target.hash) throw Error('文件复制校验失败')
      done += info.size
      await onProgress(done, bytes)
    }
    for (const name of copy.entries.keys()) {
      if (entries.has(name)) await checked(original, name)
      await checked(copy, name)
    }
    await commit()
  } catch (err) {
    if (await cleanup(copy)) throw Error('迁移已取消，原文件已保留，请检查目标目录中的剩余文件', { cause: err })
    throw err
  }
  return { retained: await cleanup(original, copy, whole) }
}

module.exports = { planMove, moveLibrary }
