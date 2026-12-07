'use strict';

const { createHash } = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const { Prisma, PrismaClient } = require('@prisma/client');
const { directoryBoundary } = require('../storage/boundary');
const { reconcile } = require('../storage/reconcile');

const policyPath = path.join(__dirname, '../config/startup-activation-policy.json');
const profilePath = path.join(__dirname, '../config/startup-activation-profile.json');
const migrationsPath = path.join(__dirname, '../../prisma/migrations');
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const isDigest = value => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
const profileDigests = ['dispositionSha256', 'databaseUuidSha256', 'migrationLedgerSha256',
  'clientSchemaSha256', 'storageRootSha256'];

// The completed DEV baseline was recorded with migrate resolve --applied.
// DATABASE_BASELINE_PLAN.md and the approved migration ledger pin this exact set.
const historicalBaseline = new Map([
  ['20261026000000_baseline_07fef94', 'f1375f60fdc886da2c98f0886819449a36bf2e2568581383671d4690247616fe'],
  ['20261026120000_add_employment_type_enum', 'f2bcdd43da95df3c718efe632e26cd40ed55a1e99d55366fb27ddd2ad29679f1'],
  ['20261026123000_add_candidate_profiles_and_interactions', '4cbcec834cae7d8e7438f4a1225cded81d4b2922710997a598957b18a3688785'],
  ['20261026124000_add_job_moderation_note', 'b4501b0cbad7eff4249d4824f21de1b27cec99be730a3cc1190a672cba51529d'],
  ['20261026124500_add_refresh_tokens', 'cf3990f653c2cfe5c413af41a894b97dce3d7192d661fd1d11e9042d66800ebd'],
  ['20261026125000_redesign_match_scores', '790e0350a226229681f7f498959401da6a837bd31aaabca8f44f253622b040b1'],
  ['20261102164500_add_job_required_years_experience', '329c06053fab4c7578cc867352c6619469a309d3a95405112a10463b259d2687'],
  ['20261102171500_add_job_screening_questions', '7c76d183372ab739ccb7578ce41d4305b7777585cc7d6ea59074f6db1eff33f9'],
  ['20261102183900_add_job_alerts', 'c0610529bdb8a33a54d6e2db728f91e5ada178961f3f2573096de480d5904df5'],
  ['20261102190000_add_application_notes', '49fe8bba7e07ee966c0a20008d70d9dd5d151b95a562416ec7b604152840b2a5'],
  ['20261102191500_add_talent_search_and_job_views', '31671cd96a4854ad773a0bc2c02941747a8827d4bebe3d43da2f716093b19f08'],
  ['20261102192500_add_company_follows_reviews', '13069224d0d02a6ec99916e84a0cead084ab49eb0765c3a9ba1ba599a3a0c269'],
  ['20261102194500_add_resume_job_analyses', '37a1b2acabc15924f890cb9d99319fd554e6e5b7ed097bd6c68c91c2e7c01144'],
  ['20261102195500_add_matching_v2_cache', '656ca49fab270ca9eed33187ef41569a97cd88b871206e14c87e6e25d6928a45'],
  ['20261102200500_add_conversations_messages', 'ebdaf3bf3ef8ee59801fa49c2609321cc2e0d1db14783c17577c6793344bb5e0'],
  ['20261102201500_reconcile_migration_schema', 'eefa6a2fb4167c0011e74121d52fde105ecb1982b91884500cc6fdb78baab637'],
]);
const historicalBaselineDigest = digest(JSON.stringify([...historicalBaseline]));

class CvStartupGateError extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}

function requireGate(condition, code) {
  if (!condition) throw new CvStartupGateError(code);
}

