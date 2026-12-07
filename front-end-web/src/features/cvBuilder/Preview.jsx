import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Button } from '../../components/ui'
import { mainFields, sectionLabels, showMonth, text } from './model'

const WIDTH = 210 * 96 / 25.4
const HEIGHT = 297 * 96 / 25.4
const MARGIN = 16 * 96 / 25.4
const INTERIOR = WIDTH - 2 * MARGIN
const GAP = 16
const COLUMN_GAP = 18
const STRIDE = INTERIOR + COLUMN_GAP
const stroke = ['email', 'phone', 'location']
const join = values => values.filter(Boolean).join(' · ')
const heading = { ...sectionLabels, personal: 'Thông tin cá nhân' }

function rowsFor(section) {
  const { id, data } = section
  if (!data.records) return [text(data.title || data.text)].filter(Boolean).map(body => ({ id, body }))
  const items = data.records.map(row => {
    const dates = [showMonth(row.startMonth || row.issuedMonth), row.current ? 'Hiện tại' : showMonth(row.endMonth)].filter(Boolean).join(' – ')
    const title = text(row[mainFields[id]])
    const meta = join([id === 'experience' && text(row.title), text(row.major), text(row.degree), text(row.issuer), text(row.role), text(row.level), dates])
    const body = [text(row.description), join(row.technologies || []), text(row.link)].filter(Boolean).join('\n')
    return { id: row.id, title, meta, body }
  }).filter(row => row.title || row.meta || row.body)
  if (text(data.note)) items.push({ id: 'education-note', body: text(data.note) })
  return items
}

function PaperFlow({ document }) {
  const personal = document.sections[0].data
  return <div className="cv-paper-flow" style={{ width: INTERIOR, height: HEIGHT - 2 * MARGIN,
    columnWidth: INTERIOR, columnGap: COLUMN_GAP }}>
    <header>
      <h2>{text(personal.fullName) || 'Họ và tên'}</h2>
      {text(personal.headline) && <p>{text(personal.headline)}</p>}
      {stroke.some(key => text(personal[key])) && <p className="cv-paper-meta">{join(stroke.map(key => text(personal[key])))}</p>}
    </header>
    {document.sections.filter(row => row.id !== 'personal' && !row.hidden).map(section => {
      const rows = rowsFor(section)
      return rows.length > 0 && <section key={section.id}>
        <h3>{heading[section.id]}</h3>
        {rows.map(row => <div className="cv-paper-row" key={row.id}>
          {row.title && <strong>{row.title}</strong>}
          {row.meta && <p className="cv-paper-meta">{row.meta}</p>}
          {row.body && <p>{row.body}</p>}
        </div>)}
      </section>
    })}
  </div>
}

export function Paper({ document, settings, catalog, scale = 1, index = 0, show = true, active = true }) {
  const accent = catalog.palettes.find(item => item.id === settings.paletteId)?.color ?? '#1e4f83'
  return <figure className="cv-paper-size" aria-hidden={!active || undefined} style={{ width: WIDTH * scale, height: HEIGHT * scale }}>
    {show && <article className={'cv-paper ' + settings.templateId + ' ' + settings.fontId} style={{
      width: WIDTH, height: HEIGHT, transform: 'scale(' + scale + ')', '--cv-accent': accent
    }}>
      <div className="cv-paper-clip" style={{ inset: MARGIN }}>
        <div style={{ transform: 'translateX(-' + index * STRIDE + 'px)' }}><PaperFlow document={document} /></div>
      </div>
    </article>}
  </figure>
}

