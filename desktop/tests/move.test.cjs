const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const test = require('node:test')
const { planMove, moveLibrary } = require('../main/move.cjs')

async function fixture(t, contents = {}) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'JM 迁移-'))
  t.after(() => fs.rm(root, { force: true, recursive: true }))
  const source = path.join(root, '原 目录')
  const destination = path.join(root, '新位置', 'JMComic')
  await fs.mkdir(source)
  await fs.mkdir(path.dirname(destination))
  for (const [file, value] of Object.entries(contents)) await put(source, file, value)
  return { root, source, destination }
}

async function put(dir, name, value) {
  const file = path.join(dir, name)
  await fs.mkdir(path.dirname(file), { recursive: true })
  await fs.writeFile(file, value)
}

const read = (dir, name) => fs.readFile(path.join(dir, name), 'utf8')
const absent = file => assert.rejects(fs.lstat(file), { code: 'ENOENT' })
const page = 'JM123/00001/00001.jpg'

test('copies and verifies every book before commit, then removes a dedicated source', async t => {
  const contents = {
    [page]: 'page', 'JM123/cover.jpg': 'cover', 'Chapter-234-webp/1/1.webp': '图',
    'JM567-png/2/3.png': 'png', '.DS_Store': 'finder'
  }
  const { source, destination } = await fixture(t, contents)
  await fs.mkdir(path.join(source, 'JM111-jpg'))
  const plan = await planMove(source, destination, ['JM123', 'JM987'])
  assert.equal(plan.whole, true)
  assert.equal(plan.count, 4)
  assert.equal(plan.bytes, Object.values(contents).reduce((n, value) => n + Buffer.byteLength(value), 0))
  await absent(destination)
  let calls = 0, last = 0
  const result = await moveLibrary(plan, async () => {
    calls++
    assert.equal(last, plan.bytes)
    for (const [name, value] of Object.entries(contents)) {
      assert.equal(await read(source, name), value)
      assert.equal(await read(destination, name), value)
    }
  }, (done, total) => {
    assert.equal(total, plan.bytes)
    assert.ok(done >= last && done <= total)
    last = done
  })
  assert.equal(calls, 1)
  assert.deepEqual(result, { retained: false })
  assert.deepEqual(await fs.readdir(path.join(destination, 'JM111-jpg')), [])
  await absent(source)
})

test('leaves private folders, loose files and Finder metadata in shared storage', async t => {
  const { source, destination } = await fixture(t, {
    [page]: 'keep', 'JM123-other/notes.txt': 'private', '相册/JM111/1.jpg': 'photo',
    'JM321.cbz': 'archive', '.DS_Store': 'original', 'JM999/letters/saved.txt': 'private'
  })
  const plan = await planMove(source, destination, ['JM123'])
  assert.equal(plan.whole, false)
  assert.equal(plan.bytes, 4)
  assert.equal(plan.count, 1)
  assert.deepEqual(await moveLibrary(plan, async () => {}), { retained: false })
  assert.deepEqual(await fs.readdir(destination), ['JM123'])
  assert.equal(await read(source, 'JM123-other/notes.txt'), 'private')
  assert.equal(await read(source, '相册/JM111/1.jpg'), 'photo')
  assert.equal(await read(source, '.DS_Store'), 'original')
  assert.equal(await read(source, 'JM321.cbz'), 'archive')
  assert.equal(await read(source, 'JM999/letters/saved.txt'), 'private')
  await absent(path.join(source, 'JM123'))
})

test('a fresh installation can switch even when no files have been downloaded', async t => {
  const { source, destination } = await fixture(t)
  await fs.rmdir(source)
  const plan = await planMove(source, destination, ['JM987'])
  assert.equal(plan.count, 0)
  assert.equal(plan.bytes, 0)
  await moveLibrary(plan, async () => {})
  assert.deepEqual(await fs.readdir(destination), [])
})

test('rejects unsafe paths, unrelated task names and destination collisions at both stages', async t => {
  const { source, destination, root } = await fixture(t, { [page]: 'old' })
  for (const unsafe of ['relative', source, path.join(source, 'subfolder'), path.parse(root).root, root]) {
    await assert.rejects(planMove(source, unsafe, ['JM123']))
  }
  await assert.rejects(planMove(path.parse(root).root, destination, []))
  for (const name of ['notes', 'JM123/../data', 'JM123\\secret', '..', 'JM123:ads']) {
    await assert.rejects(planMove(source, destination, [name]))
  }
  const plan = await planMove(source, destination, [])
  await put(destination, 'existing', 'untouched')
  await assert.rejects(planMove(source, destination, []))
  await assert.rejects(moveLibrary(plan, () => assert.fail()))
  assert.equal(await read(destination, 'existing'), 'untouched')
  assert.equal(await read(source, page), 'old')
})

