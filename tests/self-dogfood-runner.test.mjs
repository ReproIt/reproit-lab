import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildEnvironment,
  controllerEnvironment,
  requireSuccessfulCommand,
  runCommand,
  sanitizeValue,
  validateProviderEvidence,
} from '../src/self-dogfood-runner.mjs';

const MAX_OUTPUT_BYTES = 1024 * 1024;
const BUILD_TIMEOUT_MS = 900_000;

function withEnvironment(overrides, body) {
  const saved = {};
  for (const [name, value] of Object.entries(overrides)) {
    saved[name] = process.env[name];
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  try {
    return body();
  } finally {
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
}

test('buildEnvironment forwards only the allowlist and pins the target directory', () => {
  withEnvironment(
    {
      PATH: '/usr/bin:/bin',
      HOME: '/Users/example',
      CARGO_HOME: '/Users/example/.cargo',
      RUSTC_WRAPPER: undefined,
      SECRET_TOKEN: 'must-not-leak',
      CARGO_TARGET_DIR: '/somewhere/stale',
    },
    () => {
      const environment = buildEnvironment('/work/targets/controller');
      assert.equal(environment.PATH, '/usr/bin:/bin');
      assert.equal(environment.HOME, '/Users/example');
      assert.equal(environment.CARGO_HOME, '/Users/example/.cargo');
      assert.equal(environment.CARGO_TARGET_DIR, '/work/targets/controller');
      assert.equal(environment.REPROIT_NO_UPDATE_CHECK, '1');
      assert.ok(!('SECRET_TOKEN' in environment), 'unlisted variables must not leak');
      assert.ok(!('RUSTC_WRAPPER' in environment), 'unset variables must stay absent');
    },
  );
});

test('controllerEnvironment isolates the home and pins deterministic output', () => {
  withEnvironment(
    { PATH: '/usr/bin:/bin', SystemRoot: undefined, TMPDIR: '/tmp/example' },
    () => {
      const environment = controllerEnvironment('/run/home');
      assert.equal(environment.HOME, '/run/home');
      assert.equal(environment.LANG, 'C.UTF-8');
      assert.equal(environment.NO_COLOR, '1');
      assert.equal(environment.PATH, '/usr/bin:/bin');
      assert.equal(environment.REPROIT_NO_UPDATE_CHECK, '1');
      assert.equal(environment.TMPDIR, '/tmp/example');
      assert.ok(!('SystemRoot' in environment), 'SystemRoot only forwards when set');
    },
  );
});

test('controllerEnvironment falls back to a fixed PATH when none is set', () => {
  withEnvironment({ PATH: undefined, TMPDIR: undefined }, () => {
    const environment = controllerEnvironment('/run/home');
    assert.equal(environment.PATH, '/usr/bin:/bin');
    assert.ok(!('TMPDIR' in environment));
  });
});

function passingCommand(overrides = {}) {
  return {
    exitCode: 0,
    signal: null,
    timedOut: false,
    durationMs: 5,
    stdout: '',
    stderr: '',
    stdoutTruncated: false,
    stderrTruncated: false,
    error: null,
    cleanupAttempted: true,
    cleanupPassed: true,
    ...overrides,
  };
}

test('requireSuccessfulCommand accepts a clean run and rejects every failure kind', () => {
  requireSuccessfulCommand(passingCommand(), 'build controller');
  const failures = [
    { exitCode: 3 },
    { timedOut: true },
    { error: 'spawn failed' },
    { stdoutTruncated: true },
    { stderrTruncated: true },
    { cleanupPassed: false },
  ];
  for (const overrides of failures) {
    assert.throws(
      () => requireSuccessfulCommand(passingCommand(overrides), 'build controller'),
      /^Error: build controller failed: /,
      JSON.stringify(overrides),
    );
  }
});

test('requireSuccessfulCommand prefers error detail, then stderr, then exit code', () => {
  assert.throws(
    () => requireSuccessfulCommand(
      passingCommand({ exitCode: 1, error: 'spawn failed', stderr: 'noise' }),
      'step',
    ),
    /step failed: spawn failed/,
  );
  assert.throws(
    () => requireSuccessfulCommand(
      passingCommand({ exitCode: 1, stderr: ' compile error \n' }),
      'step',
    ),
    /step failed: compile error/,
  );
  assert.throws(
    () => requireSuccessfulCommand(passingCommand({ exitCode: 7 }), 'step'),
    /step failed: exit 7/,
  );
});

test('sanitizeValue rewrites paths in nested strings and leaves other types alone', () => {
  const replacements = [
    ['/work/run-1', '$RUN_ROOT'],
    ['/work/run-1/bin/reproit', '$CONTROLLER'],
  ].sort(([left], [right]) => right.length - left.length);
  const sanitized = sanitizeValue(
    {
      command: '/work/run-1/bin/reproit capture',
      cwd: '/work/run-1',
      attempts: 3,
      ok: true,
      nothing: null,
      nested: { list: ['/work/run-1/fixture', 'plain'] },
    },
    replacements,
  );
  assert.deepEqual(sanitized, {
    command: '$CONTROLLER capture',
    cwd: '$RUN_ROOT',
    attempts: 3,
    ok: true,
    nothing: null,
    nested: { list: ['$RUN_ROOT/fixture', 'plain'] },
  });
});

const provider = { id: 'prov-1', identity: 'ident-1', caseId: 'case-1' };
const subject = { revision: 'a'.repeat(40), sha256: 'sha256:subject' };

function providerEvidence(verdict, overrides = {}) {
  return {
    schemaVersion: 1,
    providerId: provider.id,
    subject: { revision: subject.revision, sha256: subject.sha256 },
    verdict,
    identity: verdict === 'reproduced' ? provider.identity : null,
    observation: { reached: true },
    controlsPassed: true,
    execution: { cleanupAttempted: true, cleanupPassed: true },
    ...overrides,
  };
}

test('validateProviderEvidence accepts exact proof for both verdicts', () => {
  validateProviderEvidence(providerEvidence('reproduced'), subject, 'reproduced', provider);
  validateProviderEvidence(
    providerEvidence('not-reproduced'),
    subject,
    'not-reproduced',
    provider,
  );
});

test('validateProviderEvidence rejects every weakened claim', () => {
  const rejected = [
    ['wrong provider', providerEvidence('reproduced', { providerId: 'other' })],
    ['wrong subject sha', providerEvidence('reproduced', {
      subject: { revision: subject.revision, sha256: 'sha256:other' },
    })],
    ['verdict mismatch', providerEvidence('not-reproduced')],
    ['missing identity', providerEvidence('reproduced', { identity: null })],
    ['identity on a fixed run', providerEvidence('not-reproduced', {
      identity: provider.identity,
    })],
    ['observation not reached', providerEvidence('reproduced', {
      observation: { reached: false },
    })],
    ['controls failed', providerEvidence('reproduced', { controlsPassed: false })],
    ['cleanup failed', providerEvidence('reproduced', {
      execution: { cleanupAttempted: true, cleanupPassed: false },
    })],
  ];
  for (const [label, evidence] of rejected) {
    const expectedVerdict = evidence.verdict === 'not-reproduced' && label === 'verdict mismatch'
      ? 'reproduced'
      : evidence.verdict;
    assert.throws(
      () => validateProviderEvidence(evidence, subject, expectedVerdict, provider),
      /provider evidence did not prove/,
      label,
    );
  }
});

test('runCommand rejects unbounded argv and timeouts before spawning', () => {
  assert.throws(() => runCommand([]), /argv must contain 1\.\.128/);
  assert.throws(
    () => runCommand(Array.from({ length: 129 }, () => 'x')),
    /argv must contain 1\.\.128/,
  );
  assert.throws(
    () => runCommand(['true'], { timeoutMs: 0 }),
    /timeout must be within/,
  );
  assert.throws(
    () => runCommand(['true'], { timeoutMs: BUILD_TIMEOUT_MS + 1 }),
    /timeout must be within/,
  );
  assert.throws(
    () => runCommand(['true'], { timeoutMs: 5.5 }),
    /timeout must be within/,
  );
});

test('runCommand captures exit code and both output streams', async () => {
  const script = 'process.stdout.write("out"); process.stderr.write("err"); process.exit(3);';
  const command = await runCommand([process.execPath, '-e', script]);
  assert.equal(command.exitCode, 3);
  assert.equal(command.stdout, 'out');
  assert.equal(command.stderr, 'err');
  assert.equal(command.timedOut, false);
  assert.equal(command.stdoutTruncated, false);
  assert.equal(command.error, null);
  assert.equal(command.cleanupAttempted, true);
  assert.equal(command.cleanupPassed, true);
});

test('runCommand bounds captured output and flags the truncation', async () => {
  const script = `process.stdout.write(Buffer.alloc(${MAX_OUTPUT_BYTES + 4096}, 120));`;
  const command = await runCommand([process.execPath, '-e', script]);
  assert.equal(command.exitCode, 0);
  assert.equal(command.stdout.length, MAX_OUTPUT_BYTES);
  assert.equal(command.stdoutTruncated, true);
  assert.equal(command.stderrTruncated, false);
});

test('runCommand enforces its deadline and reports the timeout', async () => {
  const command = await runCommand(
    [process.execPath, '-e', 'setInterval(() => {}, 1000);'],
    { timeoutMs: 200 },
  );
  assert.equal(command.timedOut, true);
  assert.equal(command.exitCode, null);
  assert.equal(command.cleanupAttempted, true);
  assert.equal(command.cleanupPassed, true);
});

test('runCommand surfaces a spawn failure without throwing', async () => {
  const command = await runCommand(['/nonexistent/definitely-missing-binary']);
  assert.equal(command.exitCode, null);
  assert.ok(command.error, 'spawn failure must be reported');
  assert.equal(command.cleanupPassed, false);
});
