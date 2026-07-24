import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import {
  READINESS_TOKEN_HEADER,
  createReadinessToken,
  processGroupOwnership,
  waitForOwnedReadiness,
} from '../src/owned-readiness.mjs';

const liveChild = () => ({ exitCode: null, signalCode: null, killed: false, pid: 42 });

async function listen(handler) {
  const server = createServer(handler);
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  return {
    server,
    url: `http://127.0.0.1:${address.port}/`,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

test('readiness tokens are unpredictable 256-bit values', () => {
  const first = createReadinessToken();
  const second = createReadinessToken();
  assert.match(first, /^[0-9a-f]{64}$/);
  assert.notEqual(first, second);
});

test('accepts a live server that echoes the per-run ownership token', async (t) => {
  let receivedToken;
  const endpoint = await listen((request, response) => {
    receivedToken = request.headers[READINESS_TOKEN_HEADER];
    response.setHeader(READINESS_TOKEN_HEADER, receivedToken);
    response.end('ready');
  });
  t.after(endpoint.close);

  const ready = await waitForOwnedReadiness({
    url: endpoint.url,
    child: liveChild(),
    timeoutMs: 500,
    intervalMs: 10,
    probeTimeoutMs: 250,
  });

  assert.deepEqual(ready, { attempts: 1, status: 200, ownership: 'proved' });
  assert.match(receivedToken, /^[0-9a-f]{64}$/);
});

test('rejects an unrelated healthy server on the expected port', async (t) => {
  const endpoint = await listen((_request, response) => response.end('someone else'));
  t.after(endpoint.close);

  await assert.rejects(
    waitForOwnedReadiness({
      url: endpoint.url,
      child: liveChild(),
      timeoutMs: 200,
      intervalMs: 10,
      probeTimeoutMs: 100,
      maxAttempts: 2,
    }),
    /responded without ownership proof/,
  );
});

test('supports an injected equivalent process ownership proof', async () => {
  const child = liveChild();
  const result = await waitForOwnedReadiness({
    url: 'http://127.0.0.1:1234/',
    child,
    timeoutMs: 100,
    intervalMs: 10,
    probeTimeoutMs: 50,
    maxAttempts: 1,
    probe: async () => ({ status: 204, listenerPid: child.pid }),
    verifyOwnership: async ({ result: probeResult }) => probeResult.listenerPid === child.pid,
  });
  assert.equal(result.ownership, 'proved');
});

test('process-group ownership binds a listener to the detached server group', () => {
  assert.equal(processGroupOwnership({
    child: { pid: 8123 },
    result: { listenerProcessGroups: [7000, 8123] },
  }), true);
  assert.equal(processGroupOwnership({
    child: { pid: 8123 },
    result: { listenerProcessGroups: [7000, 9000] },
  }), false);
});

test('requires the server child to remain alive through ownership verification', async () => {
  const child = liveChild();
  await assert.rejects(
    waitForOwnedReadiness({
      url: 'http://127.0.0.1:1234/',
      child,
      timeoutMs: 100,
      intervalMs: 10,
      probeTimeoutMs: 50,
      maxAttempts: 1,
      probe: async () => ({ status: 200, ownershipToken: 'owned' }),
      verifyOwnership: async () => {
        child.exitCode = 0;
        return true;
      },
      token: 'owned',
    }),
    /exited during readiness ownership proof/,
  );
});

test('bounds an injected probe that never settles', async () => {
  const startedMs = Date.now();
  await assert.rejects(
    waitForOwnedReadiness({
      url: 'http://127.0.0.1:1234/',
      child: liveChild(),
      timeoutMs: 100,
      intervalMs: 10,
      probeTimeoutMs: 20,
      maxAttempts: 1,
      probe: async () => new Promise(() => {}),
    }),
    /probe timed out/,
  );
  assert.ok(Date.now() - startedMs < 500);
});
