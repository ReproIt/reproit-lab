#!/usr/bin/env node

import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  access,
  cp,
  mkdir,
  readFile,
  rename,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { validateSelfDogfoodCase } from './self-dogfood.mjs';

const SOURCE_ROOT = dirname(fileURLToPath(import.meta.url));
const LAB_ROOT = resolve(SOURCE_ROOT, '..');
const CLI_ROOT = resolve(LAB_ROOT, '../reproit-cli');
const WORK_PARENT = resolve(LAB_ROOT, '.work/self-dogfood');
const CASE_PARENT = resolve(LAB_ROOT, 'self-dogfood/cases');
const EVIDENCE_PARENT = resolve(LAB_ROOT, 'self-dogfood/evidence');
const MAX_OUTPUT_BYTES = 1024 * 1024;
const COMMAND_TIMEOUT_MS = 120_000;
const BUILD_TIMEOUT_MS = 900_000;
const CONTROLLER_TIMEOUT_MS = 90_000;
const TERMINATION_GRACE_MS = 2_000;
const REVISION = /^[a-f0-9]{40}$/;
const SAFE_CASE = /^[a-z0-9][a-z0-9_-]{0,127}$/;
const SAFE_BINARY_PATH = /^[A-Za-z0-9_./-]{1,4096}$/;

