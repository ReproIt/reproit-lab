const MIN_TIMEOUT_MS = 1_000;
const MAX_TIMEOUT_MS = 30 * 60_000;
const MIN_POLL_INTERVAL_MS = 100;
const MAX_POLL_INTERVAL_MS = 10_000;
const MAX_COMMANDS_PER_PHASE = 128;
const MAX_EVIDENCE_TEXT_BYTES = 64 * 1024;
const WINDOWS_GATEWAY = 'black@zgx-5a09.local';
const WINDOWS_LINUX_HOST = 'strix';
const WINDOWS_GUEST = 'reproit@localhost';
const WINDOWS_GUEST_PORT = 2223;

const IDENTIFIER = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const REVERSE_DOMAIN = /^[A-Za-z][A-Za-z0-9]*(?:[.-][A-Za-z0-9]+)+$/;
const WINDOWS_EXECUTABLE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}\.exe$/i;
const SHA256_IMAGE = /^[a-z0-9][a-z0-9./_-]*@sha256:[a-f0-9]{64}$/;

function fail(message) {
  throw new Error(`invalid native runner spec: ${message}`);
}

function requireObject(value, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    fail(`${label} must be an object`);
  }
}

function requireString(value, label, pattern = null) {
  if (typeof value !== 'string' || value.length === 0) fail(`${label} must be a string`);
  if (pattern && !pattern.test(value)) fail(`${label} has an unsafe or invalid value`);
}

function requireAbsolutePath(value, label, style = 'posix') {
  requireString(value, label);
  const valid = style === 'windows'
    ? /^[A-Za-z]:\\[^\0\r\n]*$/.test(value)
    : /^\/(?!.*(?:^|\/)\.\.(?:\/|$))[^\0\r\n]*$/.test(value);
  if (!valid) fail(`${label} must be an absolute path without traversal`);
}

function requireIntegerInRange(value, label, minimum, maximum) {
  if (!Number.isInteger(value) || value < minimum || value > maximum) {
    fail(`${label} must be an integer from ${minimum} through ${maximum}`);
  }
}

function requireArgv(value, label) {
  if (!Array.isArray(value) || value.length === 0 || value.length > 128) {
    fail(`${label} must contain 1 through 128 arguments`);
  }
  for (const argument of value) {
    if (typeof argument !== 'string' || argument.length === 0 || argument.length > 4_096) {
      fail(`${label} contains an invalid argument`);
    }
    if (/[\0\r\n]/.test(argument)) fail(`${label} arguments cannot contain control lines`);
  }
}

function validateCommon(spec) {
  requireObject(spec, 'spec');
  if (spec.schemaVersion !== 1) fail('schemaVersion must equal 1');
  requireString(spec.id, 'id', IDENTIFIER);
  requireIntegerInRange(spec.timeoutMs, 'timeoutMs', MIN_TIMEOUT_MS, MAX_TIMEOUT_MS);
  requireObject(spec.readiness, 'readiness');
  requireIntegerInRange(
    spec.readiness.timeoutMs,
    'readiness.timeoutMs',
    MIN_TIMEOUT_MS,
    spec.timeoutMs,
  );
  requireIntegerInRange(
    spec.readiness.pollIntervalMs,
    'readiness.pollIntervalMs',
    MIN_POLL_INTERVAL_MS,
    Math.min(MAX_POLL_INTERVAL_MS, spec.readiness.timeoutMs),
  );
}

function validateAndroid(spec) {
  requireString(spec.avdName, 'avdName', IDENTIFIER);
  requireString(spec.applicationId, 'applicationId', REVERSE_DOMAIN);
  requireAbsolutePath(spec.apkPath, 'apkPath');
  requireIntegerInRange(spec.apiLevel, 'apiLevel', 21, 100);
  if (!['arm64-v8a', 'x86_64'].includes(spec.architecture)) {
    fail('architecture must be arm64-v8a or x86_64');
  }
  requireIntegerInRange(spec.emulatorPort, 'emulatorPort', 5554, 5682);
  if (spec.emulatorPort % 2 !== 0) fail('emulatorPort must be even');
}

function validateIos(spec) {
  requireString(spec.deviceUdid, 'deviceUdid', /^[A-Fa-f0-9-]{32,40}$/);
  requireString(spec.runtimeIdentifier, 'runtimeIdentifier', IDENTIFIER);
  requireString(spec.bundleId, 'bundleId', REVERSE_DOMAIN);
  requireAbsolutePath(spec.appPath, 'appPath');
}

