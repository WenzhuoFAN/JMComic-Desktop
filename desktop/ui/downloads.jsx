import React, { useRef, useState } from 'react'
import {
  Link2, Clipboard, Plus, Layers, ListPlus, Search, Pause, Play, RefreshCcw, BookOpen, FolderOpen,
  Trash2, CircleAlert, X, FileArchive, Heart, ArrowDownToLine, CircleCheck, ListFilter, Clock,
} from 'lucide-react'
import { useApp, jm, bytes, match, date, taskTitle, IconButton, Select, Dialog, Empty } from './shared'
import inbox from '../assets/inbox.svg'

const tabs = [
  ['all', '全部任务', () => true],
  ['active', '下载中', t => ['running', 'queued'].includes(t.status)],
  ['paused', '已暂停', t => t.status === 'paused'],
  ['done', '已完成', t => t.status === 'done'],
  ['failed', '失败', t => t.status === 'failed'],
]
const status = { running: '下载中', paused: '已暂停', queued: '排队中', done: '已完成', failed: '下载失败' }
const kinds = [['album', '整本下载'], ['photo', '单章下载']]
const formats = [['original', '原图格式'], ['jpg', 'JPG'], ['png', 'PNG'], ['webp', 'WebP']]

function Composer({ reset }) {
  const { notify, run, settings, update } = useApp()
  const [input, setInput] = useState('')
  const [kind, setKind] = useState('album')
  const [batch, setBatch] = useState(false)
  const [problem, setProblem] = useState('')
  const entry = useRef(null)
  const submit = async event => {
    event.preventDefault()
    try {
      const result = await jm.add(input, kind)
      const { added, skipped } = result
      if (added) {
        setInput('')
        setBatch(false)
        setProblem('')
        reset()
        notify('已添加 ' + added + ' 个任务' + (skipped ? '，跳过 ' + skipped + ' 个重复任务' : ''))
      } else throw Error('任务已在列表中，请勿重复添加')
    } catch (error) {
      if (batch) setProblem(error.message)
      else {
        notify(error.message, true)
        entry.current.focus()
      }
    }
  }
  const paste = () => run(async () => {
    const text = (await jm.paste()).trim()
    if (!text) throw Error('剪贴板中没有文本')
    setInput(text)
    if (text.includes('\n')) setBatch(true)
    else entry.current.focus()
  })

  return <section className="hero">
    <h2>新建下载</h2>
    <form className="entry" onSubmit={submit}>
      <div className="input-area">
        <Link2 size={19} />
        <input aria-label="JM 号或链接" ref={entry} placeholder="输入 JM 号或粘贴作品链接" value={input.replace(/[\n\r]+/g, ' ')}
          onChange={e => setInput(e.target.value)} onPaste={event => {
            const text = event.clipboardData.getData('text').trim()
            if (text.includes('\n')) {
              event.preventDefault()
              setInput(text)
              setBatch(true)
            }
          }} />
        {input ? <IconButton icon={X} label="清空输入" onClick={() => { setInput(''); entry.current.focus() }} />
          : <IconButton label="从剪贴板粘贴" icon={Clipboard} onClick={paste} />}
      </div>
      <button className="primary"><Plus size={18} strokeWidth={2.4} />添加任务</button>
    </form>
    <div className="hero-tools">
      <Layers size={15} />
      <Select value={kind} options={kinds} label="下载类型" onChange={setKind} />
      <i />
      <Select value={settings.format} options={formats} label="图片格式" onChange={format => update({ format })} />
      <i />
      <button type="button" onClick={() => { setBatch(true); setProblem('') }}><ListPlus size={17} />批量添加</button>
    </div>
    {batch && <Dialog title="批量添加" onClose={() => setBatch(false)}>
      <form className="batch" onSubmit={submit}>
        <p>每行一个 JM 号或链接，也可用空格、逗号分隔。一次最多 50 个，链接自动识别整本或单章。</p>
        <textarea placeholder={'JM123456\n234567'} aria-label="批量输入" value={input} autoFocus
          onChange={event => { setInput(event.target.value); setProblem('') }} />
        {problem && <p className="problem">{problem}</p>}
        <div className="line"><Select label="编号类型" value={kind} onChange={setKind} options={kinds} />
          <button className="primary"><Plus size={18} />添加任务</button>
        </div>
      </form>
    </Dialog>}
  </section>
}

