const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const test = require('node:test')
const { parseEntries, Queue, runWorker, checkWorker } = require('../main/queue.cjs')

function temporaryFolder(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'jm-队列 测试-'))
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }))
  return directory
}

// Keep process termination separate from close, as in child_process.spawn.
function harness(t, size = async () => 1024) {
  const folder = temporaryFolder(t)
  const file = path.join(folder, 'state.json')
  const workers = []
  function run(task, receive, finish) {
    const worker = { task, receive, finish, stopped: false }
    workers.push(worker)
    return () => { worker.stopped = true }
  }
  const open = () => new Queue({ file, folder, run, size, notify() {} })
  const queue = open()
  return { queue, open, workers, file }
}

const statuses = queue => queue.state.tasks.map(task => task.status)
const completed = { type: 'done', done: 5, total: 5 }

test('batch parsing normalizes IDs, honors link type and discards origin and query data', () => {
  const text = ' JM00012，34、jm56;\nhttps://example.invalid/zh-CN/album/078/title?ref=2#3 ' +
    'http://example.invalid/photo/090/；https://example.invalid/en/ALBUM/101'
  assert.deepEqual(parseEntries(text, 'photo'), [
    { id: '12', kind: 'photo' }, { id: '34', kind: 'photo' }, { id: '56', kind: 'photo' },
    { id: '78', kind: 'album' }, { id: '90', kind: 'photo' }, { id: '101', kind: 'album' }
  ])
  assert.equal(parseEntries('1,'.repeat(50), 'album').length, 50)
  for (const input of [null, '', '0', 'jm-12', '1'.repeat(17), '1,'.repeat(51), ' '.repeat(32768) + '2',
    'file:///album/123', 'https://example.invalid/album/12abc', 'https://example.invalid/?id=42']) {
    assert.throws(() => parseEntries(input, 'album'))
  }
  assert.throws(() => parseEntries('123', 'other'))
})

test('invalid batches add nothing and duplicates are scoped by download type', t => {
  const { queue, workers } = harness(t)
  assert.throws(() => queue.add('12,invalid,34', 'album'))
  assert.equal(workers.length, 0)
  assert.deepEqual(queue.add('JM12 012, https://example.invalid/photo/12', 'album'), { added: 2, skipped: 1 })
  assert.deepEqual(queue.add('12', 'album'), { added: 0, skipped: 1 })
  assert.equal(workers.length, 2)
  assert.notEqual(workers[0].task.directory, workers[1].task.directory)
  queue.shutdown()
})

test('resizing concurrency preserves in-flight jobs and starts queued jobs in order', async t => {
  const { queue, workers } = harness(t)
  queue.settings({ parallel: 1, format: 'png' })
  queue.add('1 2 3 4', 'album')
  assert.deepEqual(statuses(queue), ['running', 'queued', 'queued', 'queued'])
  assert.throws(() => queue.settings({ threads: 0, parallel: 3 }))
  assert.equal(workers.length, 1)
  queue.settings({ parallel: 3, threads: 2, client: 'html', format: 'jpg' })
  assert.deepEqual(workers.map(w => w.task.id), ['1', '2', '3'])
  assert.equal(workers[1].task.format, 'png')
  assert.equal(workers[1].task.client, 'html')
  assert.equal(workers[1].task.threads, 2)
  queue.settings({ parallel: 1 })
  assert.ok(workers.every(w => !w.stopped))
  workers[1].receive(completed)
  await workers[1].finish(null)
  await workers[0].finish('失败')
  assert.equal(workers.length, 3)
  workers[2].receive(completed)
  await workers[2].finish(null)
  assert.equal(workers[3].task.id, '4')
  assert.deepEqual(statuses(queue), ['failed', 'done', 'done', 'running'])
  queue.shutdown()
})

test('resume waits for the old process to exit and ignores its late events and errors', async t => {
  const { queue, workers } = harness(t)
  queue.add('123', 'album')
  const { key } = queue.state.tasks[0]
  workers[0].receive({ type: 'progress', done: 2, total: 5, chapter: '第二章' })
  queue.action('pause', key)
  assert.equal(workers[0].stopped, true)
  assert.deepEqual(statuses(queue), ['paused'])
  queue.action('resume', key)
  assert.equal(workers.length, 1)
  workers[0].receive(completed)
  await workers[0].finish('已终止')
  assert.equal(workers.length, 2)
  assert.equal(workers[1].task.directory, workers[0].task.directory)
  assert.equal(queue.find(key).done, 2)
  assert.equal(queue.find(key).error, '')
  assert.deepEqual(statuses(queue), ['running'])
  queue.shutdown()
})

