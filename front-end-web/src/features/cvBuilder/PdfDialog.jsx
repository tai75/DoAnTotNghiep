import { useEffect, useId, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { Button, Modal } from '../../components/ui'
import { assertSessionContext, candidateApi, captureSessionContext, isCurrentSession } from '../../services/api'
import { cvApi } from './api'
import { dateLabel, operationKey, PROFILE, text } from './model'
import PublishRecoveryPanel from './PublishRecoveryPanel'
import { publishedResumePath, readResumeQuota, validPublishLifecycle } from '../../utils/resumeLibrary'

const active = new Set(['QUEUED', 'RENDERING'])
const definite = error => error.status >= 400 && error.status < 500 &&
  !['RATE_LIMITED', 'CONCURRENT_UPDATE', 'RESOURCE_QUEUE_FULL'].includes(error.code)
const terminalMessages = { FAILED: 'Không thể tạo PDF. Hãy xuất lại.', CANCELLED: 'Đã hủy tạo PDF.', EXPIRED: 'PDF đã hết hạn. Hãy xuất lại.' }
const unusablePdf = {
  ARTIFACT_EXPIRED: terminalMessages.EXPIRED,
  ARTIFACT_CANCELLED: terminalMessages.CANCELLED,
  ARTIFACT_MISSING: 'Tệp PDF không còn sẵn có. Hãy tạo lại PDF.',
  ARTIFACT_INTEGRITY_FAILURE: 'Không xác minh được tệp PDF. Hãy tạo lại PDF.'
}

function pause(ms, signal) {
  return new Promise((resolve, reject) => {
    const finish = () => { signal.removeEventListener('abort', abort); resolve() }
    const timer = setTimeout(finish, ms)
    function abort() { clearTimeout(timer); reject(signal.reason) }
    if (signal.aborted) abort()
    else signal.addEventListener('abort', abort, { once: true })
  })
}
function untilAborted(promise, signal) {
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason)
    if (signal.aborted) abort()
    else signal.addEventListener('abort', abort, { once: true })
    promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort))
  })
}
function delay(retryAfter, backoff) {
  if (/^\d+$/.test(retryAfter || '')) return Math.max(1000, Number(retryAfter) * 1000)
  const when = Date.parse(retryAfter || '')
  return Number.isNaN(when) ? backoff : Math.max(1000, when - Date.now())
}
function fileBase(name) {
  // Publish rejects control characters and path separators in a display filename.
  // oxlint-disable-next-line eslint/no-control-regex
  return text(name?.replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e:/\\]/gu, ' ')) || 'CV'
}

