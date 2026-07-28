import { spawn } from 'node:child_process';

export const MAX_OUTPUT_BYTES = 1024 * 1024;
const TERMINATION_GRACE_MS = 2_000;
const ABANDON_GRACE_MS = 4_000;

function appendBounded(chunks, chunk, state, limit) {
  const bytes = Buffer.from(chunk);
  const remaining = Math.max(0, limit - state.bytes);
  if (remaining > 0) chunks.push(bytes.subarray(0, remaining));
  state.bytes += Math.min(bytes.length, remaining);
  state.truncated ||= bytes.length > remaining;
}

export function killProcessGroup(child, signal) {
  if (!child.pid) return;
  try {
    if (process.platform === 'win32') child.kill(signal);
    else process.kill(-child.pid, signal);
  } catch {
    // The process may already have exited.
  }
}

// Runs argv with a bounded output budget, a hard timeout, and process-group
// termination so a provider cannot leak a subtree past its deadline. Never
// rejects: every outcome is reported as a typed record.
export function boundedExec(argv, options = {}) {
  const {
    cwd = process.cwd(),
    env = process.env,
    timeoutMs = 120_000,
    maxOutputBytes = MAX_OUTPUT_BYTES,
    signal = null,
  } = options;
  if (!Array.isArray(argv) || argv.length === 0) {
    throw new Error('boundedExec requires a non-empty argv');
  }
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1_000 || timeoutMs > 3_600_000) {
    throw new Error('boundedExec timeoutMs must be between 1s and 1h');
  }
  return new Promise((settle) => {
    const stdout = [];
    const stderr = [];
    const stdoutState = { bytes: 0, truncated: false };
    const stderrState = { bytes: 0, truncated: false };
    const startedAt = process.hrtime.bigint();
    let child;
    let timedOut = false;
    let cancelled = false;
    let settled = false;
    let timeout;
    let forceKill;
    let abandon;

    const detachAbort = () => {
      if (signal) signal.removeEventListener('abort', onAbort);
    };
    const finish = (exitCode, exitSignal, error = null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      clearTimeout(forceKill);
      clearTimeout(abandon);
      detachAbort();
      settle({
        argv,
        cwd,
        exitCode,
        signal: exitSignal,
        timedOut,
        cancelled,
        error: error?.message ?? null,
        durationMs: Number((process.hrtime.bigint() - startedAt) / 1_000_000n),
        stdout: Buffer.concat(stdout).toString('utf8'),
        stderr: Buffer.concat(stderr).toString('utf8'),
        stdoutTruncated: stdoutState.truncated,
        stderrTruncated: stderrState.truncated,
      });
    };
    const terminate = () => {
      killProcessGroup(child, 'SIGTERM');
      forceKill = setTimeout(
        () => killProcessGroup(child, 'SIGKILL'),
        TERMINATION_GRACE_MS,
      );
      abandon = setTimeout(
        () => finish(null, 'SIGKILL', new Error('command survived SIGKILL')),
        ABANDON_GRACE_MS,
      );
    };
    function onAbort() {
      cancelled = true;
      terminate();
    }

    if (signal?.aborted) {
      finish(null, null, new Error('cancelled before launch'));
      return;
    }
    try {
      child = spawn(argv[0], argv.slice(1), {
        cwd,
        detached: process.platform !== 'win32',
        env,
        shell: false,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (error) {
      finish(null, null, error);
      return;
    }
    child.stdout.on('data', (chunk) =>
      appendBounded(stdout, chunk, stdoutState, maxOutputBytes));
    child.stderr.on('data', (chunk) =>
      appendBounded(stderr, chunk, stderrState, maxOutputBytes));
    child.once('error', (error) => finish(null, null, error));
    child.once('close', (exitCode, exitSignal) => finish(exitCode, exitSignal));
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
    timeout = setTimeout(() => {
      timedOut = true;
      terminate();
    }, timeoutMs);
  });
}

export function isCleanExecution(execution) {
  return execution.exitCode === 0
    && !execution.timedOut
    && !execution.cancelled
    && !execution.error
    && !execution.stdoutTruncated
    && !execution.stderrTruncated;
}

export function requireCleanExecution(execution, label) {
  if (isCleanExecution(execution)) return execution;
  const detail = execution.error
    || (execution.timedOut ? 'timed out' : '')
    || (execution.cancelled ? 'cancelled' : '')
    || execution.stderr.trim()
    || execution.stdout.trim()
    || `exit ${execution.exitCode}`;
  throw new Error(`${label} failed: ${detail}`);
}
