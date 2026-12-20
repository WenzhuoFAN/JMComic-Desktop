const fs = require('node:fs')
const path = require('node:path')
const { randomUUID } = require('node:crypto')
const { createInterface } = require('node:readline')
const { spawn, execFile } = require('node:child_process')
const { promisify } = require('node:util')

function parseEntries(text, kind) {
  if (!['album', 'photo'].includes(kind) || typeof text !== 'string' || text.length > 32768) {
    throw Error('请检查输入内容和下载类型')
  }
  const inputs = text.replace(/\\(?=\s|$)/g, ' ').trim().split(/[\s,，;；、]+/u).filter(Boolean)
  if (!inputs.length) throw Error('请输入 JM 号或作品链接')
  if (inputs.length > 50) throw Error('每次最多添加 50 个任务')
  return inputs.map(input => {
    let id = input.match(/^(?:JM)?(\d+)$/i)?.[1]
    let type = kind
    if (!id && /^https?:\/\//i.test(input)) {
      // Use only the ID. Never send requests to the pasted origin.
      const url = URL.parse(input)
      const match = url?.pathname.match(/^\/(?:[a-z]{2}(?:-[a-z]{2})?\/)?(album|photo)\/(\d+)(?:\/|$)/i)
      if (match) [, type, id] = match
    }
    id = id?.replace(/^0+/, '')
    if (!id || id.length > 16) throw Error('无法识别「' + input.slice(0, 24) + '」，请使用 JM 号、数字或作品链接')
    return { id, kind: type.toLowerCase() }
  })
}

const choices = {
  theme: ['light', 'dark'],
  privacy: [true, false],
  client: ['api', 'html'],
  format: ['original', 'jpg', 'png', 'webp'],
  parallel: [1, 2, 3],
  threads: [1, 2, 3, 4, 5, 6, 7, 8],
}

function readState(file, folder) {
  const settings = { folder, theme: 'light', privacy: false, client: 'api', format: 'original', parallel: 2, threads: 4 }
  if (!fs.existsSync(file)) return { settings, tasks: [] }
  const saved = JSON.parse(fs.readFileSync(file, 'utf8'))
  if (path.isAbsolute(saved.settings.folder)) settings.folder = saved.settings.folder
  for (const [key, options] of Object.entries(choices)) {
    if (options.includes(saved.settings[key])) settings[key] = saved.settings[key]
  }
  for (const item of saved.tasks) {
    if (['running', 'queued'].includes(item.status)) item.status = 'paused'
  }
  return { settings, tasks: saved.tasks }
}

function runWorker(command, task, receive, finish) {
  const child = spawn(command.file, command.args, {
    cwd: command.cwd, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'],
  })
  let problem, completed = false
  child.on('error', () => { problem = '无法启动下载组件，请重新安装应用' })
  child.stdin.on('error', () => { problem = '下载组件未能接收任务' })
  child.stdin.end(JSON.stringify(task) + '\n')
  const lines = createInterface({ input: child.stdout })
  lines.on('line', line => {
    try {
      const event = JSON.parse(line)
      if (event.type === 'error') problem = event.message
      if (event.type === 'done' && event.total > 0 && event.done === event.total) completed = true
      receive(event)
    } catch { problem = '下载组件返回的数据无效' }
  })
  child.on('close', code => {
    finish(problem || (code === 0 && completed ? null : '下载组件意外退出，请重试'))
  })
  return () => child.kill()
}

async function checkWorker({ file, args, cwd }) {
  const result = await promisify(execFile)(file, [...args, '--self-test'], { cwd, timeout: 30000, windowsHide: true })
  const event = JSON.parse(result.stdout)
  if (event.type !== 'ready' || !event.version) throw Error('下载组件不可用')
  return event.version
}

class Queue {
  constructor({ file, folder, run, notify, size }) {
    this.file = file
    this.run = run
    this.size = size
    this.notify = notify
    this.active = new Map()
    this.state = readState(file, folder)
  }

  persist(snapshot) {
    clearTimeout(this.timer)
    fs.writeFileSync(this.file + '.tmp', JSON.stringify(snapshot), { mode: 0o600 })
    fs.renameSync(this.file + '.tmp', this.file)
  }

  relocate(source, destination) {
    if (this.active.size || this.state.settings.folder !== source) throw Error('任务或目录已更改，请重新选择位置')
    const next = {
      settings: { ...this.state.settings, folder: destination },
      tasks: this.state.tasks.map(item => path.relative(source, path.dirname(item.directory)) === ''
        ? { ...item, directory: path.join(destination, path.basename(item.directory)) } : item),
    }
    // Only switch in-memory paths once the new task list is durable.
    this.persist(next)
    this.state = next
  }

