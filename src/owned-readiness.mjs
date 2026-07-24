import { randomBytes, timingSafeEqual } from 'node:crypto';
import { execFile as execFileCallback } from 'node:child_process';
import { promisify } from 'node:util';

export const READINESS_TOKEN_HEADER = 'x-reproit-readiness-token';

const MAX_ATTEMPTS = 10_000;
const TOKEN_BYTES = 32;
const execFile = promisify(execFileCallback);

function childIsAlive(child) {
  return child != null
    && child.exitCode == null
    && child.signalCode == null
    && child.killed !== true;
}

function assertPositiveInteger(value, name, maximum = Number.MAX_SAFE_INTEGER) {
  if (!Number.isInteger(value) || value < 1 || value > maximum) {
    throw new TypeError(`${name} must be an integer from 1 through ${maximum}`);
  }
}

function defaultDelay(delayMs) {
  return new Promise((resolve) => setTimeout(resolve, delayMs));
}

function tokenMatches(expected, actual) {
  if (typeof actual !== 'string') return false;
  const expectedBytes = Buffer.from(expected);
  const actualBytes = Buffer.from(actual);
  return expectedBytes.length === actualBytes.length
    && timingSafeEqual(expectedBytes, actualBytes);
}

async function bounded(operation, timeoutMs) {
  let timer;
  try {
    return await Promise.race([
      operation(),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('readiness probe timed out')), timeoutMs);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

export function createReadinessToken(randomBytesFn = randomBytes) {
  const bytes = randomBytesFn(TOKEN_BYTES);
  if (!Buffer.isBuffer(bytes) || bytes.length !== TOKEN_BYTES) {
    throw new Error(`readiness random source must return ${TOKEN_BYTES} bytes`);
  }
  return bytes.toString('hex');
}

export async function httpReadinessProbe({ url, token, timeoutMs }) {
  const response = await fetch(url, {
    headers: { [READINESS_TOKEN_HEADER]: token },
    redirect: 'manual',
    signal: AbortSignal.timeout(timeoutMs),
  });
  return {
    status: response.status,
    ownershipToken: response.headers.get(READINESS_TOKEN_HEADER),
  };
}

export function tokenHeaderOwnership({ token, result }) {
  return tokenMatches(token, result?.ownershipToken);
}

export async function processGroupReadinessProbe({ url, timeoutMs }) {
  const parsedUrl = new URL(url);
  const port = parsedUrl.port || (parsedUrl.protocol === 'https:' ? '443' : '80');
  const response = await fetch(url, {
    redirect: 'manual',
    signal: AbortSignal.timeout(timeoutMs),
  });
  const { stdout: listenerOutput } = await execFile(
    '/usr/sbin/lsof',
    ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-t'],
    { timeout: timeoutMs },
  );
  const listenerPids = listenerOutput.trim().split(/\s+/).filter(Boolean);
  if (listenerPids.length === 0) {
    return { status: response.status, listenerProcessGroups: [] };
  }
  const { stdout: processOutput } = await execFile(
    '/bin/ps',
    ['-o', 'pgid=', '-p', listenerPids.join(',')],
    { timeout: timeoutMs },
  );
  const listenerProcessGroups = processOutput
    .trim()
    .split(/\s+/)
    .map(Number)
    .filter(Number.isSafeInteger);
  return { status: response.status, listenerProcessGroups };
}

export function processGroupOwnership({ child, result }) {
  return Number.isSafeInteger(child?.pid)
    && result?.listenerProcessGroups?.includes(child.pid) === true;
}

/**
 * Wait for an HTTP endpoint while proving that the response belongs to the
 * child started for this run. The default proof requires the server to echo an
 * unpredictable request token in `x-reproit-readiness-token`. A harness may
 * inject an equivalent proof, such as checking that the listening socket is
 * owned by the child process group.
 */
export async function waitForOwnedReadiness({
  url,
  child,
  timeoutMs = 180_000,
  intervalMs = 500,
  probeTimeoutMs = 2_000,
  maxAttempts = Math.ceil(timeoutMs / intervalMs),
  token = createReadinessToken(),
  probe = httpReadinessProbe,
  verifyOwnership = tokenHeaderOwnership,
  delay = defaultDelay,
  now = Date.now,
}) {
  if (typeof url !== 'string' || url.length === 0) {
    throw new TypeError('url must be a non-empty string');
  }
  assertPositiveInteger(timeoutMs, 'timeoutMs');
  assertPositiveInteger(intervalMs, 'intervalMs');
  assertPositiveInteger(probeTimeoutMs, 'probeTimeoutMs');
  assertPositiveInteger(maxAttempts, 'maxAttempts', MAX_ATTEMPTS);
  if (typeof probe !== 'function' || typeof verifyOwnership !== 'function') {
    throw new TypeError('probe and verifyOwnership must be functions');
  }

  const deadlineMs = now() + timeoutMs;
  let lastFailure = 'endpoint did not become ready';

  for (let attempt = 1; attempt <= maxAttempts && now() < deadlineMs; attempt += 1) {
    if (!childIsAlive(child)) {
      const exitReason = child?.exitCode ?? 'signal';
      throw new Error(
        `server exited before readiness ownership was proved (${exitReason})`,
      );
    }

    try {
      const remainingMs = Math.max(1, deadlineMs - now());
      const attemptTimeoutMs = Math.min(probeTimeoutMs, remainingMs);
      const result = await bounded(
        () => probe({ url, token, timeoutMs: attemptTimeoutMs, attempt, child }),
        attemptTimeoutMs,
      );
      const responsive = Number.isInteger(result?.status) && result.status < 500;
      const owned = responsive && await verifyOwnership({ token, result, child, url });
      if (!childIsAlive(child)) {
        throw new Error('server exited during readiness ownership proof');
      }
      if (responsive && owned === true) {
        return { attempts: attempt, status: result.status, ownership: 'proved' };
      }
      lastFailure = responsive
        ? 'endpoint responded without ownership proof'
        : `endpoint returned status ${result?.status ?? 'unknown'}`;
    } catch (error) {
      if (!childIsAlive(child)) throw error;
      lastFailure = error instanceof Error ? error.message : String(error);
    }

    if (attempt < maxAttempts && now() < deadlineMs) {
      await delay(Math.min(intervalMs, Math.max(1, deadlineMs - now())));
    }
  }

  throw new Error(`owned readiness timeout for ${url}: ${lastFailure}`);
}
