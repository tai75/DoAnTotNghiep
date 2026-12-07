import { useId, useRef, useState } from 'react'
import CompanyLogo from './CompanyLogo'
import VerificationLicenseDownload from './VerificationLicenseDownload'
import { Badge, Button, ErrorState, Input } from './ui'
import { recruiterApi } from '../services/api'
import { formatCompanySize } from '../utils/formatBusinessNumber'
import './recruiter-company.css'

const statusLabels = { UNVERIFIED: 'Chưa xác minh', PENDING: 'Đang chờ duyệt', VERIFIED: 'Đã xác minh', REJECTED: 'Xác minh bị từ chối' }
const statusTones = { UNVERIFIED: 'default', PENDING: 'warning', VERIFIED: 'success', REJECTED: 'danger' }

function VerifiedLegalRequestForm({ state, onSubmit, busy }) {
  const [kind, setKind] = useState('')
  const [fileError, setFileError] = useState('')
  const requestKey = useRef(null)
  const headingId = useId()
  const title = kind === 'NAME_CHANGE' ? 'Đề nghị đổi tên đã xác minh' : 'Bổ sung hồ sơ pháp lý'
  if (state.pending) return <p role="status">Yêu cầu cập nhật hồ sơ pháp lý đang chờ duyệt.</p>
  if (!kind) return <div className="company-legal-actions">
    {(state.missingTaxCode || state.missingAddress || state.missingLicense) &&
      <Button variant="secondary" disabled={busy} onClick={() => setKind('SUPPLEMENT')}>Bổ sung hồ sơ pháp lý</Button>}
    <Button variant="outline" disabled={busy} onClick={() => setKind('NAME_CHANGE')}>Đề nghị đổi tên đã xác minh</Button>
  </div>

  async function submit(event) {
    event.preventDefault()
    const data = new FormData(event.currentTarget)
    const file = data.get('legalDocument')
    if (!file?.size || !/\.pdf$/i.test(file.name) || file.size > 5 * 1024 * 1024) {
      setFileError('Chọn tệp PDF có nội dung và dung lượng tối đa 5 MB.')
      return
    }
    data.delete('legalDocument')
    const proposal = { kind, ...Object.fromEntries(data) }
    requestKey.current ??= crypto.randomUUID()
    if (await onSubmit({ file, requestKey: requestKey.current, proposal })) {
      requestKey.current = null
      setKind('')
    }
  }

  return <form className="ui-form company-legal-form" aria-labelledby={headingId} onSubmit={submit}
    onChange={() => { requestKey.current = null; setFileError('') }}>
    <h3 id={headingId}>{title}</h3>
    <fieldset disabled={busy}>
      {kind === 'NAME_CHANGE' && <Input label="Tên doanh nghiệp đề nghị" name="name" required minLength={2} maxLength={180} />}
      {state.missingTaxCode && <Input label="Mã số thuế" name="taxCode" required maxLength={14}
        pattern="[0-9]{10}(-[0-9]{3})?" hint="10 chữ số, có thể kèm hậu tố chi nhánh." />}
      {state.missingAddress && <Input label="Địa chỉ pháp lý" name="address" required maxLength={255} />}
      <Input label="Giấy phép kinh doanh (PDF)" name="legalDocument" type="file" required accept=".pdf,application/pdf"
        hint="Dung lượng tối đa 5 MB. Thông tin có hiệu lực sau khi quản trị viên duyệt." error={fileError} />
      <div className="company-legal-actions">
        <Button variant="outline" onClick={() => { requestKey.current = null; setFileError(''); setKind('') }}>Hủy</Button>
        <Button type="submit">Gửi yêu cầu</Button>
      </div>
    </fieldset>
  </form>
}

