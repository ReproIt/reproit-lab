import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { EventEmitter } from 'node:events';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  applyCleanupFailure,
  classifyPhaseResult,
  evidenceSummary,
  lastJson,
  phaseArgs,
  plannedArgv,
  promotionGate,
  runPlannedCommand,
  reproductionSummary,
  runCommand,
  safeEnv,
  terminateProcessTree,
  validateManifest,
  writeReport,
} from '../src/lab.mjs';

test('timed out command settles even when the child never emits close', async () => {
  const child = new EventEmitter();
  child.pid = 42;
  child.signalCode = null;
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  const result = await runCommand(
    'ignored',
    { timeoutSec: 0.001 },
    { spawnProcess: () => child, terminate: async () => 'killed' },
  );
  assert.equal(result.code, 124);
  assert.equal(result.timedOut, true);
});

test('cleanup failure overrides success without discarding phase evidence', () => {
  const report = applyCleanupFailure(
    { id: 'target', status: 'pass', phases: [{ kind: 'scan', status: 'pass' }] },
    new Error('descendant survived'),
  );
  assert.equal(report.status, 'tool_failure');
  assert.deepEqual(report.failure, { kind: 'tool', stage: 'target_cleanup' });
  assert.equal(report.cleanupError, 'descendant survived');
  assert.deepEqual(report.phases, [{ kind: 'scan', status: 'pass' }]);
});

test('phase classification treats rejected map coverage as incomplete', () => {
  const coverageFailure = {
    code: 1,
    timedOut: false,
    stderr: 'Error: app-map exploration coverage incomplete: no-effective-actions',
  };
  assert.equal(classifyPhaseResult(coverageFailure, null, false, false), 'incomplete');
  assert.equal(
    classifyPhaseResult({ ...coverageFailure, stderr: 'unstructured failure' }, null, false, false),
    'tool_failure',
  );
});

test('isolated Corepack cache preserves the package manager module format', () => {
  const home = mkdtempSync(join(tmpdir(), 'reproit-lab-home-'));
  const env = safeEnv(home);
  assert.equal(env.XDG_CACHE_HOME, join(home, '.cache'));
  assert.deepEqual(
    JSON.parse(readFileSync(join(env.XDG_CACHE_HOME, 'node', 'package.json'), 'utf8')),
    { type: 'commonjs' },
  );
});

test('process teardown waits for descendants after the shell exits', async () => {
  let aliveChecks = 0;
  const signals = [];
  const kill = (_pid, signal) => {
    if (signal === 0) {
      aliveChecks += 1;
      if (aliveChecks >= 4) throw Object.assign(new Error('gone'), { code: 'ESRCH' });
      return;
    }
    signals.push(signal);
  };
  const status = await terminateProcessTree(
    { pid: 42 },
    { kill, platform: 'darwin', pollMs: 1, graceMs: 5, sleep: async () => {} },
  );
  assert.equal(status, 'terminated');
  assert.deepEqual(signals, ['SIGTERM']);
});

test('process teardown escalates within a bounded grace period', async () => {
  let killed = false;
  const signals = [];
  const kill = (_pid, signal) => {
    if (signal === 0 && killed) throw Object.assign(new Error('gone'), { code: 'ESRCH' });
    if (signal === 'SIGKILL') killed = true;
    if (signal !== 0) signals.push(signal);
  };
  const status = await terminateProcessTree(
    { pid: 42 },
    {
      kill,
      platform: 'darwin',
      pollMs: 1,
      graceMs: 2,
      killGraceMs: 2,
      sleep: async () => {},
    },
  );
  assert.equal(status, 'killed');
  assert.deepEqual(signals, ['SIGTERM', 'SIGKILL']);
});

test('target manifest is pinned, licensed, popular, and locally safe', () => {
  assert.doesNotThrow(() => validateManifest());
});

test('Slidev server and readiness probe use the same IPv4 loopback', () => {
  const catalog = JSON.parse(readFileSync(join(import.meta.dirname, '..', 'targets.json'), 'utf8'));
  const slidev = catalog.targets.find((target) => target.id === 'slidev-web');
  assert.match(slidev.serve, /--remote(?:\s|$)/);
  assert.match(slidev.serve, /--bind 127\.0\.0\.1(?:\s|$)/);
  assert.equal(new URL(slidev.readyUrl).hostname, '127.0.0.1');
  assert.equal(new URL(slidev.readyUrl).port, '4180');
  assert.equal(new URL(slidev.target).hostname, '127.0.0.1');
  assert.equal(new URL(slidev.target).port, '4180');
});