test('remove and re-add cannot run two workers writing the same directory', async t => {
  const { queue, workers } = harness(t)
  queue.add('1', 'photo')
  const { key } = queue.state.tasks[0]
  queue.action('remove', key)
  assert.equal(workers[0].stopped, true)
  assert.throws(() => queue.find(key))
  queue.add('1 2', 'photo')
  assert.notEqual(queue.state.tasks[0].key, key)
  assert.deepEqual(workers.map(w => w.task.id), ['1', '2'])
  workers[0].receive(completed)
  await workers[0].finish(null)
  assert.deepEqual(workers.map(w => w.task.id), ['1', '2', '1'])
  assert.deepEqual(statuses(queue), ['running', 'running'])
  assert.equal(queue.state.tasks[0].done, 0)
  queue.shutdown()
})

test('re-adding a download in another format keeps the original pages separate', async t => {
  const { queue, workers } = harness(t)
  queue.add('1', 'album')
  workers[0].receive(completed)
  await workers[0].finish(null)
  queue.action('remove', queue.state.tasks[0].key)
  queue.settings({ format: 'webp' })
  queue.add('1', 'album')
  assert.equal(workers[1].task.format, 'webp')
  assert.notEqual(workers[0].task.directory, workers[1].task.directory)
  queue.shutdown()
})

test('pause during asynchronous size calculation wins over completion', async t => {
  const pending = Promise.withResolvers()
  const { queue, workers } = harness(t, () => pending.promise)
  queue.add('1 2 3', 'album')
  workers[0].receive(completed)
  const finishing = workers[0].finish(null)
  queue.action('pause', '*')
  pending.resolve(100)
  await finishing
  await workers[1].finish('已中断')
  assert.deepEqual(statuses(queue), ['paused', 'paused', 'paused'])
  assert.equal(workers.length, 2)
  queue.action('resume', '*')
  assert.deepEqual(statuses(queue), ['running', 'running', 'queued'])
  queue.shutdown()
})

test('restart pauses unfinished work, retains failures and saves reading state after retry', async t => {
  const { queue, open, workers } = harness(t)
  queue.settings({ theme: 'dark', parallel: 1 })
  queue.add('1 2 3', 'album')
  const { key } = queue.state.tasks[0]
  await workers[0].finish('网络不可用')
  assert.deepEqual(statuses(queue), ['failed', 'running', 'queued'])
  // Read the last saved snapshot without first invoking the orderly shutdown path.
  const restarted = open()
  assert.equal(restarted.state.settings.theme, 'dark')
  assert.equal(restarted.find(key).error, '网络不可用')
  assert.deepEqual(statuses(restarted), ['failed', 'paused', 'paused'])
  assert.equal(workers.length, 2)
  restarted.action('resume', '*')
  assert.deepEqual(statuses(restarted), ['failed', 'running', 'queued'])
  restarted.action('pause', '*')
  await workers.at(-1).finish('已中断')
  restarted.action('resume', key)
  assert.equal(restarted.find(key).error, '')
  const retry = workers.at(-1)
  assert.equal(retry.task.id, '1')
  retry.receive({ type: 'meta', title: '书名', author: '作者', chapters: 2 })
  retry.receive(completed)
  await retry.finish(null)
  restarted.action('favorite', key)
  restarted.action('page', key, 3)
  restarted.action('page', key, 5) // out of range
  restarted.shutdown()
  const restored = open().find(key)
  assert.equal(restored.status, 'done')
  assert.equal(restored.title, '书名')
  assert.equal(restored.author, '作者')
  assert.equal(restored.chapters, 2)
  assert.equal(restored.size, 1024)
  assert.equal(restored.favorite, true)
  assert.equal(restored.page, 3)
  assert.ok(restored.lastRead)
})