  save() {
    try {
      this.persist(this.state)
      this.notify(this.state)
    } catch {
      this.notify({ ...this.state, warning: '未能保存任务记录，请检查磁盘空间和权限' })
    }
  }

  changed() {
    clearTimeout(this.timer)
    this.timer = setTimeout(() => this.save(), 400)
    this.notify(this.state)
  }

  settings(patch) {
    for (const [key, value] of Object.entries(patch)) {
      if (!Object.hasOwn(choices, key) || !choices[key].includes(value)) throw Error('不支持此设置')
    }
    Object.assign(this.state.settings, patch)
    this.pump()
  }

  add(text, kind) {
    const entries = parseEntries(text, kind)
    const { tasks, settings } = this.state
    const known = new Set(tasks.map(t => t.kind + t.id))
    const batch = []
    for (const item of entries) {
      const identity = item.kind + item.id
      if (known.has(identity)) continue
      known.add(identity)
      const name = (item.kind === 'album' ? 'JM' : 'Chapter-') + item.id
      const directory = path.join(settings.folder, settings.format === 'original' ? name : name + '-' + settings.format)
      batch.push({
        ...item, key: randomUUID(), directory, format: settings.format, status: 'queued',
        created: Date.now(), title: '', author: '', done: 0, total: 0, page: 0, favorite: false,
      })
    }
    tasks.push(...batch)
    this.pump()
    return { added: batch.length, skipped: entries.length - batch.length }
  }

  find(key) {
    const task = this.state.tasks.find(t => t.key === key)
    if (!task) throw Error('找不到该任务')
    return task
  }

  action(name, key, value) {
    const list = key === '*' && ['pause', 'resume'].includes(name) ? this.state.tasks : [this.find(key)]
    for (const item of list) {
      if (name === 'remove' || (name === 'pause' && ['running', 'queued'].includes(item.status))) {
        item.status = 'paused'
        const active = this.active.get(item.key)
        if (active) {
          active.cancelled = true
          active.stop()
        }
        if (name === 'remove') this.state.tasks.splice(this.state.tasks.indexOf(item), 1)
      } else if (name === 'resume' && (item.status === 'paused' || (key !== '*' && item.status === 'failed'))) {
        item.status = 'queued'
        item.error = ''
      } else if (name === 'favorite' && item.status === 'done') {
        item.favorite = !item.favorite
      } else if (name === 'page' && item.status === 'done' && Number.isInteger(value) && value >= 0 && value < item.total) {
        item.page = value
        item.lastRead = Date.now()
        this.changed()
        return
      }
    }
    this.pump()
  }

  pump() {
    if (this.stopped) return
    const { tasks, settings } = this.state
    for (const item of tasks) {
      if (this.active.size >= settings.parallel) break
      // Re-adding or immediately resuming a stopped task must wait for process exit.
      if (item.status !== 'queued' || [...this.active.values()].some(p => p.directory === item.directory)) continue
      const slot = { directory: item.directory }
      this.active.set(item.key, slot)
      item.status = 'running'
      const { id, kind, directory, format } = item
      const { client, threads } = settings
      const update = event => {
        if (slot.cancelled || this.stopped) return
        if (event.type === 'meta') {
          item.title = event.title
          item.author = event.author
          item.chapters = event.chapters
        } else if (event.type === 'cover') {
          item.cover = true
        } else if (['done', 'progress'].includes(event.type)) {
          item.done = event.done
          item.total = event.total
          item.chapter = event.chapter
        }
        this.changed()
      }
      const finish = async error => {
        if (!error && !slot.cancelled) {
          try { item.size = await this.size(directory) } catch { item.size = null }
        }
        this.active.delete(item.key)
        if (!slot.cancelled && !this.stopped) {
          item.status = error ? 'failed' : 'done'
          item.error = error
          item.finished = Date.now()
        }
        this.pump()
      }
      slot.stop = this.run({ id, kind, directory, format, client, threads }, update, finish)
    }
    this.save()
  }

  shutdown() {
    this.stopped = true
    for (const item of this.state.tasks) {
      if (['running', 'queued'].includes(item.status)) item.status = 'paused'
    }
    for (const slot of this.active.values()) slot.stop()
    this.save()
  }
}

module.exports = { parseEntries, Queue, runWorker, checkWorker }
