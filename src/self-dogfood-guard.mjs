#!/usr/bin/env node

import { createHash } from 'node:crypto';
import { access, readFile, readdir, rename, stat, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { boundedExec, requireCleanExecution } from './bounded-exec.mjs';
import { validateSelfDogfoodCase } from './self-dogfood.mjs';

const SOURCE_ROOT = dirname(fileURLToPath(import.meta.url));
const LAB_ROOT = resolve(SOURCE_ROOT, '..');
const TARGETS_PATH = resolve(LAB_ROOT, 'self-dogfood/guard-targets.json');
const GIT_TIMEOUT_MS = 60_000;
const GUARD_ID = /^rep_[a-f0-9]{12}$/;
const TARGET_NAME = /^[a-z0-9][a-z0-9-]{0,63}$/;
const INVOCATIONS = new Set(['explicit', 'suite']);
// Every file a committed guard must carry. `plan-runs/` is generated run
// evidence and is deliberately excluded: it is machine-local, not committed.
const GUARD_FILES = [
  'capsule-id',
  'meta.json',
  'package.json',
  'plan.json',
  'providers.yaml',
  'replay.json',
];

function sha256(bytes) {
  return `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
}

async function sha256File(path) {
  const metadata = await stat(path);
  if (!metadata.isFile()) throw new Error(`${path} is not a regular file`);
  return sha256(await readFile(path));
}

async function gitOutput(repositoryRoot, args, label) {
  const execution = await boundedExec(['git', '-C', repositoryRoot, ...args], {
    cwd: repositoryRoot,
    timeoutMs: GIT_TIMEOUT_MS,
  });
  requireCleanExecution(execution, label);
  return execution.stdout.trim();
}

function controllerEnvironment() {
  return {
    HOME: process.env.HOME,
    LANG: 'C.UTF-8',
    NO_COLOR: '1',
    PATH: process.env.PATH ?? '/usr/bin:/bin',
    REPROIT_NO_UPDATE_CHECK: '1',
  };
}

// `check GUARD_ID` and the source-neutral `check --strict` suite report
// different JSON shapes. Reduce both to one verdict record so the guard
// contract is asserted identically either way.
export function normalizeCheck(raw, target, attempts) {
  if (raw?.command !== 'check') throw new Error('check output is not a check record');
  if (target.invocation === 'explicit') {
    if (raw.id !== target.guardId) throw new Error('check reported a different guard');
    return {
      invocation: 'explicit',
      guardId: raw.id,
      suiteOutcome: raw.outcome,
      outcome: raw.outcome,
      verdicts: Array.isArray(raw.runs) ? raw.runs.map((run) => run.verdict) : null,
      verification: raw.verification ?? null,
    };
  }
  if (!Array.isArray(raw.repros) || raw.repros.length === 0) {
    throw new Error('suite check reported no saved repros');
  }
  const entries = raw.repros.filter((repro) => repro.id === target.guardId);
  if (entries.length !== 1) {
    throw new Error(`suite check did not report exactly one ${target.guardId}`);
  }
  const [entry] = entries;
  if (entry.status !== 'required') throw new Error('guard is not required in the suite');
  if (entry.total !== attempts) throw new Error('suite guard did not run the full budget');
  return {
    invocation: 'suite',
    guardId: entry.id,
    suiteOutcome: raw.outcome,
    outcome: entry.outcome,
    verdicts: entry.verdicts ?? null,
    verification: entry.verification ?? null,
  };
}

export function validateCheck(normalized, attempts) {
  const { verdicts, verification } = normalized;
  if (
    normalized.suiteOutcome !== 'pass'
    || normalized.outcome !== 'pass'
    || !Array.isArray(verdicts)
    || verdicts.length !== attempts
    || verdicts.some((verdict) => verdict !== 'not_reproduced')
    || verification?.contract !== 'exact-observation-v1'
    || verification?.observationReachedRuns !== attempts
    || verification?.cleanLaunchRuns !== attempts
    || verification?.exactIdentityRuns !== 0
  ) {
    throw new Error('guard check did not prove a reached exact non-reproduction');
  }
}

async function guardArtifactDigests(guardDirectory, providerSourcePath, binaryPath) {
  const present = new Set(await readdir(guardDirectory));
  const digests = { binary: await sha256File(binaryPath) };
  for (const name of GUARD_FILES) {
    if (!present.has(name)) throw new Error(`guard is missing ${name}`);
    digests[name] = await sha256File(resolve(guardDirectory, name));
  }
  digests.providerSource = await sha256File(providerSourcePath);
  return digests;
}

async function requireAbsent(path, label) {
  try {
    await access(path);
  } catch (error) {
    if (error.code === 'ENOENT') return;
    throw error;
  }
  throw new Error(`${label} already exists: ${path}`);
}

export function resolveTargetDefinition(definition, name) {
  if (!definition) throw new Error(`unknown guard target: ${name}`);
  const target = {
    name,
    caseId: definition.caseId,
    casePath: resolve(LAB_ROOT, definition.casePath),
    guardId: definition.guardId,
    repositoryRoot: resolve(LAB_ROOT, definition.repositoryRoot),
    repositoryUrl: definition.repositoryUrl,
    binaryPath: resolve(LAB_ROOT, definition.binaryPath),
    providerSource: definition.providerSource,
    invocation: definition.invocation,
    timeoutMs: definition.timeoutMs,
  };
  if (!GUARD_ID.test(target.guardId)) throw new Error('guard id is invalid');
  if (!INVOCATIONS.has(target.invocation)) {
    throw new Error('invocation must be explicit or suite');
  }
  if (
    !Number.isInteger(target.timeoutMs)
    || target.timeoutMs < 1_000
    || target.timeoutMs > 3_600_000
  ) {
    throw new Error('timeoutMs must be between 1s and 1h');
  }
  if (typeof target.repositoryUrl !== 'string' || !target.repositoryUrl) {
    throw new Error('repositoryUrl is required');
  }
  if (
    typeof target.providerSource !== 'string'
    || target.providerSource.startsWith('/')
    || target.providerSource.split('/').some((part) => part === '' || part === '..')
  ) {
    throw new Error('providerSource must be a normalized relative path');
  }
  return target;
}

async function loadTarget(name) {
  if (!TARGET_NAME.test(name)) throw new Error(`invalid guard target name: ${name}`);
  const registry = JSON.parse(await readFile(TARGETS_PATH, 'utf8'));
  if (registry.schemaVersion !== 1) throw new Error('guard target registry version is unknown');
  return resolveTargetDefinition(registry.targets?.[name], name);
}

function checkArgv(target, attempts) {
  const base = [target.binaryPath, '--json', '--yes', 'check'];
  if (target.invocation === 'explicit') {
    return [...base, target.guardId, '--runs', String(attempts)];
  }
  return [...base, '--strict', '--runs', String(attempts)];
}

async function verifyGuard(target) {
  const campaign = JSON.parse(await readFile(target.casePath, 'utf8'));
  validateSelfDogfoodCase(campaign);
  if (campaign.id !== target.caseId) throw new Error('case id does not match the target');
  if (campaign.status !== 'fixed' || campaign.guard !== null) {
    throw new Error('case must be fixed and unguarded before guard verification');
  }

  const rawGuardId = target.guardId.slice('rep_'.length);
  const guardPath = `.reproit/repros/${rawGuardId}`;
  const guardDirectory = resolve(target.repositoryRoot, guardPath);
  const evidenceRelative = `self-dogfood/evidence/${campaign.id}/guard.json`;
  const evidencePath = resolve(LAB_ROOT, evidenceRelative);
  await access(guardDirectory);
  await requireAbsent(evidencePath, 'guard evidence');

  const attempts = campaign.attempts;
  const execution = await boundedExec(checkArgv(target, attempts), {
    cwd: target.repositoryRoot,
    env: controllerEnvironment(),
    timeoutMs: target.timeoutMs,
  });
  requireCleanExecution(execution, 'guard check');
  const raw = JSON.parse(execution.stdout);
  const normalized = normalizeCheck(raw, target, attempts);
  validateCheck(normalized, attempts);

  campaign.status = 'guarded';
  campaign.guard = {
    id: target.guardId,
    path: guardPath,
    repository: target.repositoryUrl,
    status: 'required',
    evidencePath: evidenceRelative,
    evidenceSha256: `sha256:${'0'.repeat(64)}`,
  };

  const status = await gitOutput(target.repositoryRoot, ['status', '--short'], 'read Git status');
  const diff = await gitOutput(
    target.repositoryRoot,
    ['diff', '--binary', 'HEAD'],
    'read Git diff',
  );
  const evidence = {
    schemaVersion: 1,
    caseId: campaign.id,
    target: target.name,
    guard: {
      id: target.guardId,
      path: guardPath,
      repository: target.repositoryUrl,
      status: 'required',
    },
    invocation: {
      mode: target.invocation,
      argv: checkArgv({ ...target, binaryPath: 'reproit' }, attempts),
      cwd: 'repository root',
      runs: attempts,
      timeoutMs: target.timeoutMs,
      durationMs: execution.durationMs,
    },
    sourceState: {
      head: await gitOutput(target.repositoryRoot, ['rev-parse', 'HEAD'], 'read Git revision'),
      dirty: status.length > 0,
      status: status ? status.split('\n') : [],
      diffSha256: sha256(Buffer.from(diff)),
    },
    artifacts: await guardArtifactDigests(
      guardDirectory,
      resolve(target.repositoryRoot, target.providerSource),
      target.binaryPath,
    ),
    verdict: normalized,
    check: raw,
  };
  const evidenceBytes = Buffer.from(`${JSON.stringify(evidence, null, 2)}\n`);
  campaign.guard.evidenceSha256 = sha256(evidenceBytes);
  validateSelfDogfoodCase(campaign);

  const evidenceTemporary = `${evidencePath}.${process.pid}.tmp`;
  const caseTemporary = `${target.casePath}.${process.pid}.tmp`;
  await writeFile(evidenceTemporary, evidenceBytes, { flag: 'wx', mode: 0o600 });
  await writeFile(caseTemporary, `${JSON.stringify(campaign, null, 2)}\n`, {
    flag: 'wx',
    mode: 0o644,
  });
  await rename(evidenceTemporary, evidencePath);
  await rename(caseTemporary, target.casePath);
  return {
    schemaVersion: 1,
    target: target.name,
    case: target.casePath,
    guard: target.guardId,
    invocation: target.invocation,
    status: campaign.status,
    runs: attempts,
  };
}

// Re-asserts an already-guarded case without rewriting it: the retained guard
// evidence must still hash to the recorded digest and the live guard must still
// reach the observation cleanly on every run.
async function recheckGuard(target) {
  const campaign = JSON.parse(await readFile(target.casePath, 'utf8'));
  validateSelfDogfoodCase(campaign);
  if (campaign.id !== target.caseId) throw new Error('case id does not match the target');
  if (campaign.status !== 'guarded' || campaign.guard?.id !== target.guardId) {
    throw new Error('case is not guarded by the target guard');
  }
  const retained = await sha256File(resolve(LAB_ROOT, campaign.guard.evidencePath));
  if (retained !== campaign.guard.evidenceSha256) {
    throw new Error('retained guard evidence does not match the recorded digest');
  }
  const attempts = campaign.attempts;
  const execution = await boundedExec(checkArgv(target, attempts), {
    cwd: target.repositoryRoot,
    env: controllerEnvironment(),
    timeoutMs: target.timeoutMs,
  });
  requireCleanExecution(execution, 'guard check');
  const normalized = normalizeCheck(JSON.parse(execution.stdout), target, attempts);
  validateCheck(normalized, attempts);
  return {
    schemaVersion: 1,
    target: target.name,
    case: target.casePath,
    guard: target.guardId,
    invocation: target.invocation,
    status: 'guarded',
    runs: attempts,
    evidenceSha256: retained,
    durationMs: execution.durationMs,
  };
}

async function listTargets() {
  const registry = JSON.parse(await readFile(TARGETS_PATH, 'utf8'));
  return { schemaVersion: 1, targets: Object.keys(registry.targets ?? {}).sort() };
}

async function main(argv) {
  const [command, name, ...extra] = argv;
  if (extra.length) throw new Error('unexpected extra arguments');
  if (command === 'list' && !name) {
    process.stdout.write(`${JSON.stringify(await listTargets(), null, 2)}\n`);
    return;
  }
  if ((command !== 'verify' && command !== 'recheck') || !name) {
    throw new Error('usage: self-dogfood-guard.mjs verify|recheck TARGET_NAME | list');
  }
  const target = await loadTarget(name);
  const result = command === 'verify'
    ? await verifyGuard(target)
    : await recheckGuard(target);
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
}

// Importing this module for its verification helpers must never run a guard.
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch((error) => {
    process.stderr.write(`self-dogfood guard: ${error.message}\n`);
    process.exitCode = 1;
  });
}
