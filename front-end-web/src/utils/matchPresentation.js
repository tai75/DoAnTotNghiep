export const matchCriteria = {
  skill: 'Kỹ năng', experience: 'Kinh nghiệm', position: 'Vị trí',
  location: 'Địa điểm', salary: 'Mức lương', employment: 'Hình thức'
}
export const matchProfileBasis = 'Điểm phù hợp được tính từ thông tin trong hồ sơ người tìm việc, chưa sử dụng nội dung CV.'

const stateLabels = {
  UNKNOWN: 'Chưa đủ dữ liệu', NOT_APPLICABLE: 'Không áp dụng', PARTIAL_MATCH: 'Khớp một phần',
  MATCH: 'Khớp theo hồ sơ', MISMATCH: 'Chưa khớp theo hồ sơ'
}

const criterionReasons = {
  skill: {
    JOB_SKILLS_NOT_DECLARED: ['NOT_APPLICABLE', 'Tin tuyển dụng chưa khai báo kỹ năng. V1 dùng điểm kỹ năng mặc định.'],
    CANDIDATE_SKILLS_NOT_DECLARED: ['UNKNOWN', 'Hồ sơ người tìm việc chưa khai báo kỹ năng.'],
    SKILLS_ALL_MATCH: ['MATCH', 'Hồ sơ có đủ kỹ năng tin đã khai báo.'],
    SKILLS_SOME_MATCH: ['PARTIAL_MATCH', 'Hồ sơ có một số kỹ năng tin đã khai báo.'],
    SKILLS_NO_OVERLAP: ['MISMATCH', 'Các kỹ năng đã khai báo chưa khớp với tin.']
  },
  experience: {
    JOB_EXPERIENCE_NOT_DECLARED: ['UNKNOWN', 'Tin chưa khai báo số năm kinh nghiệm yêu cầu.'],
    JOB_EXPERIENCE_NOT_REQUIRED: ['NOT_APPLICABLE', 'Tin không yêu cầu số năm kinh nghiệm.'],
    CANDIDATE_EXPERIENCE_NOT_DECLARED: ['UNKNOWN', 'Hồ sơ chưa khai báo số năm kinh nghiệm.'],
    EXPERIENCE_BELOW_REQUIREMENT: ['MISMATCH', 'Số năm kinh nghiệm thấp hơn yêu cầu của tin.'],
    EXPERIENCE_PARTIAL: ['PARTIAL_MATCH', 'Số năm kinh nghiệm đáp ứng một phần yêu cầu của tin.'],
    EXPERIENCE_MEETS_REQUIREMENT: ['MATCH', 'Số năm kinh nghiệm đáp ứng yêu cầu của tin.']
  },
  position: {
    POSITION_DATA_MISSING: ['UNKNOWN', 'Thiếu vị trí mong muốn hoặc tiêu đề để đối chiếu.'],
    POSITION_NO_OVERLAP: ['MISMATCH', 'Vị trí mong muốn chưa khớp với tiêu đề tin.'],
    POSITION_SOME_MATCH: ['PARTIAL_MATCH', 'Vị trí mong muốn khớp một phần với tiêu đề tin.'],
    POSITION_MATCHES: ['MATCH', 'Vị trí mong muốn khớp với tiêu đề tin.']
  },
  location: {
    LOCATION_DATA_MISSING: ['UNKNOWN', 'Thiếu địa điểm trong hồ sơ hoặc trong tin.'],
    LOCATION_MATCHES: ['MATCH', 'Địa điểm khớp theo quy tắc đối chiếu của V1.'],
    LOCATION_DIFFERS: ['MISMATCH', 'Địa điểm chưa khớp với hồ sơ.']
  },
  salary: {
    CANDIDATE_SALARY_NOT_DECLARED: ['UNKNOWN', 'Hồ sơ chưa khai báo lương mong muốn.'],
    JOB_SALARY_NOT_DECLARED: ['UNKNOWN', 'Tin chưa khai báo khoảng lương.'],
    JOB_SALARY_MIN_NOT_DECLARED: ['UNKNOWN', 'Tin chỉ khai báo mức lương tối đa. Chưa đủ thông tin để xác định mức khớp.'],
    SALARY_ABOVE_MAX: ['MISMATCH', 'Lương mong muốn vượt mức tối đa của tin.'],
    SALARY_BELOW_MIN: ['MISMATCH', 'Lương mong muốn thấp hơn mức tối thiểu của tin.'],
    SALARY_PARTIALLY_MATCHES: ['PARTIAL_MATCH', 'Lương mong muốn thấp hơn mức tối thiểu của tin.'],
    SALARY_MEETS_RANGE: ['MATCH', 'Lương mong muốn đáp ứng mức lương đã khai báo của tin.']
  },
  employment: {
    EMPLOYMENT_DATA_MISSING: ['UNKNOWN', 'Thiếu hình thức làm việc trong hồ sơ hoặc trong tin.'],
    EMPLOYMENT_MATCHES: ['MATCH', 'Hình thức làm việc khớp với mong muốn.'],
    EMPLOYMENT_DIFFERS: ['MISMATCH', 'Hình thức làm việc khác với mong muốn.']
  }
}

