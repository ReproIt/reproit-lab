#!/usr/bin/env node
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  processGroupOwnership,
  processGroupReadinessProbe,
  waitForOwnedReadiness,
} from './owned-readiness.mjs';
import {
  buildNativeRunnerPlan,
  runNativeRunnerPlan,
  validateNativeRunnerSpec,
} from './native-runner.mjs';
import { recallFunnelFromTargets } from './recall-funnel.mjs';
import { runServiceStack } from './service-stack.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const manifest = JSON.parse(readFileSync(join(ROOT, 'targets.json'), 'utf8'));
const CACHE = join(ROOT, '.cache', 'git');
const WORK = join(ROOT, '.work');
const ARTIFACTS = join(ROOT, 'artifacts');
const REPORTS = join(ROOT, 'reports');
const MAX_OUTPUT = 5 * 1024 * 1024;
const TERMINATION_GRACE_MS = 3_000;
const TERMINATION_POLL_MS = 50;
const EVIDENCE_STATUSES = new Set(['VIOLATION', 'SATISFIED', 'ABSTAIN']);
const PUBLIC_EVIDENCE_STATUSES = Object.freeze({
  violation: 'VIOLATION',
  satisfied: 'SATISFIED',
  abstain: 'ABSTAIN',
});
const REPRODUCTION_BY_OUTCOME = Object.freeze({
  fail: 'reproduced',
  pass: 'not_reproduced',
  stale: 'stale',
  flaky: 'flaky',
});

const arg = (name, fallback = null) => {
  const i = process.argv.indexOf(name);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
};
const has = (name) => process.argv.includes(name);
const sha256 = (s) => createHash('sha256').update(s).digest('hex');
const ensure = (...dirs) => dirs.forEach((d) => mkdirSync(d, { recursive: true }));

function validateTargetManifest(value) {
  if (value.schemaVersion !== 1 || !Array.isArray(value.targets)) throw new Error('unsupported targets.json schema');
  const ids = new Set();
  for (const t of value.targets) {
    if (!/^[a-z0-9][a-z0-9-]+$/.test(t.id) || ids.has(t.id)) throw new Error(`invalid/duplicate target id: ${t.id}`);
    ids.add(t.id);
    if (!/^https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\.git$/.test(t.repository)) throw new Error(`${t.id}: repository must be an allowlisted GitHub HTTPS clone URL`);
    if (!/^[0-9a-f]{40}$/.test(t.revision)) throw new Error(`${t.id}: revision must be a full immutable SHA`);
    if (!(t.starsAtSelection >= 1000)) throw new Error(`${t.id}: target must have at least 1000 stars at selection`);
    if (!t.license) throw new Error(`${t.id}: license is required`);
    if (t.enabled && t.needsConfiguration) throw new Error(`${t.id}: unconfigured targets cannot be enabled`);
    if (t.platform === 'web' && t.target && !/^http:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?\//.test(t.target)) {
      throw new Error(`${t.id}: web fuzz targets must be loopback-local`);
    }
    if (t.nativeRunner) validateNativeRunnerSpec(t.nativeRunner);
    if (t.nativeRunner && t.serviceStack) {
      throw new Error(`${t.id}: nativeRunner and serviceStack are mutually exclusive`);
    }
    if (t.serviceStack) {
      if (typeof t.serviceStack.composeFile !== 'string'
        || t.serviceStack.composeFile.startsWith('/')
        || t.serviceStack.composeFile.split('/').includes('..')) {
        throw new Error(`${t.id}: serviceStack.composeFile must be source-relative`);
      }
      if (!/^[a-z0-9][a-z0-9_-]{0,62}$/.test(t.serviceStack.projectName ?? '')) {
        throw new Error(`${t.id}: serviceStack.projectName is invalid`);
      }
    }
  }
}

function validateManifest() {
  validateTargetManifest(manifest);
  if (!Number.isInteger(manifest.defaults?.fuzzRuns) || manifest.defaults.fuzzRuns < 3) {
    throw new Error('defaults.fuzzRuns must request at least 3 independent discovery seeds');
  }
  if (!Number.isInteger(manifest.defaults?.reproductionRuns) || manifest.defaults.reproductionRuns < 3) {
    throw new Error('defaults.reproductionRuns must request at least 3 replay attempts');
  }
}