test('lastJson tolerates progress before a pretty JSON result', () => {
  assert.deepEqual(lastJson('progress\n{\n  "complete": true,\n  "issues": 0\n}\n'), { complete: true, issues: 0 });
});

test('fuzz phases rely on mandatory minimization before preserving sweep artifacts', () => {
  const args = phaseArgs(
    { target: 'http://127.0.0.1:3000', platform: 'web' },
    'fuzz',
    { fuzzRuns: 3, fuzzBudget: 60 },
  );
  assert.match(args, /\s--all(?:\s|$)/);
  assert.doesNotMatch(args, /\s--shrink(?:\s|$)/);
  assert.match(args, /--runs 3/);
});

test('evidence parsing keeps proof and reproduction vocabularies separate', () => {
  assert.deepEqual(evidenceSummary({ outcome: 'VIOLATION' }).status, 'VIOLATION');
  assert.deepEqual(evidenceSummary({ evidenceStatus: 'abstain' }).status, 'ABSTAIN');
  assert.deepEqual(evidenceSummary({ evidence_status: 'satisfied' }).status, 'SATISFIED');
  assert.deepEqual(evidenceSummary({ nested: [{ evidence_status: 'ABSTAIN' }] }).status, 'ABSTAIN');
  assert.equal(evidenceSummary({ results: [{ outcome: 'SATISFIED' }, { outcome: 'ABSTAIN' }] }).status, 'ABSTAIN');
  assert.equal(evidenceSummary({ results: [{ outcome: 'ABSTAIN' }, { outcome: 'VIOLATION' }] }).status, 'VIOLATION');
  assert.deepEqual(evidenceSummary({ command: 'check', outcome: 'fail' }).status, 'unreported');
  assert.deepEqual(evidenceSummary({ command: 'fuzz', found: true }).status, 'VIOLATION');
});

test('reproduction requires structured check JSON and never infers from exit zero', () => {
  assert.deepEqual(reproductionSummary('', 3), {
    status: 'could_not_replay', requestedRuns: 3, completedRuns: 0,
    reproducedRuns: 0, notReproducedRuns: 0, cleanLaunchRuns: 0,
    observationReachedRuns: 0, exactIdentityRuns: 0,
    verificationContract: null, source: 'missing_check_verdict',
  });
  assert.equal(reproductionSummary(JSON.stringify({
    command: 'check',
    outcome: 'pass',
    repros: [{
      outcome: 'pass',
      green: 3,
      total: 3,
      verification: {
        contract: 'exact-observation-v1',
        cleanLaunchRuns: 3,
        observationReachedRuns: 3,
        exactIdentityRuns: 0,
      },
    }],
  }), 3).status, 'not_reproduced');
  assert.deepEqual(
    reproductionSummary(JSON.stringify({
      command: 'check',
      outcome: 'fail',
      repros: [{
        outcome: 'fail',
        green: 0,
        total: 3,
        verification: {
          contract: 'exact-observation-v1',
          cleanLaunchRuns: 3,
          observationReachedRuns: 3,
          exactIdentityRuns: 3,
        },
      }],
    }), 3),
    {
      status: 'reproduced', requestedRuns: 3, completedRuns: 3,
      reproducedRuns: 3, notReproducedRuns: 0, cleanLaunchRuns: 3,
      observationReachedRuns: 3, exactIdentityRuns: 3,
      verificationContract: 'exact-observation-v1', source: 'check_json',
    },
  );
});

