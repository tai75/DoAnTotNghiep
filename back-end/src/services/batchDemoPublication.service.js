const demoModerationNote = '[JOBCONNECT_DEV_BATCH01]';
const devUuidHash = 'fe50c99db107b7162353edf5c9dd6b2e84748b110368a50cab60dcbfe7ba0eaa';
const batchJobIds = Object.freeze(Array.from({ length: 30 }, (_, index) => 28 + index));
// The original seed companies are identified by ID on the pinned DEV database only.
const legacyTestCompanyIds = Object.freeze([1, 2]);
let pinnedDev = false;

async function initializeBatchDemoPublication(database, config) {
  pinnedDev = false;
  if (config.nodeEnv !== 'development' || config.bindHost !== '127.0.0.1') return;
  const [row] = await database.$queryRaw`SELECT DATABASE() AS db, @@port AS port, SHA2(@@server_uuid, 256) AS uuidHash`;
  pinnedDev = row?.db === 'job_connect' && Number(row.port) === 33316 && row.uuidHash === devUuidHash;
}

function isPinnedDemoDev() { return pinnedDev; }

function isBatchDemoJob(companyId, jobId) {
  return batchJobIds.includes(jobId) && companyId === 12 + Math.floor((jobId - 28) / 2);
}

async function canPublishBatchDemo(database, company, jobId) {
  if (!pinnedDev || !isBatchDemoJob(company.id, jobId) || company.status !== 'ACTIVE'
    || company.verificationStatus !== 'UNVERIFIED' || company.verificationSource != null) return false;
  const recruiterId = company.id + 8;
  const email = `ntd${company.id - 1}@gmail.com`;
  const [approved] = await database.$queryRaw`
    SELECT v.id
    FROM company_verification_requests v
    JOIN recruiters r ON r.company_id = v.company_id AND r.user_id = v.submitted_by_user_id
    JOIN users u ON u.id = r.user_id AND u.role = 'RECRUITER' AND u.status = 'ACTIVE'
    JOIN audit_logs a ON a.entity = 'CompanyVerificationRequest' AND a.entity_id = v.id
      AND a.action = 'COMPANY_VERIFICATION_DEMO_APPROVED' AND a.user_id = v.reviewed_by_user_id
    WHERE v.id = ${company.id} AND v.company_id = ${company.id} AND v.status = 'APPROVED'
      AND v.submitted_by_user_id = ${recruiterId} AND BINARY u.email = ${email}
      AND v.reviewed_at IS NOT NULL AND CHAR_LENGTH(TRIM(v.review_note)) > 0
      AND v.company_version + 1 = ${company.verificationVersion}
      AND JSON_UNQUOTE(JSON_EXTRACT(a.metadata, '$.devDemo')) = 'true'
    LIMIT 1`;
  return Boolean(approved);
}

function legacyTestCompanyExclusion() {
  return pinnedDev ? { id: { notIn: legacyTestCompanyIds } } : {};
}

function demoJobExclusion(includeDemo) {
  const marked = [{ moderationNote: { not: null } }, { moderationNote: demoModerationNote }];
  if (pinnedDev && includeDemo) {
    marked.push({ NOT: { id: { in: [...batchJobIds] }, jobCategory: { is: { isActive: true } } } });
  }
  return { NOT: { AND: marked } };
}

function publicDemoJob({ moderationNote, ...job }) {
  return { ...job, ...(pinnedDev && moderationNote === demoModerationNote && isBatchDemoJob(job.companyId, job.id) && { isDevDemo: true }) };
}

module.exports = { initializeBatchDemoPublication, isPinnedDemoDev, isBatchDemoJob, canPublishBatchDemo, demoJobExclusion, demoModerationNote, publicDemoJob, legacyTestCompanyExclusion };
