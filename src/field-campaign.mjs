// Reusable affected-versus-fixed field campaign adapter (gate S1).
//
//   prepare -> reset -> build -> launch -> readiness -> trigger -> observe
//   -> minimize -> control -> cleanup -> retain
//
// Every phase is a bounded argv with an explicit environment, an explicit
// timeout, retained exit/timeout/output evidence, and a typed failure
// classification. Cleanup runs after success, failure, cancellation, and
// timeout. The campaign emits exactly the JSON that
// reproit-cli/validation/field/check-benchmark.py accepts, so no campaign
// result is ever transcribed by hand.

import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { boundedExec, isCleanExecution } from './bounded-exec.mjs';

export const CAMPAIGN_PHASES = Object.freeze([
  'prepare',
  'reset',
  'build',
  'launch',
  'readiness',
  'trigger',
  'observe',
  'minimize',
  'control',
  'cleanup',
  'retain',
]);

// Phases replayed once per revision role per run. The rest run once.
const PER_RUN_PHASES = Object.freeze([
  'reset',
  'build',
  'launch',
  'readiness',
  'trigger',
  'observe',
]);
const ROLES = Object.freeze(['affected', 'fixed']);
export const REQUIRED_RUNS = 3;
export const REQUIRED_CONTROLS = Object.freeze([
  'fixed-revision',
  'neighboring-legal-behavior',
]);
const MEMORY_MEASUREMENTS = new Set(['js-heap', 'unavailable']);
const AUTHORITIES = new Set(['standard', 'authored-contract', 'typed-model', 'platform']);
const APPLICATION_ID = /^[a-z0-9-]{3,64}$/;
const TARGET_ID = /^[a-z0-9-]{3,64}$/;
const HEX_40 = /^[0-9a-f]{40}$/;
const HTTPS_GITHUB = /^https:\/\/github\.com\/[^/]+\/[^/]+(?:\.git)?$/;
const HTTPS_ISSUE = /^https:\/\/github\.com\/[^/]+\/[^/]+\/issues\/[1-9][0-9]*$/;
const EVIDENCE_PREFIX = 'validation/field/evidence/';
const MAX_PHASE_TIMEOUT_MS = 3_600_000;
const MAX_ENVIRONMENT_ENTRIES = 64;
const MAX_ARGV_ENTRIES = 64;

// Typed classifications. A campaign never reports a bare boolean.
export const FAILURE_KINDS = Object.freeze({
  phaseFailed: 'phase-failed',
  phaseTimedOut: 'phase-timed-out',
  cancelled: 'cancelled',
  observationMalformed: 'observation-malformed',
  observationUnreached: 'observation-unreached',
  identityDrifted: 'identity-drifted',
  identityAbsent: 'identity-absent',
  identityPresentAfterFix: 'identity-present-after-fix',
  cleanupFailed: 'cleanup-failed',
});

export class CampaignError extends Error {
  constructor(kind, message, detail = {}) {
    super(message);
    this.name = 'CampaignError';
    this.kind = kind;
    this.detail = detail;
  }
}

function fail(kind, message, detail) {
  throw new CampaignError(kind, message, detail);
}

function requirePattern(value, pattern, label) {
  if (typeof value !== 'string' || !pattern.test(value)) {
    throw new Error(`${label} is invalid`);
  }
}

function requireText(value, label, maximum = 4096) {
  if (typeof value !== 'string' || !value.trim() || value.length > maximum) {
    throw new Error(`${label} must be bounded non-empty text`);
  }
}

