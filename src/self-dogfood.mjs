import { isDeepStrictEqual } from 'node:util';

export const SELF_DOGFOOD_SCHEMA_VERSION = 1;
export const MAX_SELF_DOGFOOD_CASE_BYTES = 1024 * 1024;
export const MAX_SELF_DOGFOOD_RUNS = 10;

const SHA256 = /^sha256:[a-f0-9]{64}$/;
const REVISION = /^[a-f0-9]{40}$/;
const TOKEN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const CASE_ID = /^dog_[a-z0-9][a-z0-9_-]{0,123}$/;
const REPRO_ID = /^rep_[a-f0-9]{12}$/;
const CONTROL_NAME = /^[a-z0-9][a-z0-9-]{0,127}$/;
const MAX_TEXT_BYTES = 16 * 1024;

const CASE_STATUSES = new Set(['draft', 'blocked', 'reproduced', 'fixed', 'guarded']);
const AUTHORITY_KINDS = new Set([
  'regression-test',
  'protocol-contract',
  'external-observation',
  'upstream-specification',
  'platform-state',
  'database-state',
]);
const BLOCKER_CODES = new Set([
  'incomplete-evidence',
  'unsupported-capability',
  'environment-unreachable',
  'unsafe-to-execute',
  'authority-missing',
  'flaky-within-budget',
]);
const VERDICTS = new Set([
  'reproduced',
  'not-reproduced',
  'flaky',
  'stale',
  'incomplete',
  'unsupported',
  'different-failure',
  'infrastructure-failed',
]);

function fail(message) {
  throw new Error(`invalid self-dogfood case: ${message}`);
}

function requireObject(value, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    fail(`${label} must be an object`);
  }
}

function requireExactKeys(value, expected, label) {
  requireObject(value, label);
  const actual = Object.keys(value).sort();
  const canonical = [...expected].sort();
  if (!isDeepStrictEqual(actual, canonical)) {
    fail(`${label} keys must equal ${canonical.join(', ')}`);
  }
}

function requireText(value, label, maximumBytes = MAX_TEXT_BYTES) {
  if (
    typeof value !== 'string'
    || value.length === 0
    || Buffer.byteLength(value, 'utf8') > maximumBytes
    || /[\0\r]/.test(value)
  ) {
    fail(`${label} must be bounded non-empty text without NUL or CR bytes`);
  }
}

function requirePattern(value, pattern, label) {
  if (typeof value !== 'string' || !pattern.test(value)) {
    fail(`${label} is invalid`);
  }
}

function requireRelativePath(value, label) {
  requireText(value, label, 4096);
  const segments = value.split('/');
  if (
    value.startsWith('/')
    || value.includes('\\')
    || segments.some((segment) => segment === '' || segment === '.' || segment === '..')
  ) {
    fail(`${label} must be a normalized relative path`);
  }
}

function requireEnum(value, allowed, label) {
  if (!allowed.has(value)) fail(`${label} is invalid`);
}

function validateArtifact(artifact, label) {
  requireExactKeys(artifact, ['repository', 'revision', 'sha256'], label);
  requireText(artifact.repository, `${label}.repository`, 2048);
  requirePattern(artifact.revision, REVISION, `${label}.revision`);
  requirePattern(artifact.sha256, SHA256, `${label}.sha256`);
}

function validateAuthority(authority) {
  requireExactKeys(authority, ['kind', 'reference', 'summary'], 'authority');
  requireEnum(authority.kind, AUTHORITY_KINDS, 'authority.kind');
  requireText(authority.reference, 'authority.reference', 4096);
  requireText(authority.summary, 'authority.summary');
}

function validateExpected(expected) {
  requireExactKeys(expected, ['identity', 'observationPoint'], 'expected');
  requireText(expected.identity, 'expected.identity');
  requireText(expected.observationPoint, 'expected.observationPoint');
}

function validateProvider(provider) {
  requireExactKeys(provider, ['id', 'path', 'sha256'], 'provider');
  requirePattern(provider.id, TOKEN, 'provider.id');
  requireRelativePath(provider.path, 'provider.path');
  requirePattern(provider.sha256, SHA256, 'provider.sha256');
}

function validateBlocker(blocker, status) {
  if (status !== 'blocked') {
    if (blocker !== null) fail('blocker must be null unless status is blocked');
    return;
  }
  requireExactKeys(blocker, ['code', 'detail'], 'blocker');
  requireEnum(blocker.code, BLOCKER_CODES, 'blocker.code');
  requireText(blocker.detail, 'blocker.detail');
}

