export const BUILDER = '/cv-builder'
export const DRAFTS = BUILDER + '/drafts'
export const PROFILE = '/profile?tab=resumes'
export const sectionLabels = {
  personal: 'Thông tin cá nhân và liên hệ', target: 'Vị trí ứng tuyển', summary: 'Giới thiệu',
  experience: 'Kinh nghiệm', education: 'Học vấn', skills: 'Kỹ năng', projects: 'Dự án',
  certificates: 'Chứng chỉ', activities: 'Hoạt động', languages: 'Ngoại ngữ'
}
const f = (label, cap) => ({ label, cap })
const month = label => ({ label, month: true })
export const schema = {
  personal: { fullName: f('Họ và tên', 150), headline: f('Chức danh', 180), email: f('Email', 191), phone: f('Điện thoại', 30), location: f('Địa điểm', 150) },
  target: { title: f('Vị trí mong muốn', 180) },
  summary: { text: f('Giới thiệu', 3000) },
  experience: { company: f('Công ty / Tổ chức', 180), title: f('Chức danh', 180), startMonth: month('Tháng bắt đầu'), endMonth: month('Tháng kết thúc'), current: { label: 'Đang làm việc', boolean: true }, description: f('Mô tả', 3000) },
  education: { school: f('Trường', 255), major: f('Chuyên ngành', 180), degree: f('Bằng cấp', 120), startMonth: month('Tháng bắt đầu'), endMonth: month('Tháng kết thúc'), description: f('Mô tả', 3000) },
  skills: { name: f('Tên kỹ năng', 120) },
  projects: { name: f('Tên dự án', 180), startMonth: month('Tháng bắt đầu'), endMonth: month('Tháng kết thúc'), link: f('Liên kết', 500), technologies: { label: 'Công nghệ', array: true }, description: f('Mô tả', 3000) },
  certificates: { name: f('Tên chứng chỉ', 180), issuer: f('Đơn vị cấp', 180), issuedMonth: month('Tháng cấp'), link: f('Liên kết', 500) },
  activities: { organization: f('Tổ chức', 180), role: f('Vai trò', 180), startMonth: month('Tháng bắt đầu'), endMonth: month('Tháng kết thúc'), description: f('Mô tả', 3000) },
  languages: { name: f('Ngoại ngữ', 80), level: f('Trình độ', 80) }
}
export const mainFields = { experience: 'company', education: 'school', skills: 'name', projects: 'name', certificates: 'name', activities: 'organization', languages: 'name' }
const defaults = shape => Object.fromEntries(Object.entries(shape).map(([key, spec]) => [key, spec.boolean ? false : spec.array ? [] : null]))
export function emptySection(id) {
  return { id, hidden: false, data: mainFields[id] ? { records: [], ...(id === 'education' && { note: null }) } : defaults(schema[id]) }
}
export const emptyRecord = id => ({ id: crypto.randomUUID(), ...defaults(schema[id]) })
export const text = value => typeof value === 'string' ? value.replace(/\r\n?/g, '\n').normalize('NFC').trim() || null : null
export const showMonth = value => value ? value.slice(5) + '/' + value.slice(0, 4) : ''
export function parseMonth(value) {
  const trimmed = value.trim()
  if (!trimmed) return null
  const match = /^(0[1-9]|1[0-2])\/((?:19|20|21)\d{2})$/.exec(trimmed)
  return match ? match[2] + '-' + match[1] : undefined
}
export function operationKey(time = Date.now()) {
  const stamp = time.toString(16).padStart(12, '0')
  const random = crypto.getRandomValues(new Uint8Array(10))
  const encoded = Array.from(random, b => b.toString(16).padStart(2, '0')).join('')
  return stamp.slice(0, 8) + '-' + stamp.slice(8) + '-7' + encoded.slice(1, 4) + '-' +
    ((random[2] & 3) | 8).toString(16) + encoded.slice(5, 8) + '-' + encoded.slice(8)
}
export function moved(items, from, to, floor = 0) {
  if (from === to || from < floor || to < floor || from >= items.length || to >= items.length) return items
  const next = [...items]
  next.splice(to, 0, next.splice(from, 1)[0])
  return next
}
export const dateLabel = new Intl.DateTimeFormat('vi-VN', {
  day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Ho_Chi_Minh'
})
const hcmMonth = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Ho_Chi_Minh', year: 'numeric', month: '2-digit' })

const invalid = message => Object.assign(new Error(message), { code: 'EDITOR_INVALID' })
// Match the Builder contract's rejected control characters and unpaired surrogates.
// oxlint-disable-next-line eslint/no-control-regex
const badText = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u202a-\u202e\ud800-\udfff]/u
function checked(value, spec) {
  if (spec.boolean) return Boolean(value)
  if (spec.array) {
    const values = value.map(text).filter(Boolean)
    if (values.length > 12 || values.some(part => [...part].length > 100 || badText.test(part))) {
      throw invalid('Mỗi dự án có tối đa 12 công nghệ, mỗi tên tối đa 100 ký tự.')
    }
    return values
  }
  const result = text(value)
  if (result && (badText.test(result) || [...result].length > (spec.cap || 7) || (spec.cap !== 3000 && /[\n\t]/.test(result)))) {
    throw invalid('Kiểm tra trường “' + spec.label + '” và độ dài cho phép.')
  }
  return result
}

