import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runServiceStack, validateServiceStack } from '../src/service-stack.mjs';

function composeFile() {
  const directory = mkdtempSync(join(tmpdir(), 'reproit-stack-'));
  const file = join(directory, 'compose.yaml');
  writeFileSync(file, 'services: {}\n');
  return file;
}

function passingRunner(calls) {
  return async (argv, options) => {
    calls.push({ argv, options });
    return {
      argv,
      exitCode: 0,
      signal: null,
      timedOut: false,
      status: 'pass',
      stdout: '',
      stderr: '',
    };
  };
}

test('starts, seeds, and deterministically destroys a compose stack', async () => {
  const calls = [];
  const file = composeFile();
  const result = await runServiceStack({
    composeFile: file,
    projectName: 'reproit-demo-42',
    startupTimeoutMs: 12_500,
    cleanupTimeoutMs: 8_000,
    fixtures: [{
      service: 'api',
      argv: ['node', 'scripts/seed.mjs', '--account', 'campaign'],
      timeoutMs: 4_000,
    }],
  }, {
    runCommand: passingRunner(calls),
    runWork: async () => ({ phases: ['scan', 'fuzz'] }),
  });

  assert.equal(result.status, 'complete');
  assert.deepEqual(result.commands.map((command) => command.phase), [
    'startup', 'fixture:0', 'workload', 'cleanup',
  ]);
  assert.deepEqual(calls[0], {
    argv: [
      'docker', 'compose', '--file', file, '--project-name', 'reproit-demo-42',
      'up', '--detach', '--wait', '--wait-timeout', '13',
    ],
    options: { timeoutMs: 12_500 },
  });
  assert.deepEqual(calls[1].argv.slice(-7), [
    'exec', '-T', 'api', 'node', 'scripts/seed.mjs', '--account', 'campaign',
  ]);
  assert.deepEqual(result.commands[2].value, { phases: ['scan', 'fuzz'] });
  assert.deepEqual(calls[2].argv.slice(-3), [
    'down', '--volumes', '--remove-orphans',
  ]);
});

test('workload failure is structured and still destroys the stack', async () => {
  const calls = [];
  const result = await runServiceStack({
    composeFile: composeFile(),
    projectName: 'workload-failure',
  }, {
    runCommand: passingRunner(calls),
    runWork: async () => { throw new Error('scan failed'); },
  });

  assert.equal(result.status, 'failed');
  assert.deepEqual(result.failure, { phase: 'workload', reason: 'scan failed' });
  assert.equal(result.commands.at(-1).phase, 'cleanup');
});

test('fixture failure stops later fixtures but still removes owned state', async () => {
  const calls = [];
  const runCommand = async (argv, options) => {
    calls.push({ argv, options });
    const failed = argv.includes('first-fixture');
    return {
      argv,
      exitCode: failed ? 9 : 0,
      signal: null,
      timedOut: false,
      status: failed ? 'fail' : 'pass',
      stdout: '',
      stderr: failed ? 'seed failed' : '',
    };
  };
  const result = await runServiceStack({
    composeFile: composeFile(),
    projectName: 'fixture-failure',
    fixtures: [
      { service: 'api', argv: ['first-fixture'] },
      { service: 'api', argv: ['must-not-run'] },
    ],
  }, { runCommand });

  assert.equal(result.status, 'failed');
  assert.deepEqual(result.failure, {
    phase: 'fixture:0',
    reason: 'exited with code 9',
  });
  assert.equal(calls.some(({ argv }) => argv.includes('must-not-run')), false);
  assert.deepEqual(calls.at(-1).argv.slice(-3), [
    'down', '--volumes', '--remove-orphans',
  ]);
});

test('startup timeout is evidence and always triggers cleanup', async () => {
  const calls = [];
  const runCommand = async (argv) => {
    calls.push(argv);
    if (argv.includes('up')) {
      return {
        argv, exitCode: null, signal: 'SIGTERM', timedOut: true,
        durationMs: 2_000, status: 'fail', stdout: '', stderr: '',
      };
    }
    return {
      argv, exitCode: 0, signal: null, timedOut: false,
      status: 'pass', stdout: '', stderr: '',
    };
  };
  const result = await runServiceStack({
    composeFile: composeFile(),
    projectName: 'startup-timeout',
    startupTimeoutMs: 2_000,
  }, { runCommand });

  assert.equal(result.status, 'failed');
  assert.equal(result.failure.phase, 'startup');
  assert.match(result.failure.reason, /timed out/);
  assert.equal(calls.length, 2);
  assert.ok(calls[1].includes('down'));
});

test('executor exceptions remain structured and do not suppress cleanup', async () => {
  const calls = [];
  const runCommand = async (argv) => {
    calls.push(argv);
    if (argv.includes('up')) throw new Error('docker daemon unavailable');
    return {
      argv, exitCode: 0, signal: null, timedOut: false,
      status: 'pass', stdout: '', stderr: '',
    };
  };
  const result = await runServiceStack({
    composeFile: composeFile(),
    projectName: 'executor-error',
  }, { runCommand });

  assert.equal(result.status, 'failed');
  assert.deepEqual(result.failure, {
    phase: 'startup',
    reason: 'docker daemon unavailable',
  });
  assert.equal(calls.length, 2);
  assert.ok(calls[1].includes('down'));
});

test('validation rejects ambiguous or injectable lifecycle inputs', () => {
  const file = composeFile();
  assert.throws(() => validateServiceStack({
    composeFile: 'compose.yaml', projectName: 'demo',
  }), /absolute path/);
  assert.throws(() => validateServiceStack({
    composeFile: file, projectName: 'demo; rm -rf unsafe',
  }), /projectName/);
  assert.throws(() => validateServiceStack({
    composeFile: file,
    projectName: 'demo',
    fixtures: [{ service: 'api;bad', argv: ['seed'] }],
  }), /service is invalid/);
  assert.throws(() => validateServiceStack({
    composeFile: file,
    projectName: 'demo',
    fixtures: [{ service: 'api', argv: ['seed\0bad'] }],
  }), /NUL bytes/);
  assert.throws(() => validateServiceStack({
    composeFile: file, projectName: 'demo', startupTimeoutMs: 600_001,
  }), /startupTimeoutMs/);
});