function validateWindows(spec) {
  if (spec.gateway !== WINDOWS_GATEWAY) fail(`gateway must equal ${WINDOWS_GATEWAY}`);
  if (spec.linuxHost !== WINDOWS_LINUX_HOST) {
    fail(`linuxHost must equal ${WINDOWS_LINUX_HOST}`);
  }
  if (spec.guest !== WINDOWS_GUEST) fail(`guest must equal ${WINDOWS_GUEST}`);
  if (spec.guestPort !== WINDOWS_GUEST_PORT) {
    fail(`guestPort must equal ${WINDOWS_GUEST_PORT}`);
  }
  requireAbsolutePath(spec.guestKeyPath, 'guestKeyPath');
  requireAbsolutePath(spec.executablePath, 'executablePath', 'windows');
  requireString(spec.executableName, 'executableName', WINDOWS_EXECUTABLE);
  requireArgv(spec.arguments, 'arguments');
}

function validateLinux(spec) {
  requireString(spec.image, 'image', SHA256_IMAGE);
  if (!['linux/arm64', 'linux/amd64'].includes(spec.platform)) {
    fail('platform must be linux/arm64 or linux/amd64');
  }
  requireString(spec.containerName, 'containerName', /^[a-z0-9][a-z0-9_.-]{0,127}$/);
  requireArgv(spec.command, 'command');
  if (spec.healthcheck !== undefined) requireArgv(spec.healthcheck, 'healthcheck');
}

export function validateNativeRunnerSpec(spec) {
  validateCommon(spec);
  switch (spec.kind) {
    case 'android-emulator': validateAndroid(spec); break;
    case 'ios-simulator': validateIos(spec); break;
    case 'windows-ssh': validateWindows(spec); break;
    case 'linux-docker': validateLinux(spec); break;
    default: fail('kind is not supported');
  }
  return true;
}

function command(program, args, timeoutMs, extra = {}) {
  return { kind: 'argv', program, args, timeoutMs, ...extra };
}

function androidPlan(spec) {
  const serial = `emulator-${spec.emulatorPort}`;
  return {
    immutable: {
      avdName: spec.avdName,
      apiLevel: spec.apiLevel,
      architecture: spec.architecture,
      applicationId: spec.applicationId,
      serial,
    },
    reset: [command('adb', ['-s', serial, 'emu', 'kill'], 5_000, { allowFailure: true })],
    start: [command('emulator', [
      `@${spec.avdName}`, '-port', String(spec.emulatorPort), '-wipe-data',
      '-no-snapshot', '-no-boot-anim',
    ], spec.timeoutMs)],
    readiness: {
      ...spec.readiness,
      command: command('adb', ['-s', serial, 'shell', 'getprop', 'sys.boot_completed'], 5_000),
      expect: { stdout: '1' },
    },
    prepare: [command('adb', ['-s', serial, 'install', '-r', spec.apkPath], 120_000)],
    cleanup: [
      command('adb', ['-s', serial, 'shell', 'am', 'force-stop', spec.applicationId], 10_000),
      command(
        'adb',
        ['-s', serial, 'uninstall', spec.applicationId],
        30_000,
        { allowFailure: true },
      ),
      command('adb', ['-s', serial, 'emu', 'kill'], 10_000, { allowFailure: true }),
    ],
  };
}

function iosPlan(spec) {
  return {
    immutable: {
      deviceUdid: spec.deviceUdid,
      runtimeIdentifier: spec.runtimeIdentifier,
      bundleId: spec.bundleId,
    },
    reset: [
      command('xcrun', ['simctl', 'shutdown', spec.deviceUdid], 30_000, { allowFailure: true }),
      command('xcrun', ['simctl', 'erase', spec.deviceUdid], 120_000),
    ],
    start: [command('xcrun', ['simctl', 'boot', spec.deviceUdid], 30_000)],
    readiness: {
      ...spec.readiness,
      command: command(
        'xcrun',
        ['simctl', 'bootstatus', spec.deviceUdid, '-b'],
        spec.readiness.timeoutMs,
      ),
      expect: { exitCode: 0 },
    },
    prepare: [
      command('xcrun', ['simctl', 'install', spec.deviceUdid, spec.appPath], 120_000),
    ],
    cleanup: [
      command(
        'xcrun',
        ['simctl', 'terminate', spec.deviceUdid, spec.bundleId],
        10_000,
        { allowFailure: true },
      ),
      command(
        'xcrun',
        ['simctl', 'uninstall', spec.deviceUdid, spec.bundleId],
        30_000,
        { allowFailure: true },
      ),
      command('xcrun', ['simctl', 'shutdown', spec.deviceUdid], 30_000, { allowFailure: true }),
    ],
  };
}

