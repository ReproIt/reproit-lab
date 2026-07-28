#!/usr/bin/env node

import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFile, realpath, rename, stat, writeFile } from 'node:fs/promises';
import { isAbsolute, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const providerDefinition = Object.freeze({
  id: 'cli-backend-root',
  caseId: 'dog_cli_backend_root',
  repository: 'https://github.com/ReproIt/reproit.git',
  affectedRevision: '82cdedf1d96edf8b4b3fff50c7dd23ce75dd6d2d',
  fixedRevision: '12733d2f106f4115f7d22b6bb7c0ec1889132bb1',
  identity: 'doctor:blank-backend-project-root',
  observationPoint: 'doctor/backend-project-root',
  authority: Object.freeze({
    kind: 'regression-test',
    reference: 'crates/reproit/src/workflows/doctor.rs',
    summary: 'doctor must print a non-empty absolute backend project root',
  }),
});

const MAX_OUTPUT_BYTES = 1024 * 1024;
const SUBJECT_TIMEOUT_MS = 60_000;
const TERMINATION_GRACE_MS = 2_000;
const REVISION = /^[a-f0-9]{40}$/;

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

function subjectEnvironment(homePath) {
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

export function executeSubject(subjectPath, fixtureRoot, homePath) {
  const argv = [subjectPath, '--config', 'reproit.yaml', '--json', 'doctor'];
  const startedNs = process.hrtime.bigint();
  return new Promise((resolveExecution) => {
    const stdout = [];
    const stderr = [];
    const stdoutState = { bytes: 0, truncated: false };
    const stderrState = { bytes: 0, truncated: false };
    let child;
    let timedOut = false;
    let cleanupAttempted = false;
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
      resolveExecution({
        exitCode,
        signal,
        timedOut,
        durationMs: Math.round(Number(elapsedNs) / 1_000_000),
        stdout: Buffer.concat(stdout).toString('utf8'),
        stderr: Buffer.concat(stderr).toString('utf8'),
        stdoutTruncated: stdoutState.truncated,
        stderrTruncated: stderrState.truncated,
        error: error?.message ?? null,
        cleanupAttempted: cleanupAttempted || exitCode !== null,
        cleanupPassed,
      });
    };

    try {
      child = spawn(argv[0], argv.slice(1), {
        cwd: fixtureRoot,
        detached: process.platform !== 'win32',
        env: subjectEnvironment(homePath),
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
    child.once('close', (exitCode, signal) => {
      cleanupAttempted = true;
      finish(exitCode, signal);
    });

    timeout = setTimeout(() => {
      timedOut = true;
      cleanupAttempted = true;
      killProcessGroup(child, 'SIGTERM');
      forceKill = setTimeout(() => killProcessGroup(child, 'SIGKILL'), TERMINATION_GRACE_MS);
      abandon = setTimeout(
        () => finish(null, 'SIGKILL', new Error('subject did not exit after SIGKILL'), false),
        TERMINATION_GRACE_MS * 2,
      );
    }, SUBJECT_TIMEOUT_MS);
  });
}

function findCheck(document, name) {
  if (!Array.isArray(document?.checks)) return null;
  return document.checks.find((check) => check?.name === name) ?? null;
}

export function classifyDoctorOutput(execution, expectedFixtureRoot) {
  if (
    execution.timedOut
    || execution.error
    || execution.stdoutTruncated
    || execution.stderrTruncated
  ) {
    return {
      verdict: 'infrastructure-failed',
      identity: null,
      observationReached: false,
      controlsPassed: false,
      configDetail: null,
      schemaDetail: null,
    };
  }

  let document;
  try {
    document = JSON.parse(execution.stdout);
  } catch {
    return {
      verdict: 'different-failure',
      identity: null,
      observationReached: false,
      controlsPassed: false,
      configDetail: null,
      schemaDetail: null,
    };
  }
  const configCheck = findCheck(document, 'config');
  const schemaCheck = findCheck(document, 'schema');
  const prefix = 'backend project root ';
  const detail = typeof configCheck?.detail === 'string' ? configCheck.detail : '';
  const observationReached = detail.startsWith(prefix);
  const observedRoot = observationReached ? detail.slice(prefix.length) : null;
  const controlsPassed = configCheck?.ok === true
    && schemaCheck?.ok === true
    && /1 operation\(s\)/.test(schemaCheck.detail ?? '');

  if (observationReached && observedRoot.trim() === '') {
    return {
      verdict: 'reproduced',
      identity: providerDefinition.identity,
      observationReached,
      controlsPassed,
      configDetail: `${prefix}<empty>`,
      schemaDetail: schemaCheck?.detail ?? null,
    };
  }
  if (
    observationReached
    && isAbsolute(observedRoot)
    && resolve(observedRoot) === resolve(expectedFixtureRoot)
  ) {
    return {
      verdict: 'not-reproduced',
      identity: null,
      observationReached,
      controlsPassed,
      configDetail: `${prefix}<fixture>`,
      schemaDetail: schemaCheck?.detail ?? null,
    };
  }
  return {
    verdict: 'different-failure',
    identity: null,
    observationReached,
    controlsPassed,
    configDetail: detail || null,
    schemaDetail: schemaCheck?.detail ?? null,
  };
}

function parseArguments(argv) {
  const parsed = {};
  for (let index = 0; index < argv.length; index += 2) {
    const flag = argv[index];
    const value = argv[index + 1];
    if (!flag?.startsWith('--') || value === undefined) {
      throw new Error('provider arguments must be --name value pairs');
    }
    if (parsed[flag]) throw new Error(`duplicate provider argument ${flag}`);
    parsed[flag] = value;
  }
  const required = ['--evidence', '--fixture', '--home', '--subject', '--subject-revision'];
  for (const flag of required) {
    if (!parsed[flag]) throw new Error(`missing provider argument ${flag}`);
  }
  if (!REVISION.test(parsed['--subject-revision'])) {
    throw new Error('--subject-revision must be a full lowercase Git revision');
  }
  for (const flag of ['--evidence', '--fixture', '--home', '--subject']) {
    if (!isAbsolute(parsed[flag])) throw new Error(`${flag} must be absolute`);
  }
  return parsed;
}

async function writeEvidence(path, evidence) {
  const temporaryPath = `${path}.${process.pid}.tmp`;
  await writeFile(temporaryPath, `${JSON.stringify(evidence, null, 2)}\n`, {
    encoding: 'utf8',
    flag: 'wx',
    mode: 0o600,
  });
  await rename(temporaryPath, path);
}

async function main(argv) {
  const args = parseArguments(argv);
  const subjectPath = await realpath(args['--subject']);
  const fixtureRoot = await realpath(args['--fixture']);
  const subjectMetadata = await stat(subjectPath);
  if (!subjectMetadata.isFile()) throw new Error('--subject must identify a regular file');
  const subjectSha256 = sha256(await readFile(subjectPath));
  const execution = await executeSubject(subjectPath, fixtureRoot, args['--home']);
  const classification = classifyDoctorOutput(execution, fixtureRoot);
  const evidence = {
    schemaVersion: 1,
    providerId: providerDefinition.id,
    subject: {
      revision: args['--subject-revision'],
      sha256: subjectSha256,
    },
    command: ['$SUBJECT', '--config', 'reproit.yaml', '--json', 'doctor'],
    execution: {
      exitCode: execution.exitCode,
      signal: execution.signal,
      timedOut: execution.timedOut,
      durationMs: execution.durationMs,
      stdoutSha256: sha256(Buffer.from(execution.stdout)),
      stderrSha256: sha256(Buffer.from(execution.stderr)),
      stdoutTruncated: execution.stdoutTruncated,
      stderrTruncated: execution.stderrTruncated,
      error: execution.error,
      cleanupAttempted: execution.cleanupAttempted,
      cleanupPassed: execution.cleanupPassed,
    },
    observation: {
      point: providerDefinition.observationPoint,
      reached: classification.observationReached,
      configDetail: classification.configDetail,
      schemaDetail: classification.schemaDetail,
    },
    verdict: classification.verdict,
    identity: classification.identity,
    controlsPassed: classification.controlsPassed,
  };
  await writeEvidence(args['--evidence'], evidence);
  process.stdout.write(`${JSON.stringify({
    providerId: providerDefinition.id,
    verdict: classification.verdict,
    identity: classification.identity,
  })}\n`);
  if (classification.verdict === 'reproduced') return 17;
  if (classification.verdict === 'not-reproduced') return 0;
  if (classification.verdict === 'different-failure') return 18;
  return 19;
}

const invokedPath = process.argv[1] ? resolve(process.argv[1]) : null;
if (invokedPath === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then(
    (exitCode) => {
      process.exitCode = exitCode;
    },
    (error) => {
      process.stderr.write(`cli-backend-root provider: ${error.message}\n`);
      process.exitCode = 19;
    },
  );
}
