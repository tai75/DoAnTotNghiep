const { z } = require('zod');
const { redactText } = require('./aiRedaction.service');
const { publicJobEligibility } = require('./publicJobEligibility.service');
const { AiChatError } = require('./aiChatRuntime.service');
const { OPERATION_ID, LEGACY_ID } = require('./aiChatOperation');

const topics = ['CV_PREP', 'INTERVIEW_PREP'];
const OUTPUT_LIMIT = 512;
const MAX_PROVIDER_BODY = 8192;
const MAX_PROVIDER_REPLY = 48 * 1024;
const cutoff = (value, limit) => typeof value === 'string' ? Array.from(value).slice(0, limit).join('') : null;
const unsafe = (value, lines = false) => /[\p{Cc}\p{Cf}\p{Cs}]/u.test(lines ? value.replace(/\n/g, '') : value);
const urlOrContact = /(?:www\.|https?:|mailto:|[a-z][a-z0-9+.-]*:\/\/)|[\w.%+-]+@[\w.-]+/iu;
const redactOutbound = value => redactText(value.replace(/\b(?:www\.|mailto:|[a-z][a-z0-9+.-]*:\/\/)[^\s)]+/giu, '[URL_CA_NHAN]'));
const normalized = (minimum, maximum, lines = false) => z.string()
  .transform(value => value.replace(/\r\n?/g, '\n').normalize('NFC'))
  .refine(value => !unsafe(value, lines))
  .transform(value => value.trim())
  .refine(value => Array.from(value).length >= minimum && Array.from(value).length <= maximum);
const topic = z.enum(topics);
const turnId = z.string().regex(LEGACY_ID).transform(value => value.toLowerCase());
const operationId = z.string().regex(OPERATION_ID);
const keyword = normalized(2, 120).refine(value => !urlOrContact.test(value) && redactText(value) === value);
const question = normalized(1, 1000, true);
const empty = z.object({}).strict();
const querySchema = z.object({ turnId: turnId.optional() }).strict();
const recoveryQuery = z.object({ operationId }).strict();
const inputSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('search'), keyword }).strict(),
  z.object({ action: z.literal('prepare'), topic: z.enum(['SEARCH', ...topics]), message: question }).strict(),
  z.object({ action: z.literal('reserve'), operationId, topic, message: question }).strict(),
  z.object({ action: z.literal('dispatch'), operationId, topic, message: question }).strict(),
  z.object({ action: z.literal('fence'), operationId }).strict()
]);

const instructions = {
  CV_PREP: 'Hướng dẫn chung cách tổ chức CV: mục tiêu, kỹ năng và ví dụ từ dự án hoặc học tập. Không giả định hồ sơ cá nhân.',
  INTERVIEW_PREP: 'Gợi ý chuẩn bị phỏng vấn và luyện ví dụ tình huống, việc đã làm và kết quả. Không giả định lịch hẹn cá nhân.'
};
const topicCtas = {
  CV_PREP: 'RESUME_LIBRARY', INTERVIEW_PREP: 'INTERVIEWS'
};
const providerEnvelope = z.object({
  systemInstruction: z.object({ parts: z.tuple([z.object({ text: z.string() }).strict()]) }).strict(),
  contents: z.tuple([z.object({ role: z.literal('user'), parts: z.tuple([z.object({ text: z.string() }).strict()]) }).strict()]),
  generationConfig: z.object({ maxOutputTokens: z.literal(OUTPUT_LIMIT) }).strict()
}).strict();

