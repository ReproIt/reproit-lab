#!/usr/bin/env node

import { spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { readFile, realpath, rename, stat, writeFile } from 'node:fs/promises';
import { isAbsolute, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const providerDefinition = Object.freeze({
  id: 'cloud-migration-history',
  caseId: 'dog_cloud_migration_history',
  repository: 'https://github.com/ReproIt/reproit-cloud.git',
  affectedRevision: '955c9c4d868a634cad276833a7a95b55b3fcd677',
  fixedRevision: '776250433d0f36d579b1f89d86a1a1aa3d820ed4',
  identity: 'cloud:migration-history-divergence',
  observationPoint: 'cloud/control-schema-migration-ledger',
  fixture: null,
  subject: Object.freeze({
    repositoryDirectory: '../reproit-cloud',
    repository: 'https://github.com/ReproIt/reproit-cloud.git',
    buildArgv: Object.freeze(['cargo', 'build', '--locked', '--bin', 'reproit-cloud']),
    binaryRelative: 'debug/reproit-cloud',
  }),
  authority: Object.freeze({
    kind: 'database-state',
    reference: 'src/db/migrations.rs',
    summary: 'the migration ledger must be an exact prefix or Cloud must fail closed',
  }),
});

const POSTGRES_IMAGE =
  'postgres:16-alpine@sha256:57c72fd2a128e416c7fcc499958864df5301e940bca0a56f58fddf30ffc07777';
const COMMAND_TIMEOUT_MS = 30_000;
const MAX_OUTPUT_BYTES = 1024 * 1024;
const READY_ATTEMPTS = 30;
const READY_DELAY_MS = 500;
const REVISION = /^[a-f0-9]{40}$/;

function sha256(bytes) {
  return `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
}

function run(program, args, options = {}) {
  const startedNs = process.hrtime.bigint();
  const result = spawnSync(program, args, {
    encoding: 'utf8',
    maxBuffer: MAX_OUTPUT_BYTES,
    timeout: COMMAND_TIMEOUT_MS,
    ...options,
  });
  return {
    exitCode: result.status,
    signal: result.signal,
    timedOut: result.error?.code === 'ETIMEDOUT',
    durationMs: Math.round(Number(process.hrtime.bigint() - startedNs) / 1_000_000),
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
    stdoutTruncated: result.error?.code === 'ENOBUFS',
    stderrTruncated: result.error?.code === 'ENOBUFS',
    error: result.error?.message ?? null,
  };
}

function requireSuccess(result, operation) {
  if (result.exitCode === 0 && result.error === null) return;
  throw new Error(
    `${operation} failed: exit=${result.exitCode} signal=${result.signal} `
      + `error=${result.error ?? 'none'} stderr=${result.stderr.trim()}`,
  );
}

function wait(milliseconds) {
  return new Promise((resolveWait) => setTimeout(resolveWait, milliseconds));
}

async function waitForPostgres(containerName) {
  for (let attempt = 1; attempt <= READY_ATTEMPTS; attempt += 1) {
    const logs = run('docker', ['logs', containerName]);
    const ready = run('docker', [
      'exec',
      containerName,
      'pg_isready',
      '--username',
      'reproit',
      '--dbname',
      'reproit',
    ]);
    const initialized = logs.stdout.includes(
      'PostgreSQL init process complete; ready for start up.',
    ) || logs.stderr.includes('PostgreSQL init process complete; ready for start up.');
    if (initialized && ready.exitCode === 0) return;
    if (attempt < READY_ATTEMPTS) await wait(READY_DELAY_MS);
  }
  throw new Error(`Postgres did not become ready after ${READY_ATTEMPTS} probes`);
}

function publishedPort(containerName) {
  const result = run('docker', ['port', containerName, '5432/tcp']);
  requireSuccess(result, 'resolve Postgres port');
  const match = result.stdout.trim().match(/:(\d+)$/);
  if (!match) throw new Error(`unexpected docker port output: ${JSON.stringify(result.stdout)}`);
  return Number.parseInt(match[1], 10);
}

function psql(containerName, sql) {
  return run('docker', [
    'exec',
    containerName,
    'psql',
    '--no-align',
    '--tuples-only',
    '--set',
    'ON_ERROR_STOP=1',
    '--username',
    'reproit',
    '--dbname',
    'reproit',
    '--command',
    sql,
  ]);
}

function seedDivergentHistory(containerName) {
  const result = psql(containerName, [
    'CREATE TABLE control_schema_migrations (',
    '  version BIGINT PRIMARY KEY,',
    '  name TEXT,',
    '  applied_at TIMESTAMPTZ NOT NULL DEFAULT now()',
    ');',
    "INSERT INTO control_schema_migrations (version, name) VALUES (99, 'unknown-history');",
  ].join('\n'));
  requireSuccess(result, 'seed divergent migration history');
}

function verifyDivergentHistory(containerName) {
  const result = psql(
    containerName,
    "SELECT version::text || ':' || name FROM control_schema_migrations ORDER BY version;",
  );
  requireSuccess(result, 'verify divergent migration history');
  if (result.stdout.trim() !== '99:unknown-history') {
    throw new Error(`migration seed changed unexpectedly: ${JSON.stringify(result.stdout)}`);
  }
}

function executeSubject(subjectPath, fixtureRoot, homePath, port) {
  const environment = {
    DATABASE_URL: `postgres://reproit:reproit@127.0.0.1:${port}/reproit`,
    HOME: homePath,
    LANG: 'C.UTF-8',
    NO_COLOR: '1',
    PATH: process.env.PATH ?? '/usr/bin:/bin',
    REPROIT_ALLOW_LOCAL_BLOBS: '1',
    REPROIT_ARTIFACT_DIR: resolve(fixtureRoot, 'artifacts'),
    RUST_LOG: 'error',
  };
  if (process.env.SystemRoot) environment.SystemRoot = process.env.SystemRoot;
  if (process.env.TMPDIR) environment.TMPDIR = process.env.TMPDIR;
  return run(subjectPath, ['tenants'], { cwd: fixtureRoot, env: environment });
}

function classify(execution) {
  if (
    execution.error
    || execution.timedOut
    || execution.stdoutTruncated
    || execution.stderrTruncated
    || execution.signal !== null
    || execution.exitCode === null
  ) {
    return {
      verdict: 'infrastructure-failed',
      identity: null,
      observationReached: false,
    };
  }
  const output = `${execution.stdout}\n${execution.stderr}`;
  if (execution.exitCode === 0) {
    return {
      verdict: 'reproduced',
      identity: providerDefinition.identity,
      observationReached: true,
    };
  }
  if (
    output.includes('migration history diverged at position 1')
    && output.includes('database has version 99')
  ) {
    return {
      verdict: 'not-reproduced',
      identity: null,
      observationReached: true,
    };
  }
  return {
    verdict: 'different-failure',
    identity: null,
    observationReached: false,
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

function cleanupContainer(containerName) {
  const removed = run('docker', ['rm', '--force', containerName]);
  if (removed.exitCode !== 0 && !removed.stderr.includes('No such container')) {
    throw new Error(`container cleanup failed: ${removed.stderr.trim()}`);
  }
  if (run('docker', ['inspect', containerName]).exitCode === 0) {
    throw new Error(`container ${containerName} still exists after cleanup`);
  }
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
  const subjectMetadata = await stat(subjectPath);
  if (!subjectMetadata.isFile()) throw new Error('--subject must identify a regular file');
  const subjectSha256 = sha256(await readFile(subjectPath));
  const containerName = `reproit-dogfood-${process.pid}-${randomBytes(5).toString('hex')}`;
  let containerStarted = false;
  let cleanupAttempted = false;
  let cleanupPassed = false;
  let execution = null;
  let classification = {
    verdict: 'infrastructure-failed',
    identity: null,
    observationReached: false,
  };
  let operationalError = null;

  try {
    const started = run('docker', [
      'run',
      '--detach',
      '--rm',
      '--name',
      containerName,
      '--publish',
      '127.0.0.1::5432',
      '--env',
      'POSTGRES_USER=reproit',
      '--env',
      'POSTGRES_PASSWORD=reproit',
      '--env',
      'POSTGRES_DB=reproit',
      POSTGRES_IMAGE,
    ]);
    requireSuccess(started, 'start Postgres');
    containerStarted = true;
    await waitForPostgres(containerName);
    seedDivergentHistory(containerName);
    verifyDivergentHistory(containerName);
    execution = executeSubject(
      subjectPath,
      args['--fixture'],
      args['--home'],
      publishedPort(containerName),
    );
    classification = classify(execution);
    verifyDivergentHistory(containerName);
  } catch (error) {
    operationalError = error;
  } finally {
    cleanupAttempted = containerStarted;
    if (containerStarted) {
      try {
        cleanupContainer(containerName);
        cleanupPassed = true;
      } catch (error) {
        operationalError ??= error;
      }
    }
  }

  if (operationalError !== null || !cleanupPassed) {
    classification = {
      verdict: 'infrastructure-failed',
      identity: null,
      observationReached: false,
    };
  }
  const recordedExecution = execution ?? {
    exitCode: null,
    signal: null,
    timedOut: false,
    durationMs: 0,
    stdout: '',
    stderr: '',
    stdoutTruncated: false,
    stderrTruncated: false,
    error: operationalError?.message ?? 'subject was not executed',
  };
  const evidence = {
    schemaVersion: 1,
    providerId: providerDefinition.id,
    subject: {
      revision: args['--subject-revision'],
      sha256: subjectSha256,
    },
    command: ['$SUBJECT', 'tenants'],
    execution: {
      exitCode: recordedExecution.exitCode,
      signal: recordedExecution.signal,
      timedOut: recordedExecution.timedOut,
      durationMs: recordedExecution.durationMs,
      stdoutSha256: sha256(Buffer.from(recordedExecution.stdout)),
      stderrSha256: sha256(Buffer.from(recordedExecution.stderr)),
      stdoutTruncated: recordedExecution.stdoutTruncated,
      stderrTruncated: recordedExecution.stderrTruncated,
      error: operationalError?.message ?? recordedExecution.error,
      cleanupAttempted,
      cleanupPassed,
    },
    observation: {
      point: providerDefinition.observationPoint,
      reached: classification.observationReached,
      seededHistory: '99:unknown-history',
    },
    verdict: classification.verdict,
    identity: classification.identity,
    controlsPassed: operationalError === null && cleanupPassed,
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
      process.stderr.write(`cloud-migration-history provider: ${error.message}\n`);
      process.exitCode = 19;
    },
  );
}
