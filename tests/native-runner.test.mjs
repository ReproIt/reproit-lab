import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildNativeRunnerPlan,
  nativeRunnerLimits,
  runNativeRunnerPlan,
  validateNativeRunnerSpec,
} from '../src/native-runner.mjs';

const readiness = { timeoutMs: 120_000, pollIntervalMs: 1_000 };
const common = { schemaVersion: 1, timeoutMs: 300_000, readiness };

test('android plan is resettable, bounded, and tied to one emulator serial', () => {
  const plan = buildNativeRunnerPlan({
    ...common,
    id: 'android-pixel-api35',
    kind: 'android-emulator',
    avdName: 'Pixel_8_API_35',
    applicationId: 'com.example.demo',
    apkPath: '/tmp/campaign/demo.apk',
    apiLevel: 35,
    architecture: 'arm64-v8a',
    emulatorPort: 5554,
  });
  assert.equal(plan.immutable.serial, 'emulator-5554');
  assert.ok(plan.start[0].args.includes('-wipe-data'));
  assert.deepEqual(plan.readiness.expect, { stdout: '1' });
  assert.equal(plan.cleanup.at(-1).args.at(-1), 'kill');
  assert.equal(plan.cleanupPolicy, 'always');
  assert.ok(Object.isFrozen(plan));
  assert.ok(Object.isFrozen(plan.start[0].args));
});

test('iOS plan erases a fixed simulator and always shuts it down', () => {
  const udid = 'AAAAAAAA-BBBB-CCCC-DDDD-EEEEEEEEEEEE';
  const plan = buildNativeRunnerPlan({
    ...common,
    id: 'ios-iphone-16',
    kind: 'ios-simulator',
    deviceUdid: udid,
    runtimeIdentifier: 'iOS-18-5',
    bundleId: 'com.example.demo',
    appPath: '/tmp/campaign/Demo.app',
  });
  assert.deepEqual(plan.reset[1].args, ['simctl', 'erase', udid]);
  assert.deepEqual(plan.readiness.command.args, ['simctl', 'bootstatus', udid, '-b']);
  assert.deepEqual(plan.cleanup.at(-1).args, ['simctl', 'shutdown', udid]);
});

test('Windows plan preserves the required three-stage SSH transport as argv', () => {
  const plan = buildNativeRunnerPlan({
    ...common,
    id: 'windows-demo',
    kind: 'windows-ssh',
    gateway: 'black@zgx-5a09.local',
    linuxHost: 'strix',
    guest: 'reproit@localhost',
    guestPort: 2223,
    guestKeyPath: '/Users/obsidian/winlab/vmkey',
    executablePath: 'C:\\campaign\\Demo.exe',
    executableName: 'Demo.exe',
    arguments: ['--fixture', 'clean'],
  });
  assert.deepEqual(plan.start[0].transport, [
    { program: 'ssh', args: ['black@zgx-5a09.local'] },
    { program: 'ssh', args: ['strix'] },
    {
      program: 'ssh',
      args: [
        '-i', '/Users/obsidian/winlab/vmkey', '-p', '2223', 'reproit@localhost',
      ],
    },
  ]);
  assert.equal(plan.start[0].program, 'C:\\campaign\\Demo.exe');
  assert.deepEqual(plan.cleanup[0].args, ['/F', '/IM', 'Demo.exe']);
});

test('Linux plan requires a digest and defaults to isolated immutable execution', () => {
  const digest = 'a'.repeat(64);
  const plan = buildNativeRunnerPlan({
    ...common,
    id: 'linux-demo-amd64',
    kind: 'linux-docker',
    image: `ghcr.io/example/demo@sha256:${digest}`,
    platform: 'linux/amd64',
    containerName: 'reproit-demo-amd64',
    command: ['/usr/local/bin/demo', '--fixture', 'clean'],
    healthcheck: ['/usr/local/bin/healthcheck'],
  });
  assert.ok(plan.start[0].args.includes('--network'));
  assert.ok(plan.start[0].args.includes('none'));
  assert.ok(plan.start[0].args.includes('--read-only'));
  assert.deepEqual(plan.readiness.command.args, [
    'exec', 'reproit-demo-amd64', '/usr/local/bin/healthcheck',
  ]);
  assert.equal(plan.cleanup[0].program, 'docker');
});

test('validation rejects mutable or unsafe identities and unbounded work', () => {
  const baseLinux = {
    ...common,
    id: 'linux-demo',
    kind: 'linux-docker',
    image: `demo@sha256:${'b'.repeat(64)}`,
    platform: 'linux/arm64',
    containerName: 'demo',
    command: ['demo'],
  };
  assert.equal(validateNativeRunnerSpec(baseLinux), true);
  assert.throws(
    () => validateNativeRunnerSpec({ ...baseLinux, image: 'demo:latest' }),
    /unsafe or invalid/,
  );
  assert.throws(
    () => validateNativeRunnerSpec({ ...baseLinux, command: ['demo\nrm -rf /'] }),
    /control lines/,
  );
  assert.throws(
    () => validateNativeRunnerSpec({
      ...baseLinux,
      timeoutMs: nativeRunnerLimits.maximumTimeoutMs + 1,
    }),
    /timeoutMs must be an integer/,
  );
});

test('validation refuses an altered Windows route and relative artifacts', () => {
  const windows = {
    ...common,
    id: 'windows-demo',
    kind: 'windows-ssh',
    gateway: 'black@zgx-5a09.local',
    linuxHost: 'strix',
    guest: 'reproit@localhost',
    guestPort: 2223,
    guestKeyPath: '/Users/obsidian/winlab/vmkey',
    executablePath: 'C:\\campaign\\Demo.exe',
    executableName: 'Demo.exe',
    arguments: ['--fixture', 'clean'],
  };
  assert.throws(
    () => validateNativeRunnerSpec({ ...windows, gateway: 'somewhere-else' }),
    /gateway must equal/,
  );
  assert.throws(
    () => validateNativeRunnerSpec({ ...windows, guestKeyPath: '../vmkey' }),
    /absolute path/,
  );
});