function windowsTransport(spec) {
  return [
    { program: 'ssh', args: [spec.gateway] },
    { program: 'ssh', args: [spec.linuxHost] },
    {
      program: 'ssh',
      args: ['-i', spec.guestKeyPath, '-p', String(spec.guestPort), spec.guest],
    },
  ];
}

function windowsCommand(spec, program, args, timeoutMs, extra = {}) {
  return command(program, args, timeoutMs, {
    transport: windowsTransport(spec),
    ...extra,
  });
}

function windowsPlan(spec) {
  return {
    immutable: {
      gateway: spec.gateway,
      linuxHost: spec.linuxHost,
      guest: spec.guest,
      guestPort: spec.guestPort,
      executablePath: spec.executablePath,
    },
    reset: [windowsCommand(
      spec,
      'taskkill.exe',
      ['/F', '/IM', spec.executableName],
      30_000,
      { allowFailure: true },
    )],
    start: [windowsCommand(
      spec,
      spec.executablePath,
      spec.arguments,
      spec.timeoutMs,
      { detached: true },
    )],
    readiness: {
      ...spec.readiness,
      command: windowsCommand(
        spec,
        'tasklist.exe',
        ['/FI', `IMAGENAME eq ${spec.executableName}`, '/FO', 'CSV', '/NH'],
        10_000,
      ),
      expect: { stdoutIncludes: spec.executableName },
    },
    prepare: [],
    cleanup: [windowsCommand(
      spec,
      'taskkill.exe',
      ['/F', '/IM', spec.executableName],
      30_000,
      { allowFailure: true },
    )],
  };
}

function linuxPlan(spec) {
  const platform = spec.platform;
  const base = ['--platform', platform];
  const readiness = spec.healthcheck
    ? command('docker', ['exec', spec.containerName, ...spec.healthcheck], 10_000)
    : command(
      'docker',
      ['inspect', '--format', '{{.State.Running}}', spec.containerName],
      10_000,
    );
  return {
    immutable: {
      image: spec.image,
      platform,
      containerName: spec.containerName,
    },
    reset: [command(
      'docker',
      ['rm', '--force', spec.containerName],
      30_000,
      { allowFailure: true },
    )],
    start: [command('docker', [
      'run', '--detach', '--name', spec.containerName, '--network', 'none',
      '--read-only', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges',
      ...base, spec.image, ...spec.command,
    ], spec.timeoutMs)],
    readiness: {
      ...spec.readiness,
      command: readiness,
      expect: spec.healthcheck ? { exitCode: 0 } : { stdout: 'true' },
    },
    prepare: [],
    cleanup: [command(
      'docker',
      ['rm', '--force', spec.containerName],
      30_000,
      { allowFailure: true },
    )],
  };
}

function deepFreeze(value) {
  if (!value || typeof value !== 'object' || Object.isFrozen(value)) return value;
  for (const child of Object.values(value)) deepFreeze(child);
  return Object.freeze(value);
}

export function buildNativeRunnerPlan(spec) {
  validateNativeRunnerSpec(spec);
  const plan = (() => {
    switch (spec.kind) {
      case 'android-emulator': return androidPlan(spec);
      case 'ios-simulator': return iosPlan(spec);
      case 'windows-ssh': return windowsPlan(spec);
      case 'linux-docker': return linuxPlan(spec);
      default: throw new Error('unreachable native runner kind');
    }
  })();
  return deepFreeze({
    schemaVersion: 1,
    runnerId: spec.id,
    kind: spec.kind,
    timeoutMs: spec.timeoutMs,
    cleanupPolicy: 'always',
    ...plan,
  });
}

export const nativeRunnerLimits = Object.freeze({
  minimumTimeoutMs: MIN_TIMEOUT_MS,
  maximumTimeoutMs: MAX_TIMEOUT_MS,
  maximumPollIntervalMs: MAX_POLL_INTERVAL_MS,
});