export function compile(form) {
  if (Object.keys(form.months || {}).length) throw invalid('Hãy sửa các tháng theo định dạng MM/YYYY.')
  const name = text(form.name)
  if (!name || [...name].length > 120 || badText.test(name)) throw invalid('Tên bản nháp cần từ 1 đến 120 ký tự.')
  const sections = form.document.sections.map(({ id, hidden, data }) => {
    const fields = row => Object.fromEntries(Object.entries(schema[id]).map(([key, spec]) => [key, checked(row[key], spec)]))
    const normalized = data.records ? {
      records: data.records.map(record => ({ id: record.id, ...fields(record) })),
      ...(id === 'education' && { note: checked(data.note, f('Học vấn tổng quan', 255)) })
    } : fields(data)
    return { id, hidden, data: normalized }
  })
  const document = { schemaVersion: 1, sections }
  if (new TextEncoder().encode(JSON.stringify(document)).length > 131072) throw invalid('Nội dung CV vượt 128 KiB. Hãy rút gọn bản nháp.')
  return { name, document, settings: form.settings }
}

export function complete(section) {
  const { id, data } = section
  if (id === 'personal') return [...(text(data.fullName) || '')].length >= 2
  if (id === 'target' || id === 'summary') return Boolean(text(data.title || data.text))
  return Boolean(text(data.note) || data.records.some(row => text(row[mainFields[id]])))
}
function httpLink(value) {
  if (!/^https?:\/\//i.test(value) || /[\s\\]/.test(value)) return false
  try {
    const parsed = new URL(value)
    return Boolean(parsed.hostname) && !parsed.username && !parsed.password
  } catch { return false }
}
export function readiness(document) {
  const visible = document.sections.filter(s => !s.hidden)
  if (!complete(visible[0]) || !visible.some(s => !['personal', 'target'].includes(s.id) && complete(s))) return 'Cần họ tên và ít nhất một mục nội dung nghề nghiệp.'
  const { email, phone } = visible[0].data
  if (text(email) && !/^[^\s@]+@[^\s@.]+(?:\.[^\s@.]+)+$/.test(text(email))) return 'Kiểm tra địa chỉ email trong mục thông tin cá nhân.'
  if (text(phone) && (!/^\+?[0-9 ().-]+$/.test(text(phone)) || !/^\d{7,15}$/.test(phone.replace(/\D/g, '')))) return 'Kiểm tra số điện thoại trong mục thông tin cá nhân.'
  const currentMonth = hcmMonth.format()
  for (const section of visible) {
    for (const row of section.data.records || []) {
      if (row.startMonth && row.endMonth && row.startMonth > row.endMonth) return 'Tháng kết thúc phải từ tháng bắt đầu trở đi.'
      if (row.current && (!row.startMonth || row.startMonth > currentMonth)) return 'Kinh nghiệm hiện tại cần tháng bắt đầu hợp lệ.'
      if (!text(row[mainFields[section.id]]) && Object.entries(row).some(([key, value]) => key !== 'id' && (Array.isArray(value) ? value.some(text) : typeof value === 'string' ? text(value) : value))) {
        return 'Hãy điền thông tin chính cho các bản ghi đã có nội dung.'
      }
      if (text(row.link) && !httpLink(text(row.link))) return 'Liên kết phải là địa chỉ HTTP hoặc HTTPS hợp lệ.'
    }
  }
  return ''
}

export function sampleDocument(withProject = false) {
  const sections = ['personal', 'target', 'summary', 'experience', 'education', 'skills'].map(emptySection)
  Object.assign(sections[0].data, { fullName: 'Nguyễn An Minh', headline: 'Thiết kế sản phẩm số', location: 'Đà Nẵng' })
  sections[1].data.title = 'Thiết kế UX/UI'
  sections[2].data.text = 'Quan tâm đến thiết kế dễ sử dụng và khả năng tiếp cận. Thực hành nghiên cứu người dùng và tạo prototype.'
  sections[3].data.records = [
    { ...emptyRecord('experience'), company: 'Nhóm đồ án Hướng Dương', title: 'Thực tập sinh thiết kế',
      description: 'Thiết kế luồng đăng ký và thử nghiệm giao diện với người dùng. Tổng hợp kết quả và đề xuất cách trình bày các bước tiếp theo.',
      startMonth: '2025-04', endMonth: '2025-08' },
    { ...emptyRecord('experience'), company: 'Câu lạc bộ Sáng tạo', title: 'Cộng tác viên thiết kế',
      description: 'Chuẩn hóa biểu mẫu và cải thiện hướng dẫn cho thành viên mới.', startMonth: '2024-08', endMonth: '2025-02' }
  ]
  sections[4].data.records = [{ ...emptyRecord('education'), school: 'Trường đại học mẫu', major: 'Thiết kế đa phương tiện',
    degree: 'Cử nhân', startMonth: '2021-09', endMonth: '2025-06' }]
  sections[5].data.records = [{ ...emptyRecord('skills'), name: 'Nghiên cứu người dùng, Figma, thiết kế hệ thống' }]
  if (withProject) {
    const project = emptySection('projects')
    project.data.records.push({ ...emptyRecord('projects'), name: 'Bản đồ thư viện mẫu',
      description: 'Dựng prototype tra cứu tài liệu và kiểm thử với người đọc.', technologies: ['Figma', 'FigJam'] })
    sections.push(project)
  }
  return { schemaVersion: 1, sections }
}
