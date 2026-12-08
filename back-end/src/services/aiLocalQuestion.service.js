const { publicJobEligibility } = require('./publicJobEligibility.service');
const { legacyTestCompanyExclusion } = require('./batchDemoPublication.service');
const { canonicalProvince, includesProvince } = require('./jobLocation.service');
const { experienceWhere } = require('./jobExperience.service');
const { calculateMatchScore } = require('./matching.service');
const { AiChatError } = require('./aiChatRuntime.service');
const { redactText } = require('./aiRedaction.service');

const QUESTION_POLICY = 'job-connect-vi-2';
const REFUSED = 'AI_CHAT_REPHRASE';
const fold = text => text.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').replace(/đ/g, 'd');
const unsafeInput = (text, { multiline = false } = {}) =>
  redactText(text) !== text ||
  /https?:|www\.|mailto:|[/\\]|[<>{}@]|(?:base64|cccd|cmnd|mat khau|ho chieu|so tai khoan|benh an|so nha|dia chi nha|email|tai lieu dinh kem)\b/iu.test(fold(text)) ||
  /\p{C}/u.test(multiline ? text.replace(/\n/g, '') : text);

const jobWords = /\b(viec(?: lam)?|cong viec|vi tri|tuyen dung|ung tuyen|doanh nghiep|cong ty|tuyen|ho so)\b/;
const searchRequest = /\b(tim|liet ke|dang tuyen|co tuyen|co vi tri|co cong viec|co viec|goi y viec|doanh nghiep nao|cong ty nao)\b/;
const profileRequest = /\b(?:(?:theo|dua tren|phu hop voi) (?:ho so|ky nang|kinh nghiem) (?:(?:cua )?(?:toi|minh|em)|ca nhan)|(?:phu hop|hop) (?:voi )?(?:toi|minh|em|ban than)|danh cho (?:toi|minh|em))\b/;
const noCv = /\b(?:khong (?:can|yeu cau|bat buoc)|mien) (?:nop |tai |gui )?cv\b/;
const noExperience = /\b(?:khong (?:can|yeu cau|bat buoc|co)|chua co|0 nam) (?:kinh nghiem|kn)\b/;
const expMatch = /\b(?:kinh nghiem |toi thieu |tu )?([0-9]{1,2})\s+nam(?: kinh nghiem)?\b/;
const salaryWords = '(?:muc\\s+)?luong\\s*';
const million = '(?:trieu(?: dong)?|tr|m)';
const salaryNumber = '[0-9]{1,3}(?:[.,][0-9]{1,2})?';
const salaryRange = new RegExp('\\b' + salaryWords + '(?:tu\\s+)?(' + salaryNumber + ')\\s*(?:' + million +
  '\\s*)?(?:den|toi|[-–—])\\s*(' + salaryNumber + ')\\s*' + million + '\\b');
const amount = new RegExp('\\b' + salaryWords + '(tu|tren|toi thieu|it nhat|duoi|toi da|den|khoang|tam)?\\s*(' +
  salaryNumber + ')\\s*' + million + '\\b');
const currencyAmount = new RegExp('\\b' + salaryWords + '(tu|tren|toi thieu|it nhat|duoi|toi da|den|khoang|tam)?' +
  '\\s*([0-9]{1,3}(?:[.,][0-9]{3}){1,3}|[0-9]{6,10})(?:\\s*(?:dong|vnd))?\\b');