function validatePlannedCommand(plannedCommand, label) {
  requireObject(plannedCommand, label);
  if (plannedCommand.kind !== 'argv') fail(`${label}.kind must equal argv`);
  requireString(plannedCommand.program, `${label}.program`);
  if (/[\0\r\n]/.test(plannedCommand.program)) {
    fail(`${label}.program cannot contain control lines`);
  }
  requireArgv(plannedCommand.args, `${label}.args`);
  requireIntegerInRange(
    plannedCommand.timeoutMs,
    `${label}.timeoutMs`,
    1,
    MAX_TIMEOUT_MS,
  );
  if (Object.hasOwn(plannedCommand, 'shell')) fail(`${label}.shell is forbidden`);
  if (plannedCommand.transport !== undefined) {
    if (!Array.isArray(plannedCommand.transport) || plannedCommand.transport.length === 0) {
      fail(`${label}.transport must be a non-empty array`);
    }
    plannedCommand.transport.forEach((hop, index) => {
      requireObject(hop, `${label}.transport[${index}]`);
      requireString(hop.program, `${label}.transport[${index}].program`);
      requireArgv(hop.args, `${label}.transport[${index}].args`);
    });
  }
}

function validateCommandPhase(plan, phase) {
  const commands = plan[phase];
  if (!Array.isArray(commands) || commands.length > MAX_COMMANDS_PER_PHASE) {
    fail(`${phase} must contain at most ${MAX_COMMANDS_PER_PHASE} commands`);
  }
  commands.forEach((plannedCommand, index) => {
    validatePlannedCommand(plannedCommand, `${phase}[${index}]`);
  });
}

function validateExecutablePlan(plan) {
  requireObject(plan, 'plan');
  if (plan.schemaVersion !== 1) fail('plan.schemaVersion must equal 1');
  requireString(plan.runnerId, 'plan.runnerId', IDENTIFIER);
  requireIntegerInRange(plan.timeoutMs, 'plan.timeoutMs', MIN_TIMEOUT_MS, MAX_TIMEOUT_MS);
  if (plan.cleanupPolicy !== 'always') fail('plan.cleanupPolicy must equal always');
  for (const phase of ['reset', 'start', 'prepare', 'cleanup']) {
    validateCommandPhase(plan, phase);
  }
  requireObject(plan.readiness, 'plan.readiness');
  requireIntegerInRange(
    plan.readiness.timeoutMs,
    'plan.readiness.timeoutMs',
    MIN_TIMEOUT_MS,
    plan.timeoutMs,
  );
  requireIntegerInRange(
    plan.readiness.pollIntervalMs,
    'plan.readiness.pollIntervalMs',
    MIN_POLL_INTERVAL_MS,
    Math.min(MAX_POLL_INTERVAL_MS, plan.readiness.timeoutMs),
  );
  validatePlannedCommand(plan.readiness.command, 'plan.readiness.command');
  requireObject(plan.readiness.expect, 'plan.readiness.expect');
}

function errorMessage(error) {
  return error instanceof Error ? error.message : String(error);
}

function boundedText(value) {
  if (typeof value !== 'string') return '';
  return value.slice(0, MAX_EVIDENCE_TEXT_BYTES);
}

function commandPassed(result) {
  if (!result || typeof result !== 'object') return false;
  if (result.status === 'pass') return true;
  return result.status === undefined
    && result.exitCode === 0
    && result.timedOut !== true
    && !result.error;
}

function commandEvidence(phase, index, plannedCommand, result, exception = null) {
  const passed = !exception && commandPassed(result);
  const allowed = !passed && plannedCommand.allowFailure === true;
  return {
    phase,
    index,
    operation: phase === 'start' ? 'startCommand' : 'runCommand',
    command: plannedCommand,
    status: passed ? 'pass' : allowed ? 'allowed_failure' : 'fail',
    exitCode: Number.isInteger(result?.exitCode) ? result.exitCode : null,
    timedOut: result?.timedOut === true,
    stdout: boundedText(result?.stdout),
    stderr: boundedText(result?.stderr),
    error: exception ? errorMessage(exception) : result?.error ?? null,
  };
}

async function executePlannedCommand(operation, phase, index, plannedCommand) {
  try {
    const result = await operation(plannedCommand);
    return commandEvidence(phase, index, plannedCommand, result);
  } catch (error) {
    return commandEvidence(phase, index, plannedCommand, null, error);
  }
}

async function executePhase(operation, phase, commands, evidence, options = {}) {
  let phaseFailed = false;
  for (let index = 0; index < commands.length; index += 1) {
    const result = await executePlannedCommand(operation, phase, index, commands[index]);
    evidence.push(result);
    if (result.status === 'fail') {
      phaseFailed = true;
      if (!options.continueAfterFailure) break;
    }
  }
  return phaseFailed;
}

