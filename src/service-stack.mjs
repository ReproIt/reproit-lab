import { spawn } from 'node:child_process';
import { statSync } from 'node:fs';
import { isAbsolute, resolve } from 'node:path';

const DEFAULT_STARTUP_TIMEOUT_MS = 120_000;
const DEFAULT_FIXTURE_TIMEOUT_MS = 60_000;
const DEFAULT_CLEANUP_TIMEOUT_MS = 120_000;
const MAX_TIMEOUT_MS = 600_000;
const MAX_OUTPUT_BYTES = 64 * 1024;
const PROJECT_NAME_PATTERN = /^[a-z0-9][a-z0-9_-]{0,62}$/;
const SERVICE_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/;

function boundedTimeout(value, fallback, name) {
  const timeoutMs = value ?? fallback;
  if (!Number.isInteger(timeoutMs) || timeoutMs <= 0 || timeoutMs > MAX_TIMEOUT_MS) {
    throw new Error(`${name} must be an integer from 1 to ${MAX_TIMEOUT_MS}`);
  }
  return timeoutMs;
}

function validateText(value, name) {
  if (typeof value !== 'string' || value.length === 0 || value.includes('\0')) {
    throw new Error(`${name} must be a non-empty string without NUL bytes`);
  }
}

function validateFixture(fixture, index, defaultTimeoutMs) {
  if (!fixture || typeof fixture !== 'object' || Array.isArray(fixture)) {
    throw new Error(`fixtures[${index}] must be an object`);
  }
  if (!SERVICE_NAME_PATTERN.test(fixture.service ?? '')) {
    throw new Error(`fixtures[${index}].service is invalid`);
  }
  if (!Array.isArray(fixture.argv) || fixture.argv.length === 0) {
    throw new Error(`fixtures[${index}].argv must be a non-empty array`);
  }
  if (fixture.argv.length > 128) {
    throw new Error(`fixtures[${index}].argv exceeds 128 arguments`);
  }
  fixture.argv.forEach((argument, argumentIndex) => {
    validateText(argument, `fixtures[${index}].argv[${argumentIndex}]`);
  });
  return {
    service: fixture.service,
    argv: [...fixture.argv],
    timeoutMs: boundedTimeout(
      fixture.timeoutMs,
      defaultTimeoutMs,
      `fixtures[${index}].timeoutMs`,
    ),
  };
}

export function validateServiceStack(config) {
  if (!config || typeof config !== 'object' || Array.isArray(config)) {
    throw new Error('service stack config must be an object');
  }
  validateText(config.composeFile, 'composeFile');
  if (!isAbsolute(config.composeFile)) {
    throw new Error('composeFile must be an absolute path');
  }
  const composeFile = resolve(config.composeFile);
  let composeStat;
  try {
    composeStat = statSync(composeFile);
  } catch (error) {
    throw new Error(`composeFile is not readable: ${error.message}`);
  }
  if (!composeStat.isFile()) {
    throw new Error('composeFile must identify a regular file');
  }
  if (!PROJECT_NAME_PATTERN.test(config.projectName ?? '')) {
    throw new Error('projectName must match [a-z0-9][a-z0-9_-]{0,62}');
  }

  const fixtureTimeoutMs = boundedTimeout(
    config.fixtureTimeoutMs,
    DEFAULT_FIXTURE_TIMEOUT_MS,
    'fixtureTimeoutMs',
  );
  const fixtures = (config.fixtures ?? []).map((fixture, index) =>
    validateFixture(fixture, index, fixtureTimeoutMs));

  return {
    composeFile,
    projectName: config.projectName,
    startupTimeoutMs: boundedTimeout(
      config.startupTimeoutMs,
      DEFAULT_STARTUP_TIMEOUT_MS,
      'startupTimeoutMs',
    ),
    cleanupTimeoutMs: boundedTimeout(
      config.cleanupTimeoutMs,
      DEFAULT_CLEANUP_TIMEOUT_MS,
      'cleanupTimeoutMs',
    ),
    fixtures,
  };
}

function appendBounded(chunks, chunk, state) {
  if (state.bytes >= MAX_OUTPUT_BYTES) return;
  const buffer = Buffer.from(chunk);
  const remaining = MAX_OUTPUT_BYTES - state.bytes;
  chunks.push(buffer.subarray(0, remaining));
  state.bytes += Math.min(buffer.length, remaining);
  state.truncated ||= buffer.length > remaining;
}