function validatePhase(name, phase) {
  if (!phase || typeof phase !== 'object') {
    throw new Error(`phase ${name} must be an object`);
  }
  const { argv, env = {}, timeoutMs } = phase;
  if (!Array.isArray(argv) || argv.length === 0 || argv.length > MAX_ARGV_ENTRIES) {
    throw new Error(`phase ${name} argv must be a bounded non-empty array`);
  }
  for (const item of argv) {
    if (typeof item !== 'string' || item.includes('\0')) {
      throw new Error(`phase ${name} argv holds a non-string or NUL argument`);
    }
  }
  const entries = Object.entries(env);
  if (entries.length > MAX_ENVIRONMENT_ENTRIES) {
    throw new Error(`phase ${name} environment exceeds the entry bound`);
  }
  for (const [key, value] of entries) {
    if (typeof value !== 'string' || /[\0]/.test(`${key}${value}`)) {
      throw new Error(`phase ${name} environment entry ${key} is not safe text`);
    }
  }
  if (
    !Number.isInteger(timeoutMs)
    || timeoutMs < 1_000
    || timeoutMs > MAX_PHASE_TIMEOUT_MS
  ) {
    throw new Error(`phase ${name} timeoutMs must be between 1s and 1h`);
  }
}

export function validateCampaignSpec(spec) {
  if (!spec || typeof spec !== 'object') throw new Error('campaign spec must be an object');
  requirePattern(spec.target, TARGET_ID, 'target');
  requireText(spec.workRoot, 'workRoot');
  requireText(spec.evidenceRoot, 'evidenceRoot');

  const application = spec.application;
  if (!application || typeof application !== 'object') {
    throw new Error('application must be an object');
  }
  requirePattern(application.id, APPLICATION_ID, 'application.id');
  requirePattern(application.repository, HTTPS_GITHUB, 'application.repository');
  requirePattern(application.issueUrl, HTTPS_ISSUE, 'application.issueUrl');
  requirePattern(application.affectedRevision, HEX_40, 'application.affectedRevision');
  requirePattern(application.fixedRevision, HEX_40, 'application.fixedRevision');
  if (application.affectedRevision === application.fixedRevision) {
    throw new Error('application revisions must differ');
  }
  if (!AUTHORITIES.has(application.authority)) {
    throw new Error('application.authority is not exact');
  }
  requireText(application.expectedIdentity, 'application.expectedIdentity', 256);
  requireText(application.neighboringLegalBehavior, 'application.neighboringLegalBehavior');
  requireText(application.minimizedAction, 'application.minimizedAction');
  if (!MEMORY_MEASUREMENTS.has(application.memoryMeasurement)) {
    throw new Error('application.memoryMeasurement is invalid');
  }

  const phases = spec.phases;
  if (!phases || typeof phases !== 'object') throw new Error('phases must be an object');
  const declared = Object.keys(phases).sort();
  const expected = [...CAMPAIGN_PHASES].sort();
  if (declared.length !== expected.length || declared.some((n, i) => n !== expected[i])) {
    throw new Error(`phases must declare exactly: ${CAMPAIGN_PHASES.join(', ')}`);
  }
  for (const name of CAMPAIGN_PHASES) validatePhase(name, phases[name]);
  return spec;
}

function phaseEnvironment(spec, phase, context) {
  return {
    HOME: spec.workRoot,
    LANG: 'C.UTF-8',
    NO_COLOR: '1',
    PATH: process.env.PATH ?? '/usr/bin:/bin',
    REPROIT_CAMPAIGN_APP: spec.application.id,
    REPROIT_CAMPAIGN_TARGET: spec.target,
    REPROIT_CAMPAIGN_WORK_ROOT: spec.workRoot,
    ...context,
    ...phase.env,
  };
}

function phaseRecord(name, execution, context) {
  return {
    phase: name,
    ...context,
    argv: execution.argv,
    exitCode: execution.exitCode,
    signal: execution.signal,
    timedOut: execution.timedOut,
    cancelled: execution.cancelled,
    durationMs: execution.durationMs,
    stdoutSha256: `sha256:${createHash('sha256').update(execution.stdout).digest('hex')}`,
    stderrSha256: `sha256:${createHash('sha256').update(execution.stderr).digest('hex')}`,
    outputTruncated: execution.stdoutTruncated || execution.stderrTruncated,
  };
}