async function readProfile(config) {
  let policy;
  let profileBytes;
  try {
    policy = JSON.parse(await fs.readFile(policyPath, 'utf8'));
    profileBytes = await fs.readFile(profilePath).catch(error => {
      if (error.code !== 'ENOENT') throw error;
      return null;
    });
  } catch {
    throw new CvStartupGateError('CV_ACTIVATION_POLICY_UNAVAILABLE');
  }
  if (policy?.mode === 'optional') {
    requireGate(Object.keys(policy).length === 1 && !profileBytes && !config.legacyResumeDisposition &&
      process.env.CV_ACTIVATION_READ_DATABASE_URL === undefined, 'CV_ACTIVATION_POLICY_MISMATCH');
    return null;
  }
  requireGate(policy?.mode === 'required' && Object.keys(policy).length === 2 && isDigest(policy.profileSha256),
    'CV_ACTIVATION_POLICY_INVALID');
  requireGate(profileBytes && digest(profileBytes) === policy.profileSha256, 'CV_ACTIVATION_PROFILE_UNVERIFIED');

  let profile;
  try { profile = JSON.parse(profileBytes.toString('utf8')); }
  catch { throw new CvStartupGateError('CV_ACTIVATION_PROFILE_UNVERIFIED'); }
  requireGate(profile?.format === 1 && Number.isSafeInteger(profile.dispositionVersion) && profile.dispositionVersion > 0 &&
    profileDigests.every(field => isDigest(profile[field])), 'CV_ACTIVATION_PROFILE_UNVERIFIED');
  const disposition = config.legacyResumeDisposition;
  requireGate(disposition?.version === profile.dispositionVersion && disposition?.identity === profile.dispositionSha256,
    'CV_ACTIVATION_DISPOSITION_UNVERIFIED');
  return profile;
}

function databaseUrls() {
  try {
    const writer = new URL(process.env.DATABASE_URL);
    const reader = new URL(process.env.CV_ACTIVATION_READ_DATABASE_URL);
    const valid = url => url.protocol === 'mysql:' && url.username && !url.search && !url.hash &&
      /^\/[A-Za-z0-9_]{1,64}$/.test(url.pathname);
    requireGate(valid(writer) && valid(reader) && writer.host === reader.host && writer.pathname === reader.pathname &&
      decodeURIComponent(writer.username) !== decodeURIComponent(reader.username), 'CV_ACTIVATION_DB_TARGET_UNVERIFIED');
    return { reader, schema: writer.pathname.slice(1), port: Number(writer.port || '3306') };
  } catch {
    throw new CvStartupGateError('CV_ACTIVATION_DB_TARGET_UNVERIFIED');
  }
}

async function verifyDatabase(client, profile, expected) {
  const [identity] = await client.$queryRaw`SELECT DATABASE() AS db, @@port AS port, SHA2(@@server_uuid, 256) AS uuidHash`;
  requireGate(identity?.db === expected.schema && Number(identity.port) === expected.port &&
    identity.uuidHash === profile.databaseUuidSha256, 'CV_ACTIVATION_DB_IDENTITY_UNVERIFIED');
}

async function verifyReadOnlyPrincipal(reader, expected) {
  const rows = await reader.$queryRaw`SHOW GRANTS FOR CURRENT_USER()`;
  const grants = rows.map(row => Object.values(row)[0]);
  requireGate(grants.length === 2 && grants.every(grant => typeof grant === 'string' && !/ WITH | ROLE /iu.test(grant)) &&
    grants.some(grant => grant.startsWith('GRANT USAGE ON *.* TO ')) &&
    grants.some(grant => grant.startsWith(`GRANT SELECT ON \`${expected.schema}\`.* TO `)), 'CV_ACTIVATION_READER_UNVERIFIED');
}

async function verifyLedger(reader, profile) {
  const names = (await fs.readdir(migrationsPath, { withFileTypes: true })).filter(entry => entry.isDirectory())
    .map(entry => entry.name).sort();
  const pins = await Promise.all(names.map(async name => [name, digest(await fs.readFile(path.join(migrationsPath, name, 'migration.sql')))]));
  requireGate(pins.length > 0 && digest(JSON.stringify(pins)) === profile.migrationLedgerSha256, 'CV_ACTIVATION_LEDGER_UNVERIFIED');
  const useHistoricalBaseline = profile.historicalBaselineSha256 !== undefined;
  requireGate(!useHistoricalBaseline || (profile.historicalBaselineSha256 === historicalBaselineDigest &&
    [...historicalBaseline].every(([name, checksum]) => pins.some(([pinnedName, pinnedChecksum]) =>
      pinnedName === name && pinnedChecksum === checksum))), 'CV_ACTIVATION_LEDGER_UNVERIFIED');
  const rows = await reader.$queryRaw`SELECT migration_name AS name, checksum,
    finished_at IS NOT NULL AS finished, rolled_back_at IS NULL AS live, applied_steps_count AS steps
    FROM _prisma_migrations ORDER BY migration_name`;
  requireGate(rows.length === pins.length && rows.every((row, index) => {
    const expectedZero = useHistoricalBaseline && historicalBaseline.get(row.name) === row.checksum;
    const steps = Number(row.steps);
    return row.name === pins[index][0] && row.checksum === pins[index][1] &&
      Number(row.finished) === 1 && Number(row.live) === 1 &&
      (typeof row.steps === 'number' || typeof row.steps === 'bigint') && Number.isSafeInteger(steps) &&
      (expectedZero ? steps === 0 : steps > 0);
  }), 'CV_ACTIVATION_LEDGER_UNVERIFIED');
}

