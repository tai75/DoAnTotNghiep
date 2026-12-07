import { Badge, Button, Modal } from './ui'
import { formatAdminTimestamp } from '../utils/adminAuditDisplay'
import formatSalary from '../utils/formatJobSalary'
import { formatJobExperience } from '../utils/jobExperience'
import { formatJobCategory } from '../hooks/useJobCategories'
import './admin-job.css'

const statuses = {
  DRAFT: ['Bản nháp', 'default'],
  PENDING: ['Chờ duyệt', 'warning'],
  PUBLISHED: ['Đã đăng', 'success'],
  CLOSED: ['Đã đóng', 'danger'],
  REJECTED: ['Đã từ chối', 'danger'],
}
const employment = {
  FULL_TIME: 'Toàn thời gian', PART_TIME: 'Bán thời gian', INTERNSHIP: 'Thực tập',
  CONTRACT: 'Hợp đồng', REMOTE: 'Từ xa', HYBRID: 'Kết hợp',
}
const display = value => value === undefined ? 'Không có dữ liệu' : value === null || value === '' ? 'Chưa cập nhật' : value
const dateText = value => value == null ? display(value) : display(formatAdminTimestamp(value))

const cvRequirements = new Map([[true, 'Yêu cầu CV'], [false, 'Không yêu cầu CV']])

export function AdminJobBadge({ status }) {
  const [label, tone] = statuses[status] || ['Chưa cập nhật', 'default']
  return <Badge tone={tone}>{label}</Badge>
}

export default function AdminJobDetail({ job, trigger, onClose }) {
  const skills = job.skills?.filter(({ skill }) => skill?.name)
  return <Modal open title={job.title} className="admin-job-detail" onClose={onClose}
    closeLabel="Đóng chi tiết tin" returnFocusTo={trigger} cycleTab>
    <div className="admin-job-detail-status"><AdminJobBadge status={job.status} /></div>
    {job.status === 'REJECTED' && <section className="admin-job-rejection" aria-label="Lý do từ chối">
      <h3>Lý do từ chối</h3>
      <p>{job.moderationNote?.trim() || 'Chưa có lý do từ chối.'}</p>
    </section>}
    <dl className="admin-job-facts">
      <div><dt>Doanh nghiệp</dt><dd>{display(job.company?.name)}</dd></div>
      <div><dt>Địa điểm</dt><dd>{display(job.location)}</dd></div>
      <div><dt>Hình thức làm việc</dt><dd>{job.employmentType == null ? display(job.employmentType) : display(employment[job.employmentType])}</dd></div>
      <div><dt>Mức lương</dt><dd>{formatSalary(job, { showBounds: true })}</dd></div>
      <div><dt>Ngành nghề</dt><dd>{formatJobCategory(job.jobCategory)}</dd></div>
      <div><dt>Kinh nghiệm</dt><dd>{formatJobExperience(job.requiredYearsExperience)}</dd></div>
      <div><dt>Hồ sơ ứng tuyển</dt><dd>{cvRequirements.get(job.requiresCv) ?? 'Chưa có thông tin yêu cầu CV'}</dd></div>
      <div><dt>Hạn nhận hồ sơ</dt><dd>{dateText(job.deadline)}</dd></div>
      <div><dt>Ngày tạo</dt><dd>{dateText(job.createdAt)}</dd></div>
      <div><dt>Ngày cập nhật</dt><dd>{dateText(job.updatedAt)}</dd></div>
    </dl>
    <section className="admin-job-detail-section">
      <h3>Kỹ năng</h3>
      {skills?.length ? <ul className="admin-job-skills">{skills.map(({ skill }) =>
        <li key={skill.id}><Badge>{skill.name}</Badge></li>)}</ul>
        : <p>{Array.isArray(job.skills) ? 'Chưa có kỹ năng.' : display(job.skills)}</p>}
    </section>
    <section className="admin-job-detail-section">
      <h3>Mô tả công việc</h3>
      <p>{display(job.description)}</p>
    </section>
    <div className="admin-modal-actions">
      <Button variant="outline" onClick={onClose}>Đóng</Button>
    </div>
  </Modal>
}
