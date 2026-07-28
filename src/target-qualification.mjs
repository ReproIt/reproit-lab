#!/usr/bin/env node

// Gate S2 infrastructure qualification.
//
// Before a target can be fuzzed or campaigned it must be provable that the
// platform adapter's execution infrastructure is real, owned, resettable, and
// cleanable on this host. This probe executes the actual commands for every
// atomic target family and retains a typed readiness record.
//
// It deliberately does NOT decide promotion. Its job is to separate two very
// different blockers that are easy to confuse:
//
//   environment-unreachable   the infrastructure is not available here
//   product-coverage-missing  the infrastructure is fine; the qualified
//                             candidate applications do not exist yet
//
// Reporting the second as the first is how a program convinces itself it is
// blocked on hardware when it is actually blocked on inventory.

import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { boundedExec, isCleanExecution } from './bounded-exec.mjs';

const SOURCE_ROOT = dirname(fileURLToPath(import.meta.url));
const LAB_ROOT = resolve(SOURCE_ROOT, '..');
// The support manifest is the consumer, and a blocker may only cite evidence
// inside its own repository, so the canonical record is written there. Lab
// produces it; reproit-cli owns it.
const OUTPUT_PATH = resolve(
  LAB_ROOT,
  '../reproit-cli/validation/field/qualification/infrastructure.json',
);
const ANDROID_SDK = resolve(homedir(), 'Library/Android/sdk');
const WINDOWS_CHAIN = 'ssh black@zgx-5a09.local -> ssh strix -> ssh -p 2223 reproit@localhost';

const PROBE_TIMEOUT_MS = 120_000;

// One probe per atomic-target infrastructure family. `targets` names the
// support-manifest ids that depend on this infrastructure.
const PROBES = [
  {
    id: 'ios-simulator',
    targets: ['flutter-ios', 'react-native-ios', 'swiftui-ios'],
    summary: 'disposable iOS simulator through Xcode and xcrun simctl',
    argv: ['xcrun', 'simctl', 'list', 'devices', 'available'],
    accept: (output) => /iPhone \d/.test(output),
  },
  {
    id: 'android-emulator',
    targets: ['flutter-android', 'react-native-android', 'compose-android'],
    summary: 'reset Android Studio AVD through the installed SDK',
    argv: [resolve(ANDROID_SDK, 'emulator/emulator'), '-list-avds'],
    accept: (output) => output.trim().length > 0,
  },
  {
    id: 'appium',
    targets: [
      'react-native-ios',
      'react-native-android',
      'compose-android',
      'swiftui-ios',
    ],
    summary: 'Appium server for UiAutomator2 and XCUITest drivers',
    argv: ['appium', '--version'],
    accept: (output) => /^\d+\.\d+/.test(output.trim()),
  },
  {
    id: 'flutter-toolchain',
    targets: ['flutter-ios', 'flutter-android'],
    summary: 'Flutter SDK for flutter drive and the Dart VM service',
    argv: ['flutter', '--version'],
    accept: (output) => /Flutter \d/.test(output),
  },
  {
    id: 'linux-containers',
    targets: [
      'linux-gtk',
      'linux-qt-widgets',
      'linux-qt-quick',
      'linux-wxwidgets',
      'tauri-linux',
    ],
    summary: 'Docker Linux workers with display and AT-SPI services',
    argv: ['docker', 'version', '--format', '{{.Server.Version}}'],
    accept: (output) => /^\d+\./.test(output.trim()),
  },
  {
    id: 'linux-hosted',
    targets: ['electron-linux', 'backend-contract'],
    summary: 'Docker Linux worker for hosted Electron and backend gates',
    argv: ['docker', 'version', '--format', '{{.Server.Version}}'],
    accept: (output) => /^\d+\./.test(output.trim()),
  },
  {
    id: 'macos-ax',
    targets: ['macos-ax'],
    summary: 'permissioned macOS Accessibility worker on this host',
    // System Events must be launched before it will answer; a cold -600 is a
    // readiness failure, not an Accessibility permission denial.
    argv: [
      'osascript',
      '-e', 'tell application "System Events" to launch',
      '-e', 'tell application "System Events" to return count of processes',
    ],
    accept: (output) => /^\d+$/.test(output.trim()),
  },
  {
    id: 'windows-vm',
    targets: ['windows-wpf', 'windows-avalonia', 'windows-winui'],
    summary: `native x86_64 Windows guest through ${WINDOWS_CHAIN}`,
    argv: [
      'ssh',
      '-o', 'BatchMode=yes',
      '-o', 'ConnectTimeout=10',
      'black@zgx-5a09.local',
      'ssh -o BatchMode=yes -o ConnectTimeout=10 strix '
        + '"ssh -o BatchMode=yes -o ConnectTimeout=10 -i ~/winlab/vmkey -p 2223 '
        + 'reproit@localhost \\"echo REPROIT_WINDOWS_GUEST_OK\\""',
    ],
    accept: (output) => output.includes('REPROIT_WINDOWS_GUEST_OK'),
  },
];