function readinessSatisfied(expectation, evidence) {
  if (evidence.status !== 'pass') return false;
  if (Object.hasOwn(expectation, 'exitCode')
      && evidence.exitCode !== expectation.exitCode) return false;
  if (Object.hasOwn(expectation, 'stdout')
      && evidence.stdout.trim() !== expectation.stdout) return false;
  if (Object.hasOwn(expectation, 'stdoutIncludes')
      && !evidence.stdout.includes(expectation.stdoutIncludes)) return false;
  return Object.keys(expectation).length > 0;
}

async function pollReadiness(plan, runCommand, clock, evidence) {
  const readiness = plan.readiness;
  const startedMs = clock.now();
  const deadlineMs = startedMs + readiness.timeoutMs;
  const maximumAttempts = Math.ceil(
    readiness.timeoutMs / readiness.pollIntervalMs,
  ) + 1;

  for (let attempt = 0; attempt < maximumAttempts; attempt += 1) {
    const probe = await executePlannedCommand(
      runCommand,
      'readiness',
      attempt,
      readiness.command,
    );
    probe.attempt = attempt + 1;
    probe.satisfied = readinessSatisfied(readiness.expect, probe);
    evidence.push(probe);
    if (probe.satisfied) return { satisfied: true, attempts: attempt + 1 };

    const remainingMs = deadlineMs - clock.now();
    if (remainingMs <= 0 || attempt + 1 >= maximumAttempts) break;
    await clock.sleep(Math.min(readiness.pollIntervalMs, remainingMs));
  }
  return {
    satisfied: false,
    attempts: evidence.filter((entry) => entry.phase === 'readiness').length,
    reason: `readiness was not proven within ${readiness.timeoutMs} ms`,
  };
}

function failureFromEvidence(phase, evidence) {
  const failed = [...evidence].reverse().find((entry) =>
    entry.phase === phase && entry.status === 'fail');
  const reason = failed?.timedOut
    ? `command timed out after ${failed.command.timeoutMs} ms`
    : failed?.error ?? `command exited with code ${failed?.exitCode}`;
  return { phase, reason };
}

function defaultSleep(durationMs) {
  return new Promise((resolve) => setTimeout(resolve, durationMs));
}

export async function runNativeRunnerPlan(plan, options = {}) {
  validateExecutablePlan(plan);
  if (typeof options.runCommand !== 'function') {
    throw new Error('runCommand must be an injected function');
  }
  if (typeof options.startCommand !== 'function') {
    throw new Error('startCommand must be an injected function');
  }
  if (typeof options.runWork !== 'function') {
    throw new Error('runWork must be an injected function');
  }
  const clock = {
    now: options.now ?? Date.now,
    sleep: options.sleep ?? defaultSleep,
  };
  if (typeof clock.now !== 'function' || typeof clock.sleep !== 'function') {
    throw new Error('now and sleep must be functions');
  }

  const evidence = [];
  let failure = null;
  let readiness = null;
  let work = null;
  let cleanupFailure = null;

  try {
    if (await executePhase(options.runCommand, 'reset', plan.reset, evidence)) {
      failure = failureFromEvidence('reset', evidence);
    }
    if (!failure && await executePhase(
      options.startCommand,
      'start',
      plan.start,
      evidence,
    )) {
      failure = failureFromEvidence('start', evidence);
    }
    if (!failure) {
      readiness = await pollReadiness(plan, options.runCommand, clock, evidence);
      if (!readiness.satisfied) {
        failure = { phase: 'readiness', reason: readiness.reason };
      }
    }
    if (!failure && await executePhase(
      options.runCommand,
      'prepare',
      plan.prepare,
      evidence,
    )) {
      failure = failureFromEvidence('prepare', evidence);
    }
    if (!failure) {
      try {
        work = {
          status: 'pass',
          value: await options.runWork({ plan, timeoutMs: plan.timeoutMs }),
        };
      } catch (error) {
        work = { status: 'fail', error: errorMessage(error) };
        failure = { phase: 'work', reason: work.error };
      }
    }
  } catch (error) {
    failure ??= { phase: 'orchestration', reason: errorMessage(error) };
  } finally {
    const cleanupFailed = await executePhase(
      options.runCommand,
      'cleanup',
      plan.cleanup,
      evidence,
      { continueAfterFailure: true },
    );
    if (cleanupFailed) {
      cleanupFailure = failureFromEvidence('cleanup', evidence);
      failure ??= cleanupFailure;
    }
  }

  return {
    schemaVersion: 1,
    runnerId: plan.runnerId,
    kind: plan.kind,
    status: failure ? 'failed' : 'complete',
    failure,
    cleanupFailure,
    readiness,
    work,
    evidence,
  };
}