export function safeEnv(home) {
  const allowed = ['PATH', 'SHELL', 'TMPDIR', 'LANG', 'LC_ALL', 'TERM', 'COLORTERM', 'ANDROID_HOME', 'JAVA_HOME', 'CARGO_HOME', 'RUSTUP_HOME', 'GOPATH', 'PNPM_HOME', 'COREPACK_HOME', 'REPROIT_WEB_RUNNER_DIR', 'PLAYWRIGHT_BROWSERS_PATH'];
  const env = Object.fromEntries(allowed.filter((k) => process.env[k]).map((k) => [k, process.env[k]]));
  env.HOME = home;
  env.XDG_CONFIG_HOME = join(home, '.config');
  env.XDG_CACHE_HOME = join(home, '.cache');
  const nodeCache = join(env.XDG_CACHE_HOME, 'node');
  ensure(nodeCache);
  // The Lab itself is an ESM package. Corepack caches Yarn's CommonJS bundle
  // beneath this directory, so establish the intended module boundary locally.
  writeFileSync(join(nodeCache, 'package.json'), '{"type":"commonjs"}\n');
  env.CI = '1';
  env.NO_COLOR = '1';
  if (!env.CARGO_HOME && process.env.HOME && existsSync(join(process.env.HOME, '.cargo'))) env.CARGO_HOME = join(process.env.HOME, '.cargo');
  if (!env.RUSTUP_HOME && process.env.HOME && existsSync(join(process.env.HOME, '.rustup'))) env.RUSTUP_HOME = join(process.env.HOME, '.rustup');
  const sourceRunner = join(ROOT, '..', 'reproit-cli', 'runners', 'web');
  if (!env.REPROIT_WEB_RUNNER_DIR && existsSync(join(sourceRunner, 'runner.mjs'))) env.REPROIT_WEB_RUNNER_DIR = sourceRunner;
  if (!env.PLAYWRIGHT_BROWSERS_PATH && process.env.HOME) env.PLAYWRIGHT_BROWSERS_PATH = join(process.env.HOME, 'Library', 'Caches', 'ms-playwright');
  return env;
}

function processTreeAlive(child, kill = process.kill, platform = process.platform) {
  if (!child || !Number.isSafeInteger(child.pid) || child.pid <= 1) return false;
  try {
    if (platform === 'win32') return child.exitCode === null;
    kill(-child.pid, 0);
    return true;
  } catch (error) {
    return error?.code === 'EPERM';
  }
}

function signalProcessTree(child, signal, kill = process.kill, platform = process.platform) {
  if (!processTreeAlive(child, kill, platform)) return false;
  try {
    if (platform === 'win32') child.kill(signal);
    else kill(-child.pid, signal);
    return true;
  } catch (error) {
    if (error?.code === 'ESRCH') return false;
    throw error;
  }
}

async function waitForProcessTreeExit(child, timeoutMs, options) {
  const { kill, platform, pollMs, sleep } = options;
  const attempts = Math.max(1, Math.ceil(timeoutMs / pollMs));
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    if (!processTreeAlive(child, kill, platform)) return true;
    await sleep(pollMs);
  }
  return !processTreeAlive(child, kill, platform);
}

export async function terminateProcessTree(child, options = {}) {
  const kill = options.kill ?? process.kill;
  const platform = options.platform ?? process.platform;
  const pollMs = options.pollMs ?? TERMINATION_POLL_MS;
  const graceMs = options.graceMs ?? TERMINATION_GRACE_MS;
  const killGraceMs = options.killGraceMs ?? 1_000;
  const sleep = options.sleep ?? ((milliseconds) => new Promise((resolve) => {
    setTimeout(resolve, milliseconds);
  }));
  if (!processTreeAlive(child, kill, platform)) return 'already_exited';
  signalProcessTree(child, 'SIGTERM', kill, platform);
  if (await waitForProcessTreeExit(child, graceMs, { kill, platform, pollMs, sleep })) {
    return 'terminated';
  }
  signalProcessTree(child, 'SIGKILL', kill, platform);
  const exited = await waitForProcessTreeExit(
    child,
    killGraceMs,
    { kill, platform, pollMs, sleep },
  );
  if (!exited) throw new Error(`process tree ${child.pid} survived SIGKILL`);
  return 'killed';
}