function validateCleanup(run, label) {
  if (typeof run.cleanupAttempted !== 'boolean' || typeof run.cleanupPassed !== 'boolean') {
    fail(`${label} cleanup fields must be booleans`);
  }
  if (run.cleanupPassed && !run.cleanupAttempted) {
    fail(`${label} cannot pass cleanup without attempting it`);
  }
}

function validateRun(run, label, campaign) {
  requireExactKeys(
    run,
    [
      'cleanupAttempted',
      'cleanupPassed',
      'controllerRevision',
      'controllerSha256',
      'evidencePath',
      'evidenceSha256',
      'identity',
      'observationReached',
      'ordinal',
      'providerSha256',
      'runId',
      'subjectRevision',
      'subjectSha256',
      'verdict',
    ],
    label,
  );
  if (!Number.isInteger(run.ordinal) || run.ordinal < 1 || run.ordinal > campaign.attempts) {
    fail(`${label}.ordinal must be within the campaign attempt budget`);
  }
  requirePattern(run.runId, TOKEN, `${label}.runId`);
  requirePattern(run.controllerRevision, REVISION, `${label}.controllerRevision`);
  requirePattern(run.controllerSha256, SHA256, `${label}.controllerSha256`);
  requirePattern(run.providerSha256, SHA256, `${label}.providerSha256`);
  requirePattern(run.subjectRevision, REVISION, `${label}.subjectRevision`);
  requirePattern(run.subjectSha256, SHA256, `${label}.subjectSha256`);
  requireRelativePath(run.evidencePath, `${label}.evidencePath`);
  requirePattern(run.evidenceSha256, SHA256, `${label}.evidenceSha256`);
  requireEnum(run.verdict, VERDICTS, `${label}.verdict`);
  if (typeof run.observationReached !== 'boolean') {
    fail(`${label}.observationReached must be a boolean`);
  }
  if (run.identity !== null) requireText(run.identity, `${label}.identity`);
  validateCleanup(run, label);

  if (
    run.controllerRevision !== campaign.controller.revision
    || run.controllerSha256 !== campaign.controller.sha256
    || run.providerSha256 !== campaign.provider.sha256
  ) {
    fail(`${label} does not bind the declared controller and provider`);
  }
}

function validateRunSet(runs, label, campaign, subject) {
  if (!Array.isArray(runs) || runs.length > MAX_SELF_DOGFOOD_RUNS) {
    fail(`${label} must be an array within the run bound`);
  }
  const runIds = new Set();
  const ordinals = new Set();
  for (const [index, run] of runs.entries()) {
    const runLabel = `${label}[${index}]`;
    validateRun(run, runLabel, campaign);
    if (
      run.subjectRevision !== subject.revision
      || run.subjectSha256 !== subject.sha256
    ) {
      fail(`${runLabel} does not bind the declared subject`);
    }
    if (!runIds.add(run.runId) || !ordinals.add(run.ordinal)) {
      fail(`${label} contains a duplicate run id or ordinal`);
    }
  }
}

function requireAffectedProof(campaign) {
  if (campaign.affectedRuns.length !== campaign.attempts) {
    fail('affectedRuns must fill the declared attempt budget');
  }
  for (const run of campaign.affectedRuns) {
    if (
      run.verdict !== 'reproduced'
      || !run.observationReached
      || run.identity !== campaign.expected.identity
      || !run.cleanupPassed
    ) {
      fail('every affected run must reproduce the exact identity and clean up');
    }
  }
}

function requireFixedProof(campaign) {
  if (campaign.fixedRuns.length !== campaign.attempts) {
    fail('fixedRuns must fill the declared attempt budget');
  }
  for (const run of campaign.fixedRuns) {
    if (
      run.verdict !== 'not-reproduced'
      || !run.observationReached
      || run.identity !== null
      || !run.cleanupPassed
    ) {
      fail('every fixed run must reach the observation cleanly and clean up');
    }
  }
  if (campaign.controls.length === 0 || campaign.controls.some((control) => !control.passed)) {
    fail('fixed and guarded cases require at least one passing control');
  }
}

function validateControl(control, label) {
  requireExactKeys(control, ['evidencePath', 'evidenceSha256', 'name', 'passed'], label);
  requirePattern(control.name, CONTROL_NAME, `${label}.name`);
  requireRelativePath(control.evidencePath, `${label}.evidencePath`);
  requirePattern(control.evidenceSha256, SHA256, `${label}.evidenceSha256`);
  if (typeof control.passed !== 'boolean') fail(`${label}.passed must be a boolean`);
}