function linuxPlan(overrides = {}) {
  return buildNativeRunnerPlan({
    ...common,
    id: 'linux-executor',
    kind: 'linux-docker',
    image: `demo@sha256:${'c'.repeat(64)}`,
    platform: 'linux/arm64',
    containerName: 'native-executor',
    command: ['demo'],
    ...overrides,
  });
}

function pass(command, stdout = '') {
  return { exitCode: 0, status: 'pass', stdout, stderr: '', command };
}

test('executor uses startCommand for long-lived starts and runs the full lifecycle', async () => {
  const calls = [];
  const plan = linuxPlan();
  const result = await runNativeRunnerPlan(plan, {
    runCommand: async (command) => {
      calls.push({ operation: 'run', command });
      const stdout = command === plan.readiness.command ? 'true' : '';
      return pass(command, stdout);
    },
    startCommand: async (command) => {
      calls.push({ operation: 'start', command });
      return pass(command);
    },
    runWork: async ({ timeoutMs }) => ({ scan: 'complete', timeoutMs }),
  });

  assert.equal(result.status, 'complete');
  assert.deepEqual(calls.map(({ operation }) => operation), [
    'run', 'start', 'run', 'run',
  ]);
  assert.equal(result.evidence.find((entry) => entry.phase === 'start').operation,
    'startCommand');
  assert.deepEqual(result.work.value, { scan: 'complete', timeoutMs: 300_000 });
  assert.equal(result.evidence.at(-1).phase, 'cleanup');
});

test('readiness polling is bounded, fails closed, and always cleans up', async () => {
  let nowMs = 10_000;
  const sleeps = [];
  let workCalled = false;
  const plan = linuxPlan({
    readiness: { timeoutMs: 1_000, pollIntervalMs: 400 },
  });
  const result = await runNativeRunnerPlan(plan, {
    runCommand: async (command) => pass(command, 'false'),
    startCommand: async (command) => pass(command),
    runWork: async () => { workCalled = true; },
    now: () => nowMs,
    sleep: async (durationMs) => {
      sleeps.push(durationMs);
      nowMs += durationMs;
    },
  });

  assert.equal(result.status, 'failed');
  assert.equal(result.failure.phase, 'readiness');
  assert.equal(result.readiness.satisfied, false);
  assert.equal(result.readiness.attempts, 4);
  assert.deepEqual(sleeps, [400, 400, 200]);
  assert.equal(workCalled, false);
  assert.equal(result.evidence.at(-1).phase, 'cleanup');
});

test('allowed reset failures do not block execution', async () => {
  const result = await runNativeRunnerPlan(linuxPlan(), {
    runCommand: async (command) => {
      if (command.args[0] === 'rm') {
        return { exitCode: 1, status: 'fail', stderr: 'not found' };
      }
      return pass(command, 'true');
    },
    startCommand: async (command) => pass(command),
    runWork: async () => 'done',
  });

  assert.equal(result.status, 'complete');
  assert.equal(result.evidence[0].status, 'allowed_failure');
  assert.equal(result.work.value, 'done');
});

test('prepare and workload failures are structured and cleanup is never suppressed', async () => {
  const android = buildNativeRunnerPlan({
    ...common,
    id: 'android-executor',
    kind: 'android-emulator',
    avdName: 'Pixel_8_API_35',
    applicationId: 'com.example.demo',
    apkPath: '/tmp/campaign/demo.apk',
    apiLevel: 35,
    architecture: 'arm64-v8a',
    emulatorPort: 5554,
  });
  const result = await runNativeRunnerPlan(android, {
    runCommand: async (command) => {
      if (command.args.includes('install')) throw new Error('APK rejected');
      return pass(command, '1');
    },
    startCommand: async (command) => pass(command),
    runWork: async () => assert.fail('work must not run'),
  });

  assert.equal(result.status, 'failed');
  assert.deepEqual(result.failure, { phase: 'prepare', reason: 'APK rejected' });
  assert.equal(result.evidence.at(-1).phase, 'cleanup');
  assert.equal(result.evidence.filter((entry) => entry.phase === 'cleanup').length, 3);
});

test('cleanup failure is retained alongside the primary workload failure', async () => {
  const basePlan = linuxPlan();
  const plan = {
    ...basePlan,
    cleanup: [{ ...basePlan.cleanup[0], allowFailure: false }],
  };
  const result = await runNativeRunnerPlan(plan, {
    runCommand: async (command) => {
      if (command.args[0] === 'rm') {
        return { exitCode: 7, status: 'fail', stderr: 'daemon error' };
      }
      return pass(command, 'true');
    },
    startCommand: async (command) => pass(command),
    runWork: async () => { throw new Error('fuzz failed'); },
  });

  assert.deepEqual(result.failure, { phase: 'work', reason: 'fuzz failed' });
  assert.equal(result.cleanupFailure.phase, 'cleanup');
  assert.equal(result.status, 'failed');
});

test('executor rejects shell commands before invoking dependencies', async () => {
  const plan = linuxPlan();
  const unsafe = { ...plan, reset: [{ ...plan.reset[0], shell: true }] };
  await assert.rejects(
    runNativeRunnerPlan(unsafe, {
      runCommand: async () => assert.fail('must not execute'),
      startCommand: async () => assert.fail('must not execute'),
      runWork: async () => assert.fail('must not execute'),
    }),
    /shell is forbidden/,
  );
});