const employmentTypes = [
  [/\b(?:toan thoi gian|full[ -]?time)\b/, 'FULL_TIME'],
  [/\b(?:ban thoi gian|part[ -]?time)\b/, 'PART_TIME'],
  [/\b(?:thuc tap|internship|intern)\b/, 'INTERNSHIP'],
  [/\b(?:tu xa|remote)\b/, 'REMOTE'],
  [/\b(?:hybrid|ket hop truc tuyen va truc tiep)\b/, 'HYBRID'],
  [/\b(?:theo hop dong|contract)\b/, 'CONTRACT']
];
const withdrawal = /\b(?:rut|huy) (?:lai )?(?:don(?: xin viec| ung tuyen)?|ho so(?: ung tuyen)?)\b/;
const productNavigation = /\b(?:da luu|viec cua toi|xem lich|doi lich|xac nhan lich|tao cv tren|kho cv|cv builder|quan ly cv|tai cv|xuat pdf|quyen ai|cai dat tai khoan|su dung job connect)\b/;
const interviewPractice = /\b(?:phong van|luyen tra loi|diem manh|diem yeu)\b/;
const jobFamilies = [
  { pattern: /\b(?:lap trinh|lap trinh vien|phan mem|cntt|cong nghe thong tin|developer|software)\b/, terms: ['Lập trình', 'Phần mềm', 'CNTT', 'Công nghệ thông tin', 'Developer', 'Software'] },
  { pattern: /\b(?:marketing|tiep thi|truyen thong)\b/, terms: ['Marketing', 'Tiếp thị', 'Truyền thông'] },
  { pattern: /\b(?:kiem thu|tester|qa)\b/, terms: ['Kiểm thử', 'Tester', 'QA'] },
  { pattern: /\b(?:ke toan|tai chinh)\b/, terms: ['Kế toán', 'Tài chính'] },
  { pattern: /\b(?:ban hang|kinh doanh|tu van ban hang|sales)\b/, terms: ['Bán hàng', 'Kinh doanh', 'Sales'] }
];
const controlledFields = [
  [/\b(?:cntt|cong nghe thong tin|lap trinh|phan mem|kiem thu|tester)\b/, 'công nghệ thông tin'],
  [/\b(?:marketing|tiep thi|truyen thong)\b/, 'marketing'],
  [/\b(?:ke toan|tai chinh)\b/, 'kế toán và tài chính'],
  [/\b(?:thiet ke|do hoa)\b/, 'thiết kế'],
  [/\b(?:kinh doanh|ban hang)\b/, 'kinh doanh và bán hàng']
];

function refuse() {
  throw new AiChatError(REFUSED);
}

function groups(text, topic) {
  if (unsafeInput(text, { multiline: true })) refuse();
  const value = fold(text);
  if (withdrawal.test(value) || productNavigation.test(value)) refuse();
  const interview = interviewPractice.test(value) && !/\b(?:lich phong van|doi lich|xac nhan lich)\b/.test(value);
  const career = /\b(?:nen (?:ung tuyen|lam|chon|bat dau)|lua chon|dinh huong|lo trinh|chuyen nganh)\b/.test(value);
  const search = jobWords.test(value) && (searchRequest.test(value) || profileRequest.test(value) ||
    noCv.test(value) || noExperience.test(value) || /\b(?:luong|viec lam nao|cong viec nao|vi tri nao)\b/.test(value) ||
    employmentTypes.some(([pattern]) => pattern.test(value)));
  const explicitSearch = /\b(?:tim (?:kiem )?(?:viec|cong viec|vi tri)|dang tuyen|cong ty nao|doanh nghiep nao)\b/.test(value);
  if (explicitSearch && (interview || career)) refuse();
  if (!interview && !career && (search || topic === 'SEARCH')) return { kind: 'search' };
  const adviceTopic = interview ? 'INTERVIEW_PREP' : career ? 'CV_PREP' : topic;
  return { kind: 'advice', topic: adviceTopic, prompt: safeAdvice(value, adviceTopic) };
}