function validateGuard(guard, status) {
  if (status !== 'guarded') {
    if (guard !== null) fail('guard must be null unless status is guarded');
    return;
  }
  requireExactKeys(
    guard,
    ['evidencePath', 'evidenceSha256', 'id', 'path', 'repository', 'status'],
    'guard',
  );
  requirePattern(guard.id, REPRO_ID, 'guard.id');
  if (guard.status !== 'required') fail('guard.status must be required');
  requireText(guard.repository, 'guard.repository', 2048);
  requireRelativePath(guard.evidencePath, 'guard.evidencePath');
  requirePattern(guard.evidenceSha256, SHA256, 'guard.evidenceSha256');
  const rawId = guard.id.slice('rep_'.length);
  const expectedPath = `.reproit/repros/${rawId}`;
  if (guard.path !== expectedPath) {
    fail(`guard.path must equal ${expectedPath}`);
  }
}

function validateStateEvidence(campaign) {
  if (campaign.status === 'draft') {
    if (
      campaign.affectedRuns.length
      || campaign.fixedRuns.length
      || campaign.controls.length
      || campaign.guard !== null
    ) {
      fail('draft cases cannot claim execution evidence');
    }
    return;
  }
  if (campaign.status === 'blocked') return;
  requireAffectedProof(campaign);
  if (campaign.status === 'reproduced') {
    if (campaign.fixedRuns.length || campaign.controls.length || campaign.guard !== null) {
      fail('reproduced cases cannot claim fixed or guarded evidence');
    }
    return;
  }
  requireFixedProof(campaign);
}

export function validateSelfDogfoodCase(campaign) {
  requireExactKeys(
    campaign,
    [
      'affectedRuns',
      'attempts',
      'authority',
      'blocker',
      'controller',
      'controls',
      'expected',
      'fixedRuns',
      'guard',
      'id',
      'provider',
      'schemaVersion',
      'status',
      'subject',
    ],
    'case',
  );
  if (campaign.schemaVersion !== SELF_DOGFOOD_SCHEMA_VERSION) {
    fail(`schemaVersion must equal ${SELF_DOGFOOD_SCHEMA_VERSION}`);
  }
  requirePattern(campaign.id, CASE_ID, 'id');
  requireEnum(campaign.status, CASE_STATUSES, 'status');
  if (!Number.isInteger(campaign.attempts) || campaign.attempts < 3) {
    fail('attempts must be an integer of at least 3');
  }
  if (campaign.attempts > MAX_SELF_DOGFOOD_RUNS) {
    fail(`attempts must not exceed ${MAX_SELF_DOGFOOD_RUNS}`);
  }
  validateArtifact(campaign.controller, 'controller');
  requireExactKeys(campaign.subject, ['affected', 'fixed'], 'subject');
  validateArtifact(campaign.subject.affected, 'subject.affected');
  validateArtifact(campaign.subject.fixed, 'subject.fixed');
  if (campaign.subject.affected.repository !== campaign.subject.fixed.repository) {
    fail('affected and fixed subjects must identify one repository');
  }
  if (campaign.subject.affected.revision === campaign.subject.fixed.revision) {
    fail('affected and fixed revisions must differ');
  }
  if (
    campaign.controller.sha256 === campaign.subject.affected.sha256
    || campaign.controller.sha256 === campaign.subject.fixed.sha256
  ) {
    fail('controller artifact must differ from both subject artifacts');
  }
  validateAuthority(campaign.authority);
  validateExpected(campaign.expected);
  validateProvider(campaign.provider);
  validateBlocker(campaign.blocker, campaign.status);
  validateRunSet(
    campaign.affectedRuns,
    'affectedRuns',
    campaign,
    campaign.subject.affected,
  );
  validateRunSet(campaign.fixedRuns, 'fixedRuns', campaign, campaign.subject.fixed);
  if (!Array.isArray(campaign.controls) || campaign.controls.length > 32) {
    fail('controls must be an array with at most 32 entries');
  }
  campaign.controls.forEach((control, index) =>
    validateControl(control, `controls[${index}]`));
  validateGuard(campaign.guard, campaign.status);
  validateStateEvidence(campaign);
  return campaign;
}

export function selfDogfoodSummary(campaign) {
  validateSelfDogfoodCase(campaign);
  return {
    id: campaign.id,
    status: campaign.status,
    affectedRuns: campaign.affectedRuns.length,
    fixedRuns: campaign.fixedRuns.length,
    controls: campaign.controls.length,
    guarded: campaign.guard !== null,
  };
}
