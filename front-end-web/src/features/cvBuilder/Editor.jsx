import { useEffect, useRef, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import AppShell from '../../components/AppShell'
import { Button, Modal } from '../../components/ui'
import { BuilderCrumb } from './BuilderChrome'
import { cvApi } from './api'
import { draftSaver } from './autosave'
import { compile, complete, DRAFTS, emptyRecord, emptySection, mainFields, moved, operationKey,
  parseMonth, readiness, schema, sectionLabels, showMonth, text } from './model'
import Preview from './Preview'
import PdfDialog from './PdfDialog'
import PublishRecoveryPanel from './PublishRecoveryPanel'
import { publishEnabled } from './publishRecovery'

const statusText = { saved: 'Đã lưu', dirty: 'Chờ tự động lưu', saving: 'Đang lưu…', invalid: 'Cần kiểm tra nội dung',
  error: 'Chưa lưu được', conflict: 'Bản nháp đã thay đổi' }
const leaveMessage = 'Bạn có thay đổi chưa lưu. Bạn muốn rời trình chỉnh sửa?'
const downloadEnabled = import.meta.env.VITE_CV_BUILDER_EXPORT_ENABLED === 'true'

function useDirtyGuard(saver, dirtyName) {
  useEffect(() => {
    const dirty = () => saver.unsaved() || dirtyName
    function unload(event) {
      if (!dirty()) return
      event.preventDefault()
      event.returnValue = ''
    }
    function link(event) {
      const anchor = event.target instanceof Element && event.target.closest('a[href]')
      if (!dirty() || !anchor || anchor.hasAttribute('download') || anchor.target && anchor.target !== '_self' ||
        event.button !== 0 || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return
      if (anchor.origin === location.origin && anchor.pathname + anchor.search !== location.pathname + location.search && !window.confirm(leaveMessage)) {
        event.preventDefault()
        event.stopPropagation()
      }
    }
    function traverse(event) {
      if (dirty() && event.navigationType === 'traverse' && event.cancelable && !event.hashChange &&
        event.destination.sameDocument && !window.confirm(leaveMessage)) event.preventDefault()
    }
    function submit(event) {
      if (event.target.closest('header') && dirty() && !window.confirm(leaveMessage)) {
        event.preventDefault()
        event.stopPropagation()
      }
    }
    addEventListener('beforeunload', unload)
    document.addEventListener('click', link, true)
    document.addEventListener('submit', submit, true)
    window.navigation?.addEventListener('navigate', traverse)
    return () => {
      removeEventListener('beforeunload', unload)
      document.removeEventListener('click', link, true)
      document.removeEventListener('submit', submit, true)
      window.navigation?.removeEventListener('navigate', traverse)
    }
  }, [saver, dirtyName])
}

function MonthField({ id, spec, value, invalid, disabled, onChange }) {
  return <div className="cv-field"><label htmlFor={id}>{spec.label}</label>
    <input id={id} value={value} placeholder="MM/YYYY" maxLength={7} disabled={disabled}
      aria-invalid={invalid || undefined} aria-describedby={invalid ? id + '-error' : undefined} onChange={e => onChange(e.target.value)} />
    {invalid && <small id={id + '-error'}>Nhập tháng theo định dạng MM/YYYY.</small>}
  </div>
}

function Fields({ section, record, months, onChange }) {
  const source = record || section.data
  const scope = section.id + '|' + (record?.id || '') + '|'
  const periodError = source.startMonth && source.endMonth && source.startMonth > source.endMonth
  return <div className="cv-fields">
    {Object.entries(schema[section.id]).map(([key, spec]) => {
      const id = 'cv-field-' + scope.replaceAll('|', '-') + key
      if (spec.month) return <MonthField key={key} id={id} spec={spec} disabled={key === 'endMonth' && source.current}
        invalid={Object.hasOwn(months, scope + key)} value={months[scope + key] ?? showMonth(source[key])} onChange={value => onChange(key, value, 'month')} />
      if (spec.boolean) return <label className="cv-check" key={key}><input type="checkbox" checked={source[key]}
        onChange={e => onChange(key, e.target.checked, 'boolean')} />{spec.label}</label>
      const shared = { id, value: spec.array ? source[key].join(',') : source[key] ?? '',
        ...(spec.array && { 'aria-describedby': id + '-hint' }),
        onChange: e => onChange(key, spec.array ? e.target.value.split(',') : e.target.value) }
      const wide = spec.cap === 3000 || spec.array || ['company', 'title', 'headline', 'school', 'major', 'link', 'organization'].includes(key)
      return <div key={key} className={'cv-field' + (wide ? ' cv-field-wide' : '')}><label htmlFor={id}>{spec.label}</label>
        {spec.cap === 3000 ? <textarea {...shared} maxLength={2 * spec.cap} rows={4} /> :
          <input {...shared} maxLength={2 * (spec.cap || 1200) + (spec.array ? 11 : 0)} autoComplete="off" />}
        {spec.array && <small id={id + '-hint'}>Phân cách các tên bằng dấu phẩy.</small>}
      </div>
    })}
    {periodError && <p className="cv-field-error cv-field-wide">Tháng kết thúc phải từ tháng bắt đầu trở đi để tạo PDF.</p>}
  </div>
}

export default function Editor({ draft, catalog, user, logout, publishRecovery }) {
  const navigate = useNavigate()
  const [, invalidate] = useState(0)
  const [saver] = useState(() => draftSaver(draft, (payload, key, signal) => cvApi.patch(draft.id, payload, key, signal),
    { onState: () => invalidate(n => n + 1) }))
  const drag = useRef(null)
  const nameInput = useRef(null)
  const nameButton = useRef(null)
  const [opened, setOpened] = useState({ personal: true })
  const [nameEdit, setNameEdit] = useState(null)
  const [adding, setAdding] = useState('')
  const [dialog, setDialog] = useState(null)
  const [pdf, setPdf] = useState(null)
  const [retainedPdf, setRetainedPdf] = useState(false)
  const [announcement, setAnnouncement] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [copy, setCopy] = useState(null)
  const controller = useRef(null)
  const state = saver.get()
  const { form, revision, status } = state
  const sections = form.document.sections
  const missing = Object.keys(schema).filter(id => !sections.some(row => row.id === id))
  const visible = sections.filter(row => !row.hidden)
  const completed = visible.filter(complete).length
  const notReady = readiness(form.document) || (Object.keys(form.months).length ? 'Hãy sửa các tháng chưa hợp lệ.' : '')
  const dirtyName = nameEdit !== null && nameEdit !== form.name
  const validName = Boolean(text(nameEdit)) && [...(text(nameEdit) || '')].length <= 120
  useDirtyGuard(saver, dirtyName)
  useEffect(() => {
    saver.resume()
    return () => { saver.stop(); controller.current?.abort() }
  }, [saver])

  function updateSections(updater, clean) {
    saver.edit(current => ({ ...current, document: { ...current.document, sections: updater(current.document.sections) },
      months: clean ? Object.fromEntries(Object.entries(current.months).filter(([key]) => !key.startsWith(clean))) : current.months }))
  }
  function changeSection(id, updater) {
    updateSections(rows => rows.map(row => row.id === id ? updater(row) : row))
  }
  function changeField(id, record, key, value, kind) {
    saver.edit(current => {
      const months = { ...current.months }
      const scope = id + '|' + (record || '') + '|'
      const canonical = kind === 'month' ? parseMonth(value) : value
      if (canonical === undefined) return { ...current, months: { ...months, [scope + key]: value } }
      delete months[scope + key]
      if (kind === 'boolean' && key === 'current' && value) delete months[scope + 'endMonth']
      const apply = data => ({ ...data, [key]: canonical, ...(key === 'current' && value && { endMonth: null }) })
      return { ...current, months, document: { ...current.document, sections: current.document.sections.map(section => section.id !== id ? section :
        { ...section, data: record ? { ...section.data, records: section.data.records.map(row => row.id === record ? apply(row) : row) } : apply(section.data) }) } }
    })
  }
  function moveSection(id, to, focus) {
    const from = sections.findIndex(row => row.id === id)
    const next = moved(sections, from, to, 1)
    if (next === sections) return
    updateSections(() => next)
    setAnnouncement(sectionLabels[id] + ' đã chuyển đến vị trí ' + (to + 1) + '.')
    if (focus) requestAnimationFrame(() => (focus.isConnected && !focus.disabled ? focus : document.getElementById('cv-section-' + id))?.focus())
  }
  function moveRecord(section, id, to, focus) {
    const from = section.data.records.findIndex(row => row.id === id)
    const next = moved(section.data.records, from, to)
    if (next === section.data.records) return
    changeSection(section.id, row => ({ ...row, data: { ...row.data, records: next } }))
    setAnnouncement('Bản ghi đã chuyển đến vị trí ' + (to + 1) + ' trong mục ' + sectionLabels[section.id] + '.')
    if (focus) requestAnimationFrame(() => (focus.isConnected && !focus.disabled ? focus : document.getElementById('cv-record-' + id))?.focus())
  }
  function dragStart(event, item) {
    drag.current = item
    event.dataTransfer.effectAllowed = 'move'
    event.dataTransfer.setData('text/plain', item.id)
  }
  function allowDrop(event, type, section) {
    if (drag.current?.type !== type || (section && drag.current.section !== section)) return false
    event.preventDefault()
    event.stopPropagation()
    return true
  }
  function addSection() {
    if (!missing.includes(adding)) return
    updateSections(rows => [...rows, emptySection(adding)])
    setOpened({ ...opened, [adding]: true })
    const id = adding
    setAdding('')
    requestAnimationFrame(() => document.getElementById('cv-section-' + id)?.focus())
  }
  function addRecord(section) {
    const record = emptyRecord(section.id)
    changeSection(section.id, row => ({ ...row, data: { ...row.data, records: [...row.data.records, record] } }))
    requestAnimationFrame(() => document.getElementById('cv-record-' + record.id)?.focus())
  }
  function remove() {
    const { section, record } = dialog
    updateSections(rows => record ? rows.map(row => row.id !== section ? row : {
      ...row, data: { ...row.data, records: row.data.records.filter(item => item.id !== record) }
    }) : rows.filter(row => row.id !== section), section + '|' + (record ? record + '|' : ''))
    setAnnouncement(record ? 'Đã xóa bản ghi.' : 'Đã xóa mục ' + sectionLabels[section] + '.')
    setDialog(null)
    requestAnimationFrame(() => (document.getElementById('cv-section-' + section) || document.getElementById('cv-editor-heading'))?.focus())
  }
  function openDialog(item) {
    setError(''); setDialog(item)
  }
  async function resolve(useCopy) {
    if (controller.current) return
    const task = new AbortController()
    controller.current = task
    setBusy(true); setError('')
    try {
      if (useCopy) {
        let item = copy
        if (!item) {
          const payload = compile(saver.get().form)
          payload.name = [...payload.name].slice(0, 109).join('') + ' (bản sao)'
          item = { payload: { source: 'COPY', ...payload }, key: operationKey() }
          setCopy(item)
        }
        const ack = await cvApi.create(item.payload, item.key, task.signal)
        if (!ack.draftId || ack.operationId !== item.key) throw new Error('Chưa xác nhận được bản sao.')
        if (!task.signal.aborted) navigate(DRAFTS + '/' + ack.draftId, { replace: true })
      } else {
        const latest = await cvApi.read(draft.id, task.signal)
        if (!task.signal.aborted) {
          saver.replace(latest)
          setOpened({ personal: true }); setDialog(null); setCopy(null)
        }
      }
    } catch (err) {
      if (task.signal.aborted) return
      if (err.status >= 400 && err.status < 500 && !['CONCURRENT_UPDATE', 'RATE_LIMITED'].includes(err.code)) setCopy(null)
      setError(err.message)
    } finally {
      if (controller.current === task) controller.current = null
      if (!task.signal.aborted) setBusy(false)
    }
  }
  const settings = (key, value) => saver.edit(current => ({ ...current, settings: { ...current.settings, [key]: value } }))
  const logoutGuarded = () => { if ((!saver.unsaved() && !dirtyName) || window.confirm(leaveMessage)) return logout() }
  const openPdf = (mode, trigger) => setPdf({ mode, trigger })
  function toggleName() {
    setNameEdit(form.name)
    requestAnimationFrame(() => { nameInput.current?.focus(); nameInput.current?.select() })
  }
  function closeName() {
    setNameEdit(null)
    requestAnimationFrame(() => nameButton.current?.focus())
  }
  function saveName(event) {
    event.preventDefault()
    if (!validName) return
    const name = text(nameEdit)
    saver.edit(current => current.name === name ? current : { ...current, name })
    closeName()
  }
  return <AppShell user={user} logout={logoutGuarded}>
    <main className="cv-main cv-editor-main" id="main-content">
      <BuilderCrumb current="Chỉnh sửa CV" />
      <div className="cv-page-heading cv-editor-heading">
        <div className="cv-name-row">
          <h1 id="cv-editor-heading" title={form.name} tabIndex={-1} className={nameEdit !== null ? 'cv-sr' : ''}>{form.name || 'CV chưa đặt tên'}</h1>
          {nameEdit !== null ? <form className="cv-rename" onSubmit={saveName} onKeyDown={e => {
            if (e.key === 'Escape') { e.preventDefault(); closeName() }
          }}>
            <label className="cv-name-field"><span className="cv-sr">Tên bản nháp</span><input ref={nameInput} maxLength={240} value={nameEdit}
              aria-invalid={!validName || undefined} aria-describedby={!validName ? 'cv-name-error' : undefined}
              onChange={e => setNameEdit(e.target.value)} /></label>
            <Button type="submit" disabled={!validName}>Lưu tên</Button><Button variant="secondary" onClick={closeName}>Hủy</Button>
            {!validName && <small id="cv-name-error">Nhập tên từ 1 đến 120 ký tự.</small>}
          </form> : <Button ref={nameButton} variant="secondary" className="cv-name-button" aria-label="Đổi tên bản nháp" onClick={toggleName}>✎</Button>}
        </div>
      <div className="cv-output-group">
        <span className={'cv-save-state cv-save-' + status} role="status">{statusText[status]}</span>
        <div className="cv-output"><Button variant="secondary" disabled={!downloadEnabled || (!retainedPdf && (Boolean(notReady) || status === 'conflict'))}
          onClick={e => openPdf('download', e.currentTarget)}><span aria-hidden="true">↓</span> Tải PDF</Button><small>Tải tệp về máy</small></div>
        <div className="cv-output"><Button disabled={!publishEnabled || (!publishRecovery.pointer &&
          (!publishRecovery.canBegin || (!retainedPdf && Boolean(notReady)) || status === 'conflict'))}
          onClick={e => openPdf('publish', e.currentTarget)}><span aria-hidden="true">▣</span> {publishRecovery.pointer ? 'Đối soát lần lưu' : 'Lưu vào kho CV'}</Button><small>Dùng khi ứng tuyển</small></div>
      </div></div>
      {status === 'conflict' && <div className="cv-notice cv-conflict" role="alert">
        <span>Bản nháp đã thay đổi ở nơi khác. Chọn bản đã lưu hoặc giữ nội dung của bạn trong một bản sao.</span>
        <Button variant="secondary" onClick={e => openDialog({ mode: 'conflict', trigger: e.currentTarget })}>Xử lý xung đột</Button>
      </div>}
      {['error', 'invalid'].includes(status) && <div className="cv-notice cv-error" role="alert"><span>{state.error?.message}</span>
        {status === 'error' && <Button variant="secondary" onClick={() => saver.retry().catch(() => {})}>Thử lại</Button>}</div>}
      {publishEnabled && !pdf && <PublishRecoveryPanel recovery={publishRecovery} />}
      <div className="cv-workspace">
        <section className="cv-panel cv-editor" aria-label="Chỉnh nội dung">
          <div className="cv-panel-heading"><h2>Nội dung CV</h2></div>
          <div className="cv-completion"><span><strong>{completed}/{visible.length}</strong> mục hiển thị đã điền</span>
            <progress className="cv-progress" max={visible.length} value={completed} aria-label="Độ hoàn thiện CV" />
            <p className="cv-output-hint">{notReady || (downloadEnabled ? 'Đủ điều kiện xuất PDF.' : 'Tạo PDF hiện chưa được mở.')}</p>
          </div>
          <div className="cv-editor-scroll" tabIndex={0} aria-label="Vùng cuộn nội dung">
            {sections.map((section, index) => {
              const id = section.id
              const label = sectionLabels[id]
              const records = section.data.records
              return <section className={'cv-section' + (opened[id] ? ' cv-section-open' : '')} key={id}
                onDragOver={event => { if (id !== 'personal') allowDrop(event, 'section') }}
                onDrop={event => { if (id !== 'personal' && allowDrop(event, 'section') && drag.current) {
                  moveSection(drag.current.id, index); drag.current = null
                } }}>
                <div className="cv-section-heading"><h3>
                  <button id={'cv-section-' + id} type="button" aria-expanded={Boolean(opened[id])} aria-controls={'cv-content-' + id}
                    onClick={() => setOpened({ ...opened, [id]: !opened[id] })}>
                    <span aria-hidden="true" className="cv-chevron" />{label}
                    <small className={complete(section) && !section.hidden ? 'cv-section-complete' : ''}>{section.hidden ? 'Đã ẩn' : complete(section) ? 'Đã điền' : 'Chưa có nội dung'}</small>
                  </button>
                </h3></div>
                <div className="cv-section-body" id={'cv-content-' + id} hidden={!opened[id]}>
                  {id === 'personal' && <p className="cv-subtext">Mục này luôn đứng đầu CV.</p>}
                  {(id !== 'personal' || records) && <div className="cv-section-actions">
                    {records && <Button disabled={records.length >= 20} onClick={() => addRecord(section)}>+ Thêm bản ghi</Button>}
                    {id !== 'personal' && <>
                      <span className="cv-drag" draggable onDragStart={e => dragStart(e, { type: 'section', id })} onDragEnd={() => { drag.current = null }}
                        title="Kéo để đổi thứ tự mục" aria-hidden="true">⠿</span>
                      <Button variant="secondary" disabled={index <= 1} onClick={e => moveSection(id, index - 1, e.currentTarget)}>Lên</Button>
                      <Button variant="secondary" disabled={index === sections.length - 1} onClick={e => moveSection(id, index + 1, e.currentTarget)}>Xuống</Button>
                      <Button variant="secondary" onClick={() => changeSection(id, row => ({ ...row, hidden: !row.hidden }))}>{section.hidden ? 'Hiện mục' : 'Ẩn mục'}</Button>
                      <Button variant="danger-soft" onClick={e => openDialog({ mode: 'remove', section: id, trigger: e.currentTarget })}>Xóa mục</Button>
                    </>}
                  </div>}
                  {records ? <>
                    {id === 'education' && <label className="cv-field">Học vấn tổng quan<input maxLength={510} value={section.data.note ?? ''}
                      onChange={e => changeField(id, null, 'note', e.target.value)} /></label>}
                    {!records.length && <p className="cv-subtext">Chưa có bản ghi.</p>}
                    {records.map((row, at) => <article className="cv-record" key={row.id}
                      onDragOver={event => allowDrop(event, 'record', id)}
                      onDrop={event => { if (allowDrop(event, 'record', id) && drag.current) { moveRecord(section, drag.current.id, at); drag.current = null } }}>
                      <div className="cv-record-heading"><h4 id={'cv-record-' + row.id} tabIndex={-1}>{text(row[mainFields[id]]) || 'Bản ghi ' + (at + 1)}</h4>
                        <div className="cv-section-actions"><span className="cv-drag" draggable title="Kéo để đổi thứ tự bản ghi" aria-hidden="true"
                          onDragStart={e => dragStart(e, { type: 'record', id: row.id, section: id })} onDragEnd={() => { drag.current = null }}>⠿</span>
                          <Button variant="secondary" aria-label={'Đưa bản ghi ' + (at + 1) + ' lên'} disabled={at === 0} onClick={e => moveRecord(section, row.id, at - 1, e.currentTarget)}>↑</Button>
                          <Button variant="secondary" aria-label={'Đưa bản ghi ' + (at + 1) + ' xuống'} disabled={at === records.length - 1} onClick={e => moveRecord(section, row.id, at + 1, e.currentTarget)}>↓</Button>
                        </div>
                        <Button className="cv-record-remove" variant="danger-soft" onClick={e => openDialog({ mode: 'remove', section: id, record: row.id, trigger: e.currentTarget })}>Xóa bản ghi</Button>
                      </div>
                      <Fields section={section} record={row} months={form.months} onChange={(key, value, kind) => changeField(id, row.id, key, value, kind)} />
                    </article>)}
                  </> : <Fields section={section} months={form.months} onChange={(key, value, kind) => changeField(id, null, key, value, kind)} />}
                </div>
              </section>
            })}
            {missing.length > 0 && <div className="cv-add"><div className="cv-field"><label htmlFor="cv-add-section">Thêm mục</label>
              <select id="cv-add-section" value={adding} onChange={e => setAdding(e.target.value)}>
                <option value="">Chọn nội dung</option>{missing.map(id => <option key={id} value={id}>{sectionLabels[id]}</option>)}</select></div>
              <Button disabled={!adding} onClick={addSection}>Thêm mục</Button></div>}
          </div>
          <div className="cv-sr" role="status" aria-atomic="true">{announcement}</div>
        </section>
        <Preview document={form.document} settings={form.settings} catalog={catalog} onSettings={settings} />
      </div>
      <PdfDialog request={pdf} onClose={() => setPdf(null)} saver={saver} draftId={draft.id} revision={revision} dirty={saver.unsaved()}
        recovery={publishRecovery}
        generationBlocked={Boolean(notReady) || status === 'conflict'} onArtifactReady={setRetainedPdf} publishEnabled={publishEnabled} />
      {dialog && <Modal open className={'cv-dialog' + (dialog.mode === 'conflict' ? ' cv-conflict-dialog' : '')} title={dialog.mode === 'remove' ? 'Xác nhận xóa' : 'Bản nháp đã thay đổi'}
        returnFocusTo={dialog.trigger} onClose={() => { if (!busy) setDialog(null) }}>
        {dialog.mode === 'remove' ? <><p>{dialog.record ? 'Xóa bản ghi này khỏi CV?' : 'Xóa mục “' + sectionLabels[dialog.section] + '” và nội dung của mục?'}</p>
          <div className="cv-actions cv-dialog-actions"><Button variant="secondary" onClick={() => setDialog(null)}>Giữ lại</Button><Button variant="danger" onClick={remove}>Xóa</Button></div></> :
          <><p>Dùng bản đã lưu để thay nội dung hiện tại hoặc tạo bản sao với các chỉnh sửa trên máy này.</p>
            {error && <p className="cv-notice cv-error" role="alert">{error}</p>}
            <div className="cv-actions cv-dialog-actions"><Button variant="secondary" disabled={busy || Boolean(copy)} onClick={() => resolve(false)}>Dùng bản đã lưu</Button>
              <Button disabled={busy} onClick={() => resolve(true)}>{busy ? 'Đang xử lý…' : copy ? 'Thử lại lưu bản sao' : 'Lưu bản sao'}</Button></div></>}
      </Modal>}
      <Link className="cv-back-link" to={DRAFTS}>Quay về bản nháp</Link>
    </main>
  </AppShell>
}