const formatter = new Intl.NumberFormat('vi-VN', { maximumFractionDigits: 2 })
export const formatMatchNumber = (value) => formatter.format(value)

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)

function parseMatchContext(context) {
  const keys = Object.keys(matchCriteria)
  if (!isRecord(context) || Object.keys(context).length !== 3 || !isRecord(context.criteria)) return null
  if (Object.keys(context.criteria).length !== keys.length) return null
  const criteria = {}
  for (const key of keys) {
    const item = context.criteria[key]
    if (!isRecord(item) || Object.keys(item).length !== 2 || typeof item.reasonCode !== 'string') return null
    const reason = item.reasonCode === 'CRITERION_NOT_APPLICABLE'
      ? ['NOT_APPLICABLE', 'Tiêu chí này không áp dụng.']
      : criterionReasons[key][item.reasonCode]
    if (!Array.isArray(reason) || reason[0] !== item.state) return null
    criteria[key] = { ...item, label: stateLabels[item.state], reason: reason[1] }
  }
  const applicable = Object.values(criteria).filter(({ state }) => state !== 'NOT_APPLICABLE')
  const comparedCount = applicable.filter(({ state }) => state !== 'UNKNOWN').length
  if (comparedCount !== context.comparedCount || applicable.length !== context.applicableCount) return null
  return { criteria, comparedCount, applicableCount: applicable.length }
}

export function getMatchPresentation(match) {
  const score = Number.isFinite(match?.score) ? `${formatMatchNumber(match.score)}/100` : ''
  const context = parseMatchContext(match?.matchContext)
  const withScore = (title) => score ? `${title} · ${score}` : title
  if (!context) return {
    title: withScore('Điểm V1'),
    note: 'Chỉ có điểm V1. Chưa có dữ liệu để hiển thị trạng thái và số tiêu chí có thể đối chiếu.'
  }

  const { criteria, comparedCount: k, applicableCount: n } = context
  const skillNotice = ['NOT_APPLICABLE', 'UNKNOWN'].includes(criteria.skill.state) ? criteria.skill.reason : ''
  const salaryNotice = criteria.salary.reasonCode === 'SALARY_ABOVE_MAX' ? criteria.salary.reason : ''
  const coverage = n > 0 ? `${k}/${n} tiêu chí có dữ liệu đối chiếu` : ''
  if (n === 0) return { title: 'Không có tiêu chí áp dụng', criteria, skillNotice, salaryNotice }
  if (k === 0) return { title: 'Chưa đủ dữ liệu để diễn giải điểm', coverage, criteria, skillNotice, salaryNotice }
  if (k < n) return {
    title: withScore('Điểm tham khảo'), coverage, criteria, skillNotice, salaryNotice,
    note: 'Một số tiêu chí vẫn dùng điểm mặc định theo công thức V1.'
  }
  return { title: withScore('Điểm phù hợp theo hồ sơ'), coverage, criteria, skillNotice, salaryNotice }
}