const adviceIntents = {
  CV_PREP: [
    [/\b(?:dinh huong|lo trinh|chon vi tri|nen (?:ung tuyen|lam|chon|bat dau)|vi tri nao)\b/, 'Gợi ý nhóm vị trí phù hợp để bắt đầu, kỹ năng cần học và cách dùng bộ lọc việc làm.'],
    [/\b(?:do an|du an|bai tap)\b/, 'Chỉ cách mô tả dự án học tập trong CV và nêu một ví dụ chung.'],
    [/\b(?:ky nang)\b/, 'Gợi ý chọn kỹ năng liên quan và cách minh họa kỹ năng trong CV.'],
    [/\b(?:muc tieu|gioi thieu)\b/, 'Gợi ý viết mục tiêu nghề nghiệp hoặc phần giới thiệu ngắn trong CV.'],
    [/\b(?:thu ung tuyen|thu xin viec)\b/, 'Gợi ý bố cục thư ứng tuyển và cách mở đầu phù hợp.'],
    [/\b(?:cv|ho so ung tuyen)\b/, 'Hướng dẫn chuẩn bị hồ sơ ứng tuyển và bố cục CV cho người tìm việc.']
  ],
  INTERVIEW_PREP: [
    [/\b(?:diem manh|diem yeu|uu diem|nhuoc diem|the manh|han che)\b/, 'Giải thích cách trình bày điểm mạnh và điểm cần cải thiện khi phỏng vấn, kèm một ví dụ chung.'],
    [/\b(?:tinh huong|phuong phap star|star|ke lai|vi du|tra loi)\b/, 'Gợi ý cách luyện trả lời theo tình huống, việc đã làm và kết quả.'],
    [/\b(?:phong van|luyen tap|chuan bi|hoi dap)\b/, 'Gợi ý các bước chuẩn bị phỏng vấn và câu hỏi thực hành.']
  ]
};
const commonTerms = new Set(('toi minh em ban mot nhung cac the co the hay nen lam sao nhu nao gi ' +
  'de cho cua trong tren voi ve o dau khi truoc sau da moi chua khong can nhieu it nhu the nao ' +
  'duoc giup xin tu van huong dan chi vui long bat dau muon tim ung tuyen apply cong viec vi tri nghe nghiep ' +
  'viec lam nguoi sinh vien nam cuoi tot nghiep nguoi moi junior fresher thuc tap intern khoa nganh ' +
  'kinh nghiem ky nang muc tieu gioi thieu trinh bay viet mo ta cv ho so thu xin nop don du an do an bai tap mon hoc ' +
  'xem luu rut doi xac nhan lich ngay tu choi tim kiem loc tin quan ly tai tao xuat pdf kho builder ' +
  'dong y quyen rieng tu ai tro ly cai dat tai khoan job connect tung buoc danh sach cach luyen tap ' +
  'phong van cau hoi tra loi tinh huong vi du minh hoa ket qua thuc te thuong gap phuong phap star ' +
  'diem manh yeu uu nhuoc han che va lai huy gui da hoi lieu minh can xin duoc that kheo the hien van de ' +
  'xin hoi the nao luc dat chuan mac san sang lam on noi ve noi toi minh chi tiet ' +
  'cntt cong nghe thong tin lap trinh phan mem kiem thu tester marketing tiep thi truyen thong ke toan tai chinh ' +
  'thiet do hoa kinh doanh ban hang chuyen lua chon dinh huong lo trinh phu hop ban than bo cuc sap xep ' +
  'thi tai neu chi ngay thu cong nghe thuat loai phan tren nhat tong hop viet lau choi the hien ' +
  'nha tuyen dung cho nao giua cac phase entry level ngan gon tham khao co ban chuyen mon ung vien').split(/\s+/));

function safeAdvice(value, topic) {
  const intents = adviceIntents[topic];
  if (!intents || !/^[a-z\s,.?!:()-]+$/u.test(value)) refuse();
  const tokens = value.match(/[a-z]+/g) || [];
  if (!tokens.length || !tokens.every(token => commonTerms.has(token))) refuse();
  const intent = intents.find(([pattern]) => pattern.test(value));
  if (!intent) refuse();
  const fields = controlledFields.filter(([pattern]) => pattern.test(value));
  if (fields.length > 1) refuse();
  const modifier = /\b(?:moi tot nghiep|sinh vien|fresher|chua co kinh nghiem|nguoi moi)\b/.test(value)
    ? ' Viết cho người mới bắt đầu.' : '';
  return intent[1] + (fields[0] ? ' Nhóm nghề tham khảo là ' + fields[0][1] + '.' : '') + modifier;
}

// Strip full conversational phrases and edge words, leaving terms such as "bán hàng" intact.
const conversational = /\b(?:lam on|vui long|co the|giup (?:toi|minh|em)|cho (?:toi|minh|em)|toi (?:muon|can)|minh (?:muon|can)|em (?:muon|can)|tim(?: kiem)?|liet ke|goi y|viec lam|cong viec|viec|vi tri|ung tuyen|dang tuyen|tuyen dung|nhan vien|doanh nghiep|cong ty)\b/g;
const edge = /^(?:(?:toi|minh|em|muon|can|tim|giup|cho|hay|co|nao|khong|tai|o|voi|va|mot|phan|xin)\s+)+|\s+(?:(?:voi|va|co|khong|nao|a|nhe|thoi|duoc)\s*)+$/g;
const escapeLike = term => term.replace(/[\\%_]/g, '\\$&');
const contains = term => ({ contains: escapeLike(term) });

function criteriaFor(terms, skillsOnly = false) {
  return { OR: terms.flatMap(term => [
    { title: contains(term) },
    { skills: { some: { skill: { name: contains(term) } } } },
    ...(skillsOnly ? [] : [{ jobCategory: { is: { nameVi: contains(term) } } },
      { company: { is: { industry: contains(term) } } }])
  ]) };
}