test('promotion fails closed until every exact evidence gate is explicit', () => {
  const affectedCommit = 'a'.repeat(40);
  const fixedCommit = 'b'.repeat(40);
  const currentCommit = 'c'.repeat(40);
  const candidate = {
    evidence: { status: 'VIOLATION' },
    reproduction: {
      status: 'reproduced',
      completedRuns: 3,
      reproducedRuns: 3,
      cleanLaunchRuns: 3,
      observationReachedRuns: 3,
      exactIdentityRuns: 3,
      verificationContract: 'exact-observation-v1',
    },
    negativeControl: {
      status: 'not_reproduced',
      completedRuns: 3,
      notReproducedRuns: 3,
      cleanLaunchRuns: 3,
      observationReachedRuns: 3,
      exactIdentityRuns: 0,
      verificationContract: 'exact-observation-v1',
    },
    shrink: { status: 'verified_by_fuzz' },
    neighboringBehavior: { status: 'verified' },
    revisions: {
      pinned: { revision: affectedCommit, status: 'evaluated' },
      fixed: { revision: fixedCommit, status: 'evaluated' },
      currentMain: { revision: currentCommit, status: 'not_run' },
    },
    affectedCampaign: {
      status: 'verified', applicationId: 'example-app',
      campaignId: 'affected-1', commit: affectedCommit,
    },
    fixedCampaign: {
      status: 'verified', applicationId: 'example-app',
      campaignId: 'fixed-1', commit: fixedCommit,
    },
    nativeEvidence: { required: false },
  };
  const blocked = promotionGate(candidate, 3);
  assert.equal(blocked.status, 'needs_evidence');
  assert.equal(blocked.gates.currentMain, false);
  assert.equal(blocked.gates.manualReview, false);
  const withoutFixedControl = structuredClone(candidate);
  delete withoutFixedControl.negativeControl;
  const fixedBlocked = promotionGate(withoutFixedControl, 3);
  assert.equal(fixedBlocked.gates.deterministicFixedNegativeControl, false);
  assert.equal(fixedBlocked.gates.fixedExecutionReached, false);
  candidate.revisions.currentMain.status = 'evaluated';
  candidate.review = { status: 'verified' };
  assert.equal(promotionGate(candidate, 3).status, 'promotion_ready');
});

test('report output is sorted and excludes runtime metadata', () => {
  const dir = mkdtempSync(join(tmpdir(), 'reproit-lab-report-'));
  writeReport([
    { id: 'z', revision: 'a', platform: 'web', status: 'pass', phases: [] },
    { id: 'a', revision: 'b', platform: 'tui', status: 'pass', phases: [] },
  ], dir);
  const report = JSON.parse(readFileSync(join(dir, 'latest.json'), 'utf8'));
  assert.equal(report.schemaVersion, 3);
  assert.deepEqual(report.targets.map((t) => t.id), ['a', 'z']);
  assert.deepEqual(
    report.recallFunnel.stages.map((stage) => stage.stage),
    ['observed', 'captured', 'eligible', 'executed', 'exact', 'minimized', 'fixed', 'guarded'],
  );
  assert.equal(JSON.stringify(report).includes('duration'), false);
});

test('plannedArgv wraps transport hops innermost-first with POSIX quoting', () => {
  const local = { program: 'echo', args: ['a b', "it's"], timeoutMs: 1000 };
  assert.deepEqual(plannedArgv(local), ['echo', 'a b', "it's"]);
  const remote = {
    program: 'cmd', args: ['a b'], timeoutMs: 1000,
    transport: [
      { program: 'ssh', args: ['gateway'] },
      { program: 'ssh', args: ['-p', '2223', 'guest'] },
    ],
  };
  assert.deepEqual(plannedArgv(remote), [
    'ssh', 'gateway', "'ssh' '-p' '2223' 'guest' ''\\''cmd'\\'' '\\''a b'\\'''",
  ]);
});

test('runPlannedCommand reports exit codes, output, and timeouts', async () => {
  const ok = await runPlannedCommand(
    { program: 'sh', args: ['-c', 'echo out; echo err >&2'], timeoutMs: 5000 },
    process.env,
  );
  assert.deepEqual(ok, { exitCode: 0, timedOut: false, stdout: 'out\n', stderr: 'err\n' });
  const fail = await runPlannedCommand(
    { program: 'sh', args: ['-c', 'exit 3'], timeoutMs: 5000 }, process.env,
  );
  assert.equal(fail.exitCode, 3);
  const slow = await runPlannedCommand(
    { program: 'sleep', args: ['30'], timeoutMs: 200 }, process.env,
  );
  assert.equal(slow.timedOut, true);
  assert.equal(slow.exitCode, null);
});