test('rejects linked directories, junctions, and hard-linked pages', async t => {
  const { source, destination, root } = await fixture(t, { [page]: 'inside' })
  const outside = path.join(root, 'external')
  const link = path.join(root, 'alias')
  await fs.mkdir(outside)
  await fs.symlink(outside, link, 'junction')
  await assert.rejects(planMove(link, destination, []))
  await assert.rejects(planMove(source, path.join(link, 'JMComic'), []))
  await fs.link(path.join(source, page), path.join(outside, 'original'))
  await assert.rejects(planMove(source, destination, []))
  await fs.unlink(path.join(outside, 'original'))
  await fs.symlink(outside, path.join(source, 'JM123/2'), 'junction')
  await assert.rejects(planMove(source, destination, []))
  await absent(destination)
})

test('an interrupted copy or rejected configuration update preserves the original', async t => {
  const { source, destination } = await fixture(t, { [page]: 'original' })
  const plan = await planMove(source, destination, [])
  await assert.rejects(moveLibrary(plan, () => assert.fail(), done => {
    if (done) throw Error('interrupted')
  }), /interrupted/)
  await absent(destination)
  await assert.rejects(moveLibrary(plan, async () => {
    assert.equal(await read(destination, page), 'original')
    throw Error('cannot persist settings')
  }), /cannot persist settings/)
  await absent(destination)
  assert.equal(await read(source, page), 'original')
})

test('detects a changed source after planning and aborts before committing', async t => {
  const { source, destination } = await fixture(t, { [page]: 'before' })
  const plan = await planMove(source, destination, [])
  await put(source, page, 'changed')
  let committed = false
  await assert.rejects(moveLibrary(plan, () => { committed = true }))
  assert.equal(committed, false)
  await absent(destination)
  assert.equal(await read(source, page), 'changed')
})

test('same-size corruption fails verification before committing and rolls back', async t => {
  const { source, destination } = await fixture(t, { [page]: 'before' })
  const plan = await planMove(source, destination, ['JM123'])
  t.mock.method(fs, 'copyFile', async (_, to) => fs.writeFile(to, 'broken', { flag: 'wx' }))
  let committed = false
  await assert.rejects(moveLibrary(plan, () => { committed = true }), /校验/)
  assert.equal(committed, false)
  assert.equal(await read(source, page), 'before')
  await absent(destination)
})

test('a chapter replaced by a junction after planning is not followed', async t => {
  const { root, source, destination } = await fixture(t, { [page]: 'before' })
  const plan = await planMove(source, destination, ['JM123'])
  const chapter = path.join(source, 'JM123/00001')
  const external = path.join(root, 'private')
  await fs.rename(chapter, external)
  await fs.symlink(external, chapter, 'junction')
  await assert.rejects(moveLibrary(plan, () => assert.fail()))
  assert.equal(await read(external, '00001.jpg'), 'before')
  await absent(destination)
})

test('cleanup preserves new or edited source files and any file lost at destination', async t => {
  const { source, destination } = await fixture(t, {
    [page]: 'before', 'JM123/cover.jpg': 'original cover', 'JM345/1/1.jpg': 'intact'
  })
  const result = await moveLibrary(await planMove(source, destination, []), async () => {
    await put(source, page, 'after!')
    await put(source, 'JM123/notes', 'new file')
    await fs.unlink(path.join(destination, 'JM123/cover.jpg'))
  })
  assert.deepEqual(result, { retained: true })
  assert.equal(await read(source, page), 'after!')
  assert.equal(await read(destination, page), 'before')
  assert.equal(await read(source, 'JM123/notes'), 'new file')
  assert.equal(await read(source, 'JM123/cover.jpg'), 'original cover')
  await absent(path.join(source, 'JM345'))
})

test('rollback never recursively deletes files added by another process', async t => {
  const { source, destination } = await fixture(t, { [page]: 'original' })
  const plan = await planMove(source, destination, [])
  await assert.rejects(moveLibrary(plan, async () => {
    await put(destination, 'private.txt', 'new file')
    throw Error('cancel')
  }))
  assert.equal(await read(source, page), 'original')
  assert.equal(await read(destination, 'private.txt'), 'new file')
  await absent(path.join(destination, page))
})