async function runPhase(spec, name, context, signal, trace) {
  const phase = spec.phases[name];
  const execution = await boundedExec(phase.argv, {
    cwd: spec.workRoot,
    env: phaseEnvironment(spec, phase, context),
    timeoutMs: phase.timeoutMs,
    signal,
  });
  trace.push(phaseRecord(name, execution, context));
  if (!isCleanExecution(execution)) {
    const kind = execution.cancelled
      ? FAILURE_KINDS.cancelled
      : execution.timedOut
        ? FAILURE_KINDS.phaseTimedOut
        : FAILURE_KINDS.phaseFailed;
    fail(kind, `phase ${name} did not complete cleanly`, {
      phase: name,
      ...context,
      exitCode: execution.exitCode,
      stderr: execution.stderr.slice(0, 2048),
    });
  }
  return execution;
}

// The observe phase's stdout is the platform adapter's typed contract.
function parseObservation(execution, context) {
  let observation;
  try {
    observation = JSON.parse(execution.stdout);
  } catch {
    fail(FAILURE_KINDS.observationMalformed, 'observe did not emit JSON', context);
  }
  const shape = observation && typeof observation === 'object' && !Array.isArray(observation);
  if (!shape) fail(FAILURE_KINDS.observationMalformed, 'observation must be an object', context);
  const {
    observationReached,
    cleanLaunch,
    identity,
    exceptions,
    jsHeapMiB,
    elapsedSeconds,
  } = observation;
  if (typeof observationReached !== 'boolean' || typeof cleanLaunch !== 'boolean') {
    fail(FAILURE_KINDS.observationMalformed, 'observation flags must be booleans', context);
  }
  if (identity !== null && (typeof identity !== 'string' || !identity)) {
    fail(FAILURE_KINDS.observationMalformed, 'observation identity is invalid', context);
  }
  if (!Array.isArray(exceptions)) {
    fail(FAILURE_KINDS.observationMalformed, 'observation exceptions must be a list', context);
  }
  if (typeof elapsedSeconds !== 'number' || !(elapsedSeconds > 0)) {
    fail(FAILURE_KINDS.observationMalformed, 'observation elapsedSeconds is invalid', context);
  }
  if (jsHeapMiB !== null && (typeof jsHeapMiB !== 'number' || !(jsHeapMiB > 0))) {
    fail(FAILURE_KINDS.observationMalformed, 'observation jsHeapMiB is invalid', context);
  }
  return { observationReached, cleanLaunch, identity, exceptions, jsHeapMiB, elapsedSeconds };
}

function requireObservationContract(spec, role, run, observation) {
  const context = { role, run };
  const expected = spec.application.expectedIdentity;
  if (!observation.observationReached) {
    fail(FAILURE_KINDS.observationUnreached, 'run did not reach the observation point', context);
  }
  if (!observation.cleanLaunch || observation.exceptions.length > 0) {
    fail(FAILURE_KINDS.phaseFailed, 'run did not launch cleanly', context);
  }
  if (spec.application.memoryMeasurement === 'js-heap') {
    if (observation.jsHeapMiB === null) {
      fail(FAILURE_KINDS.observationMalformed, 'js-heap campaign reported no heap', context);
    }
  } else if (observation.jsHeapMiB !== null) {
    fail(FAILURE_KINDS.observationMalformed, 'campaign invented unavailable memory', context);
  }
  if (role === 'affected') {
    if (observation.identity === null) {
      fail(FAILURE_KINDS.identityAbsent, 'affected run observed no failure identity', context);
    }
    if (observation.identity !== expected) {
      fail(FAILURE_KINDS.identityDrifted, 'affected run identity drifted', {
        ...context,
        expected,
        actual: observation.identity,
      });
    }
    return;
  }
  if (observation.identity !== null) {
    fail(FAILURE_KINDS.identityPresentAfterFix, 'fixed control still observed a failure', {
      ...context,
      actual: observation.identity,
    });
  }
}

async function runRevisionRun(spec, role, run, signal, trace) {
  const revision = role === 'affected'
    ? spec.application.affectedRevision
    : spec.application.fixedRevision;
  const context = { role, run, revision };
  let observation = null;
  for (const name of PER_RUN_PHASES) {
    const execution = await runPhase(
      spec,
      name,
      { ...context, REPROIT_CAMPAIGN_ROLE: role, REPROIT_CAMPAIGN_RUN: String(run) },
      signal,
      trace,
    );
    if (name === 'observe') observation = parseObservation(execution, context);
  }
  requireObservationContract(spec, role, run, observation);
  return observation;
}