export default function Preview({ document, settings, catalog, onSettings }) {
  const viewport = useRef(null)
  const measuring = useRef(null)
  const anchor = useRef(null)
  const currentScale = useRef(1)
  const [metrics, setMetrics] = useState({ width: WIDTH + 32, height: HEIGHT + 32 })
  const [mode, setMode] = useState('width')
  const [manual, setManual] = useState(1)
  const [total, setTotal] = useState(1)
  const [page, setPage] = useState(0)
  const [measured, setMeasured] = useState(null)
  const calculating = measured?.document !== document || measured?.settings !== settings
  const fit = Math.min(1, (metrics.width - 34) / WIDTH)
  const scale = mode === 'manual' ? manual : Math.max(.15, mode === 'width' ? fit : Math.min(fit, (metrics.height - 31) / HEIGHT))
  const step = HEIGHT * scale + GAP
  const accent = catalog.palettes.find(row => row.id === settings.paletteId)?.color || '#1e4f83'

  function remember() {
    const node = viewport.current
    if (!node || anchor.current) return
    anchor.current = { position: node.scrollTop / (HEIGHT * currentScale.current + GAP),
      x: node.scrollLeft / Math.max(1, node.scrollWidth - node.clientWidth) }
  }
  useLayoutEffect(() => {
    const node = viewport.current
    if (!node) return undefined
    const update = () => {
      remember()
      setMetrics({ width: node.clientWidth, height: node.clientHeight })
    }
    update()
    const observer = new ResizeObserver(update)
    observer.observe(node)
    return () => observer.disconnect()
  }, [])
  useLayoutEffect(() => {
    let alive = true
    function measure() {
      const flow = measuring.current?.firstElementChild
      if (!alive || !flow) return
      const count = Math.max(1, Math.ceil((flow.scrollWidth + COLUMN_GAP - 1) / STRIDE))
      setTotal(count)
      setPage(current => Math.min(current, count - 1))
      setMeasured({ document, settings })
    }
    const frame = requestAnimationFrame(measure)
    window.document.fonts?.ready.then(measure)
    return () => { alive = false; cancelAnimationFrame(frame) }
  }, [document, settings, accent])
  useLayoutEffect(() => {
    currentScale.current = scale
    const node = viewport.current
    if (!node || !anchor.current) return
    const { position, x } = anchor.current
    anchor.current = null
    node.scrollTop = position * step
    node.scrollLeft = x * (node.scrollWidth - node.clientWidth)
  }, [scale, step, metrics])
  const figures = useMemo(() => Array.from({ length: total }, (_, index) => index), [total])
  function changeZoom(delta) {
    remember()
    setManual(Math.max(.25, Math.min(1.5, Math.round((scale + delta) * 100) / 100)))
    setMode('manual')
  }
  function go(index) {
    const next = Math.max(0, Math.min(index, total - 1))
    setPage(next)
    viewport.current.scrollTop = next * step
  }
  const select = (label, key, choices) => <label>{label}
    {key === 'paletteId' && <span className="cv-palette-dot" style={{ background: accent }} aria-hidden="true" />}
    <select aria-label={label} value={settings[key]} onChange={e => onSettings(key, e.target.value)}>
    {choices.map(choice => <option key={choice.id} value={choice.id}>{choice.label}</option>)}
  </select></label>
  return <section className="cv-panel cv-preview" aria-label="Xem trước CV">
    <div className="cv-panel-heading"><h2>Xem trước CV</h2><small>A4 · 210 × 297 mm</small></div>
    <div className="cv-toolbar">
      <div className="cv-tools">
        {select('Mẫu', 'templateId', catalog.templates)}
        {select('Màu', 'paletteId', catalog.palettes)}
        {select('Font', 'fontId', catalog.fonts)}
      </div>
      <div className="cv-tools cv-zoom">
        <Button variant="secondary" aria-label="Thu nhỏ" disabled={scale <= .25 && mode === 'manual'} onClick={() => changeZoom(-.1)}>−</Button>
        <span aria-label="Mức thu phóng">{Math.round(scale * 100)}%</span>
        <Button variant="secondary" aria-label="Phóng to" disabled={scale >= 1.5} onClick={() => changeZoom(.1)}>+</Button>
        <div className="cv-fit"><Button variant="secondary" aria-pressed={mode === 'page'} onClick={() => { remember(); setMode('page') }}>Vừa trang</Button>
          <Button variant="secondary" aria-pressed={mode === 'width'} onClick={() => { remember(); setMode('width') }}>Vừa chiều rộng</Button></div>
      </div>
    </div>
    <div className={'cv-measure cv-paper ' + settings.templateId + ' ' + settings.fontId} ref={measuring} aria-hidden="true" style={{ '--cv-accent': accent }}>
      <PaperFlow document={document} />
    </div>
    <div className="cv-preview-scroll" ref={viewport} tabIndex={0} aria-label="Vùng cuộn bản xem trước" onScroll={() => {
      const node = viewport.current
      if (node) setPage(Math.max(0, Math.min(total - 1, Math.floor((node.scrollTop + Math.min(node.clientHeight / 3, step / 3)) / step))))
    }}>
      <div className="cv-paper-stack">
        {figures.map(index => <Paper key={index} index={index} active={page === index} show={Math.abs(page - index) <= 1}
          document={document} settings={settings} catalog={catalog} scale={scale} />)}
      </div>
    </div>
    <div className="cv-preview-footer"><span role="status">{calculating ? 'Đang tính phân trang…' : 'Trang ' + (page + 1) + '/' + total + ' · dự kiến'}</span>
      <span className="cv-preview-hint">Bản xem gần đúng</span>
      <div className="cv-tools"><Button variant="secondary" aria-label="Trang trước" disabled={page === 0} onClick={() => go(page - 1)}><span aria-hidden="true" className="cv-chevron cv-chevron-prev" /></Button>
        <Button variant="secondary" aria-label="Trang sau" disabled={page === total - 1} onClick={() => go(page + 1)}><span aria-hidden="true" className="cv-chevron" /></Button></div>
    </div>
  </section>
}