function sha256(bytes) {
  return `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
}

function appendBounded(chunks, chunk, state) {
  const bytes = Buffer.from(chunk);
  const remaining = Math.max(0, MAX_OUTPUT_BYTES - state.bytes);
  if (remaining > 0) chunks.push(bytes.subarray(0, remaining));
  state.bytes += Math.min(bytes.length, remaining);
  state.truncated ||= bytes.length > remaining;
}

function killProcessGroup(child, signal) {
  if (!child.pid) return false;
  try {
    if (process.platform === 'win32') child.kill(signal);
    else process.kill(-child.pid, signal);
    return true;
  } catch {
    return false;
  }
}

export function runCommand(argv, options = {}) {
  const timeoutMs = options.timeoutMs ?? COMMAND_TIMEOUT_MS;
  if (!Array.isArray(argv) || argv.length === 0 || argv.length > 128) {
    throw new Error('command argv must contain 1..128 entries');
  }
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > BUILD_TIMEOUT_MS) {
    throw new Error(`command timeout must be within 1..${BUILD_TIMEOUT_MS}`);
  }
  const startedNs = process.hrtime.bigint();
  return new Promise((resolveCommand) => {
    const stdout = [];
    const stderr = [];
    const stdoutState = { bytes: 0, truncated: false };
    const stderrState = { bytes: 0, truncated: false };
    let child;
    let timedOut = false;
    let settled = false;
    let timeout;
    let forceKill;
    let abandon;

    const finish = (exitCode, signal, error = null, cleanupPassed = true) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      clearTimeout(forceKill);
      clearTimeout(abandon);
      const elapsedNs = process.hrtime.bigint() - startedNs;
      resolveCommand({
        exitCode,
        signal,
        timedOut,
        durationMs: Math.round(Number(elapsedNs) / 1_000_000),
        stdout: Buffer.concat(stdout).toString('utf8'),
        stderr: Buffer.concat(stderr).toString('utf8'),
        stdoutTruncated: stdoutState.truncated,
        stderrTruncated: stderrState.truncated,
        error: error?.message ?? null,
        cleanupAttempted: exitCode !== null || timedOut,
        cleanupPassed,
      });
    };

    try {
      child = spawn(argv[0], argv.slice(1), {
        cwd: options.cwd,
        detached: process.platform !== 'win32',
        env: options.env ?? process.env,
        shell: false,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (error) {
      finish(null, null, error, false);
      return;
    }
    child.stdout.on('data', (chunk) => appendBounded(stdout, chunk, stdoutState));
    child.stderr.on('data', (chunk) => appendBounded(stderr, chunk, stderrState));
    child.once('error', (error) => finish(null, null, error, false));
    child.once('close', (exitCode, signal) => finish(exitCode, signal));
    timeout = setTimeout(() => {
      timedOut = true;
      killProcessGroup(child, 'SIGTERM');
      forceKill = setTimeout(() => killProcessGroup(child, 'SIGKILL'), TERMINATION_GRACE_MS);
      abandon = setTimeout(
        () => finish(null, 'SIGKILL', new Error('command did not exit after SIGKILL'), false),
        TERMINATION_GRACE_MS * 2,
      );
    }, timeoutMs);
  });
}

export function requireSuccessfulCommand(command, label) {
  if (
    command.exitCode !== 0
    || command.timedOut
    || command.error
    || command.stdoutTruncated
    || command.stderrTruncated
    || !command.cleanupPassed
  ) {
    const detail = command.error || command.stderr.trim() || `exit ${command.exitCode}`;
    throw new Error(`${label} failed: ${detail}`);
  }
}

export function buildEnvironment(targetDirectory) {
  const names = [
    'CARGO_HOME',
    'DEVELOPER_DIR',
    'HOME',
    'MACOSX_DEPLOYMENT_TARGET',
    'PATH',
    'RUSTC_WRAPPER',
    'RUSTUP_HOME',
    'SDKROOT',
    'TMPDIR',
    'USER',
  ];
  const environment = {};
  for (const name of names) {
    if (process.env[name]) environment[name] = process.env[name];
  }
  environment.CARGO_TARGET_DIR = targetDirectory;
  environment.REPROIT_NO_UPDATE_CHECK = '1';
  return environment;
}

export function controllerEnvironment(homePath) {
  const environment = {
    HOME: homePath,
    LANG: 'C.UTF-8',
    NO_COLOR: '1',
    PATH: process.env.PATH ?? '/usr/bin:/bin',
    REPROIT_NO_UPDATE_CHECK: '1',
  };
  if (process.env.SystemRoot) environment.SystemRoot = process.env.SystemRoot;
  if (process.env.TMPDIR) environment.TMPDIR = process.env.TMPDIR;
  return environment;
}

async function gitOutput(repositoryRoot, args, label) {
  const command = await runCommand(['git', '-C', repositoryRoot, ...args]);
  requireSuccessfulCommand(command, label);
  return command.stdout.trim();
}

async function resolveCommit(repositoryRoot, revision, label) {
  if (!REVISION.test(revision)) throw new Error(`${label} is not a full lowercase revision`);
  const resolved = await gitOutput(
    repositoryRoot,
    ['rev-parse', `${revision}^{commit}`],
    `resolve ${label}`,
  );
  if (resolved !== revision) throw new Error(`${label} did not resolve exactly`);
  return resolved;
}

async function addWorktree(repositoryRoot, path, revision) {
  const command = await runCommand(
    ['git', '-C', repositoryRoot, 'worktree', 'add', '--detach', path, revision],
  );
  requireSuccessfulCommand(command, `add worktree ${revision}`);
}

async function removeWorktree(repositoryRoot, path) {
  const command = await runCommand(
    ['git', '-C', repositoryRoot, 'worktree', 'remove', '--force', path],
  );
  requireSuccessfulCommand(command, `remove worktree ${path}`);
}

async function buildArtifact(role, revision, workRoot, worktrees, buildDefinition) {
  const worktree = resolve(workRoot, `worktrees/${role}`);
  const targetDirectory = resolve(workRoot, `targets/${role}`);
  await addWorktree(buildDefinition.repositoryRoot, worktree, revision);
  worktrees.push({ repositoryRoot: buildDefinition.repositoryRoot, path: worktree });
  await mkdir(targetDirectory, { recursive: true });
  const build = await runCommand(
    buildDefinition.argv,
    {
      cwd: worktree,
      env: buildEnvironment(targetDirectory),
      timeoutMs: BUILD_TIMEOUT_MS,
    },
  );
  requireSuccessfulCommand(build, `build ${role}`);
  const binaryPath = resolve(targetDirectory, buildDefinition.binaryRelative);
  const metadata = await stat(binaryPath);
  if (!metadata.isFile()) throw new Error(`${role} build did not produce a regular binary`);
  return {
    repository: buildDefinition.repository,
    revision,
    sha256: sha256(await readFile(binaryPath)),
    binaryPath,
  };
}

async function prepareFixture(source, destination) {
  if (source === null) {
    await mkdir(destination, { recursive: false });
    return;
  }
  await cp(source, destination, {
    recursive: true,
    errorOnExist: true,
    force: false,
  });
}

function sanitizeString(value, replacements) {
  let sanitized = value;
  for (const [original, replacement] of replacements) {
    sanitized = sanitized.split(original).join(replacement);
  }
  return sanitized;
}

export function sanitizeValue(value, replacements) {
  if (typeof value === 'string') return sanitizeString(value, replacements);
  if (Array.isArray(value)) return value.map((entry) => sanitizeValue(entry, replacements));
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, entry]) => [key, sanitizeValue(entry, replacements)]),
  );
}

function parseControllerOutput(command) {
  try {
    return JSON.parse(command.stdout);
  } catch (error) {
    throw new Error(`controller did not emit JSON: ${error.message}`);
  }
}

export function validateProviderEvidence(evidence, subject, expectedVerdict, provider) {
  const expectedIdentity = expectedVerdict === 'reproduced' ? provider.identity : null;
  if (
    evidence?.schemaVersion !== 1
    || evidence.providerId !== provider.id
    || evidence.subject?.revision !== subject.revision
    || evidence.subject?.sha256 !== subject.sha256
    || evidence.verdict !== expectedVerdict
    || evidence.identity !== expectedIdentity
    || evidence.observation?.reached !== true
    || evidence.controlsPassed !== true
    || evidence.execution?.cleanupAttempted !== true
    || evidence.execution?.cleanupPassed !== true
  ) {
    throw new Error(`provider evidence did not prove ${expectedVerdict}`);
  }
}

function relativeEvidencePath(caseId, fileName) {
  return `self-dogfood/evidence/${caseId}/${fileName}`;
}

async function runTrial(options) {
  const runId = `${options.role}-${options.ordinal}`;
  const runRoot = resolve(options.workRoot, `runs/${runId}`);
  const homePath = resolve(runRoot, 'home');
  const providerEvidencePath = resolve(runRoot, 'provider-evidence.json');
  await mkdir(resolve(options.workRoot, 'runs'), { recursive: true });
  await prepareFixture(options.fixtureRoot, runRoot);
  await mkdir(homePath, { mode: 0o700 });
  const argv = [
    options.controller.binaryPath,
    '--json',
    '--yes',
    'capture',
    '--local-only',
    '--include-output',
    '--timeout-ms',
    '60000',
    '--',
    process.execPath,
    options.providerPath,
    '--evidence',
    providerEvidencePath,
    '--fixture',
    runRoot,
    '--home',
    homePath,
    '--subject',
    options.subject.binaryPath,
    '--subject-revision',
    options.subject.revision,
  ];
  const command = await runCommand(argv, {
    cwd: runRoot,
    env: controllerEnvironment(homePath),
    timeoutMs: CONTROLLER_TIMEOUT_MS,
  });
  if (command.timedOut || command.error || !command.cleanupPassed) {
    throw new Error(`controller failed to cleanly execute ${runId}`);
  }
  const expectedExit = options.expectedVerdict === 'reproduced' ? 17 : 0;
  if (command.exitCode !== expectedExit) {
    const detail = command.stderr.trim() || command.stdout.trim() || 'no output';
    throw new Error(
      `${runId} controller exit ${command.exitCode}, expected ${expectedExit}: ${detail}`,
    );
  }
  const providerEvidence = JSON.parse(await readFile(providerEvidencePath, 'utf8'));
  validateProviderEvidence(
    providerEvidence,
    options.subject,
    options.expectedVerdict,
    options.provider,
  );
  const controllerOutput = parseControllerOutput(command);
  const occurrenceExpected = options.expectedVerdict === 'reproduced';
  if (Boolean(controllerOutput.occurrenceId) !== occurrenceExpected) {
    throw new Error(`${runId} controller occurrence did not match the provider verdict`);
  }

  const replacements = [
    [runRoot, '$RUN_ROOT'],
    [options.controller.binaryPath, '$CONTROLLER'],
    [options.subject.binaryPath, '$SUBJECT'],
    [options.providerPath, '$PROVIDER'],
  ].sort(([left], [right]) => right.length - left.length);
  const evidence = {
    schemaVersion: 1,
    caseId: options.provider.caseId,
    runId,
    role: options.role,
    controller: {
      revision: options.controller.revision,
      sha256: options.controller.sha256,
    },
    provider: {
      id: options.provider.id,
      sha256: options.providerSha256,
    },
    subject: {
      revision: options.subject.revision,
      sha256: options.subject.sha256,
    },
    controllerExecution: {
      exitCode: command.exitCode,
      signal: command.signal,
      timedOut: command.timedOut,
      durationMs: command.durationMs,
      stdoutSha256: sha256(Buffer.from(command.stdout)),
      stderrSha256: sha256(Buffer.from(command.stderr)),
      stdoutTruncated: command.stdoutTruncated,
      stderrTruncated: command.stderrTruncated,
      cleanupAttempted: command.cleanupAttempted,
      cleanupPassed: command.cleanupPassed,
      result: sanitizeValue(controllerOutput, replacements),
    },
    providerEvidence,
  };
  const fileName = `${runId}.json`;
  const stagedPath = resolve(options.stagedEvidence, fileName);
  const bytes = Buffer.from(`${JSON.stringify(evidence, null, 2)}\n`);
  await writeFile(stagedPath, bytes, { flag: 'wx', mode: 0o600 });
  return {
    ordinal: options.ordinal,
    runId,
    controllerRevision: options.controller.revision,
    controllerSha256: options.controller.sha256,
    providerSha256: options.providerSha256,
    subjectRevision: options.subject.revision,
    subjectSha256: options.subject.sha256,
    verdict: providerEvidence.verdict,
    observationReached: providerEvidence.observation.reached,
    identity: providerEvidence.identity,
    evidencePath: relativeEvidencePath(options.provider.caseId, fileName),
    evidenceSha256: sha256(bytes),
    cleanupAttempted: command.cleanupAttempted
      && providerEvidence.execution.cleanupAttempted,
    cleanupPassed: command.cleanupPassed && providerEvidence.execution.cleanupPassed,
  };
}

async function writeControls(options) {
  const checks = {
    affectedExactIdentity: options.affectedRuns.every((run) =>
      run.verdict === 'reproduced' && run.identity === options.provider.identity),
    fixedObservationReached: options.fixedRuns.every((run) =>
      run.verdict === 'not-reproduced' && run.observationReached),
    controllerArtifactIsolated: options.controller.sha256 !== options.affected.sha256
      && options.controller.sha256 !== options.fixed.sha256,
    subjectArtifactsDiffer: options.affected.sha256 !== options.fixed.sha256,
  };
  const evidence = { schemaVersion: 1, caseId: options.provider.caseId, checks };
  const bytes = Buffer.from(`${JSON.stringify(evidence, null, 2)}\n`);
  const fileName = 'controls.json';
  await writeFile(resolve(options.stagedEvidence, fileName), bytes, {
    flag: 'wx',
    mode: 0o600,
  });
  if (Object.values(checks).some((passed) => !passed)) {
    throw new Error('campaign controls did not all pass');
  }
  const shared = {
    passed: true,
    evidencePath: relativeEvidencePath(options.provider.caseId, fileName),
    evidenceSha256: sha256(bytes),
  };
  return [
    { name: 'affected-exact-identity', ...shared },
    { name: 'fixed-observation-reached', ...shared },
    { name: 'controller-artifact-isolated', ...shared },
    { name: 'subject-artifacts-differ', ...shared },
  ];
}

async function ensureAbsent(path, label) {
  try {
    await access(path);
  } catch (error) {
    if (error.code === 'ENOENT') return;
    throw error;
  }
  throw new Error(`${label} already exists: ${path}`);
}

async function cleanupWorktrees(worktrees) {
  const errors = [];
  for (const worktree of [...worktrees].reverse()) {
    try {
      await removeWorktree(worktree.repositoryRoot, worktree.path);
    } catch (error) {
      errors.push(error.message);
    }
  }
  if (errors.length) throw new Error(`worktree cleanup failed: ${errors.join('; ')}`);
}

async function removeOwnedWorkRoot(workRoot) {
  const ownedRelative = relative(WORK_PARENT, workRoot);
  if (
    ownedRelative === ''
    || ownedRelative.startsWith('..')
    || isAbsolute(ownedRelative)
  ) {
    throw new Error('refusing to remove a path outside the owned work parent');
  }
  await rm(workRoot, { recursive: true, force: true });
}

async function runCampaign(providerPath) {
  const providerModule = await import(pathToFileURL(providerPath));
  const provider = providerModule.providerDefinition;
  if (!provider || !SAFE_CASE.test(provider.caseId) || !SAFE_CASE.test(provider.id)) {
    throw new Error('provider exports an invalid definition');
  }
  const casePath = resolve(CASE_PARENT, `${provider.caseId}.json`);
  const evidenceDirectory = resolve(EVIDENCE_PARENT, provider.caseId);
  await ensureAbsent(casePath, 'case');
  await ensureAbsent(evidenceDirectory, 'evidence directory');
  const fixtureRoot = provider.fixture === null
    ? null
    : resolve(LAB_ROOT, 'self-dogfood/fixtures', provider.fixture ?? provider.id);
  if (fixtureRoot !== null) {
    const fixtureMetadata = await stat(fixtureRoot);
    if (!fixtureMetadata.isDirectory()) throw new Error('provider fixture is not a directory');
  }
  const controllerBuild = {
    repositoryRoot: CLI_ROOT,
    repository: 'https://github.com/ReproIt/reproit.git',
    argv: ['cargo', 'build', '--locked', '-p', 'reproit'],
    binaryRelative: join(
      'debug',
      process.platform === 'win32' ? 'reproit.exe' : 'reproit',
    ),
  };
  const rawSubject = provider.subject ?? {};
  const subjectRoot = resolve(
    LAB_ROOT,
    rawSubject.repositoryDirectory ?? '../reproit-cli',
  );
  const subjectBuild = {
    repositoryRoot: subjectRoot,
    repository: rawSubject.repository ?? provider.repository,
    argv: rawSubject.buildArgv ?? ['cargo', 'build', '--locked', '-p', 'reproit'],
    binaryRelative: rawSubject.binaryRelative ?? controllerBuild.binaryRelative,
  };
  if (
    typeof subjectBuild.repository !== 'string'
    || !Array.isArray(subjectBuild.argv)
    || subjectBuild.argv.length === 0
    || subjectBuild.argv.length > 128
    || !subjectBuild.argv.every((entry) => typeof entry === 'string' && entry.length > 0)
    || typeof subjectBuild.binaryRelative !== 'string'
    || !SAFE_BINARY_PATH.test(subjectBuild.binaryRelative)
    || isAbsolute(subjectBuild.binaryRelative)
    || subjectBuild.binaryRelative.split('/').includes('..')
  ) {
    throw new Error('provider exports an invalid subject build definition');
  }
  const subjectRootMetadata = await stat(subjectRoot);
  if (!subjectRootMetadata.isDirectory()) {
    throw new Error('provider subject repository is not a directory');
  }

  const workRoot = resolve(WORK_PARENT, `${provider.caseId}-${process.pid}`);
  const ownedRelative = relative(WORK_PARENT, workRoot);
  if (ownedRelative.startsWith('..') || isAbsolute(ownedRelative)) {
    throw new Error('campaign work root escaped the owned work parent');
  }
  await ensureAbsent(workRoot, 'campaign work root');
  await mkdir(resolve(workRoot, 'worktrees'), { recursive: true });
  await mkdir(resolve(workRoot, 'targets'), { recursive: true });
  const stagedEvidence = resolve(workRoot, 'staged-evidence');
  await mkdir(stagedEvidence);
  const worktrees = [];
  let campaign;
  let campaignError;

  try {
    const controllerRevision = await gitOutput(
      CLI_ROOT,
      ['rev-parse', 'HEAD'],
      'resolve controller',
    );
    await resolveCommit(CLI_ROOT, controllerRevision, 'controller revision');
    await resolveCommit(subjectRoot, provider.affectedRevision, 'affected revision');
    await resolveCommit(subjectRoot, provider.fixedRevision, 'fixed revision');
    const controller = await buildArtifact(
      'controller',
      controllerRevision,
      workRoot,
      worktrees,
      controllerBuild,
    );
    const affected = await buildArtifact(
      'affected',
      provider.affectedRevision,
      workRoot,
      worktrees,
      subjectBuild,
    );
    const fixed = await buildArtifact(
      'fixed',
      provider.fixedRevision,
      workRoot,
      worktrees,
      subjectBuild,
    );
    const providerBytes = await readFile(providerPath);
    const providerSha256 = sha256(providerBytes);
    const common = {
      workRoot,
      fixtureRoot,
      stagedEvidence,
      controller,
      provider,
      providerPath,
      providerSha256,
    };
    const affectedRuns = [];
    const fixedRuns = [];
    for (let ordinal = 1; ordinal <= 3; ordinal += 1) {
      affectedRuns.push(await runTrial({
        ...common,
        ordinal,
        role: 'affected',
        subject: affected,
        expectedVerdict: 'reproduced',
      }));
    }
    for (let ordinal = 1; ordinal <= 3; ordinal += 1) {
      fixedRuns.push(await runTrial({
        ...common,
        ordinal,
        role: 'fixed',
        subject: fixed,
        expectedVerdict: 'not-reproduced',
      }));
    }
    const controls = await writeControls({
      provider,
      stagedEvidence,
      controller,
      affected,
      fixed,
      affectedRuns,
      fixedRuns,
    });
    campaign = {
      schemaVersion: 1,
      id: provider.caseId,
      status: 'fixed',
      attempts: 3,
      controller,
      subject: { affected, fixed },
      authority: provider.authority,
      expected: {
        identity: provider.identity,
        observationPoint: provider.observationPoint,
      },
      provider: {
        id: provider.id,
        path: relative(LAB_ROOT, providerPath),
        sha256: providerSha256,
      },
      blocker: null,
      affectedRuns,
      fixedRuns,
      controls,
      guard: null,
    };
    delete campaign.controller.binaryPath;
    delete campaign.subject.affected.binaryPath;
    delete campaign.subject.fixed.binaryPath;
    validateSelfDogfoodCase(campaign);
  } catch (error) {
    campaignError = error;
  }

  let cleanupError;
  try {
    await cleanupWorktrees(worktrees);
  } catch (error) {
    cleanupError = error;
  }
  try {
    if (campaignError) throw campaignError;
    if (cleanupError) throw cleanupError;
    await mkdir(CASE_PARENT, { recursive: true });
    await mkdir(EVIDENCE_PARENT, { recursive: true });
    await rename(stagedEvidence, evidenceDirectory);
    const caseBytes = `${JSON.stringify(campaign, null, 2)}\n`;
    await writeFile(casePath, caseBytes, { flag: 'wx', mode: 0o644 });
    process.stdout.write(`${JSON.stringify({
      schemaVersion: 1,
      case: relative(LAB_ROOT, casePath),
      evidence: relative(LAB_ROOT, evidenceDirectory),
      status: campaign.status,
    }, null, 2)}\n`);
  } finally {
    if (!cleanupError) await removeOwnedWorkRoot(workRoot);
  }
}

async function main(argv) {
  const [command, providerId, ...extra] = argv;
  if (command !== 'run' || !SAFE_CASE.test(providerId ?? '') || extra.length) {
    throw new Error('usage: self-dogfood-runner.mjs run PROVIDER_ID');
  }
  const providerPath = resolve(
    LAB_ROOT,
    'self-dogfood/providers',
    `${providerId}.mjs`,
  );
  await runCampaign(providerPath);
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  main(process.argv.slice(2)).catch((error) => {
    process.stderr.write(`self-dogfood runner: ${error.message}\n`);
    process.exitCode = 1;
  });
}