function advicePayload(kind, message, { generalGuidance = false } = {}) {
  const instruction = redactOutbound('Bạn là trợ lý tìm việc Job Connect. Trả lời ngắn bằng tiếng Việt và chỉ dùng văn bản thường. ' +
    'Chỉ trả lời chủ đề được chỉ định. Nói rõ khi thiếu thông tin. Không cung cấp URL, ID của tin, dữ liệu cá nhân hay tuyên bố đã thực hiện thao tác. ' +
    instructions[kind] + (generalGuidance ? ' Chỉ đưa lời khuyên chung. Không đặt tên doanh nghiệp, mô tả tin đang tuyển, hoặc tuyên bố đã tìm thấy một công việc.' : ''));
  const input = redactOutbound(message);
  const payload = providerEnvelope.parse({
    systemInstruction: { parts: [{ text: instruction }] },
    contents: [{ role: 'user', parts: [{ text: input }] }],
    generationConfig: { maxOutputTokens: OUTPUT_LIMIT }
  });
  const body = JSON.stringify(payload);
  if (!input || !instructions[kind] || unsafe(input, true) || Array.from(instruction + input).length > 3000 ||
    Buffer.byteLength(body) > MAX_PROVIDER_BODY) throw new AiChatError('AI_CHAT_INVALID_REQUEST');
  return body;
}

const confirmedRejections = new Set([400, 401, 403, 404, 429]);
async function readAdvice(response, { generalGuidance = false } = {}) {
  if (!response.ok) {
    void response.body?.cancel().catch(() => {});
    if (confirmedRejections.has(response.status)) return { rejected: true };
    throw new Error('Provider outcome is unconfirmed');
  }

  const reader = response.body?.getReader();
  if (!reader) throw new Error('Provider response has no readable body');
  const chunks = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value.byteLength > MAX_PROVIDER_REPLY - total) throw new Error('Provider response exceeded the read limit before EOF');
      total += value.byteLength;
      chunks.push(value);
    }
  } finally {
    // Cancellation is local. Only a successful read through EOF reaches validation below.
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
  let data;
  try { data = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks, total))); }
  catch { return { invalid: true }; }
  const reportedTokens = data?.usageMetadata?.candidatesTokenCount;
  if (reportedTokens !== undefined && (!Number.isSafeInteger(reportedTokens) || reportedTokens < 0 || reportedTokens > OUTPUT_LIMIT)) {
    return { invalid: true };
  }
  const candidate = Array.isArray(data?.candidates) && data.candidates.length === 1 ? data.candidates[0] : null;
  const parts = candidate?.content?.parts;
  if (candidate?.finishReason !== 'STOP' || candidate.content?.role !== 'model' || !Array.isArray(parts) || !parts.length ||
    !parts.every(part => part && Object.hasOwn(part, 'text') && typeof part.text === 'string' &&
      Object.keys(part).every(key => key === 'text' || (key === 'thoughtSignature' && typeof part[key] === 'string')))) {
    return { invalid: true };
  }
  const message = redactText(parts.map(part => part.text).join('\n')).trim();
  const vacancyClaim = /(?:đang tuyển|tin tuyển dụng sau|tôi đã tìm thấy|vị trí đang mở|công ty [\p{Lu}]|doanh nghiệp [\p{Lu}])/u.test(message ?? '');
  if (!message || Array.from(message).length > 1800 || unsafe(message, true) || urlOrContact.test(message) ||
    /[<>]/u.test(message) || generalGuidance && vacancyClaim) {
    return { invalid: true };
  }
  return { message };
}

async function searchJobs(client, value, now) {
  const term = value.replace(/[\\%_]/g, character => '\\' + character);
  const rows = await client.job.findMany({
    where: { ...publicJobEligibility(new Date(now)),
      AND: [{ OR: [{ title: { contains: term } }, { description: { contains: term } }] }] },
    select: { id: true, title: true, location: true, company: { select: { name: true } } },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: 3
  });
  const jobs = rows.slice(0, 3).filter(row => Number.isSafeInteger(row.id) && row.id > 0 && typeof row.title === 'string')
    .map(row => ({ id: row.id, title: cutoff(row.title, 180), location: cutoff(row.location, 120),
      company: { name: cutoff(row.company?.name, 160) } }));
  return { kind: 'JOB_RESULTS', message: jobs.length ? 'Các tin công khai phù hợp với từ khóa.' : 'Chưa có tin phù hợp với từ khóa.',
    jobs, ctas: [...(jobs[0] ? [{ kind: 'JOB_DETAIL', jobId: jobs[0].id }] : []), { kind: 'JOBS' }] };
}

module.exports = { inputSchema, querySchema, recoveryQuery, empty, turnId, advicePayload, readAdvice, searchJobs, topicCtas };
