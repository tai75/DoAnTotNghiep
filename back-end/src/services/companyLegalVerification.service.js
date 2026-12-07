const { createHash } = require('node:crypto');
const { z } = require('zod');
const ApiError = require('../utils/apiError');

const verificationKinds = Object.freeze({ INITIAL: 'INITIAL', SUPPLEMENT: 'SUPPLEMENT', NAME_CHANGE: 'NAME_CHANGE' });
const requestNamespaces = { SUPPLEMENT: 's', NAME_CHANGE: 'n' };
const taxCodeSchema = z.string().trim().regex(/^\d{10}(?:-\d{3})?$/, 'Nhập mã số thuế 10 chữ số, có thể kèm hậu tố -XXX');
const legalFields = ['name', 'taxCode', 'address'];
const hasValue = value => Boolean(value?.trim());

const verificationRequestBody = z.object({
  requestKey: z.string().uuid().transform(value => value.toLowerCase()),
  expectedVerificationVersion: z.string().regex(/^\d+$/).pipe(z.coerce.number().int().min(0).max(2_147_483_645)),
  kind: z.enum(Object.values(verificationKinds)).default(verificationKinds.INITIAL),
  name: z.string().trim().min(2).max(180).optional(),
  taxCode: taxCodeSchema.optional(),
  address: z.string().trim().min(1).max(255).optional(),
}).strict().superRefine((body, context) => {
  const issue = (field, message) => context.addIssue({ code: 'custom', path: [field], message });
  if (body.kind === verificationKinds.NAME_CHANGE) {
    if (!body.name) issue('name', 'Vui lòng nhập tên doanh nghiệp đề nghị');
  } else if (body.name !== undefined) {
    issue('name', 'Chỉ nhập tên mới khi đề nghị đổi tên');
  }
  if (body.kind === verificationKinds.INITIAL) {
    for (const field of ['taxCode', 'address']) {
      if (body[field] !== undefined) issue(field, 'Vui lòng lưu thông tin trước khi gửi xác minh');
    }
  }
});

function requestIdentity(companyId, body, fileName, pdf) {
  const prefix = String(companyId);
  const uuid = body.requestKey;
  const originalKey = prefix + ':' + uuid;
  const family = [{ requestKey: originalKey }, ...Object.values(requestNamespaces).map(namespace => ({
    requestKey: { startsWith: [prefix, namespace, uuid, ''].join(':') },
  }))];
  if (body.kind === verificationKinds.INITIAL) return { key: originalKey, family };
  // Include every mutable form value so that a lost response can be retried after approval.
  const fileDigest = createHash('sha256').update(pdf).digest('base64url');
  const fingerprint = createHash('sha256').update(JSON.stringify([
    body.kind, body.expectedVerificationVersion, body.name, body.taxCode, body.address, fileName, fileDigest,
  ])).digest('base64url');
  return { key: [prefix, requestNamespaces[body.kind], uuid, fingerprint].join(':'), family };
}

function verificationKind(requestKey) {
  const match = /^[1-9]\d*:(s|n):[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}:[\w-]{43}$/.exec(requestKey);
  if (!match) return verificationKinds.INITIAL;
  return match[1] === 's' ? verificationKinds.SUPPLEMENT : verificationKinds.NAME_CHANGE;
}

function describeVerificationRequest({ requestKey, ...request }) {
  return { ...request, kind: verificationKind(requestKey) };
}

async function hasApprovedLicense(database, companyId) {
  const [result] = await database.$queryRaw`
    SELECT EXISTS (
      SELECT 1 FROM company_verification_requests
      WHERE company_id = ${companyId} AND status = 'APPROVED'
        AND CHAR_LENGTH(TRIM(license_file_name)) > 0 AND OCTET_LENGTH(license_pdf) > 0
    ) AS present`;
  return Boolean(Number(result.present));
}

async function legalVerificationState(database, company) {
  if (company.verificationStatus !== 'VERIFIED') return undefined;
  const [licensePresent, pending] = await Promise.all([
    hasApprovedLicense(database, company.id),
    database.companyVerificationRequest.findFirst({ where: { companyId: company.id, status: 'PENDING' }, select: { id: true } }),
  ]);
  return {
    missingTaxCode: !hasValue(company.taxCode),
    missingAddress: !hasValue(company.address),
    missingLicense: !licensePresent,
    pending: Boolean(pending),
  };
}

async function buildLegalProposal(database, company, body) {
  if (body.kind === verificationKinds.SUPPLEMENT && hasValue(company.taxCode) && hasValue(company.address)
    && await hasApprovedLicense(database, company.id)) {
    throw new ApiError(409, 'Hồ sơ pháp lý đã có đủ thông tin', { code: 'COMPANY_LEGAL_PROFILE_COMPLETE' });
  }
  if (body.name === company.name?.trim()) throw new ApiError(422, 'Tên đề nghị phải khác tên hiện tại');
  const proposal = { name: body.name ?? company.name };
  for (const field of ['taxCode', 'address']) {
    if (body[field] !== undefined && hasValue(company[field])) {
      throw new ApiError(409, 'Chỉ được bổ sung thông tin pháp lý còn thiếu', { code: 'COMPANY_VERIFIED_IDENTITY_LOCKED' });
    }
    proposal[field] = body[field] ?? company[field];
  }
  if (!legalFields.every(field => hasValue(proposal[field]))) {
    throw new ApiError(422, 'Vui lòng bổ sung tên, địa chỉ và mã số thuế');
  }
  return proposal;
}

function legalApprovalFields(company, request, kind) {
  const snapshot = { name: request.companyName, taxCode: request.taxCode, address: request.address };
  if (!legalFields.every(field => hasValue(snapshot[field]))
    || (kind === verificationKinds.NAME_CHANGE ? snapshot.name === company.name : snapshot.name !== company.name)) {
    throw new ApiError(409, 'Tên hoặc thông tin pháp lý của hồ sơ không còn phù hợp');
  }
  const data = kind === verificationKinds.NAME_CHANGE ? { name: snapshot.name } : {};
  for (const field of ['taxCode', 'address']) {
    if (!hasValue(company[field])) data[field] = snapshot[field];
    else if (snapshot[field] !== company[field]) {
      throw new ApiError(409, 'Hồ sơ đang chờ duyệt đề nghị thay đổi trường pháp lý đã khóa');
    }
  }
  return data;
}

module.exports = {
  verificationKinds, verificationRequestBody, taxCodeSchema, requestIdentity, verificationKind,
  describeVerificationRequest, legalVerificationState, buildLegalProposal, legalApprovalFields,
};