test('shutdown stops active jobs and suppresses all late writes and restarts', async t => {
  const { queue, open, workers, file } = harness(t)
  queue.add('1 2 3', 'photo')
  workers[0].receive({ type: 'progress', done: 2, total: 5 })
  queue.shutdown()
  assert.ok(workers.every(w => w.stopped))
  const snapshot = fs.readFileSync(file)
  workers[0].receive(completed)
  await workers[0].finish(null)
  await workers[1].finish('已中断')
  assert.deepEqual(fs.readFileSync(file), snapshot)
  assert.equal(workers.length, 2)
  assert.deepEqual(statuses(open()), ['paused', 'paused', 'paused'])
  assert.equal(open().state.tasks[0].done, 2)
})

function execute(command, task) {
  const events = []
  return new Promise(resolve => {
    runWorker(command, task, event => events.push(event), error => resolve({ events, error }))
  })
}

test('worker protocol handles UTF-8 JSON lines split across writes and a startup self-test', async t => {
  const cwd = temporaryFolder(t)
  const script = path.join(cwd, '下载组件.cjs')
  fs.writeFileSync(script, String.raw`
    if (process.argv[2] === '--self-test') {
      console.log(JSON.stringify({ type: 'ready', version: '1.2.3' }))
    } else {
      const input = require('node:fs').readFileSync(0, 'utf8')
      const bytes = Buffer.from(JSON.stringify({ type: 'meta', title: JSON.parse(input).directory }) + '\n')
      const cut = bytes.indexOf('队') + 1
      process.stdout.write(bytes.subarray(0, cut))
      setImmediate(() => {
        process.stdout.write(bytes.subarray(cut))
        console.log(JSON.stringify({ type: 'done', done: 5, total: 5 }))
      })
    }
  `)
  const command = { file: process.execPath, args: [script], cwd }
  assert.equal(await checkWorker(command), '1.2.3')
  assert.deepEqual(await execute(command, { directory: cwd }), {
    events: [{ type: 'meta', title: cwd }, completed], error: null
  })
})

test('a worker must report successful completion and exit cleanly', async t => {
  const cwd = temporaryFolder(t)
  const mock = source => execute({ file: process.execPath, args: ['-e', source], cwd }, {})
  const done = "console.log(JSON.stringify({ type: 'done', done: 5, total: 5 }))"
  for (const source of [
    'process.exitCode = 0',
    "console.log(JSON.stringify({ type: 'done', done: 1, total: 2 }))",
    done + '; process.exitCode = 1',
    "console.log('broken'); " + done
  ]) assert.ok((await mock(source)).error)
  const failure = await mock("console.log(JSON.stringify({ type: 'error', message: '磁盘已满' }))")
  assert.equal(failure.error, '磁盘已满')
  const absent = await execute({ file: path.join(cwd, 'missing-worker'), args: [], cwd }, {})
  assert.ok(absent.error)
})

test('Markdown hard line breaks are valid in pasted lists of IDs', () => {
  const input = ['1234', '2345', '3456', '4567'].map(x => x + '\\').join('\r\n')
  assert.deepEqual(parseEntries(input, 'album').map(t => t.id), ['1234', '2345', '3456', '4567'])
})

test('moving the current folder persists all local paths, leaving earlier download locations alone', async t => {
  const { queue, workers, open, file } = harness(t)
  const source = queue.state.settings.folder
  const destination = path.join(source, 'other')
  queue.add('42 43', 'album')
  workers[0].receive({ type: 'cover' })
  workers[0].receive(completed)
  await workers[0].finish(null)
  assert.throws(() => queue.relocate(source, destination))
  await workers[1].finish('retry')
  queue.state.tasks[1].directory = path.join(source, 'earlier', 'JM43')
  queue.action('favorite', queue.state.tasks[0].key)
  queue.action('page', queue.state.tasks[0].key, 2)
  queue.relocate(source, destination)
  const restored = open()
  const [item, other] = restored.state.tasks
  assert.equal(restored.state.settings.folder, destination)
  assert.equal(item.directory, path.join(destination, 'JM42'))
  assert.equal(item.page, 2)
  assert(item.favorite && item.cover)
  assert.equal(other.directory, path.join(source, 'earlier', 'JM43'))
  assert.throws(() => restored.relocate(source, path.dirname(source)))
  restored.file = path.join(file, 'not-a-directory')
  assert.throws(() => restored.relocate(destination, source))
  assert.equal(restored.state.settings.folder, destination)
})
