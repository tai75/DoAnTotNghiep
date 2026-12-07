import { useEffect, useRef, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { Button, Modal } from '../../components/ui'
import { cvApi } from './api'
import { BuilderCrumb } from './BuilderChrome'
import { dateLabel, DRAFTS, operationKey, sampleDocument, sectionLabels } from './model'
import { Paper } from './Preview'

const defaults = { fullName: true, headline: true, target: true, summary: true, experience: true, education: true,
  skills: true, projects: true, email: false, phone: false, location: false }
const labels = { ...sectionLabels, fullName: 'Họ và tên', headline: 'Chức danh', email: 'Email', phone: 'Điện thoại', location: 'Địa điểm' }
const contact = ['email', 'phone', 'location']
const base = Object.keys(defaults).filter(key => !contact.includes(key))
const renewCodes = ['PROFILE_PREVIEW_STALE', 'PROFILE_PREVIEW_EXPIRED']
const descriptions = { standard: 'Bố cục một cột, rõ ràng và dễ đọc.', modern: 'Bố cục một cột với điểm nhấn ở đầu CV.' }

function ImportDialog({ template, catalog, onClose, onSubmit, mutation, busy, error, trigger }) {
  const [selection, setSelection] = useState(defaults)
  const [checked, setChecked] = useState(null)
  const [loading, setLoading] = useState(false)
  const [feedback, setFeedback] = useState('')
  const [expired, setExpired] = useState(false)
  const previewCall = useRef(null)
  useEffect(() => () => previewCall.current?.abort(), [])
  useEffect(() => {
    if (!checked) return undefined
    const timer = setTimeout(() => setExpired(true), Math.max(0, Date.parse(checked.expiresAt) - Date.now()))
    return () => clearTimeout(timer)
  }, [checked])

  async function preview(chosen = selection) {
    previewCall.current?.abort()
    const controller = new AbortController()
    previewCall.current = controller
    setLoading(true); setFeedback(''); setChecked(null); setExpired(false)
    try {
      const next = await cvApi.preview(chosen, controller.signal)
      if (!controller.signal.aborted) setChecked(next)
    } catch (err) {
      if (!controller.signal.aborted) setFeedback(err.message)
    } finally {
      if (!controller.signal.aborted) setLoading(false)
    }
  }
  function toggle(key, value) {
    previewCall.current?.abort()
    setLoading(false); setSelection({ ...selection, [key]: value }); setChecked(null); setExpired(false); setFeedback('')
  }
  const refresh = expired || renewCodes.includes(error?.code)
  const options = keys => <div className="cv-import-options">{keys.map(key => <label key={key}>
    <input type="checkbox" checked={selection[key]} disabled={busy || Boolean(mutation)} onChange={e => toggle(key, e.target.checked)} />
    {labels[key]}
  </label>)}</div>
  return <Modal open title="Nhập từ hồ sơ Job Connect" className="cv-dialog cv-import" onClose={onClose}
    returnFocusTo={trigger} dismissOnBackdrop={!busy && !mutation}>
    <div className="cv-import-body" tabIndex={0} aria-label="Nội dung nhập từ hồ sơ">
    <p>Mẫu CV <strong>{template.label}</strong></p>
    <div className="cv-import-fields"><fieldset><legend>Nội dung hồ sơ</legend>{options(base)}</fieldset>
      <fieldset><legend>Thông tin liên hệ</legend><p>Chọn từng thông tin bạn muốn đưa vào CV.</p>{options(contact)}</fieldset></div>
    {feedback && <p className="cv-notice cv-error" role="alert">{feedback}</p>}
    {error && <p className="cv-notice cv-error" role="alert">{error.message}</p>}
    {checked && <div className="cv-import-result" aria-label="Bản xem trước dữ liệu hồ sơ">
      <div><h3>Dữ liệu sẽ được sao chép</h3><p>{expired ? 'Bản xem trước đã hết hạn. Hãy xem lại dữ liệu.' : 'Bản xem trước dùng được đến ' + dateLabel.format(new Date(checked.expiresAt)) + '.'}</p>
        <ul>{checked.documentPreview.sections.filter(section => !section.hidden && Object.values(section.data).some(value => Array.isArray(value) ? value.length : value))
          .map(section => <li key={section.id}>{sectionLabels[section.id]}</li>)}</ul>
        {checked.warnings?.length > 0 && <p>Một số dữ liệu nguồn đã được chuẩn hóa hoặc lược bỏ ({checked.warnings.reduce((n, row) => n + row.count, 0)}).</p>}</div>
      <div className="cv-thumbnail"><Paper document={checked.documentPreview} settings={{ ...catalog.defaults, templateId: template.id }} catalog={catalog} scale={.24} /></div>
    </div>}
    </div>
    <div className="cv-actions cv-dialog-actions">
      <Button variant="secondary" disabled={busy || Boolean(mutation) || loading} onClick={() => preview()}>{loading ? 'Đang tải…' : refresh || checked ? 'Xem lại dữ liệu' : 'Xem trước dữ liệu'}</Button>
      <Button disabled={busy || loading || (!mutation && (!checked || expired))} onClick={() =>
        onSubmit(mutation?.payload || { source: 'PROFILE', name: 'CV từ hồ sơ Job Connect',
          settings: { ...catalog.defaults, templateId: template.id }, selection, importToken: checked.importToken })
          .then(code => { if (renewCodes.includes(code)) preview() })}>
        {busy ? 'Đang tạo…' : mutation ? 'Thử lại tạo bản nháp' : 'Tạo bản nháp'}
      </Button>
    </div>
  </Modal>
}

export default function Gallery({ catalog, quota }) {
  const navigate = useNavigate()
  const [document] = useState(() => sampleDocument(true))
  const [dialog, setDialog] = useState(null)
  const [busy, setBusy] = useState(false)
  const [mutation, setMutation] = useState(null)
  const [error, setError] = useState(null)
  const control = useRef(null)
  const full = quota.used >= quota.limit
  useEffect(() => () => control.current?.abort(), [])

  function open(mode, template, trigger) {
    setError(null); setDialog({ mode, template, trigger })
  }
  function close() {
    if (busy) return
    setDialog(null)
    if (!mutation) setError(null)
  }
  async function create(payload) {
    if (control.current) return undefined
    const item = mutation || { payload, key: operationKey() }
    setMutation(item); setBusy(true); setError(null)
    const controller = new AbortController()
    control.current = controller
    try {
      const ack = await cvApi.create(item.payload, item.key, controller.signal)
      if (ack.operationId !== item.key || !ack.draftId) throw new Error('Chưa xác nhận được bản nháp.')
      if (!controller.signal.aborted) navigate(DRAFTS + '/' + ack.draftId)
    } catch (err) {
      if (controller.signal.aborted) return undefined
      setError(err)
      if ((err.status >= 400 && err.status < 500 && !['CONCURRENT_UPDATE', 'RATE_LIMITED'].includes(err.code))) setMutation(null)
      return err.code
    } finally {
      if (control.current === controller) control.current = null
      if (!controller.signal.aborted) setBusy(false)
    }
  }
  return <>
    <BuilderCrumb current="Thư viện mẫu" />
    <div className="cv-page-heading"><div><h1>Thư viện mẫu CV</h1><p>Chọn một mẫu để bắt đầu tạo CV.</p></div>
      <Link to={DRAFTS} className="ui-button ui-button-secondary">Bản nháp của tôi <span className="cv-counter">{quota.used}/{quota.limit}</span></Link></div>
    {full && <div className="cv-notice" role="status">Bản nháp đã đầy ({quota.used}/{quota.limit}). Xóa một bản nháp để tạo CV mới.</div>}
    {error && !dialog && <div className="cv-notice cv-error" role="alert"><span>{error.message}</span>
      {mutation && <Button variant="secondary" onClick={() => create(mutation.payload)} disabled={busy}>Thử lại</Button>}</div>}
    <div className="cv-gallery">
      {catalog.templates.map(template => <article key={template.id} className="cv-panel cv-template">
        <div className="cv-thumbnail"><Paper document={document} settings={{ ...catalog.defaults, templateId: template.id }}
          catalog={catalog} scale={.286} active={false} /></div>
        <div className="cv-template-text"><h2>{template.label}</h2><p>{descriptions[template.id]}</p></div>
        <div className="cv-actions cv-template-actions">
          <Button variant="ghost" aria-label={'Xem mẫu ' + template.label} onClick={e => open('preview', template, e.currentTarget)}>Xem mẫu</Button>
          <Button disabled={full || busy || Boolean(mutation)} onClick={() => create({ source: 'EMPTY', settings: { ...catalog.defaults, templateId: template.id } })}>Tạo CV trống</Button>
          <Button variant="secondary" disabled={full || busy || Boolean(mutation)} onClick={e => open('import', template, e.currentTarget)}>Nhập từ hồ sơ</Button>
        </div>
      </article>)}
    </div>
    {dialog?.mode === 'preview' && <Modal open title={'Mẫu ' + dialog.template.label} className="cv-dialog cv-sample-dialog" returnFocusTo={dialog.trigger} onClose={close}>
      <div className="cv-thumbnail"><Paper document={document} settings={{ ...catalog.defaults, templateId: dialog.template.id }} catalog={catalog} scale={.48} /></div>
      <p className="cv-template-hint">Dữ liệu minh họa</p>
    </Modal>}
    {dialog?.mode === 'import' && <ImportDialog template={dialog.template} catalog={catalog} trigger={dialog.trigger} onClose={close} onSubmit={create}
      mutation={mutation} busy={busy} error={error} />}
  </>
}