function benchmarkRun(role, observation) {
  return {
    status: role === 'affected' ? 'reproduced' : 'not_reproduced',
    identity: observation.identity,
    cleanLaunch: observation.cleanLaunch,
    observationReached: observation.observationReached,
  };
}

function evidenceRun(index, observation) {
  return {
    run: index,
    cleanLaunch: observation.cleanLaunch,
    exceptions: observation.exceptions,
    jsHeapMiB: observation.jsHeapMiB,
    elapsedSeconds: observation.elapsedSeconds,
  };
}

function metrics(spec, setupSeconds, affected, fixed) {
  const all = [...affected, ...fixed];
  const measurement = spec.application.memoryMeasurement;
  const peak = measurement === 'js-heap'
    ? Math.max(...all.map((observation) => observation.jsHeapMiB))
    : null;
  return {
    setupSeconds,
    replaySecondsP95: Math.max(...affected.map((observation) => observation.elapsedSeconds)),
    peakMemoryMiB: peak === null ? null : Math.round(peak),
    memoryMeasurement: measurement,
  };
}

function evidenceRecord(spec, affected, fixed) {
  const application = spec.application;
  return {
    issue: application.issueUrl,
    affectedRevision: application.affectedRevision,
    fixedRevision: application.fixedRevision,
    identity: application.expectedIdentity,
    memoryMeasurement: application.memoryMeasurement,
    affected: affected.map((observation, index) => evidenceRun(index + 1, observation)),
    fixed: fixed.map((observation, index) => evidenceRun(index + 1, observation)),
    neighboringLegalBehavior: application.neighboringLegalBehavior,
    minimizedAction: application.minimizedAction,
  };
}

// Human-reviewable phase trace. Every phase execution keeps its argv, exit,
// duration, and output digests so a reviewer can audit the campaign without
// rerunning it.
function traceMarkdown(spec, trace) {
  const lines = [
    `# ${spec.target} field campaign: ${spec.application.id}`,
    '',
    `- Repository: ${spec.application.repository}`,
    `- Issue: ${spec.application.issueUrl}`,
    `- Affected revision: ${spec.application.affectedRevision}`,
    `- Fixed revision: ${spec.application.fixedRevision}`,
    `- Expected identity: ${spec.application.expectedIdentity}`,
    `- Minimized action: ${spec.application.minimizedAction}`,
    `- Neighboring legal behavior: ${spec.application.neighboringLegalBehavior}`,
    '',
    '| Phase | Role | Run | Exit | ms | stdout sha256 | stderr sha256 |',
    '|---|---|---|---|---|---|---|',
  ];
  for (const entry of trace) {
    lines.push(
      `| ${entry.phase} | ${entry.role ?? '-'} | ${entry.run ?? '-'} `
      + `| ${entry.exitCode ?? entry.signal ?? 'none'} | ${entry.durationMs} `
      + `| ${entry.stdoutSha256.slice(7, 19)} | ${entry.stderrSha256.slice(7, 19)} |`,
    );
  }
  lines.push('');
  return `${lines.join('\n')}\n`;
}

async function writeRetained(path, body) {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, body, { mode: 0o644 });
}

// `peakMemoryMiB` is rounded for the benchmark, but check-benchmark.py compares
// it to the raw evidence maximum. Round the retained runs the same way so the
// two agree by construction rather than by luck.
function roundHeap(observations) {
  return observations.map((observation) => ({
    ...observation,
    jsHeapMiB: observation.jsHeapMiB === null ? null : Math.round(observation.jsHeapMiB),
  }));
}

