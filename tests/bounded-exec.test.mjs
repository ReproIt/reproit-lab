import assert from 'node:assert/strict';
import test from 'node:test';
import {
  boundedExec,
  isCleanExecution,
  requireCleanExecution,
} from '../src/bounded-exec.mjs';

const NODE = process.execPath;

test('a clean command reports exit 0 and untruncated output', async () => {
  const execution = await boundedExec([NODE, '-e', 'process.stdout.write("ok")'], {
    timeoutMs: 10_000,
  });
  assert.equal(execution.exitCode, 0);
  assert.equal(execution.stdout, 'ok');
  assert.equal(execution.timedOut, false);
  assert.equal(execution.cancelled, false);
  assert.ok(isCleanExecution(execution));
});

test('output beyond the budget is truncated and marked, never clean', async () => {
  const execution = await boundedExec(
    [NODE, '-e', 'process.stdout.write("x".repeat(4096))'],
    { timeoutMs: 10_000, maxOutputBytes: 64 },
  );
  assert.equal(execution.stdout.length, 64);
  assert.equal(execution.stdoutTruncated, true);
  assert.equal(isCleanExecution(execution), false);
});

test('a hung process is terminated at the deadline and reported as timed out', async () => {
  const execution = await boundedExec([NODE, '-e', 'setInterval(() => {}, 1000)'], {
    timeoutMs: 1_000,
  });
  assert.equal(execution.timedOut, true);
  assert.equal(isCleanExecution(execution), false);
  assert.throws(() => requireCleanExecution(execution, 'hang'), /timed out/);
});

test('an abort signal cancels the process and is not reported as a timeout', async () => {
  const controller = new AbortController();
  const pending = boundedExec([NODE, '-e', 'setInterval(() => {}, 1000)'], {
    timeoutMs: 60_000,
    signal: controller.signal,
  });
  setTimeout(() => controller.abort(), 100);
  const execution = await pending;
  assert.equal(execution.cancelled, true);
  assert.equal(execution.timedOut, false);
  assert.equal(isCleanExecution(execution), false);
});

test('a missing program is an error result rather than a rejection', async () => {
  const execution = await boundedExec(['reproit-no-such-program-xyz'], {
    timeoutMs: 10_000,
  });
  assert.equal(execution.exitCode, null);
  assert.match(execution.error, /ENOENT/);
  assert.equal(isCleanExecution(execution), false);
});

test('unbounded or absurd timeouts are rejected before launch', () => {
  assert.throws(() => boundedExec([NODE], { timeoutMs: 0 }), /between 1s and 1h/);
  assert.throws(() => boundedExec([NODE], { timeoutMs: 7_200_000 }), /between 1s and 1h/);
  assert.throws(() => boundedExec([]), /non-empty argv/);
});
