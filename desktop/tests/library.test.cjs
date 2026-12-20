const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const test = require('node:test')
const { listPages, readPage, readCover, exportCbz, folderSize } = require('../main/library.cjs')

// Locally generated single-pixel images.
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAAAAAA6fptVAAAACklEQVR42mMIBQAAVwBWkstlwQAAAABJRU5ErkJggg==', 'base64')
const gif = Buffer.from('R0lGODdhAQABAIEAAFVVVQAAAAAAAAAAACwAAAAAAQABAAAIBAABBAQAOw==', 'base64')
const webp = Buffer.from('UklGRiQAAABXRUJQVlA4IBgAAAAwAQCdASoBAAEAAUAmJaQAA3AA/vDUoAA=', 'base64')
const jpg = Buffer.from('/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAABv/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AKP/Z', 'base64')

async function fixture(t, entries = {}) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'jm-书架-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const book = path.join(root, 'JM123')
  await fs.mkdir(book)
  for (const [name, data] of Object.entries(entries)) {
    const file = path.join(book, name)
    await fs.mkdir(path.dirname(file), { recursive: true })
    await fs.writeFile(file, data)
  }
  return { root, book, destination: path.join(root, '漫画.cbz') }
}

test('only numbered image pages participate in chapter order and byte counts', async t => {
  const { book } = await fixture(t, {
    '10/1.jpg': jpg, '2/10.webp': webp, '2/2.GIF': gif, '00001/00001.png': png,
    '2/.jm-abc.jpg': jpg, '.hidden/1.png': png, '2/5.txt': jpg, '2/4.jpg': 'not a picture',
    '2/1.svg': '<svg/>', '2/5/1.png': png, '2/cover.jpg': jpg
  })
  const pages = ['00001/00001.png', '2/2.GIF', '2/10.webp', '10/1.jpg']
  assert.deepEqual(await listPages(book), pages)
  assert.equal(await folderSize(book), png.length + gif.length + webp.length + jpg.length)
  for (const [i, [data, mime]] of [[png, 'png'], [gif, 'gif'], [webp, 'webp'], [jpg, 'jpeg']].entries()) {
    assert.deepEqual(await readPage(book, pages[i]), { data, mime: 'image/' + mime })
  }
})

test('the optional book cover uses its actual image type and stays outside the reading order', async t => {
  const { book } = await fixture(t, { '1/1.jpg': jpg, '1/cover.jpg': gif })
  const cover = path.join(book, 'cover.jpg')
  await assert.rejects(readCover(book))
  await fs.writeFile(cover, 'invalid image data')
  await assert.rejects(readCover(book))
  await fs.writeFile(cover, webp)
  assert.deepEqual(await readCover(book), { data: webp, mime: 'image/webp' })
  assert.deepEqual(await listPages(book), ['1/1.jpg'])
  await assert.rejects(readPage(book, 'cover.jpg'))
})

test('page paths cannot request arbitrary files on either platform', async t => {
  const { root, book } = await fixture(t, { '1/1.txt': png, '1/2.jpg': 'oops', '1/3.png': png })
  await fs.writeFile(path.join(root, '4.png'), png)
  for (const name of [
    null, 123, '../4.png', '1/../../4.png', '..\\4.png', '1\\3.png', '1//3.png', '1/3.png\0',
    '/1/3.png', 'C:/1/3.png', '1/3.png:stream', '1/1.txt', '1/2.jpg', path.join(root, '4.png')
  ]) await assert.rejects(readPage(book, name))
})

test('linked pages, chapters and book roots are never followed', async t => {
  const { root, book } = await fixture(t, { '1/1.png': png, 'cover.jpg': jpg })
  const outside = path.join(root, 'external')
  const linked = path.join(root, 'alias')
  await fs.mkdir(outside)
  await fs.writeFile(path.join(outside, '1.png'), png)
  await fs.symlink(outside, path.join(book, '2'), 'junction')
  await fs.symlink(book, linked, 'junction')
  await assert.rejects(listPages(linked))
  await assert.rejects(readPage(linked, '1/1.png'))
  await assert.rejects(readCover(linked))
  await assert.rejects(readPage(book, '2/1.png'))
  await fs.unlink(path.join(book, 'cover.jpg'))
  try {
    await fs.symlink(path.join(outside, '1.png'), path.join(book, '1/2.png'), 'file')
    await fs.symlink(path.join(outside, '1.png'), path.join(book, 'cover.jpg'), 'file')
  } catch (error) {
    // Windows without Developer Mode can create directory junctions but not file links.
    if (error.code !== 'EPERM' || process.platform !== 'win32') throw error
  }
  await assert.rejects(readPage(book, '1/2.png'))
  await assert.rejects(readCover(book))
  assert.deepEqual(await listPages(book), ['1/1.png'])
  assert.equal(await folderSize(book), png.length)
})

test('CBZ stores only the sorted original images and replaces an approved destination', async t => {
  const { destination, book } = await fixture(t, {
    '10/2.png': png, '2/10.jpg': jpg, '2/2.gif': gif, '2/.jm-a.png': png, 'cover.jpg': webp
  })
  await fs.writeFile(destination, 'old')
  assert.equal(await exportCbz(book, destination), 3)
  const zip = await fs.readFile(destination)
  const end = zip.length - 22
  assert.equal(zip.readUInt32LE(end), 0x06054b50)
  assert.equal(zip.readUInt16LE(end + 10), 3)
  let offset = zip.readUInt32LE(end + 16)
  for (const [name, bytes] of [['2/2.gif', gif], ['2/10.jpg', jpg], ['10/2.png', png]]) {
    assert.equal(zip.readUInt32LE(offset), 0x02014b50)
    const header = zip.readUInt32LE(offset + 42)
    const start = header + 30 + zip.readUInt16LE(header + 26) + zip.readUInt16LE(header + 28)
    assert.equal(zip.toString('utf8', offset + 46, offset + 46 + name.length), name)
    assert.deepEqual(zip.subarray(start, start + bytes.length), bytes)
    offset += 46 + zip.readUInt16LE(offset + 28) + zip.readUInt16LE(offset + 30) + zip.readUInt16LE(offset + 32)
  }
})

test('empty and failed exports preserve previous data and clean up temporary files', async t => {
  const { root, book, destination } = await fixture(t)
  await fs.writeFile(destination, 'old')
  await assert.rejects(exportCbz(book, destination))
  await fs.mkdir(path.join(book, '1'))
  await fs.writeFile(path.join(book, '1/1.png'), png)
  await assert.rejects(exportCbz(book, 'relative.cbz'))
  await assert.rejects(exportCbz(book, path.join(book, '1/1.png')))
  t.mock.method(fs, 'rename', async () => { throw new Error('destination busy') })
  await assert.rejects(exportCbz(book, destination), /destination busy/)
  assert.equal(await fs.readFile(destination, 'utf8'), 'old')
  assert.deepEqual((await fs.readdir(root)).sort(), ['JM123', '漫画.cbz'])
})