function TaskRow({ task, remove }) {
  const { action, run, read, exportBook } = useApp()
  const { key, total, done, size } = task
  const ready = task.status === 'done'
  const percent = total ? Math.min(100, Math.floor(done / total * 100)) : 0
  return <article className={'task ' + task.status}>
    <div className="mini-cover">
      <BookOpen />
      {ready && !task.private && <img loading="lazy" src={'jm-page://' + key + '/0'} alt="" onError={e => { e.target.hidden = true }} />}
    </div>
    <div className="task-info">
      <div className="task-heading"><h3 title={taskTitle(task)}>{taskTitle(task)}</h3><span className="badge">{task.kind === 'album' ? '整本' : '单章'}</span></div>
      <div className="meta">
        {task.title && <span>JM{task.id}</span>}
        {task.chapters > 0 && <span>{task.chapters} 章</span>}
        {ready && <><span>{done} 页</span><span>{bytes(size)}</span></>}
        <span>{date(task.created)}</span>
      </div>
      {task.status === 'failed' && <p className="problem" title={task.error}>{task.error}</p>}
    </div>
    <div className="progress">
      <div className="line">
        <label>{ready ? <CircleCheck /> : task.status === 'failed' ? <CircleAlert /> : task.status === 'queued' ? <Clock /> : null}
          {task.status === 'running' && !total ? '正在获取信息' : status[task.status]}</label>
        {!ready && total > 0 && <span>{percent}%</span>}
      </div>
      {!ready && <div className="bar" title={done + ' / ' + total + ' 页'}><b style={{ width: percent + '%' }}/></div>}
    </div>
    <div className="row-tools">
      {ready && <>
        <IconButton label="阅读" icon={BookOpen} onClick={() => read(task)} />
        <IconButton label={task.favorite ? '取消收藏' : '收藏'} className={task.favorite ? 'favorite' : ''} icon={Heart} onClick={() => action('favorite', key)} />
        <IconButton label="导出 CBZ" icon={FileArchive} onClick={() => exportBook(task)} />
      </>}
      {['running', 'queued'].includes(task.status) && <IconButton label="暂停" icon={Pause} onClick={() => action('pause', key)} />}
      {task.status === 'paused' && <IconButton label="继续下载" icon={Play} onClick={() => action('resume', key)} />}
      {task.status === 'failed' && <IconButton label="重试" icon={RefreshCcw} onClick={() => action('resume', key)} />}
      <IconButton label="打开任务目录" icon={FolderOpen} onClick={() => run(() => jm.open(key))} />
      <IconButton label="移除任务" icon={Trash2} onClick={remove} />
    </div>
  </article>
}

export default function Downloads() {
  const { tasks, action } = useApp()
  const [tab, setTab] = useState('all')
  const [query, setQuery] = useState('')
  const [searching, setSearching] = useState(false)
  const [remove, setRemove] = useState(null)
  const filter = tabs.find(t => t[0] === tab)[2]
  const filtered = tasks.filter(t => filter(t) && match(t, query)).reverse()
  const busy = tasks.some(tabs[1][2])
  const paused = tasks.some(tabs[2][2])
  const toggleSearch = () => { setSearching(!searching); setQuery('') }
  return <>
    <Composer reset={() => { setTab('all'); setQuery(''); setSearching(false) }} />
    <section className="panel queue">
      <div className="toolbar line">
        <div className="tabs">
          {tabs.map(([id, label, fn]) => {
            const count = tasks.filter(fn).length
            return <button key={id} aria-pressed={tab === id} onClick={() => setTab(id)}>
              {label}{(id === 'all' || !!count) && <b>{count}</b>}
            </button>
          })}
        </div>
        <div className="tool-group">
          <IconButton label="搜索任务" icon={Search} className={searching ? 'chosen' : ''} onClick={toggleSearch} />
          <i />
          <IconButton label={busy || !paused ? '全部暂停' : '全部继续'} icon={busy || !paused ? Pause : Play}
            disabled={!busy && !paused} onClick={() => action(busy ? 'pause' : 'resume', '*')} />
        </div>
      </div>
      {searching && <div className="search"><Search size={16}/><input autoFocus aria-label="搜索任务" value={query}
        placeholder="搜索名称、作者或 JM 号" onChange={e => setQuery(e.target.value)}
        onKeyDown={e => { if (e.key === 'Escape') toggleSearch() }} /><IconButton label="关闭搜索" icon={X} onClick={toggleSearch} /></div>}
      {filtered.length > 0 ? <div className="rows">
        {filtered.map(t => <TaskRow task={t} key={t.key} remove={() => setRemove(t)} />)}
      </div> : query ? <Empty icon={Search} title="没有匹配的任务" detail="换个名称、作者或 JM 号试试" />
        : tab === 'all' ? <Empty title="还没有下载任务" detail="在上方输入 JM 号或作品链接，开始第一次下载">
          <img src={inbox} alt="" draggable="false" />
        </Empty> : <Empty icon={tab === 'done' ? CircleCheck : tab === 'active' ? ArrowDownToLine : ListFilter}
          title={'暂无' + tabs.find(t => t[0] === tab)[1] + '的任务'} detail="切换到全部任务查看其他下载" />}
    </section>
    {remove && <Dialog title="移除下载任务？" onClose={() => setRemove(null)}>
      <p>「{taskTitle(remove)}」将从下载列表和书架移除，已下载的文件会保留在本机。</p>
      <div className="dialog-actions"><button className="secondary" onClick={() => setRemove(null)}>取消</button>
        <button className="primary danger" onClick={() => { action('remove', remove.key); setRemove(null) }}>移除任务</button>
      </div>
    </Dialog>}
  </>
}