export default function PdfDialog({ request, onClose, saver, draftId, revision, dirty, generationBlocked, onArtifactReady, publishEnabled,
  recovery }) {
  const open = Boolean(request)
  const formId = useId()
  const [artifact, setArtifact] = useState(null)
  const [url, setUrl] = useState('')
  const [status, setStatus] = useState('')
  const [error, setError] = useState('')
  const [pdfError, setPdfError] = useState('')
  const [reloadPdf, setReloadPdf] = useState(0)
  const [quota, setQuota] = useState(null)
  const [quotaError, setQuotaError] = useState(false)
  const [reloadQuota, setReloadQuota] = useState(0)
  const [published, setPublished] = useState(null)
  const recovered = recovery.resolved?.status === 'COMMITTED' && recovery.resolved.artifactId === artifact?.artifactId ?
    recovery.resolved : null
  const [unavailable, setUnavailable] = useState(null)
  const [uploadName, setUploadName] = useState('')
  const [makeDefault, setMakeDefault] = useState(false)
  const [intent, setIntent] = useState('')
  const [exportOp, setExportOp] = useState(null)
  const operation = useRef(null)
  const cancellation = useRef(null)
  const uploadInput = useRef(null)
  const disposable = useRef(null)
  const downloadCleanup = useRef(null)
  const ready = artifact?.status === 'READY' && unavailable?.id !== artifact.artifactId
  const sameArtifact = (published && (!artifact || published.artifactId === artifact.artifactId)) || recovered
  const settledResume = recovered || published
  const publishOp = recovery.operation
  const pendingPublish = Boolean(recovery.pointer)
  const retryAllowed = Boolean(publishOp && !recovery.busy && (recovery.receipt?.canRetry === true ||
    (recovery.receipt?.status === 'UNKNOWN' && recovery.receipt.canFence === true)))
  const old = artifact && (artifact.revision !== revision || dirty)
  const full = quota !== null && quota.activeCount >= quota.activeLimit
  const result = { artifactId: artifact?.artifactId, revision: artifact?.revision }

  useEffect(() => { onArtifactReady(ready) }, [onArtifactReady, ready])
  useEffect(() => () => {
    operation.current?.abort()
    cancellation.current?.abort()
    disposable.current?.abort()
    downloadCleanup.current?.()
  }, [])
  useEffect(() => {
    if (!ready) return undefined
    const id = artifact.artifactId
    const timer = setTimeout(() => setUnavailable({ id, message: terminalMessages.EXPIRED }), Math.max(0, Date.parse(artifact.expiresAt) - Date.now()))
    return () => clearTimeout(timer)
  }, [ready, artifact])
  useEffect(() => {
    if (!open || !ready) return undefined
    const controller = new AbortController()
    const context = captureSessionContext()
    let objectUrl
    cvApi.pdf(artifact.artifactId, 'inline', controller.signal).then(blob => {
      if (controller.signal.aborted || !isCurrentSession(context)) return
      objectUrl = URL.createObjectURL(blob)
      setUrl(objectUrl)
    }).catch(err => {
      if (!controller.signal.aborted && isCurrentSession(context)) {
        if (Object.hasOwn(unusablePdf, err.code)) setUnavailable({ id: artifact.artifactId, message: unusablePdf[err.code] })
        else setPdfError(err.message)
      }
    })
    return () => {
      controller.abort()
      if (objectUrl) URL.revokeObjectURL(objectUrl)
      setUrl('')
    }
  }, [open, ready, artifact, reloadPdf])
  useEffect(() => {
    if (!open || !publishEnabled) return undefined
    const controller = new AbortController()
    const context = captureSessionContext()
    const accepts = () => !controller.signal.aborted && isCurrentSession(context)
    candidateApi.resumeLibrary({ state: 'ACTIVE', limit: 1 }, controller.signal).then(page => {
      const nextQuota = readResumeQuota(page?.quota)
      if (!nextQuota) throw new Error('Chưa xác nhận được số CV đang dùng.')
      if (!accepts()) return
      setQuota(nextQuota)
      setQuotaError(false)
    }).catch(() => { if (accepts()) { setQuota(null); setQuotaError(true) } })
    return () => controller.abort()
  }, [open, publishEnabled, reloadQuota, published])

  function begin(label, budget) {
    const control = new AbortController()
    const context = captureSessionContext()
    const timer = setTimeout(() => control.abort(new Error('Đã hết thời gian chờ. Hãy thử lại thao tác đang có.')), budget)
    operation.current = control
    setError(''); setStatus(label)
    return { control, context, signal: control.signal, finish: () => {
      clearTimeout(timer)
      if (operation.current === control) {
        operation.current = null
        if (control.signal.reason?.name !== 'AbortError') setStatus('')
      }
    } }
  }
  function close() {
    operation.current?.abort()
    operation.current = null
    cancellation.current?.abort()
    cancellation.current = null
    disposable.current?.abort()
    disposable.current = null
    downloadCleanup.current?.()
    setStatus(''); setError(''); setPdfError(''); setIntent(''); setQuota(null); setQuotaError(false)
    if (pendingPublish) recovery.check()
    onClose()
  }
  async function generate(newArtifact = false) {
    if (operation.current || (!exportOp && generationBlocked)) return
    const prior = newArtifact ? null : exportOp
    const job = begin('Đang chuẩn bị PDF…', 85000)
    let item = prior
    try {
      if (!item) {
        const ack = await untilAborted(saver.flush(), job.signal)
        assertSessionContext(job.context, job.signal)
        item = { key: operationKey(), revision: ack }
        setExportOp(item)
        setArtifact(null); setPdfError(''); setUnavailable(null)
      }
      let response = item.id ? await cvApi.exportStatus(item.id, job.signal) :
        await cvApi.export(draftId, item.revision, item.key, job.signal)
      let backoff = 1000
      while (true) {
        assertSessionContext(job.context, job.signal)
        const data = response.data
        if (!data?.artifactId || data.draftId !== draftId || data.revision !== item.revision || data.operationId !== item.key) {
          throw new Error('Chưa xác nhận được PDF của phiên bản này.')
        }
        if (!active.has(data.status) && !(data.status in terminalMessages) && data.status !== 'READY') {
          throw new Error('Chưa xác nhận được trạng thái PDF.')
        }
        if (data.status === 'READY' && (!Number.isInteger(data.pageCount) || !Number.isFinite(Date.parse(data.expiresAt)))) {
          throw new Error('Không thể đọc thông tin tệp PDF.')
        }
        if (!item.id) {
          item = { ...item, id: data.artifactId }
          setExportOp(item)
        }
        if (!active.has(data.status)) {
          setArtifact(data)
          setExportOp(null)
          if (data.status !== 'READY') setError(terminalMessages[data.status] || 'Tạo PDF chưa hoàn tất.')
          break
        }
        setStatus(data.status === 'QUEUED' ? 'Đang chờ tạo PDF…' : 'Đang tạo PDF…')
        setArtifact(data)
        await pause(delay(response.retryAfter, backoff), job.signal)
        assertSessionContext(job.context, job.signal)
        backoff = Math.min(5000, backoff * 2)
        response = await cvApi.exportStatus(item.id, job.signal)
      }
    } catch (err) {
      if (!isCurrentSession(job.context) || job.signal.reason?.name === 'AbortError') return
      if (Object.hasOwn(unusablePdf, err.code) && item?.id) {
        setExportOp(null)
        setArtifact(null)
        setUnavailable({ id: item.id, message: unusablePdf[err.code] })
      } else {
        if (definite(err)) setExportOp(null)
        setError(job.signal.aborted ? job.signal.reason.message : err.message)
      }
    } finally { job.finish() }
  }
  async function cancel() {
    if (!artifact?.artifactId || cancellation.current) return
    const controller = new AbortController()
    const context = captureSessionContext()
    cancellation.current = controller
    try {
      await cvApi.cancel(artifact.artifactId, controller.signal)
      if (controller.signal.aborted || !isCurrentSession(context)) return
      operation.current?.abort()
      operation.current = null
      setExportOp(null)
      setStatus(''); setArtifact({ ...artifact, status: 'CANCELLED' }); setError(terminalMessages.CANCELLED)
    } catch (err) {
      if (!controller.signal.aborted && isCurrentSession(context)) setError(err.message)
    } finally {
      if (cancellation.current === controller) cancellation.current = null
    }
  }
  async function download() {
    if (!ready || disposable.current || status) return
    const controller = new AbortController()
    const context = captureSessionContext()
    disposable.current = controller
    setStatus('Đang tải tệp…'); setError('')
    try {
      const pdf = await cvApi.pdf(artifact.artifactId, 'attachment', controller.signal)
      if (controller.signal.aborted || !isCurrentSession(context)) return
      downloadCleanup.current?.()
      const temporary = URL.createObjectURL(pdf)
      const a = document.createElement('a')
      a.href = temporary
      a.download = 'CV.pdf'
      a.click()
      const timer = setTimeout(release, 1000)
      function release() {
        clearTimeout(timer)
        URL.revokeObjectURL(temporary)
        downloadCleanup.current = null
      }
      downloadCleanup.current = release
    } catch (err) {
      if (controller.signal.aborted || !isCurrentSession(context)) return
      if (Object.hasOwn(unusablePdf, err.code)) setUnavailable({ id: artifact.artifactId, message: unusablePdf[err.code] })
      else setError(err.message)
    } finally {
      if (disposable.current === controller) {
        disposable.current = null
        setStatus('')
      }
    }
  }
  function preparePublish() {
    setUploadName(fileBase(saver.get().form.name))
    setMakeDefault(false); setIntent('publish')
    requestAnimationFrame(() => uploadInput.current?.focus())
  }
  async function publish(event) {
    event.preventDefault()
    if (operation.current || !publishEnabled || (pendingPublish ? !retryAllowed :
      !recovery.canBegin || !ready || sameArtifact || full || quota === null || quotaError || !text(uploadName))) return
    const item = publishOp || { artifactId: result.artifactId, revision: result.revision, key: operationKey(),
      payload: { fileBaseName: text(uploadName), makeDefault } }
    if (!pendingPublish) {
      try { recovery.remember(item) }
      catch { setError('Chưa thể ghi nhận lần lưu trên trình duyệt. Vui lòng thử lại.'); return }
    }
    const job = begin('Đang lưu vào kho CV…', 45000)
    try {
      const response = await cvApi.publish(item.artifactId, item.payload, item.key, recovery.scope, job.signal)
      assertSessionContext(job.context, job.signal)
      if (response.data?.operationId !== item.key) throw new Error('Chưa xác nhận được CV đã lưu.')
      if (response.status === 201 && Number.isSafeInteger(response.data.resumeId) && response.data.resumeId > 0 &&
        validPublishLifecycle(response.data.resumeLifecycle)) {
        if (!recovery.clear(item.key)) return
        setPublished({ artifactId: item.artifactId, resumeId: response.data.resumeId, resumeLifecycle: response.data.resumeLifecycle })
      } else {
        if (response.status !== 202 || response.data.status !== 'PENDING') throw new Error('Chưa xác nhận được CV đã lưu.')
        recovery.check(false, item)
      }
      setIntent('')
    } catch (err) {
      if (!isCurrentSession(job.context) || job.signal.reason?.name === 'AbortError') return
      recovery.check(false, item)
      setIntent('')
      if (err.code === 'RESUME_QUOTA_EXCEEDED') { setQuota(null); setReloadQuota(n => n + 1) }
      if (Object.hasOwn(unusablePdf, err.code)) {
        setUnavailable({ id: item.artifactId, message: unusablePdf[err.code] }); setIntent('')
      } else {
        setError(job.signal.aborted ? job.signal.reason.message : err.code === 'OPERATION_EXPIRED' ?
          'Đã hết thời hạn đối soát lần lưu. Mở kho CV để kiểm tra tệp đã lưu.' : err.message)
      }
    } finally { job.finish() }
  }

  if (!open) return null
  const pendingExport = Boolean(exportOp)
  const showPublishForm = intent === 'publish' || retryAllowed
  return <Modal open className={'cv-dialog cv-pdf-dialog' + (ready && navigator.pdfViewerEnabled !== false ? ' cv-pdf-dialog-preview' : '')}
    title={request.mode === 'publish' ? 'Lưu vào kho CV' : 'Xem và tải PDF'}
    returnFocusTo={request.trigger} onClose={close} dismissOnBackdrop={false}>
    <div className="cv-pdf-body">
    {!artifact && !pendingExport && !pendingPublish && !published && <p>Tạo tệp PDF từ phiên bản bản nháp đã lưu.</p>}
    {publishEnabled && (!status || !pendingPublish) && <PublishRecoveryPanel recovery={recovery} />}
    {status && <p className="cv-notice" role="status">{status}</p>}
    {error && <p className="cv-notice cv-error" role="alert">{error}</p>}
    {unavailable && <p className="cv-notice cv-error" role="alert">{unavailable.message}</p>}
    {artifact && old && <p className="cv-notice" role="status">PDF thuộc phiên bản {artifact.revision}. Bản nháp đã có thay đổi sau lần xuất này.</p>}
    {ready && <>
      <div className="cv-artifact-meta"><span>PDF · Phiên bản {artifact.revision} · {artifact.pageCount} trang</span>
        <span>Có hiệu lực đến {dateLabel.format(new Date(artifact.expiresAt))}</span></div>
      {url ? <>{navigator.pdfViewerEnabled !== false && <iframe className="cv-pdf-frame" title="Tệp PDF đã tạo" src={url + '#navpanes=0'} />}
        <a className="cv-new-tab" href={url} target="_blank" rel="noopener noreferrer">Mở PDF ở thẻ mới</a></> : pdfError ?
        <div className="cv-notice cv-error" role="alert">{pdfError}<Button variant="secondary" onClick={() => { setPdfError(''); setReloadPdf(n => n + 1) }}>Thử mở lại</Button></div> :
        <p role="status">Đang mở tệp PDF…</p>}
    </>}
    {publishEnabled && quota !== null && <div className={'cv-quota' + (full ? ' cv-notice' : '')}>
      <span>{quota.activeCount}/{quota.activeLimit} CV đang dùng. {full && 'Kho đã đầy. Bạn vẫn có thể tải PDF.'}</span>
      {full && <Link to={PROFILE}>Quản lý kho CV</Link>}
    </div>}
    {publishEnabled && quotaError && <div className="cv-notice cv-error" role="alert">Chưa tải được kho CV.
      <Button variant="secondary" onClick={() => setReloadQuota(n => n + 1)}>Thử lại</Button></div>}
    {sameArtifact && <div className="cv-notice cv-success" role="status">
      <span>{settledResume?.resumeDeleted ? 'CV đã được lưu, sau đó đã bị xóa khỏi kho.' :
        settledResume?.resumeLifecycle === 'ARCHIVED' ? 'CV đã lưu nằm trong mục Đã lưu trữ.' : 'Đã lưu PDF vào kho CV.'}</span>
      {settledResume?.resumeId && <Link to={publishedResumePath(settledResume)}>Mở kho CV</Link>}
    </div>}
    {showPublishForm && <form id={formId} className="cv-publish-form" onSubmit={publish}>
      <label className="cv-field">Tên tệp PDF<input ref={uploadInput} required maxLength={240} value={publishOp?.payload.fileBaseName || uploadName}
        disabled={pendingPublish || Boolean(status)} onChange={e => setUploadName(e.target.value)} /></label>
      <label className="cv-check"><input type="checkbox" checked={publishOp?.payload.makeDefault ?? makeDefault}
        disabled={pendingPublish || Boolean(status)} onChange={e => setMakeDefault(e.target.checked)} />Đặt làm CV mặc định</label>
    </form>}
    </div>
    <div className="cv-actions cv-dialog-actions">
      {artifact && active.has(artifact.status) && <Button variant="secondary" onClick={cancel}>Hủy tạo PDF</Button>}
      {pendingExport && !status && <Button onClick={() => generate()}>{artifact?.artifactId ? 'Tiếp tục chờ PDF' : 'Thử lại tạo PDF'}</Button>}
      {!pendingExport && !ready && !status && (!pendingPublish || request.mode === 'download') &&
        <Button disabled={generationBlocked} onClick={() => generate()}>Tạo PDF</Button>}
      {ready && old && !showPublishForm && <Button variant="secondary" disabled={Boolean(status) || generationBlocked} onClick={() => generate(true)}>Tạo PDF mới</Button>}
      {ready && <div className="cv-output"><Button variant="secondary" aria-describedby={formId + '-download'}
        disabled={Boolean(status)} onClick={download}>Tải PDF</Button><small id={formId + '-download'}>Tải tệp về máy</small></div>}
      {ready && !sameArtifact && publishEnabled && !pendingPublish && !showPublishForm && <div className="cv-output">
        <Button aria-describedby={formId + '-publish'} disabled={!recovery.canBegin || full || quota === null || quotaError || Boolean(status)}
          onClick={preparePublish}>Lưu vào kho CV</Button><small id={formId + '-publish'}>Dùng khi ứng tuyển</small>
      </div>}
      {showPublishForm && <>
        {!pendingPublish && <Button variant="secondary" disabled={Boolean(status)} onClick={() => setIntent('')}>Quay lại</Button>}
        <Button type="submit" form={formId} disabled={Boolean(status) || (pendingPublish ? !retryAllowed :
          !recovery.canBegin || full || !ready || !text(uploadName))}>
          {pendingPublish ? 'Thử lại lưu PDF' : 'Lưu PDF phiên bản ' + result.revision}</Button>
      </>}
    </div>
  </Modal>
}