function parseSearch(text) {
  if (unsafeInput(text)) refuse();
  const value = fold(text);
  const employer = /\b(?:doanh nghiep|cong ty)\b/.test(value);
  const profiles = value.match(profileRequest);
  let remaining = value.replace(profileRequest, '');
  const and = [];
  const cvFree = noCv.test(remaining);
  if (cvFree) {
    and.push({ requiresCv: false });
    remaining = remaining.replace(noCv, '');
  }
  if (noExperience.test(remaining)) {
    and.push(experienceWhere('none'));
    remaining = remaining.replace(noExperience, '');
  } else {
    const experience = remaining.match(expMatch);
    if (experience) {
      and.push({ requiredYearsExperience: { lte: Number(experience[1]) } });
      remaining = remaining.replace(expMatch, '');
    }
  }

  const range = remaining.match(salaryRange);
  const salary = range ? null : remaining.match(amount) || remaining.match(currencyAmount);
  let desiredSalary;
  if (range || salary) {
    const toVnd = value => Math.round(Number(value.replace(',', '.')) * 1e6);
    const from = range ? toVnd(range[1]) : amount.test(remaining) ? toVnd(salary[2]) : Number(salary[2].replace(/[.,]/g, ''));
    const to = range ? toVnd(range[2]) : from;
    if (![from, to].every(vnd => Number.isSafeInteger(vnd) && vnd > 0 && vnd <= 1e9) || to < from) refuse();
    const relation = salary?.[1];
    desiredSalary = range ? (from + to) / 2 : from;
    if (range || !['duoi', 'toi da', 'den'].includes(relation)) {
      and.push({ OR: [{ maxSalary: { gte: from } }, { maxSalary: null, minSalary: { gte: from } }] });
    }
    if (range || ['duoi', 'toi da', 'den', 'khoang', 'tam'].includes(relation)) {
      and.push({ OR: [{ minSalary: { lte: to } }, { minSalary: null, maxSalary: { lte: to } }] });
    }
    remaining = remaining.replace((range || salary)[0], '');
  }
  const types = employmentTypes.filter(([pattern]) => pattern.test(remaining));
  if (types.length > 1) refuse();
  const employmentType = types[0]?.[1];
  if (employmentType) {
    and.push({ employmentType });
    remaining = remaining.replace(types[0][0], '');
  }
  if (/\b(?:luong|kinh nghiem)\b/.test(remaining)) refuse();

  const inferredPlace = remaining.match(/\b(?:tai|o|khu vuc)\s+([^,?!]+?)(?=\s+(?:voi|va|co|biet|su dung|khong|can|luong|ky nang|kinh nghiem|cho)\b|[,.?!]|$)/);
  const place = inferredPlace?.[1]?.trim();
  const location = place ? canonicalProvince(place) : undefined;
  if (inferredPlace && !location) refuse();
  if (location) remaining = remaining.replace(inferredPlace[0], '');
  if (/[0-9]/.test(remaining) && !/\b(?:node|html|css|react|angular|python|java|sql|dotnet|csharp|c\+\+|c#)\b/.test(remaining)) refuse();

  const skill = remaining.match(/\b(?:ky nang|biet|su dung)\s+([a-z][a-z0-9+.#-]*(?:\s+(?!va\b|voi\b|cho\b|nhe\b)[a-z0-9+.#-]+){0,2})/);
  const skillTerms = skill ? [skill[1].trim()] : [];
  if (skill) {
    and.push(criteriaFor(skillTerms, true));
    remaining = remaining.replace(skill[0], '');
  }
  const family = jobFamilies.find(item => item.pattern.test(remaining));
  const terms = family ? [...family.terms] : [];
  if (family) {
    and.push(criteriaFor(terms));
    remaining = remaining.replace(family.pattern, '');
  }
  const residue = remaining.replace(conversational, ' ').replace(/[?,.!:]+/g, ' ').replace(/\s+/g, ' ').trim()
    .replace(edge, '').trim();
  if (residue && !/^(?:toi|minh|em|mot|viec|co|can|voi|nao|khong|a|nhe)$/.test(residue)) {
    if (residue.length > 65 || residue.split(' ').length > 6 ||
        /\b(?:lich su|chinh tri|mon an|bong da|thoi tiet|cong thuc|chan doan|thuoc|ke chuyen|tien ao)\b/.test(residue)) refuse();
    and.push(criteriaFor([residue]));
    terms.push(residue);
  }
  if (!and.length && !profiles && !location) refuse();
  return { and, employer, location, profile: Boolean(profiles), terms, skillTerms, desiredSalary, employmentType };
}

const idOk = id => Number.isSafeInteger(id) && id > 0;
const skillSelect = { select: { skill: { select: { id: true, name: true } } } };

function directRelevance(row, criteria) {
  const title = fold(row.title ?? '');
  const category = fold(row.jobCategory?.nameVi ?? '');
  const industry = fold(row.company?.industry ?? '');
  const skills = new Set((row.skills ?? []).map(item => fold(item.skill?.name ?? '')));
  const relevance = criteria.terms.reduce((best, term) => {
    const key = fold(term);
    return Math.max(best, title === key ? 4 : title.includes(key) ? 3 : skills.has(key) ? 2 :
      category.includes(key) ? 1 : industry.includes(key) ? 0.5 : 0);
  }, 0);
  return relevance + criteria.skillTerms.filter(skill => skills.has(fold(skill))).length * 2;
}

async function localResults(client, actorId, text, now) {
  const criteria = parseSearch(text);
  const { and, employer, location, profile, desiredSalary } = criteria;
  const candidate = profile && await client.candidate.findUnique({ where: { userId: actorId }, select: {
    yearsExperience: true, desiredPosition: true, desiredLocation: true, location: true,
    desiredSalary: true, desiredEmploymentType: true, skills: skillSelect
  } });
  const hasProfileSignals = candidate && (candidate.desiredPosition || candidate.desiredLocation || candidate.location ||
    candidate.desiredSalary != null || candidate.yearsExperience != null || candidate.desiredEmploymentType || candidate.skills?.length);
  if (profile && !hasProfileSignals && !and.length && !location) {
    return { kind: 'JOB_RESULTS', jobs: [], message: 'Để gợi ý việc phù hợp với bạn, hãy cập nhật hồ sơ hoặc cho biết ngành, kỹ năng hay địa điểm mong muốn.', ctas: [{ kind: 'JOBS' }] };
  }
  const visible = publicJobEligibility(new Date(now), { includeDemo: true });
  const where = { ...visible, company: { ...visible.company, ...legacyTestCompanyExclusion() },
    ...(and.length && { AND: and }) };
  if (location) {
    const locations = await client.job.groupBy({ by: ['location'], where: { ...where, location: { not: null } } });
    where.location = { in: locations.map(row => row.location).filter(value => includesProvince(value, location)) };
  }
  const rows = await client.job.findMany({
    where,
    select: {
      id: true, title: true, location: true, company: { select: { id: true, name: true, industry: true } },
      jobCategory: { select: { nameVi: true } }, requiredYearsExperience: true, minSalary: true, maxSalary: true,
      employmentType: true, skills: { select: { isRequired: true, ...skillSelect.select } }
    },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: 200
  });
  const rankProfile = hasProfileSignals ? { ...candidate } : {};
  if (desiredSalary != null) rankProfile.desiredSalary = desiredSalary;
  if (location) rankProfile.desiredLocation = location;
  if (criteria.employmentType) rankProfile.desiredEmploymentType = criteria.employmentType;
  const ranked = rows.map(row => ({ row, direct: directRelevance(row, criteria),
    matching: Object.keys(rankProfile).length ? calculateMatchScore(rankProfile, row).score : 0 }))
    .sort((a, b) => b.direct - a.direct || b.matching - a.matching).map(item => item.row);
  const companies = new Set();
  const jobs = [];
  for (const row of ranked) {
    if (!idOk(row.id) || !idOk(row.company?.id) || typeof row.title !== 'string' || typeof row.company.name !== 'string') continue;
    if (employer && companies.has(row.company.id)) continue;
    companies.add(row.company.id);
    jobs.push({ id: row.id, title: row.title.slice(0, 180), location: row.location?.slice(0, 120),
      company: { id: row.company.id, name: row.company.name.slice(0, 160) } });
    if (jobs.length === 5) break;
  }
  const message = jobs.length ?
    (employer ? 'Các doanh nghiệp đang có vị trí công khai theo tiêu chí của bạn.' : 'Các việc làm công khai phù hợp với tiêu chí của bạn.') :
    'Chưa có kết quả phù hợp. Bạn có thể mở rộng địa điểm, điều chỉnh mức lương hoặc thử một kỹ năng khác.';
  return { kind: 'JOB_RESULTS', jobs, message, showCompanies: employer, ctas: [{ kind: 'JOBS' }] };
}

module.exports = { QUESTION_POLICY, groups, localResults, parseSearch };