const shellQuote = (token) => `'${token.replaceAll("'", `'\\''`)}'`;

// Flatten a planned native-runner command into one local argv. Transport hops
// (ssh chains) wrap the inner command as a single POSIX-quoted remote string,
// innermost first, so no hop ever re-splits arguments.
function plannedArgv(command) {
  let program = command.program;
  let args = command.args;
  for (const hop of [...(command.transport ?? [])].reverse()) {
    const remote = [program, ...args].map(shellQuote).join(' ');
    program = hop.program;
    args = [...hop.args, remote];
  }
  return [program, ...args];
}

function runPlannedCommand(command, env) {
  const [program, ...args] = plannedArgv(command);
  return new Promise((resolveCommand) => {
    const child = spawn(program, args, { env, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '', stderr = '', timedOut = false, settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolveCommand(result);
    };
    child.stdout.on('data', (d) => { stdout = (stdout + d).slice(-MAX_OUTPUT); });
    child.stderr.on('data', (d) => { stderr = (stderr + d).slice(-MAX_OUTPUT); });
    const timer = setTimeout(() => {
      timedOut = true;
      terminateProcessTree(child).catch(() => {});
    }, command.timeoutMs);
    child.on('error', (error) => {
      finish({ exitCode: null, timedOut, stdout, stderr, error: String(error.message) });
    });
    child.on('close', (code) => {
      finish({ exitCode: timedOut ? null : code ?? 1, timedOut, stdout, stderr });
    });
  });
}

// Long-lived start commands (emulator, simulator, QEMU guest) stay attached to
// the lab so they are killed even when the plan's cleanup phase cannot run.
function startPlannedCommand(command, env, started) {
  const [program, ...args] = plannedArgv(command);
  return new Promise((resolveCommand) => {
    const child = spawn(program, args, {
      env, detached: process.platform !== 'win32', stdio: 'ignore',
    });
    started.push(child);
    child.once('error', (error) => {
      resolveCommand({ exitCode: 1, timedOut: false, stdout: '', stderr: '',
        error: String(error.message) });
    });
    child.once('spawn', () => {
      resolveCommand({ exitCode: 0, timedOut: false, stdout: '', stderr: '' });
    });
  });
}

function run(
  command,
  { cwd = ROOT, env = process.env, timeoutSec = 900, stream = false } = {},
  { spawnProcess = spawn, terminate = terminateProcessTree } = {},
) {
  return new Promise((resolveRun) => {
    const started = Date.now();
    const child = spawnProcess('/bin/sh', ['-lc', command], {
      cwd, env, detached: process.platform !== 'win32', stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '', stderr = '', timedOut = false;
    const add = (kind, chunk) => {
      const s = chunk.toString();
      if (kind === 'stdout') stdout = (stdout + s).slice(-MAX_OUTPUT); else stderr = (stderr + s).slice(-MAX_OUTPUT);
      if (stream) process[kind].write(s);
    };
    child.stdout.on('data', (d) => add('stdout', d));
    child.stderr.on('data', (d) => add('stderr', d));
    let termination = Promise.resolve();
    let settled = false;
    const finish = async (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        await termination;
        resolveRun(result);
      } catch (error) {
        resolveRun({ ...result, code: 1, stderr: `${result.stderr}${error}\n` });
      }
    };
    const timer = setTimeout(() => {
      timedOut = true;
      termination = terminate(child);
      // A child can fail to emit `close` when the host denies signaling. The
      // termination budget must still settle the command result.
      void termination.then(
        () => finish({
          code: 124,
          signal: child.signalCode,
          timedOut,
          stdout,
          stderr,
          durationMs: Date.now() - started,
        }),
        () => finish({
          code: 124,
          signal: child.signalCode,
          timedOut,
          stdout,
          stderr,
          durationMs: Date.now() - started,
        }),
      );
    }, timeoutSec * 1000);
    child.on('close', (code, signal) => {
      void finish({
        code: timedOut ? 124 : (code ?? 1),
        signal,
        timedOut,
        stdout,
        stderr,
        durationMs: Date.now() - started,
      });
    });
    child.on('error', (error) => {
      void finish({
        code: 1,
        stdout,
        stderr: stderr + error,
        durationMs: Date.now() - started,
      });
    });
  });
}

async function checkout(t) {
  ensure(CACHE, WORK);
  const mirror = join(CACHE, t.id + '.git');
  const source = join(WORK, t.id, 'source');
  if (!existsSync(mirror)) {
    const cloned = await run(`git clone --mirror --filter=blob:none ${JSON.stringify(t.repository)} ${JSON.stringify(mirror)}`, { timeoutSec: 600, stream: true });
    if (cloned.code) throw new Error(`${t.id}: clone failed`);
  }
  let fetched = await run(`git --git-dir=${JSON.stringify(mirror)} cat-file -e ${t.revision}^{commit}`);
  if (fetched.code) fetched = await run(`git --git-dir=${JSON.stringify(mirror)} fetch --depth=1 origin ${t.revision}`, { timeoutSec: 600, stream: true });
  if (fetched.code) throw new Error(`${t.id}: cannot fetch pinned revision`);
  await run(`git --git-dir=${JSON.stringify(mirror)} worktree remove --force ${JSON.stringify(source)}`);
  rmSync(source, { recursive: true, force: true });
  ensure(dirname(source));
  const added = await run(`git --git-dir=${JSON.stringify(mirror)} worktree add --force --detach ${JSON.stringify(source)} ${t.revision}`, { timeoutSec: 120, stream: true });
  if (added.code) throw new Error(`${t.id}: worktree checkout failed`);
  return source;
}

async function waitReady(url, timeoutSec, server) {
  await waitForOwnedReadiness({
    url,
    child: server,
    timeoutMs: timeoutSec * 1000,
    intervalMs: 500,
    probeTimeoutMs: 2_000,
    probe: processGroupReadinessProbe,
    verifyOwnership: processGroupOwnership,
  });
}

function startServer(command, cwd, env, logPath) {
  const child = spawn('/bin/sh', ['-lc', command], { cwd, env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = '';
  const add = (d) => { log = (log + d.toString()).slice(-MAX_OUTPUT); writeFileSync(logPath, log); };
  child.stdout.on('data', add); child.stderr.on('data', add);
  return child;
}

async function stopServer(child) {
  if (!child) return;
  await terminateProcessTree(child);
}

export function applyCleanupFailure(report, error) {
  return {
    ...report,
    status: 'tool_failure',
    failure: { kind: 'tool', stage: 'target_cleanup' },
    cleanupError: String(error?.message || error),
  };
}

function lastJson(s) {
  for (let i = s.lastIndexOf('{'); i >= 0; i = s.lastIndexOf('{', i - 1)) {
    try { return JSON.parse(s.slice(i)); } catch {}
  }
  return null;
}

function evidenceSummary(value) {
  const counts = { VIOLATION: 0, SATISFIED: 0, ABSTAIN: 0 };
  const visit = (node, key = '') => {
    if (Array.isArray(node)) return node.forEach((item) => visit(item, key));
    if (node && typeof node === 'object') {
      return Object.entries(node).forEach(([childKey, item]) => visit(item, childKey));
    }
    // Evidence outcomes are deliberately uppercase. Lowercase check outcomes
    // (`pass`, `fail`, ...) are a different, reproduction-only vocabulary.
    if (typeof node !== 'string') return;
    if (key === 'outcome' && EVIDENCE_STATUSES.has(node)) counts[node] += 1;
    if (['evidenceStatus', 'evidence_status'].includes(key)) {
      const status = EVIDENCE_STATUSES.has(node) ? node : PUBLIC_EVIDENCE_STATUSES[node];
      if (status) counts[status] += 1;
    }
  };
  visit(value);
  // Aggregate conservatively while staying inside the public taxonomy: any
  // violation is a violation; otherwise any abstention prevents a claim that
  // all evaluated contracts were satisfied.
  if (counts.VIOLATION) return { status: 'VIOLATION', counts, source: 'explicit_outcome' };
  if (counts.ABSTAIN) return { status: 'ABSTAIN', counts, source: 'explicit_outcome' };
  if (counts.SATISFIED) return { status: 'SATISFIED', counts, source: 'explicit_outcome' };
  // Reproit's JSON only publishes `found`/positive `issues` after an oracle has
  // emitted a VIOLATION. This is an API contract, not a process-exit guess.
  if (value?.found === true || value?.issues > 0) return { status: 'VIOLATION', counts, source: 'finding_json' };
  return { status: 'unreported', counts, source: 'missing_evidence_outcome' };
}

function reproductionSummary(output, requestedRuns) {
  const parsed = lastJson(output);
  if (parsed?.command !== 'check' || !Object.hasOwn(REPRODUCTION_BY_OUTCOME, parsed.outcome)) {
    return {
      status: 'could_not_replay', requestedRuns, completedRuns: 0,
      reproducedRuns: 0, notReproducedRuns: 0, cleanLaunchRuns: 0,
      observationReachedRuns: 0, exactIdentityRuns: 0,
      verificationContract: null, source: 'missing_check_verdict',
    };
  }
  const result = Array.isArray(parsed.repros) && parsed.repros.length === 1 ? parsed.repros[0] : parsed;
  const status = REPRODUCTION_BY_OUTCOME[result?.outcome ?? parsed.outcome];
  if (!status) {
    return {
      status: 'could_not_replay', requestedRuns, completedRuns: 0,
      reproducedRuns: 0, notReproducedRuns: 0, cleanLaunchRuns: 0,
      observationReachedRuns: 0, exactIdentityRuns: 0,
      verificationContract: null, source: 'invalid_check_verdict',
    };
  }
  const completedRuns = Number.isInteger(result.total) ? result.total : 0;
  const notReproducedRuns = Number.isInteger(result.green) ? result.green : 0;
  const reproducedRuns = status === 'reproduced' && completedRuns >= notReproducedRuns
    ? completedRuns - notReproducedRuns
    : 0;
  const verification = result.verification ?? parsed.verification ?? {};
  const count = (name) => Number.isInteger(verification[name]) ? verification[name] : 0;
  return {
    status, requestedRuns, completedRuns, reproducedRuns, notReproducedRuns,
    cleanLaunchRuns: count('cleanLaunchRuns'),
    observationReachedRuns: count('observationReachedRuns'),
    exactIdentityRuns: count('exactIdentityRuns'),
    verificationContract: typeof verification.contract === 'string'
      ? verification.contract
      : null,
    source: 'check_json',
  };
}

function shrinkSummary(kind, parsed) {
  if (kind !== 'fuzz') return { requested: false, status: 'not_applicable' };
  if (!parsed?.found) return { requested: true, status: 'not_applicable' };
  // Fuzz only publishes a finding after exact confirmation and its shrink
  // pass. Keep the action count, while avoiding claims about how much changed
  // because the compact JSON does not currently expose the original length.
  return {
    requested: true,
    status: Array.isArray(parsed.actions) ? 'verified_by_fuzz' : 'unreported',
    minimizedActions: Array.isArray(parsed.actions) ? parsed.actions.length : null,
  };
}

export function classifyPhaseResult(result, parsed, replayCouldNotRun, hasFindings) {
  const coverageFailed = result.stderr.includes('app-map exploration coverage incomplete:');
  if (result.timedOut || coverageFailed || parsed?.complete === false || replayCouldNotRun) {
    return 'incomplete';
  }
  if (!parsed) return 'tool_failure';
  if (hasFindings) return 'finding_candidate';
  return result.code === 0 ? 'pass' : 'tool_failure';
}

function completeAffectedProof(reproduction, minimumRuns) {
  return reproduction?.status === 'reproduced'
    && reproduction.completedRuns >= minimumRuns
    && reproduction.reproducedRuns === reproduction.completedRuns;
}

function completeFixedProof(negativeControl, minimumRuns) {
  return negativeControl?.status === 'not_reproduced'
    && negativeControl.completedRuns >= minimumRuns
    && negativeControl.notReproducedRuns === negativeControl.completedRuns
    && negativeControl.exactIdentityRuns === 0;
}

function completeExecutionProof(proof) {
  return proof?.verificationContract === 'exact-observation-v1'
    && proof.cleanLaunchRuns === proof.completedRuns
    && proof.observationReachedRuns === proof.completedRuns;
}

function exactCommit(revision) {
  return typeof revision === 'string' && /^[0-9a-f]{40}$/.test(revision);
}

function independentCampaigns(affected, fixed, revisions) {
  return affected?.status === 'verified'
    && fixed?.status === 'verified'
    && affected.applicationId
    && affected.applicationId === fixed.applicationId
    && affected.campaignId
    && fixed.campaignId
    && affected.campaignId !== fixed.campaignId
    && affected.commit === revisions?.pinned?.revision
    && fixed.commit === revisions?.fixed?.revision;
}

function exactNativeEvidence(nativeEvidence, revisions) {
  if (nativeEvidence?.required === false) return true;
  return nativeEvidence?.status === 'verified'
    && nativeEvidence.commit === revisions?.pinned?.revision
    && nativeEvidence.reset === 'verified'
    && nativeEvidence.cleanup === 'verified';
}

function promotionGate({
  evidence,
  reproduction,
  negativeControl,
  shrink,
  neighboringBehavior,
  revisions,
  review,
  affectedCampaign,
  fixedCampaign,
  nativeEvidence,
}, minimumRuns) {
  const gates = {
    violation: evidence?.status === 'VIOLATION',
    deterministicAffectedReplay: completeAffectedProof(reproduction, minimumRuns),
    exactAffectedIdentity: reproduction?.exactIdentityRuns === reproduction?.completedRuns,
    affectedExecutionReached: completeExecutionProof(reproduction),
    deterministicFixedNegativeControl: completeFixedProof(negativeControl, minimumRuns),
    fixedExecutionReached: completeExecutionProof(negativeControl),
    minimized: shrink?.status === 'verified_by_fuzz',
    neighboringBehavior: neighboringBehavior?.status === 'verified',
    independentAffectedAndFixedCampaigns: Boolean(
      independentCampaigns(affectedCampaign, fixedCampaign, revisions),
    ),
    pinnedRevision: revisions?.pinned?.status === 'evaluated'
      && exactCommit(revisions?.pinned?.revision),
    fixedRevision: revisions?.fixed?.status === 'evaluated'
      && exactCommit(revisions?.fixed?.revision),
    currentMain: revisions?.currentMain?.status === 'evaluated'
      && exactCommit(revisions?.currentMain?.revision),
    exactCommitNativeEvidence: exactNativeEvidence(nativeEvidence, revisions),
    manualReview: review?.status === 'verified',
  };
  return {
    status: Object.values(gates).every(Boolean) ? 'promotion_ready' : 'needs_evidence',
    minimumReproductionRuns: minimumRuns,
    gates,
  };
}

function revisionSummary(t, pinnedStatus = 'not_run') {
  return {
    pinned: { revision: t.revision, status: pinnedStatus },
    fixed: { revision: null, status: 'not_run' },
    currentMain: { revision: null, status: 'not_run' },
  };
}

function phaseArgs(t, kind, defaults = manifest.defaults) {
  const target = t.target;
  return kind === 'scan'
    ? `scan ${JSON.stringify(target)} --budget ${defaults.mapBudget}`
    : `fuzz ${JSON.stringify(target)} --runs ${defaults.fuzzRuns} --budget ${defaults.fuzzBudget} --all${t.platform === 'android' ? ' --no jank' : ''}`;
}

async function phase(t, kind, cwd, env, outDir) {
  const defaults = manifest.defaults;
  const bin = resolve(process.env.REPROIT_BIN || join(ROOT, '..', 'reproit-cli', 'target', 'debug', 'reproit'));
  if (!existsSync(bin)) {
    const message = `reproit binary not found: ${bin}`;
    writeFileSync(join(outDir, `${kind}.stderr.log`), message + '\n');
    return {
      kind, status: 'tool_failure', failure: { kind: 'tool', stage: 'reproit_binary' },
      exitCode: null, complete: false, screensScanned: null, issues: null,
      evidence: evidenceSummary(null), shrink: shrinkSummary(kind, null), checks: [],
    };
  }
  const common = `${JSON.stringify(bin)} --yes --json --quiet`;
  const args = phaseArgs(t, kind, defaults);
  const result = await run(`${common} ${args}`, { cwd, env, timeoutSec: defaults.commandTimeoutSec });
  writeFileSync(join(outDir, `${kind}.stdout.log`), result.stdout);
  writeFileSync(join(outDir, `${kind}.stderr.log`), result.stderr);
  const parsed = lastJson(result.stdout);
  const ids = [...new Set([...result.stdout.matchAll(/\bfnd_([0-9a-f]{8,})\b/g)].map((m) => m[1]))];
  const checks = [];
  for (const id of ids) {
    const check = await run(`${common} check fnd_${id} --runs ${defaults.reproductionRuns}`, { cwd, env, timeoutSec: defaults.commandTimeoutSec });
    checks.push({ id, exitCode: check.code, ...reproductionSummary(check.stdout, defaults.reproductionRuns) });
    writeFileSync(join(outDir, `check-${id}.log`), check.stdout + '\n' + check.stderr);
  }
  const issues = parsed?.issues ?? null;
  const evidence = evidenceSummary(parsed);
  const shrink = shrinkSummary(kind, parsed);
  const replayCouldNotRun = checks.some((check) => check.status === 'could_not_replay');
  const status = classifyPhaseResult(
    result,
    parsed,
    replayCouldNotRun,
    issues > 0 || ids.length > 0,
  );
  const failure = replayCouldNotRun
    ? { kind: 'tool', stage: 'structured_replay' }
    : status === 'tool_failure'
      ? { kind: 'tool', stage: 'reproit_command' }
      : status === 'incomplete'
        ? { kind: 'target', stage: 'coverage' }
        : null;
  return {
    kind, status, ...(failure ? { failure } : {}),
    exitCode: result.code, complete: parsed?.complete ?? false,
    screensScanned: parsed?.screens_scanned ?? null,
    issues, evidence, shrink, checks,
  };
}

async function runTarget(t, { prepareOnly = false, phases = ['scan', 'fuzz'] } = {}) {
  const outDir = join(ARTIFACTS, t.id);
  ensure(outDir);
  let source;
  try {
    source = await checkout(t);
  } catch (error) {
    writeFileSync(join(outDir, 'harness-error.log'), String(error?.stack || error));
    return { id: t.id, revision: t.revision, revisions: revisionSummary(t), platform: t.platform, status: 'tool_failure', failure: { kind: 'tool', stage: 'source_checkout' }, error: String(error?.message || error), setup: [], phases: [] };
  }
  const home = join(WORK, t.id, 'home'); ensure(home);
  const env = safeEnv(home);
  const setupResults = [];
  for (const command of t.setup || []) {
    const r = await run(command, { cwd: source, env, timeoutSec: manifest.defaults.commandTimeoutSec, stream: true });
    setupResults.push({ command, exitCode: r.code });
    if (r.code) return { id: t.id, revision: t.revision, revisions: revisionSummary(t), platform: t.platform, status: 'setup_failure', failure: { kind: 'setup', stage: 'target_setup' }, setup: setupResults, phases: [] };
  }
  if (prepareOnly) return { id: t.id, revision: t.revision, revisions: revisionSummary(t), platform: t.platform, status: 'prepared', setup: setupResults, phases: [] };
  let server = null;
  let report = null;
  try {
    const phaseCwd = resolve(source, t.workingDirectory || '.');
    const executePhases = async () => {
      if (t.serve) {
        server = startServer(t.serve, source, env, join(outDir, 'server.log'));
        await waitReady(t.readyUrl, 180, server);
      }
      const phaseResults = [];
      for (const kind of phases) {
        phaseResults.push(await phase(t, kind, phaseCwd, env, outDir));
      }
      return phaseResults;
    };
    let results;
    let serviceStack = null;
    let nativeRun = null;
    if (t.nativeRunner) {
      const plan = buildNativeRunnerPlan(t.nativeRunner);
      const started = [];
      try {
        nativeRun = await runNativeRunnerPlan(plan, {
          runCommand: (command) => runPlannedCommand(command, env),
          startCommand: (command) => startPlannedCommand(command, env, started),
          runWork: executePhases,
        });
      } finally {
        for (const child of started) {
          await terminateProcessTree(child).catch(() => {});
        }
      }
      writeFileSync(
        join(outDir, 'native-runner.json'),
        `${JSON.stringify(nativeRun, null, 2)}\n`,
      );
      if (nativeRun.status !== 'complete') {
        throw new Error(
          `native runner failed during ${nativeRun.failure?.phase ?? 'unknown'}`,
        );
      }
      results = nativeRun.work?.value;
      if (!Array.isArray(results)) throw new Error('native runner omitted workload results');
    } else if (t.serviceStack) {
      serviceStack = await runServiceStack({
        ...t.serviceStack,
        composeFile: resolve(source, t.serviceStack.composeFile),
      }, { runWork: executePhases });
      writeFileSync(
        join(outDir, 'service-stack.json'),
        `${JSON.stringify(serviceStack, null, 2)}\n`,
      );
      if (serviceStack.status !== 'complete') {
        throw new Error(`service stack failed during ${serviceStack.failure?.phase ?? 'unknown'}`);
      }
      results = serviceStack.commands.find((command) => command.phase === 'workload')?.value;
      if (!Array.isArray(results)) throw new Error('service stack omitted workload results');
    } else {
      results = await executePhases();
    }
    const evidence = join(phaseCwd, '.reproit');
    const evidenceDest = join(outDir, 'evidence');
    rmSync(evidenceDest, { recursive: true, force: true });
    if (existsSync(evidence)) cpSync(evidence, evidenceDest, { recursive: true, force: true });
    const status = results.some((p) => p.status === 'tool_failure')
      ? 'tool_failure'
      : results.some((p) => p.status === 'incomplete')
        ? 'incomplete'
      : results.some((p) => p.checks.some((c) => c.status === 'reproduced'))
        ? 'target_bug_candidate'
        : results.some((p) => p.status === 'finding_candidate') ? 'finding_candidate' : 'pass';
    const revisions = revisionSummary(t, 'evaluated');
    const promotions = results.flatMap((p) => p.checks.map((check) => ({
      findingId: check.id,
      ...promotionGate({ evidence: p.evidence, reproduction: check, shrink: p.shrink, revisions }, manifest.defaults.reproductionRuns),
    })));
    const phaseFailure = results.find((phaseResult) => phaseResult.failure)?.failure;
    const failure = phaseFailure ?? (status === 'tool_failure' ? { kind: 'tool', stage: 'reproit_phase' }
      : status === 'incomplete' ? { kind: 'target', stage: 'coverage' }
        : null);
    report = {
      id: t.id, revision: t.revision, revisions, platform: t.platform, status,
      ...(failure ? { failure } : {}), setup: setupResults, phases: results, promotions,
      ...(serviceStack ? { serviceStack } : {}),
      ...(nativeRun ? { nativeRunner: nativeRun } : {}),
    };
    return report;
  } catch (error) {
    writeFileSync(join(outDir, 'harness-error.log'), String(error?.stack || error));
    report = { id: t.id, revision: t.revision, revisions: revisionSummary(t), platform: t.platform, status: 'target_failure', failure: { kind: 'target', stage: server ? 'target_runtime' : 'target_launch' }, error: String(error?.message || error), setup: setupResults, phases: [] };
    return report;
  } finally {
    try {
      await stopServer(server);
    } catch (error) {
      writeFileSync(join(outDir, 'cleanup-error.log'), String(error?.stack || error));
      if (!report) throw error;
      Object.assign(report, applyCleanupFailure(report, error));
    }
  }
}

function selectTargets() {
  const ids = new Set((arg('--targets', '') || '').split(',').filter(Boolean));
  const tag = arg('--tag');
  return manifest.targets.filter((t) => {
    if (ids.size) return ids.has(t.id);
    if (tag) return (t.tags || []).includes(tag);
    return t.enabled;
  }).sort((a, b) => a.id.localeCompare(b.id));
}

function writeReport(results, reportDir = REPORTS) {
  ensure(reportDir);
  const targets = [...results].sort((a, b) => a.id.localeCompare(b.id));
  const canonical = {
    schemaVersion: 3,
    manifestDigest: `sha256:${sha256(JSON.stringify(manifest))}`,
    recallFunnel: recallFunnelFromTargets(targets),
    targets,
  };
  writeFileSync(join(reportDir, 'latest.json'), JSON.stringify(canonical, null, 2) + '\n');
  const funnel = canonical.recallFunnel.stages
    .map((stage) => `${stage.stage}:${stage.count}`)
    .join(', ');
  const lines = [
    '# Reproit Lab',
    '',
    `Recall funnel: ${funnel}`,
    `Largest drop-off: ${canonical.recallFunnel.largestDropoff?.stage ?? 'none'}`,
    '',
    '| Target | Platform | Status | Promotions | Phases |',
    '|---|---|---|---|---|',
  ];
  for (const target of canonical.targets) {
    const ready = (target.promotions || [])
      .filter((promotion) => promotion.status === 'promotion_ready').length;
    const phases = (target.phases || [])
      .map((phase) => `${phase.kind}:${phase.status}`).join(', ');
    lines.push(
      `| ${target.id} | ${target.platform} | ${target.status} | ${ready}/`
      + `${(target.promotions || []).length} promotion-ready | ${phases || '-'} |`,
    );
  }
  lines.push('', 'Raw logs and Reproit evidence are under `artifacts/` (gitignored).');
  writeFileSync(join(reportDir, 'latest.md'), lines.join('\n') + '\n');
}

async function main() {
  validateManifest(); ensure(CACHE, WORK, ARTIFACTS, REPORTS);
  const command = process.argv[2] || 'list';
  if (command === 'list') {
    for (const t of manifest.targets) console.log(`${t.enabled ? '*' : ' '} ${t.id.padEnd(24)} ${String(t.starsAtSelection).padStart(7)} stars  ${t.platform}  ${t.revision.slice(0, 12)}`);
    return;
  }
  if (command === 'clean') {
    rmSync(WORK, { recursive: true, force: true });
    if (has('--all')) {
      rmSync(CACHE, { recursive: true, force: true });
      rmSync(ARTIFACTS, { recursive: true, force: true });
    }
    return;
  }
  if (!['prepare', 'run'].includes(command)) throw new Error(`usage: lab.mjs list|prepare|run|clean [--targets a,b|--tag web] [--phase scan|fuzz]`);
  const selected = selectTargets();
  if (!selected.length) throw new Error('no targets selected');
  const phaseArg = arg('--phase');
  const phases = phaseArg ? [phaseArg] : ['scan', 'fuzz'];
  const results = [];
  for (const t of selected) {
    console.log(`\n== ${t.id} @ ${t.revision.slice(0, 12)} ==`);
    results.push(await runTarget(t, { prepareOnly: command === 'prepare', phases }));
  }
  writeReport(results);
  if (results.some((r) => ['setup_failure', 'target_failure', 'tool_failure', 'incomplete'].includes(r.status))) process.exitCode = 1;
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  main().catch((error) => { console.error(error?.stack || error); process.exitCode = 1; });
}

export {
  evidenceSummary,
  lastJson,
  phaseArgs,
  plannedArgv,
  promotionGate,
  runPlannedCommand,
  reproductionSummary,
  run as runCommand,
  validateManifest,
  validateTargetManifest,
  writeReport,
};