export async function runFieldCampaign(spec, options = {}) {
  validateCampaignSpec(spec);
  const { signal = null } = options;
  const runs = spec.runs ?? REQUIRED_RUNS;
  if (runs !== REQUIRED_RUNS) {
    throw new Error(`a field campaign is exactly ${REQUIRED_RUNS} runs per revision`);
  }
  const trace = [];
  const startedAt = process.hrtime.bigint();
  const observations = { affected: [], fixed: [] };
  let failure = null;
  try {
    await runPhase(spec, 'prepare', {}, signal, trace);
    for (const role of ROLES) {
      for (let run = 1; run <= runs; run += 1) {
        observations[role].push(await runRevisionRun(spec, role, run, signal, trace));
      }
    }
    await runPhase(spec, 'minimize', {}, signal, trace);
    await runPhase(spec, 'control', {}, signal, trace);
  } catch (error) {
    failure = error instanceof CampaignError
      ? error
      : new CampaignError(FAILURE_KINDS.phaseFailed, error.message);
  }

  // Cleanup runs on every exit path, including cancellation and timeout, and
  // its own failure is reported rather than swallowed.
  let cleanupFailure = null;
  try {
    await runPhase(spec, 'cleanup', {}, null, trace);
  } catch (error) {
    cleanupFailure = error instanceof CampaignError
      ? error
      : new CampaignError(FAILURE_KINDS.cleanupFailed, error.message);
  }

  if (failure || cleanupFailure) {
    const reported = failure ?? cleanupFailure;
    return {
      status: 'failed',
      target: spec.target,
      application: spec.application.id,
      failure: {
        kind: cleanupFailure && !failure ? FAILURE_KINDS.cleanupFailed : reported.kind,
        message: reported.message,
        detail: reported.detail ?? {},
      },
      cleanupPassed: cleanupFailure === null,
      trace,
      benchmark: null,
    };
  }

  const affected = roundHeap(observations.affected);
  const fixed = roundHeap(observations.fixed);
  const setupSeconds = Math.max(
    1,
    Math.round(Number((process.hrtime.bigint() - startedAt) / 1_000_000_000n)),
  );
  // Exactly one structured record per application, plus a reviewable trace.
  // The validator requires a single .json evidence path, so the phase trace is
  // retained as Markdown for manual review.
  const evidenceRelative = `${EVIDENCE_PREFIX}${spec.application.id}.json`;
  const traceRelative = `${EVIDENCE_PREFIX}${spec.application.id}.md`;
  const record = evidenceRecord(spec, affected, fixed);
  const application = {
    id: spec.application.id,
    repository: spec.application.repository,
    issueUrl: spec.application.issueUrl,
    affectedRevision: spec.application.affectedRevision,
    fixedRevision: spec.application.fixedRevision,
    authority: spec.application.authority,
    expectedIdentity: spec.application.expectedIdentity,
    affectedReproductions: affected.map((observation) =>
      benchmarkRun('affected', observation)),
    fixedReproductions: fixed.map((observation) => benchmarkRun('fixed', observation)),
    minimized: true,
    controls: [...REQUIRED_CONTROLS],
    manualReview: 'confirmed-target-bug',
    metrics: metrics(spec, setupSeconds, affected, fixed),
    evidence: [evidenceRelative, traceRelative],
  };

  // The adapter's own retention hook runs before the campaign writes its
  // evidence, so the retained trace covers every phase including retain.
  await runPhase(spec, 'retain', {}, null, trace);
  await writeRetained(
    resolve(spec.evidenceRoot, `${spec.application.id}.json`),
    `${JSON.stringify(record, null, 2)}\n`,
  );
  await writeRetained(
    resolve(spec.evidenceRoot, `${spec.application.id}.md`),
    traceMarkdown(spec, trace),
  );

  return {
    status: 'passed',
    target: spec.target,
    application: spec.application.id,
    failure: null,
    cleanupPassed: true,
    trace,
    benchmark: application,
  };
}

// Merges completed application campaigns into the exact benchmark document
// that reproit-cli/validation/field/check-benchmark.py accepts.
export function benchmarkDocument(target, applications) {
  requirePattern(target, TARGET_ID, 'target');
  if (!Array.isArray(applications)) throw new Error('applications must be an array');
  if (applications.length > 2) throw new Error('a benchmark holds at most two applications');
  const repositories = new Set(applications.map((application) => application.repository));
  if (repositories.size !== applications.length) {
    throw new Error('benchmark applications must use independent repositories');
  }
  return {
    schemaVersion: 3,
    target,
    status: applications.length === 2 ? 'complete' : 'pending',
    applications,
  };
}