export default function RecruiterCompanyPanel({ company, statusAvailable, requests, editing, onEdit, onSave, onRefresh, onRequestVerification, onUploadLogo, saving, requesting, refreshing, refreshError, websiteError, onWebsiteChange, onWebsiteBlur, taxCodeError, onTaxCodeChange, feedback, assetUrl }) {
  const [uploading, setUploading] = useState(false)
  const [licenseDraft, setLicenseDraft] = useState(null)
  const [licenseError, setLicenseError] = useState('')
  const requestWithoutLicense = useRef(null)
  const verificationHelpId = useId()
  if (!company) return <section className="recruiter-card"><ErrorState title="Chưa tải được hồ sơ doanh nghiệp" description={refreshError} onRetry={refreshing ? undefined : onRefresh} />{refreshing && <p role="status">Đang tải lại…</p>}</section>

  const status = statusAvailable ? company.verificationStatus : null
  const pending = status === 'PENDING'
  const canEdit = statusAvailable && company.status === 'ACTIVE' && !pending
  const isEditing = editing && canEdit
  const identityLocked = status === 'VERIFIED'
  const identityMode = identityLocked ? 'verified' : 'editable'
  const missingProfileFields = [
    !company.name?.trim() && 'Tên doanh nghiệp',
    !company.address?.trim() && 'Địa chỉ doanh nghiệp',
    !company.taxCode?.trim() && 'Mã số thuế',
  ].filter(Boolean)
  const hasRecommendedProfile = missingProfileFields.length === 0
  const latest = requests[0]
  const needsInitialVerification = ['UNVERIFIED', 'REJECTED'].includes(status)
  const canAttachLicense = canEdit && needsInitialVerification
  const selectedLicense = canAttachLicense && licenseDraft?.companyId === company.id &&
    licenseDraft.version === company.verificationVersion ? licenseDraft : null
  const missingRequirements = [...missingProfileFields]
  if (!selectedLicense) missingRequirements.push('Giấy phép kinh doanh (PDF)')
  const showMissingRequirements = needsInitialVerification && missingRequirements.length > 0
  const canRequestVerification = canAttachLicense && Boolean(company.name?.trim()) && !licenseError &&
    !isEditing && !requesting && !refreshing && !saving && !uploading
  let verificationHelp = 'Chưa có hướng dẫn xác minh cho trạng thái hiện tại.'
  if (!statusAvailable) verificationHelp = 'Tải lại hồ sơ để kiểm tra trạng thái xác minh.'
  else if (company.status !== 'ACTIVE') verificationHelp = 'Doanh nghiệp đang bị đình chỉ hoạt động.'
  else if (pending) verificationHelp = 'Hồ sơ đang được quản trị viên xét duyệt. Trong thời gian này bạn chưa thể chỉnh sửa.'
  else if (status === 'VERIFIED') verificationHelp = 'Doanh nghiệp đã được xác minh.'
  else if (needsInitialVerification) {
    if (isEditing) verificationHelp = 'Lưu hồ sơ trước khi gửi yêu cầu xác minh.'
    else if (status === 'REJECTED') verificationHelp = 'Kiểm tra lý do từ chối và cập nhật hồ sơ trước khi gửi lại yêu cầu.'
    else verificationHelp = 'Bạn có thể gửi yêu cầu xác minh sau khi kiểm tra thông tin đã lưu.'
  }

  function selectLicense(event) {
    const file = event.currentTarget.files?.[0]
    event.currentTarget.value = ''
    if (!file) return
    setLicenseError('')
    if (!/\.pdf$/i.test(file.name) || !file.size || file.size > 5 * 1024 * 1024) {
      setLicenseDraft(null)
      setLicenseError('Chọn tệp PDF có nội dung và dung lượng tối đa 5 MB.')
      return
    }
    setLicenseDraft({ file, companyId: company.id, version: company.verificationVersion, requestKey: crypto.randomUUID() })
  }

  async function submitInitialVerification() {
    if (!canRequestVerification) return
    let submission = selectedLicense
    if (!submission) {
      const key = `${company.id}:${company.verificationVersion}`
      if (requestWithoutLicense.current?.key !== key) {
        requestWithoutLicense.current = { key, requestKey: crypto.randomUUID() }
      }
      submission = requestWithoutLicense.current
    }
    if (await onRequestVerification(submission)) setLicenseDraft(null)
  }

  return <section className="recruiter-card recruiter-company-panel">
    <div className="company-panel-heading">
      <div><h2>Thông tin doanh nghiệp</h2><p>Thông tin đã lưu và trạng thái xác minh là hai bước riêng.</p></div>
      <Button variant="secondary" onClick={onRefresh} disabled={refreshing || saving || requesting || uploading}>
        {refreshing ? 'Đang tải lại…' : 'Tải lại hồ sơ và trạng thái'}
      </Button>
    </div>
    <ol className="company-progress" aria-label="Tiến trình hồ sơ doanh nghiệp">
      <li className={hasRecommendedProfile || ['PENDING', 'VERIFIED'].includes(status) ? 'done' : 'current'}><span>1</span><div><strong>Hoàn thiện thông tin</strong><small>{hasRecommendedProfile ? 'Đã có tên, địa chỉ và mã số thuế' : ['PENDING', 'VERIFIED'].includes(status) ? 'Thông tin đã gửi' : 'Khuyến nghị bổ sung địa chỉ và mã số thuế'}</small></div></li>
      <li className={['PENDING', 'VERIFIED'].includes(status) ? 'done' : 'current'}><span>2</span><div><strong>Gửi yêu cầu xác minh</strong><small>{!statusAvailable ? 'Chưa rõ' : ['PENDING', 'VERIFIED'].includes(status) ? 'Đã gửi' : 'Chưa gửi'}</small></div></li>
      <li className={status === 'VERIFIED' ? 'done' : pending ? 'current' : ''}><span>3</span><div><strong>Nhận kết quả</strong><small>{statusLabels[status] || 'Chưa rõ'}</small></div></li>
    </ol>
    {refreshError && <p className="company-save-feedback error" role="alert">{refreshError}</p>}
    {['REJECTED', 'VERIFIED'].includes(status) && latest?.status === 'REJECTED' && latest.rejectionReason && <p className="board-message error" role="alert">Lý do từ chối: {latest.rejectionReason}</p>}
    {feedback && !refreshError && <p className={`company-save-feedback ${feedback.type}`} role={feedback.type === 'error' ? 'alert' : 'status'}>{feedback.text}</p>}
    <div className="company-panel-layout">
      <div className="company-panel-main">
        {!isEditing ? <div className="recruiter-company-view">
          <div className="company-identity"><div className="company-identity-logo"><CompanyLogo company={company} assetUrl={assetUrl} className="company-profile-image" decorative /></div><div><p className="eyebrow">THÔNG TIN ĐÃ LƯU</p><h3>{company.name || 'Chưa cập nhật tên công ty'}</h3><p>{[company.industry, company.address].filter(Boolean).join(' · ') || 'Bổ sung ngành và địa chỉ doanh nghiệp'}</p></div>{canEdit && <Button variant="secondary" onClick={() => onEdit(true)}>Chỉnh sửa hồ sơ</Button>}</div>
          <div className="company-info-groups"><section><h3>Thông tin doanh nghiệp</h3><dl><div><dt>Tên công ty</dt><dd>{company.name || 'Chưa cập nhật'}</dd></div><div><dt>Mã số thuế</dt><dd>{company.taxCode || 'Chưa cập nhật'}</dd></div><div><dt>Ngành</dt><dd>{company.industry || 'Chưa cập nhật'}</dd></div><div><dt>Quy mô</dt><dd>{formatCompanySize(company.employeeCount)}</dd></div></dl></section><section><h3>Liên hệ và giới thiệu</h3><dl><div><dt>Trang web</dt><dd>{company.website || 'Chưa cập nhật'}</dd></div><div><dt>Địa chỉ</dt><dd>{company.address || 'Chưa cập nhật'}</dd></div><div className="company-info-full"><dt>Giới thiệu</dt><dd>{company.description || 'Chưa có giới thiệu doanh nghiệp.'}</dd></div></dl></section></div>
        </div> : null}
        {editing && <form className="recruiter-form company-edit-form" hidden={!canEdit} aria-label="Chỉnh sửa hồ sơ doanh nghiệp" onSubmit={onSave}>
          <fieldset disabled={!canEdit}><legend>Thông tin doanh nghiệp</legend><div className="company-logo-row">{company.logoUrl && <CompanyLogo company={company} assetUrl={assetUrl} className="company-profile-image" decorative />}<label className="company-logo-picker">Biểu trưng công ty<span>{uploading ? 'Đang tải ảnh...' : 'Chọn ảnh PNG/JPG'}</span><small>Ảnh được tải lên ngay sau khi chọn.</small><input type="file" accept="image/png,image/jpeg" disabled={uploading || refreshing} onChange={async (event) => { const file = event.target.files?.[0]; if (!file) return; setUploading(true); try { await onUploadLogo(file) } finally { setUploading(false) } }} /></label></div><div className="form-grid"><label key={identityMode}>Tên công ty<input name="name" required maxLength="255" readOnly={identityLocked} defaultValue={company.name || ''} /></label><label>Ngành<input name="industry" maxLength="150" defaultValue={company.industry || ''} /></label><label>Quy mô nhân sự<input name="employeeCount" type="number" min="0" defaultValue={company.employeeCount ?? ''} /></label>
            <Input key={`taxCode-${identityMode}`} label="Mã số thuế" name="taxCode" type="text" maxLength={14} pattern="[0-9]{10}(-[0-9]{3})?"
              autoCapitalize="none" spellCheck={false} defaultValue={company.taxCode || ''} readOnly={identityLocked}
              hint={identityLocked ? 'Tên công ty, mã số thuế và địa chỉ được khóa sau khi xác minh.' : '10 chữ số, có thể kèm hậu tố -XXX.'}
              error={identityLocked ? undefined : taxCodeError} onChange={onTaxCodeChange} />
          </div></fieldset>
          <fieldset disabled={!canEdit}>
            <legend>Liên hệ và giới thiệu</legend>
            <div className="form-grid company-contact-fields">
              <Input id="company-website" label="Trang web" name="website" type="text" inputMode="url"
                autoComplete="url" autoCapitalize="none" spellCheck={false} placeholder="demo.com"
                defaultValue={company.website || ''} error={websiteError} onChange={onWebsiteChange} onBlur={onWebsiteBlur} />
              <Input key={`address-${identityMode}`} label="Địa chỉ" name="address" maxLength="255" defaultValue={company.address || ''} readOnly={identityLocked} />
            </div>
            <label>Giới thiệu<textarea name="description" rows="6" maxLength="20000" defaultValue={company.description || ''} /></label>
          </fieldset>
          <div className="form-actions">
            <Button variant="outline" disabled={saving} onClick={() => onEdit(false)}>Hủy</Button>
            <Button type="submit" disabled={!canEdit || saving || refreshing}>{saving ? 'Đang lưu...' : 'Lưu hồ sơ'}</Button>
          </div>
        </form>}
        <div className="company-info-groups company-license">
          <section aria-labelledby="company-license-heading">
            <h3 id="company-license-heading">Giấy phép kinh doanh</h3>
            {latest?.licenseFileName ? <>
              <p className="company-license-name">{latest.licenseFileName}
                {latest.status === 'PENDING' ? ' · Đang chờ duyệt' : latest.status === 'REJECTED' ? ' · Đã bị từ chối' : ''}
              </p>
              <VerificationLicenseDownload key={latest.id} request={latest} onDownload={recruiterApi.downloadVerificationLicense} />
            </> : !selectedLicense && <p>Chưa có giấy phép kinh doanh</p>}
            <div role="status">
              {selectedLicense && <p className="company-license-name">{selectedLicense.file.name} · Chưa gửi</p>}
            </div>
            {canAttachLicense && <div className="company-license-control">
              <label className="company-license-picker" htmlFor="company-license-file">
                <span>{latest?.licenseFileName || selectedLicense ? 'Chọn giấy phép thay thế' : 'Chọn giấy phép để tải lên'}</span>
                <input id="company-license-file" name="license" type="file" accept=".pdf,application/pdf"
                  aria-describedby={licenseError ? 'company-license-hint company-license-error' : 'company-license-hint'}
                  aria-invalid={licenseError ? true : undefined}
                  disabled={saving || requesting || refreshing} onChange={selectLicense} />
              </label>
              <small className="ui-field-hint" id="company-license-hint">Có thể gửi yêu cầu lần đầu khi chưa đính kèm giấy phép. Nếu chọn tệp, dùng PDF tối đa 5 MB.</small>
              {licenseError && <span className="ui-field-error" id="company-license-error" role="alert">{licenseError}</span>}
              {(selectedLicense || licenseError) && <Button type="button" variant="outline" disabled={requesting} onClick={() => {
                setLicenseDraft(null)
                setLicenseError('')
              }}>Bỏ tệp đã chọn</Button>}
            </div>}
          </section>
        </div>
      </div>
      <aside className="company-verification-card" aria-label="Trạng thái xác minh doanh nghiệp">
        <p className="eyebrow">XÁC MINH DOANH NGHIỆP</p>
        <div role="status"><Badge tone={statusTones[status]}>{statusLabels[status] || 'Chưa rõ'}</Badge></div>
        <p id={verificationHelpId}>{verificationHelp}</p>
        {pending && editing && <small>Thay đổi chưa lưu được giữ trong trang này để bạn tiếp tục khi hồ sơ có thể chỉnh sửa.</small>}
        {identityLocked && canEdit && !isEditing && company.legalVerification &&
          <VerifiedLegalRequestForm key={`${company.id}:${company.verificationVersion}`} state={company.legalVerification}
            onSubmit={onRequestVerification} busy={requesting || refreshing || saving} />}
        {company.verificationStatus !== 'VERIFIED' && <Button disabled={!canRequestVerification}
          aria-describedby={showMissingRequirements ? `${verificationHelpId} ${verificationHelpId}-requirements` : verificationHelpId}
          onClick={submitInitialVerification}>
          {requesting ? 'Đang gửi...' : 'Gửi yêu cầu xác minh'}
        </Button>}
        {showMissingRequirements && <div id={`${verificationHelpId}-requirements`} className="company-verification-requirements">
          <strong>Khuyến nghị bổ sung hồ sơ</strong>
          <ul>{missingRequirements.map(requirement => <li key={requirement}>{requirement}</li>)}</ul>
          <p>Bạn có thể gửi yêu cầu trước. Quản trị viên sẽ xem thông tin đã gửi và căn cứ kiểm tra khác nếu có.</p>
        </div>}
      </aside>
    </div>
  </section>
}
