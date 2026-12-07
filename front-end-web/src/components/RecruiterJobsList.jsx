import { useState } from 'react'
import { Badge, Button, Input } from './ui'
import './recruiter-jobs.css'

export function RecruiterJobsList({ jobs, statuses, filter, onFilter, company, loadFailed, onCreate, onEdit, onPipeline, onSuggest, onClose }) {
  const active = company?.status === 'ACTIVE'
  const verified = active && company.verificationStatus === 'VERIFIED'
  const rows = jobs.filter((job) => !filter || job.status === filter)
  return <div className="recruiter-jobs-list">
    <div className="section-heading recruiter-job-heading">
      <h2>Danh sách tin tuyển dụng</h2>
      <div className="recruiter-job-heading-controls">
        <Input as="select" label="Trạng thái" value={filter} onChange={(event) => onFilter(event.target.value)}>
          <option value="">Tất cả tin</option>
          {Object.entries(statuses).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </Input>
        {active && <Button onClick={onCreate}>+ Tạo tin mới</Button>}
      </div>
    </div>
    <div className="job-status-tabs">{Object.entries(statuses).map(([status, label]) =>
      <span key={status}>{label}: {jobs.filter((job) => job.status === status).length}</span>)}</div>
    {(rows.length > 0 || !loadFailed) && <div className="data-table-wrap" role="region" aria-label="Bảng tin tuyển dụng" tabIndex={0}>
      <table className="data-table">
        <thead><tr>{['Vị trí', 'Trạng thái', 'Đơn', 'Thao tác'].map((label) => <th scope="col" key={label}>{label}</th>)}</tr></thead>
        <tbody>{rows.map((job) => <tr key={job.id}>
          <td><strong>{job.title}</strong><small>{job.location || 'Chưa cập nhật'}</small>
            {(job.isDevDemo || job.canSubmitDevDemo) && <Badge tone="warning">Dữ liệu demo · DEV local</Badge>}
            {job.status === 'REJECTED' && job.moderationNote && <em className="moderation-note">Lý do: {job.moderationNote}</em>}
          </td>
          <td><span className={`status-pill ${job.status.toLowerCase()}`}>{statuses[job.status]}</span></td>
          <td>{verified && job._count?.applications != null ? job._count.applications : '—'}</td>
          <td><div className="recruiter-job-actions">
            {active && (verified || job.status === 'DRAFT') && <Button variant="secondary" onClick={() => onEdit(job)}>Sửa</Button>}
            {verified && <>
              <Button variant="ghost" onClick={() => onPipeline(job)}>Quy trình tuyển dụng</Button>
              <Button variant="ghost" onClick={() => onSuggest(job)}>Gợi ý người tìm việc</Button>
              {job.status !== 'CLOSED' && <Button variant="danger-soft" onClick={() => onClose(job)}>Đóng</Button>}
            </>}
          </div></td>
        </tr>)}
        {!rows.length && <tr><td colSpan="4" className="recruiter-jobs-empty">
          <strong>{jobs.length ? 'Không có tin phù hợp với trạng thái đã chọn.' : 'Bạn chưa có tin tuyển dụng nào.'}</strong>
          {!jobs.length && active && <span>Chọn “Tạo tin mới” ở phía trên để tạo tin tuyển dụng đầu tiên.</span>}
        </td></tr>}</tbody>
      </table>
    </div>}
  </div>
}

export function SuggestedCandidates({ result, onClose, onFilterChange, onSearch }) {
  const [filters, setFilters] = useState({ requiredSkillIds: '', minExperience: '', location: '' })
  function change(event) {
    setFilters({ ...filters, [event.target.name]: event.target.value })
    onFilterChange()
  }
  return <section className="recruiter-suggestions" aria-label="Gợi ý người tìm việc">
    <header><h2>Gợi ý người tìm việc · {result.job.title}</h2><Button variant="outline" onClick={onClose}>Đóng</Button></header>
    <form onSubmit={(event) => { event.preventDefault(); onSearch(result.job, filters) }}>
      <Input label="ID kỹ năng bắt buộc" name="requiredSkillIds" placeholder="Ví dụ 1,2" value={filters.requiredSkillIds} onChange={change} />
      <Input label="Kinh nghiệm tối thiểu" name="minExperience" type="number" min="0" value={filters.minExperience} onChange={change} />
      <Input label="Địa điểm" name="location" value={filters.location} onChange={change} />
      <Button type="submit" disabled={result.pending}>Áp dụng</Button>
    </form>
    {result.pending ? <p role="status">Đang tải gợi ý người tìm việc…</p> : result.error ? <p role="alert">{result.error}</p> :
      !result.items ? null : result.items.length ? result.items.map((item) => <article key={item.candidateId}>
        <header><h3>{item.fullName}</h3>{item.match.score != null && <Badge tone="primary">Điểm phù hợp {item.match.score}/100</Badge>}</header>
        <p>{item.yearsExperience == null ? 'Chưa cập nhật kinh nghiệm' : item.yearsExperience + ' năm kinh nghiệm'}</p>
        {item.match.explanation && <p>{item.match.explanation}</p>}
        <dl>
          <dt>Kỹ năng phù hợp</dt><dd>{item.match.matchedSkills?.map((skill) => skill.name).join(', ') || 'Chưa có kỹ năng phù hợp'}</dd>
          <dt>Kỹ năng bắt buộc còn thiếu</dt><dd>{item.match.missingSkills?.map((skill) => skill.name).join(', ') || 'Không có'}</dd>
          {item.contact && <><dt>Liên hệ</dt><dd>{[item.contact.email, item.contact.phone].filter(Boolean).join(' · ') || 'Chưa cập nhật'}</dd></>}
        </dl>
      </article>) : <p>Chưa có người tìm việc phù hợp.</p>}
  </section>
}