export function executeCommand(argv, { timeoutMs, spawnImpl = spawn } = {}) {
  if (!Array.isArray(argv) || argv.length === 0) {
    throw new Error('argv must be a non-empty array');
  }
  argv.forEach((argument, index) => validateText(argument, `argv[${index}]`));
  const commandTimeoutMs = boundedTimeout(timeoutMs, 0, 'timeoutMs');
  const startedAt = new Date().toISOString();
  const startedNs = process.hrtime.bigint();

  return new Promise((resolveCommand) => {
    const stdout = [];
    const stderr = [];
    const stdoutState = { bytes: 0, truncated: false };
    const stderrState = { bytes: 0, truncated: false };
    let timedOut = false;
    let settled = false;
    let child;
    let timeout;
    let forceKill;

    const finish = (exitCode, signal, spawnError = null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      clearTimeout(forceKill);
      const durationMs = Number(process.hrtime.bigint() - startedNs) / 1_000_000;
      resolveCommand({
        argv: [...argv],
        startedAt,
        durationMs: Math.round(durationMs),
        exitCode,
        signal,
        timedOut,
        stdout: Buffer.concat(stdout).toString('utf8'),
        stderr: Buffer.concat(stderr).toString('utf8'),
        stdoutTruncated: stdoutState.truncated,
        stderrTruncated: stderrState.truncated,
        error: spawnError?.message ?? null,
        status: exitCode === 0 && !timedOut && !spawnError ? 'pass' : 'fail',
      });
    };

    try {
      child = spawnImpl(argv[0], argv.slice(1), {
        stdio: ['ignore', 'pipe', 'pipe'],
        shell: false,
      });
    } catch (error) {
      finish(null, null, error);
      return;
    }

    child.stdout?.on('data', (chunk) => appendBounded(stdout, chunk, stdoutState));
    child.stderr?.on('data', (chunk) => appendBounded(stderr, chunk, stderrState));
    child.once('error', (error) => finish(null, null, error));
    child.once('close', (exitCode, signal) => finish(exitCode, signal));

    timeout = setTimeout(() => {
      timedOut = true;
      child.kill('SIGTERM');
      forceKill = setTimeout(() => child.kill('SIGKILL'), 2_000);
      forceKill.unref?.();
    }, commandTimeoutMs);
    timeout.unref?.();
  });
}

function composePrefix(stack) {
  return [
    'docker',
    'compose',
    '--file',
    stack.composeFile,
    '--project-name',
    stack.projectName,
  ];
}

function failureFor(phase, command) {
  const reason = command.timedOut
    ? `timed out after ${command.durationMs} ms`
    : command.error ?? `exited with code ${command.exitCode}`;
  return { phase, reason };
}

export async function runServiceStack(config, options = {}) {
  const stack = validateServiceStack(config);
  const runCommand = options.runCommand ?? executeCommand;
  const commands = [];
  const startedAt = new Date().toISOString();
  const startedNs = process.hrtime.bigint();
  let failure = null;

  const run = async (phase, argv, timeoutMs) => {
    let command;
    try {
      command = await runCommand(argv, { timeoutMs });
    } catch (error) {
      command = {
        argv: [...argv],
        exitCode: null,
        signal: null,
        timedOut: false,
        status: 'fail',
        stdout: '',
        stderr: '',
        error: error.message,
      };
    }
    const evidence = { phase, ...command, argv: command.argv ?? [...argv] };
    commands.push(evidence);
    if (evidence.status !== 'pass' && !failure) failure = failureFor(phase, evidence);
    return evidence;
  };

  const waitTimeoutSeconds = Math.max(1, Math.ceil(stack.startupTimeoutMs / 1_000));
  const prefix = composePrefix(stack);
  try {
    const startup = await run('startup', [
      ...prefix,
      'up',
      '--detach',
      '--wait',
      '--wait-timeout',
      String(waitTimeoutSeconds),
    ], stack.startupTimeoutMs);

    if (startup.status === 'pass') {
      for (let index = 0; index < stack.fixtures.length; index += 1) {
        const fixture = stack.fixtures[index];
        const result = await run(`fixture:${index}`, [
          ...prefix,
          'exec',
          '-T',
          fixture.service,
          ...fixture.argv,
        ], fixture.timeoutMs);
        if (result.status !== 'pass') break;
      }
      if (!failure && options.runWork) {
        try {
          const value = await options.runWork();
          commands.push({ phase: 'workload', status: 'pass', value });
        } catch (error) {
          const evidence = {
            phase: 'workload',
            status: 'fail',
            error: error instanceof Error ? error.message : String(error),
          };
          commands.push(evidence);
          failure = failureFor('workload', evidence);
        }
      }
    }
  } catch (error) {
    failure ??= { phase: 'orchestration', reason: error.message };
  } finally {
    const cleanup = await run('cleanup', [
      ...prefix,
      'down',
      '--volumes',
      '--remove-orphans',
    ], stack.cleanupTimeoutMs);
    if (cleanup.status !== 'pass' && !failure) failure = failureFor('cleanup', cleanup);
  }

  const durationMs = Number(process.hrtime.bigint() - startedNs) / 1_000_000;
  return {
    status: failure ? 'failed' : 'complete',
    composeFile: stack.composeFile,
    projectName: stack.projectName,
    startedAt,
    durationMs: Math.round(durationMs),
    failure,
    commands,
  };
}
