'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { directoryBoundary } = require('./boundary');
const { safeManifestPath } = require('./maintenance');
const { verifiedLineage, reason, resumeSelect, applicationSelect } = require('../services/legacyResumeDisposition');

const namespaces = ['resumes', 'logos', 'cv-artifacts'];
const legacyKey = {
  resumes: /^[0-9a-f]{32}\.(?:pdf|docx)$/i,
  logos: /^[0-9a-f]{32}\.(?:png|jpe?g)$/i
};
const managedKey = (namespace, key) => namespace === 'cv-artifacts'
  ? key.endsWith('.pdf') && key === key.toLowerCase() && safeManifestPath('resumes/' + key)
  : safeManifestPath(namespace + '/' + key);
const artifactWitness = /^([0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.pdf)\.owned-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const publishFence = /^![0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const fenceHash = '!' + '0'.repeat(63);
const exportStates = new Set(['QUEUED', 'RENDERING', 'READY', 'FAILED', 'CANCELLED', 'EXPIRED']);
const publishStates = new Set(['PENDING', 'RETRYABLE', 'COMMITTED', 'ABANDONED']);
const positiveId = id => Number.isSafeInteger(id) && id > 0;
const aliasOf = value => value.toLowerCase();
const sorted = values => [...values].sort();

const projections = {
  candidateResume: { id: true, path: true },
  application: { resumeId: true, resumePathSnapshot: true },
  company: { logoUrl: true },
  candidate: { resumeUrl: true },
  cvPdfExport: { storageKey: true, status: true },
  cvResumePublish: { storageKey: true, status: true, resumeId: true, inputHash: true }
};

function projectionFor(policy) {
  return policy ? { ...projections, candidateResume: resumeSelect, application: applicationSelect } : projections;
}

async function readReferences(database, projection) {
  return database.$transaction(async tx => {
    const tables = {};
    for (const [table, select] of Object.entries(projection)) {
      const rows = await tx[table].findMany({ select });
      if (!Array.isArray(rows) || rows.some(row => !row || Object.keys(select).some(field => row[field] === undefined))) {
        throw new Error('Incomplete reference projection');
      }
      tables[table] = rows;
    }
    return tables;
  }, { isolationLevel: 'RepeatableRead' });
}

function fingerprint(tables, projection, policy) {
  const hash = createHash('sha256');
  hash.update(JSON.stringify(policy ? [policy.version, policy.identity] : null));
  for (const [table, select] of Object.entries(projection)) {
    hash.update(JSON.stringify([table, sorted(tables[table].map(row =>
      JSON.stringify(Object.keys(select).map(field => row[field]))))]));
  }
  return hash.digest('hex');
}

function keyLocation(namespace, key, allowLegacy) {
  if (typeof key !== 'string') return null;
  if (managedKey(namespace, key)) return namespace;
  if (allowLegacy && legacyKey[namespace]?.test(key)) return 'legacy-' + namespace;
  return null;
}

function pathFromUrl(value, namespace) {
  if (typeof value !== 'string') return null;
  const prefix = namespace === 'logos' ? '/assets/logos/' : '/uploads/';
  const localKey = pathname => pathname.slice(prefix.length);
  if (value.startsWith(prefix)) return localKey(value.split(/[?#]/, 1)[0]);
  if (namespace === 'logos' && keyLocation(namespace, value, true)) return value;
  if (!/^https?:\/\//i.test(value) || /[\\\p{Cc}\s]/u.test(value)) return null;
  try {
    const url = new URL(value);
    const rawPath = /^https?:\/\/[^/?#]+([^?#]*)/i.exec(value)?.[1];
    const decodedPath = decodeURIComponent(rawPath);
    // Do not let the URL parser turn traversal, encoded separators or lookalike paths into local proof.
    if ([url.pathname, rawPath, decodedPath].some(name => aliasOf(name).startsWith(prefix))) {
      return rawPath.startsWith(prefix) && rawPath === url.pathname && rawPath === decodedPath ? localKey(rawPath) : null;
    }
    if (keyLocation(namespace, path.posix.basename(decodedPath), true)) return null;
    return { external: true };
  } catch {
    return null;
  }
}

function collect(tables, historical) {
  const references = new Map();
  const invalid = new Map();
  const externalReferences = {};
  const resumesById = new Map();
  let nonFileFences = 0;

  function invalidReference(source, reason) {
    const code = source + ':' + reason;
    const prior = invalid.get(code);
    invalid.set(code, { source, reason, count: (prior?.count || 0) + 1 });
  }

  function add(source, namespace, key, required = true, allowLegacy = true) {
    const location = keyLocation(namespace, key, allowLegacy);
    if (!location) {
      invalidReference(source, 'INVALID_REFERENCE_FORMAT');
      return;
    }
    const reference = location + '/' + key;
    const alias = aliasOf(reference);
    if (!references.has(alias)) references.set(alias, { paths: new Set(), sources: {}, fileRequired: false });
    const summary = references.get(alias);
    summary.paths.add(reference);
    summary.sources[source] = (summary.sources[source] || 0) + 1;
    summary.fileRequired ||= required;
  }

  function addUrl(source, namespace, value) {
    if (value === null) return;
    const key = pathFromUrl(value, namespace);
    if (key?.external === true) externalReferences[source] = (externalReferences[source] || 0) + 1;
    else add(source, namespace, key);
  }

  for (const row of tables.candidateResume) {
    if (!positiveId(row.id) || resumesById.has(row.id)) invalidReference('CandidateResume.path', 'INVALID_RESUME_ID');
    resumesById.set(row.id, row.path);
    if (row.id !== historical?.resumeId) add('CandidateResume.path', 'resumes', row.path);
  }
  for (const row of tables.application) {
    if (historical?.applicationIds.includes(row.id)) continue;
    if (row.resumePathSnapshot !== null) add('Application.resumePathSnapshot', 'resumes', row.resumePathSnapshot);
    if (row.resumeId === null) continue;
    if (!resumesById.has(row.resumeId)) invalidReference('Application.resumeId', 'UNRESOLVED_RESUME_ID');
    else add('Application.resumeId', 'resumes', resumesById.get(row.resumeId));
  }
  for (const row of tables.company) addUrl('Company.logoUrl', 'logos', row.logoUrl);
  for (const row of tables.candidate) addUrl('Candidate.resumeUrl', 'resumes', row.resumeUrl);
  for (const row of tables.cvPdfExport) {
    if (!exportStates.has(row.status) || row.status === 'READY' && row.storageKey === null) {
      invalidReference('CvPdfExport.storageKey', 'INVALID_ARTIFACT_STATE');
    }
    if (row.storageKey !== null) add('CvPdfExport.storageKey', 'cv-artifacts', row.storageKey, row.status === 'READY', false);
  }
  for (const row of tables.cvResumePublish) {
    if (row.status === 'ABANDONED' && row.resumeId === null && row.inputHash === fenceHash &&
      typeof row.storageKey === 'string' && publishFence.test(row.storageKey)) {
      nonFileFences++;
      continue;
    }
    if (!publishStates.has(row.status) || row.inputHash === fenceHash || row.resumeId !== null &&
      (row.status !== 'COMMITTED' || !resumesById.has(row.resumeId))) {
      invalidReference('CvResumePublish.storageKey', 'INVALID_PUBLISH_STATE');
    }
    if (row.resumeId !== null && resumesById.has(row.resumeId) && resumesById.get(row.resumeId) !== row.storageKey) {
      invalidReference('CvResumePublish.storageKey', 'PUBLISH_RESUME_PATH_MISMATCH');
    }
    if (typeof row.storageKey !== 'string' || !managedKey('cv-artifacts', row.storageKey)) {
      invalidReference('CvResumePublish.storageKey', 'INVALID_PUBLISH_KEY');
      continue;
    }
    add('CvResumePublish.storageKey', 'resumes', row.storageKey,
      row.status === 'COMMITTED' && row.resumeId !== null, false);
  }
  return { references, invalid: [...invalid.values()], externalReferences, nonFileFences };
}

async function scanDirectory(directory, location, acceptName, files, issues, allowMissing, artifactReferences) {
  const boundary = directoryBoundary(directory);
  try {
    await boundary.initialize();
  } catch (error) {
    if (allowMissing && error.code === 'ENOENT') return;
    issues.push({ location, reason: 'DIRECTORY_UNAVAILABLE', blocking: true });
    return;
  }
  try {
    for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
      const accepted = acceptName(entry.name);
      if (!entry.isFile()) {
        issues.push({ location, ...(accepted && { path: location + '/' + entry.name }),
          reason: 'NON_REGULAR_ENTRY', blocking: accepted || entry.isSymbolicLink() });
        continue;
      }
      if (!accepted) {
        // A completed export keeps a hard link as its ownership witness for safe cleanup.
        const key = artifactReferences && artifactWitness.exec(entry.name)?.[1];
        if (key && artifactReferences.has(location + '/' + key)) {
          const pdf = await boundary.fileStat(key).catch(error => {
            if (error.code !== 'ENOENT') throw error;
            return null;
          });
          const witness = await boundary.fileStat(entry.name);
          if (pdf && pdf.ino === witness.ino && pdf.dev === witness.dev) {
            issues.push({ location, reason: 'VERIFIED_BUILDER_ARTIFACT_WITNESS' });
            continue;
          }
        }
        if (!location.startsWith('legacy-')) issues.push({ location, reason: 'UNRECOGNIZED_OR_JOURNAL_ENTRY' });
        continue;
      }
      const relative = location + '/' + entry.name;
      try {
        const stat = await boundary.fileStat(entry.name);
        const key = aliasOf(relative);
        if (!files.has(key)) files.set(key, []);
        files.get(key).push({ path: relative, links: stat.nlink });
      } catch {
        issues.push({ location, path: relative, reason: 'FILE_IDENTITY_UNVERIFIED', blocking: true });
      }
    }
    await boundary.check();
  } catch {
    issues.push({ location, reason: 'DIRECTORY_UNAVAILABLE', blocking: true });
  }
}

async function scanStorage(config, references) {
  const files = new Map();
  const issues = [];
  const root = directoryBoundary(config.storageRoot);
  try { await root.initialize(); }
  catch { return { files, issues: [{ location: 'managed-root', reason: 'DIRECTORY_UNAVAILABLE', blocking: true }] }; }
  for (const namespace of namespaces) {
    await scanDirectory(path.join(config.storageRoot, namespace), namespace,
      key => managedKey(namespace, aliasOf(key)), files, issues, true, namespace === 'cv-artifacts' ? references : undefined);
  }
  for (const [namespace, directory] of [['resumes', config.legacyUploadsDirectory], ['logos', config.legacyLogosDirectory]]) {
    const location = 'legacy-' + namespace;
    if ([...references.keys()].some(key => key.startsWith(location + '/'))) {
      if (typeof directory !== 'string') issues.push({ location, reason: 'DIRECTORY_UNAVAILABLE', blocking: true });
      else await scanDirectory(directory, location, key => legacyKey[namespace].test(key) &&
        references.has(aliasOf(location + '/' + key)), files, issues, true);
    }
  }
  try { await root.check(); }
  catch { issues.push({ location: 'managed-root', reason: 'DIRECTORY_UNAVAILABLE', blocking: true }); }
  return { files, issues };
}

function emptyReport() {
  return { mode: 'dry-run', inventoryComplete: false, blockers: [], files: [], referenced: [], missing: [], orphanCandidates: [],
    invalidReferences: [], uncertainReferences: [], uncertainFiles: [], externalReferences: {}, nonFileFences: 0 };
}

async function reconcile(config, database) {
  const report = emptyReport();
  const policy = config.legacyResumeDisposition;
  const projection = projectionFor(policy);
  let snapshot;
  try { snapshot = await readReferences(database, projection); }
  catch { report.blockers.push('REFERENCE_INVENTORY_UNAVAILABLE'); return report; }
  const historical = policy && verifiedLineage(policy, snapshot.candidateResume, snapshot.application) ? policy : null;
  const { references, invalid, externalReferences, nonFileFences } = collect(snapshot, historical);
  let storage;
  try { storage = await scanStorage(config, references); }
  catch { report.blockers.push('FILE_INVENTORY_UNVERIFIED'); return report; }
  const { files, issues } = storage;
  try {
    const latestPolicy = config.legacyResumeDisposition;
    const latestProjection = projectionFor(latestPolicy);
    if (fingerprint(await readReferences(database, latestProjection), latestProjection, latestPolicy) !==
      fingerprint(snapshot, projection, policy)) {
      report.blockers.push('REFERENCES_CHANGED_DURING_SCAN');
      return report;
    }
  } catch {
    report.blockers.push('REFERENCE_RECHECK_UNAVAILABLE');
    return report;
  }

  report.invalidReferences = invalid;
  report.externalReferences = externalReferences;
  report.nonFileFences = nonFileFences;
  report.uncertainFiles = issues;
  report.files = sorted([...files.values()].flatMap(items => items.map(item => item.path)));
  const unsafeLocations = new Set(issues.filter(issue => issue.blocking).map(issue => issue.location));
  for (const alias of sorted(references.keys())) {
    const reference = references.get(alias);
    const paths = sorted(reference.paths);
    const entry = { paths, sources: reference.sources };
    const matches = files.get(alias) || [];
    const location = alias.split('/')[0];
    if (unsafeLocations.has(location) || (unsafeLocations.has('managed-root') && !location.startsWith('legacy-'))) {
      report.uncertainReferences.push({ ...entry, reason: 'FILE_INVENTORY_UNVERIFIED' });
    } else if (paths.length > 1 || matches.length > 1 || matches.length === 1 && matches[0].path !== paths[0]) {
      report.uncertainReferences.push({ ...entry, reason: 'CASE_ALIAS' });
    } else if (matches.length === 1) report.referenced.push(entry);
    else if (reference.fileRequired) report.missing.push(entry);
    else report.uncertainReferences.push({ ...entry, reason: 'FILE_NOT_REQUIRED_IN_STATE' });
  }

  if (historical) {
    report.historicalUnavailable = [{ reason, count: 1, sources: {
      'CandidateResume.path': 1, 'Application.resumePathSnapshot': 2, 'Application.resumeId': 2
    } }];
    report.blockers.push('LEGACY_BYTES_UNVERIFIED');
  } else if (policy) report.blockers.push('LEGACY_DISPOSITION_STALE');
  if (invalid.length) report.blockers.push('INVALID_REFERENCE');
  if (unsafeLocations.size) report.blockers.push('FILE_INVENTORY_UNVERIFIED');
  report.inventoryComplete = report.blockers.length === 0;
  for (const [alias, matches] of files) {
    if (references.has(alias) || alias.startsWith('legacy-')) continue;
    if (matches.length !== 1 || matches[0].links !== 1n || !canonicalFile(matches[0].path)) {
      report.uncertainFiles.push({ paths: sorted(matches.map(item => item.path)), reason: 'CASE_ALIAS_OR_HARDLINK' });
    } else if (report.inventoryComplete) report.orphanCandidates.push(matches[0].path);
  }
  report.orphanCandidates.sort();
  return report;
}

function canonicalFile(relative) {
  const [namespace, key] = relative.split('/');
  return managedKey(namespace, key);
}

module.exports = { reconcile };
