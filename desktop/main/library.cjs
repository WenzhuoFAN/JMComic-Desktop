const { randomUUID } = require('node:crypto')
const fs = require('node:fs/promises')
const { constants } = require('node:fs')
const path = require('node:path')
const { Readable } = require('node:stream')
const { pipeline } = require('node:stream/promises')
const { ZipFile } = require('yazl')

// The downloader writes numbered chapter/page pairs. Never accept arbitrary
// file paths from the reader, including Windows separators or NTFS streams.
const pageName = /^(\d+)\/\d+\.(?:jpe?g|png|gif|webp)$/i
const order = new Intl.Collator('en', { numeric: true })

function imageType(header) {
  if (header.readUInt16BE() === 0xffd8 && header[2] === 0xff) return 'image/jpeg'
  if (header.toString('hex', 0, 8) === '89504e470d0a1a0a') return 'image/png'
  if (/^GIF8[79]a$/.test(header.toString('latin1', 0, 6))) return 'image/gif'
  if (header.toString('latin1', 0, 4) === 'RIFF' && header.toString('latin1', 8) === 'WEBP') return 'image/webp'
  return null
}

async function checkDirectory(directory) {
  if (!path.isAbsolute(directory) || !(await fs.lstat(path.resolve(directory))).isDirectory()) {
    throw new Error('请使用本地漫画目录，不能使用符号链接')
  }
}

async function inspectPage(file, load) {
  const stat = await fs.lstat(file)
  if (!stat.isFile()) return null
  const handle = await fs.open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
  try {
    const opened = await handle.stat()
    if (!opened.isFile() || opened.ino !== stat.ino || opened.dev !== stat.dev) return null
    const header = Buffer.alloc(12)
    const { bytesRead } = await handle.read(header, 0, header.length, 0)
    const mime = bytesRead === header.length && imageType(header)
    if (!mime) return null
    return load ? { data: await handle.readFile(), mime } : { size: opened.size }
  } finally {
    await handle.close()
  }
}

async function scan(directory) {
  await checkDirectory(directory)
  const names = []
  for (const chapter of await fs.readdir(directory, { withFileTypes: true })) {
    if (!chapter.isDirectory() || !/^\d+$/.test(chapter.name)) continue
    const folder = path.join(directory, chapter.name)
    await checkDirectory(folder)
    for (const file of await fs.readdir(folder, { withFileTypes: true })) {
      const name = chapter.name + '/' + file.name
      if (file.isFile() && pageName.test(name)) names.push(name)
    }
  }
  names.sort(order.compare)
  const pages = []
  let bytes = 0
  // Bound the number of open descriptors for long, multi-chapter downloads.
  for (let i = 0; i < names.length; i += 16) {
    const group = names.slice(i, i + 16)
    const results = await Promise.all(group.map(name => inspectPage(path.join(directory, name), false)))
    results.forEach((result, index) => {
      if (!result) return
      pages.push(group[index])
      bytes += result.size
    })
  }
  return { pages, bytes }
}

async function listPages(directory) {
  return (await scan(directory)).pages
}

async function folderSize(directory) {
  return (await scan(directory)).bytes
}

async function readCover(directory) {
  await checkDirectory(directory)
  const result = await inspectPage(path.join(directory, 'cover.jpg'), true)
  if (!result) throw new Error('无法读取漫画封面，请检查文件是否有效')
  return result
}

async function readPage(directory, relative) {
  const match = typeof relative === 'string' && pageName.exec(relative)
  if (!match) throw new Error('无效的漫画页路径')
  await checkDirectory(directory)
  await checkDirectory(path.join(directory, match[1]))
  const result = await inspectPage(path.join(directory, relative), true)
  if (!result) throw new Error('无法读取此漫画页，请检查文件是否有效')
  return result
}

async function exportCbz(directory, absoluteDestination) {
  if (!path.isAbsolute(absoluteDestination) || path.extname(absoluteDestination).toLowerCase() !== '.cbz') {
    throw new Error('请选择 CBZ 文件的保存位置')
  }
  const pages = await listPages(directory)
  if (!pages.length) throw new Error('没有可导出的漫画页')

  // Use an adjacent temporary file so a failed export leaves the old CBZ intact.
  const temp = path.join(path.dirname(absoluteDestination), '.jm-' + randomUUID() + '.tmp')
  const zip = new ZipFile()
  const handle = await fs.open(temp, 'wx', 0o600)
  try {
    const output = zip.outputStream
    zip.on('error', error => output.destroy(error))
    const written = pipeline(output, handle.createWriteStream())
    for (const name of pages) {
      // Read one page at a time and re-check its path in case it changed after scanning.
      zip.addReadStreamLazy(name, { compress: false }, callback => {
        if (output.destroyed) return callback(new Error('导出已中断'))
        readPage(directory, name).then(({ data }) => callback(null, Readable.from(data)), callback)
      })
    }
    zip.end()
    await written
    await fs.rename(temp, absoluteDestination)
    return pages.length
  } finally {
    await handle.close()
    await fs.rm(temp, { force: true })
  }
}

module.exports = { listPages, readPage, readCover, exportCbz, folderSize }
