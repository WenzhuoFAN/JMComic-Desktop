import React, { useEffect, useRef, useState } from 'react'
import { Search, BookOpen, Heart, FolderOpen, FileArchive, History, ArrowLeft, ChevronLeft, ChevronRight, Expand, Shrink } from 'lucide-react'
import { useApp, jm, taskTitle, date, Empty, IconButton, match, Select } from './shared'

const filters = {
  shelf: [BookOpen, '书架还是空的', '下载完成的漫画会自动出现在这里。', t => true],
  favorites: [Heart, '还没有收藏', '点击书架封面上的爱心，将作品加入收藏。', t => t.favorite],
  history: [History, '暂无阅读记录', '打开书架中的漫画，这里会记录你读到的位置。', t => !!t.lastRead],
}

export function Library({ view }) {
  const { tasks, action, read, exportBook, run } = useApp()
  const [query, setQuery] = useState('')
  const [sort, setSort] = useState(view === 'history' ? 'read' : 'added')
  const [icon, title, detail, predicate] = filters[view]
  const books = tasks.filter(t => t.status === 'done' && predicate(t) && match(t, query))
  books.sort((a, b) => sort === 'name' ? taskTitle(a).localeCompare(taskTitle(b), 'zh-CN', { numeric: true })
    : sort === 'added' ? b.finished - a.finished : (b.lastRead || 0) - (a.lastRead || 0))
  return <section className="library">
    <div className="line">
      <div className="search">
        <Search size={17} /><input aria-label="搜索作品" placeholder="搜索名称、作者或 JM 号" value={query} onChange={e => setQuery(e.target.value)} />
      </div>
      <div className="sort"><span>共 {books.length} 部</span>
        <Select label="排序方式" value={sort} onChange={setSort} options={[['added', '最新下载'], ['read', '最近阅读'], ['name', '作品名称']]} />
      </div>
    </div>
    {!books.length && <div className="panel blank">{query ?
      <Empty icon={Search} title="没有找到作品" detail="换个关键词试试" /> : <Empty {...{ icon, title, detail }} />}</div>}
    <div className="shelf">{books.map(item =>
      <article key={item.key}>
        <div className="cover">
          <button className="open-book" aria-label={'阅读 ' + taskTitle(item)} onClick={() => read(item)}>
            <BookOpen size={36} />
            {!item.private && <img src={'jm-page://' + item.key + '/0'} alt="" loading="lazy" onError={e => { e.target.hidden = true }} />}
            <span>{item.lastRead ? '读到第 ' + (item.page + 1) + ' 页' : item.total + ' 页'}</span>
          </button>
          <IconButton icon={Heart} className={item.favorite ? 'favorite' : ''}
            label={item.favorite ? '取消收藏' : '收藏'} onClick={() => action('favorite', item.key)} />
        </div>
        <button className="book-title" title={taskTitle(item)} onClick={() => read(item)}>{taskTitle(item)}</button>
        <div className="book-tools">
          <span title={item.author}>{view === 'history' ? date(item.lastRead) : item.author || ('JM' + item.id)}</span>
          <IconButton icon={FolderOpen} label="打开任务目录" size={16} onClick={() => run(() => jm.open(item.key))} />
          <IconButton icon={FileArchive} label="导出 CBZ" size={16} onClick={() => exportBook(item)} />
        </div>
      </article>
    )}</div>
  </section>
}

export function Reader({ item, chapters, close }) {
  const { action } = useApp()
  const [index, setIndex] = useState(Math.min(chapters.length - 1, item.page))
  const [wide, setWide] = useState(false)
  const [error, setError] = useState(false)
  const area = useRef(null)
  const move = step => setIndex(n => Math.max(0, Math.min(n + step, chapters.length - 1)))
  useEffect(() => {
    area.current.scrollTop = 0
    setError(false)
    action('page', item.key, index)
  }, [index])
  useEffect(() => {
    function keydown(e) {
      if (e.key === 'Escape') return close()
      if (['SELECT', 'INPUT'].includes(e.target.tagName)) return
      if (e.key === 'ArrowRight') move(1)
      if (e.key === 'ArrowLeft') move(-1)
    }
    window.addEventListener('keydown', keydown)
    return () => window.removeEventListener('keydown', keydown)
  }, [])
  const chapterOptions = [...new Set(chapters)].map((id, n) => [id, '第 ' + (n + 1) + ' 章'])
  return <section className="reader" role="dialog" aria-label="漫画阅读器">
    <header>
      <button className="back" onClick={close} autoFocus><ArrowLeft size={18} />返回</button>
      <h3>{taskTitle(item)}</h3>
      <IconButton icon={wide ? Shrink : Expand} label={wide ? '适应页面' : '适应宽度'} onClick={() => setWide(!wide)} />
    </header>
    <div ref={area} className={'canvas' + (wide ? ' wide' : '')} onClick={event => move(event.clientX < innerWidth / 2 ? -1 : 1)}>
      {error ? <p>无法显示此页，请检查本地文件。</p>
        : <img key={index} src={'jm-page://' + item.key + '/' + index} alt={'第 ' + (index + 1) + ' 页'} draggable="false" onError={() => setError(true)} />}
    </div>
    <footer>
      {chapterOptions.length > 1 && <Select value={chapters[index]} label="跳转章节" options={chapterOptions} onChange={value => setIndex(chapters.indexOf(value))} />}
      <IconButton label="上一页" icon={ChevronLeft} onClick={() => move(-1)} disabled={index === 0} />
      <input aria-label="跳转页码" type="range" min={0} max={chapters.length - 1} value={index}
        onChange={e => setIndex(Number(e.target.value))} />
      <span>{index + 1} / {chapters.length}</span>
      <IconButton label="下一页" icon={ChevronRight} onClick={() => move(1)} disabled={index === chapters.length - 1} />
    </footer>
  </section>
}