async function verifyClient(profile) {
  let schema;
  try { schema = await fs.readFile(require.resolve('.prisma/client/schema.prisma')); }
  catch { throw new CvStartupGateError('CV_ACTIVATION_CLIENT_UNVERIFIED'); }
  const fields = Prisma.dmmf.datamodel.models.find(model => model.name === 'CandidateResume')?.fields;
  requireGate(digest(schema) === profile.clientSchemaSha256 && fields?.some(field => field.name === 'archivedAt' && field.type === 'DateTime') &&
    fields.some(field => field.name === 'lifecycleVersion' && field.type === 'Int'), 'CV_ACTIVATION_CLIENT_UNVERIFIED');
}

async function verifyInventory(config, reader, profile) {
  requireGate(digest(path.resolve(config.storageRoot)) === profile.storageRootSha256, 'CV_ACTIVATION_STORAGE_UNVERIFIED');
  const storage = directoryBoundary(config.storageRoot);
  try {
    await storage.initialize({ create: false });
    requireGate(digest(await fs.realpath(config.storageRoot)) === profile.storageRootSha256, 'CV_ACTIVATION_STORAGE_UNVERIFIED');
  } catch { throw new CvStartupGateError('CV_ACTIVATION_STORAGE_UNVERIFIED'); }

  // Release inventory may only read the approved managed root. Any reference
  // that requires a compatibility directory must be resolved in a separate scope.
  const result = await reconcile({ ...config, legacyUploadsDirectory: undefined, legacyLogosDirectory: undefined }, reader);
  requireGate(!result.blockers.includes('LEGACY_DISPOSITION_STALE'), 'CV_ACTIVATION_LINEAGE_STALE');
  // Builder can retain a receipt after file deletion or reserve a key before writing any bytes.
  const onlyOptionalBuilderReferences = result.uncertainReferences.every(({ reason, sources }) => {
    const names = Object.keys(sources);
    return reason === 'FILE_NOT_REQUIRED_IN_STATE' && names.length > 0 &&
      names.every(name => name === 'CvResumePublish.storageKey' || name === 'CvPdfExport.storageKey');
  });
  const onlyVerifiedBuilderWitnesses = result.uncertainFiles.every(issue =>
    issue.location === 'cv-artifacts' && issue.reason === 'VERIFIED_BUILDER_ARTIFACT_WITNESS' && !issue.blocking);
  requireGate(result.blockers.length === 1 && result.blockers[0] === 'LEGACY_BYTES_UNVERIFIED' &&
    result.historicalUnavailable?.length === 1 && result.historicalUnavailable[0].count === 1 &&
    result.missing.length === 0 && onlyVerifiedBuilderWitnesses && onlyOptionalBuilderReferences &&
    result.inventoryComplete === false && result.orphanCandidates.length === 0, 'CV_ACTIVATION_INVENTORY_UNVERIFIED');
  try { await storage.check(); }
  catch { throw new CvStartupGateError('CV_ACTIVATION_STORAGE_UNVERIFIED'); }
}

async function verifyCvStartup(config, writer) {
  const profile = await readProfile(config);
  if (!profile) return;
  await verifyClient(profile);
  const expected = databaseUrls();
  const reader = new PrismaClient({ datasourceUrl: expected.reader.href });
  try {
    await verifyDatabase(reader, profile, expected);
    await verifyDatabase(writer, profile, expected);
    await verifyReadOnlyPrincipal(reader, expected);
    await verifyLedger(reader, profile);
    await reader.candidateResume.findFirst({ select: { id: true, archivedAt: true, lifecycleVersion: true } });
    await verifyInventory(config, reader, profile);
    await verifyDatabase(reader, profile, expected);
    await verifyDatabase(writer, profile, expected);
  } catch (error) {
    if (error instanceof CvStartupGateError) throw error;
    throw new CvStartupGateError('CV_ACTIVATION_PREFLIGHT_UNAVAILABLE');
  } finally {
    await reader.$disconnect();
  }
}

module.exports = { verifyCvStartup, CvStartupGateError };