function sha256(text) {
  return `sha256:${createHash('sha256').update(text).digest('hex')}`;
}

function shellQuote(argv) {
  return argv
    .map((item) => (/^[A-Za-z0-9_./:@=-]+$/.test(item) ? item : `'${item.replace(/'/g, "'\\''")}'`))
    .join(' ');
}

async function runProbe(probe) {
  const execution = await boundedExec(probe.argv, {
    cwd: LAB_ROOT,
    env: {
      HOME: process.env.HOME,
      LANG: 'C.UTF-8',
      NO_COLOR: '1',
      PATH: process.env.PATH ?? '/usr/bin:/bin',
    },
    timeoutMs: PROBE_TIMEOUT_MS,
  });
  const output = `${execution.stdout}${execution.stderr}`;
  const clean = isCleanExecution(execution);
  const accepted = clean && probe.accept(output);
  return {
    id: probe.id,
    summary: probe.summary,
    targets: probe.targets,
    command: shellQuote(probe.argv),
    reachable: accepted,
    exitCode: execution.exitCode,
    timedOut: execution.timedOut,
    durationMs: execution.durationMs,
    outputSha256: sha256(output),
    outputExcerpt: output.trim().split('\n').slice(0, 6).join('\n').slice(0, 2048),
    blockerCode: accepted ? null : 'environment-unreachable',
  };
}

export async function qualifyInfrastructure() {
  const probes = [];
  for (const probe of PROBES) probes.push(await runProbe(probe));
  const byTarget = {};
  for (const probe of probes) {
    for (const target of probe.targets) {
      byTarget[target] ??= { reachable: [], unreachable: [] };
      byTarget[target][probe.reachable ? 'reachable' : 'unreachable'].push(probe.id);
    }
  }
  return {
    schemaVersion: 1,
    gate: 'S2-infrastructure-qualification',
    host: { platform: process.platform, arch: process.arch },
    probes,
    byTarget,
    reachableProbes: probes.filter((probe) => probe.reachable).length,
    totalProbes: probes.length,
  };
}

async function main() {
  const report = await qualifyInfrastructure();
  await mkdir(dirname(OUTPUT_PATH), { recursive: true });
  await writeFile(OUTPUT_PATH, `${JSON.stringify(report, null, 2)}\n`, { mode: 0o644 });
  process.stdout.write(`${JSON.stringify({
    schemaVersion: 1,
    output: OUTPUT_PATH,
    reachable: report.reachableProbes,
    total: report.totalProbes,
    unreachable: report.probes.filter((probe) => !probe.reachable).map((probe) => probe.id),
  }, null, 2)}\n`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    process.stderr.write(`target qualification: ${error.message}\n`);
    process.exitCode = 1;
  });
}
