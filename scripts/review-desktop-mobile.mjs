#!/usr/bin/env node

import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const catalog = JSON.parse(await readFile(resolve(root, 'targets.json'), 'utf8'));
const platforms = new Set(['electron', 'tauri', 'flutter', 'android', 'winui']);

const reject = new Set([
  'awesome-electron-electron', 'awesome-tauri-tauri', 'bloc-flutter',
  'dio-flutter', 'electron-electron', 'electron-react-boilerplate-electron',
  'flame-flutter', 'flet-flutter', 'fluentui-system-icons-flutter',
  'flutter-flutter', 'getx-flutter', 'lowdb-electron',
  'mahapps-metro-winui', 'maui-winui', 'microsoft-ui-xaml-winui',
  'open-source-ios-apps-flutter', 'playwright-electron',
  'pyqt-fluent-widgets-winui', 'quasar-electron', 'uno-winui',
]);

const heavy = new Set([
  'arnis-tauri', 'desktop-electron', 'ente-flutter', 'hula-tauri',
  'lively-winui', 'omi-flutter', 'pear-desktop-electron',
  'rustdesk-flutter', 'rustdesk-server-tauri', 'seelen-ui-tauri',
  'siyuan-electron', 'theia-electron', 'trilium-electron',
  'upscayl-electron', 'vscode-electron', 'zulip-electron',
]);

const unsafe = new Set([
  'clash-nyanpasu-tauri', 'clash-party-electron', 'dev-sidecar-electron',
  'moonlight-android-android', 'rethink-app-android',
  'rtranslator-android', 'steamtools-android',
]);

const selected = {
  'alerter-android': {
    priority: 1,
    rationale: 'Small native Android sample app with many dialogs and transient UI states.',
    adapter: {
      host: 'macOS or Linux with Android SDK, JDK 17, adb, Appium, and a clean emulator',
      setup: ['./gradlew --no-daemon :app:assembleDebug'],
      artifact: 'app/build/outputs/apk/debug/app-debug.apk',
      launch: ['adb install -r app/build/outputs/apk/debug/app-debug.apk'],
      reproit: 'reproit scan --android --record',
      safety: ['Reset app data before each run.', 'Exclude Android emulator-jank oracles.'],
    },
  },
  'bangumi-android': {
    priority: 2,
    rationale: 'Real Compose Android client with rich navigation; useful for semantics reconciliation.',
    adapter: {
      host: 'macOS or Linux with Android SDK, JDK 17, adb, Appium, and a clean emulator',
      setup: ['./gradlew --no-daemon :app:assembleDebug'],
      artifact: 'app/build/outputs/apk/debug/app-debug.apk',
      launch: ['adb install -r app/build/outputs/apk/debug/app-debug.apk'],
      reproit: 'reproit scan --android --record',
      safety: ['Run logged out.', 'Do not fuzz authentication.', 'Exclude Android emulator-jank oracles.'],
    },
  },
  'kazumi-flutter': {
    priority: 3,
    rationale: 'Self-contained Flutter product with desktop and Android entry points.',
    adapter: {
      host: 'macOS with Flutter stable and Xcode command-line tools, or Android emulator',
      setup: ['git submodule update --init --recursive', 'flutter pub get'],
      artifact: 'Flutter debug application',
      launch: ['flutter run -d macos --debug'],
      reproit: 'reproit scan --flutter --record',
      safety: ['Use an empty isolated HOME.', 'For Android, exclude emulator-jank oracles.'],
    },
  },
  'picgo-electron': {
    priority: 4,
    rationale: 'Moderate Electron/Vue application with settings, lists, dialogs, and tray behavior.',
    adapter: {
      host: 'macOS or Linux with Node 20 and corepack',
      setup: ['corepack pnpm install --frozen-lockfile'],
      artifact: 'Electron development application',
      launch: ['corepack pnpm dev'],
      reproit: 'reproit scan --electron --record',
      safety: ['Use an isolated HOME.', 'Do not configure upload providers or credentials.'],
    },
  },
  'pot-desktop-tauri': {
    priority: 5,
    rationale: 'Compact Tauri application with hotkeys, settings, menus, and multiple windows.',
    adapter: {
      host: 'macOS with Node 20, corepack, Rust stable, and Tauri v1 prerequisites',
      setup: ['corepack pnpm install --frozen-lockfile'],
      artifact: 'Tauri development application',
      launch: ['corepack pnpm tauri dev'],
      reproit: 'reproit scan --tauri --record',
      safety: ['Use an isolated HOME.', 'Disable global hotkeys and autostart after the run.', 'Do not configure external translation services.'],
    },
  },
  'switchhosts-electron': {
    priority: 6,
    rationale: 'Tauri desktop product with an existing Playwright suite and deterministic local UI.',
    adapter: {
      host: 'macOS with Node 20, Rust stable, and Tauri v2 prerequisites',
      setup: ['npm ci'],
      artifact: 'Tauri development application',
      launch: ['npm run tauri:dev'],
      reproit: 'reproit scan --tauri --record',
      safety: ['Use an isolated HOME.', 'Never approve privilege escalation.', 'Do not fuzz apply/activate host-file actions.'],
    },
  },
  'gopeed-flutter': {
    priority: 7,
    rationale: 'Cross-platform Flutter download manager with substantial native control coverage.',
    adapter: {
      host: 'macOS with Flutter stable, Go, and repository bind-generation prerequisites',
      setup: ['cd ui/flutter && flutter pub get'],
      artifact: 'Flutter debug application; native Go binding must be built by the repository workflow',
      launch: ['cd ui/flutter && flutter run -d macos --debug'],
      reproit: 'reproit scan --flutter --record',
      safety: ['Use an isolated HOME and empty download directory.', 'Serve test downloads only from localhost.'],
    },
  },
  'plain-app-android': {
    priority: 8,
    rationale: 'Modern Compose Multiplatform app with broad Android semantics and offline screens.',
    adapter: {
      host: 'macOS or Linux with Android SDK, JDK 17, adb, Appium, and a clean emulator',
      setup: ['./gradlew --no-daemon :app:assembleDebug'],
      artifact: 'app/build/outputs/apk/debug/app-debug.apk',
      launch: ['adb install -r app/build/outputs/apk/debug/app-debug.apk'],
      reproit: 'reproit scan --android --record',
      safety: ['Deny contacts/files permissions unless a case explicitly requires them.', 'Exclude Android emulator-jank oracles.'],
    },
  },
  'devtoys-winui': {
    priority: 9,
    rationale: 'Large real Windows desktop product with diverse native controls and no account requirement.',
    adapter: {
      host: 'x86 Windows VM reached through black@zgx-5a09.local then strix; Visual Studio 2022 workloads from vs2022.vsconfig',
      setup: ['init.cmd', 'build.cmd'],
      artifact: 'Build output produced by the repository NUKE build',
      launch: ['Launch the unpackaged DevToys executable from the build output'],
      reproit: 'reproit scan --windows --record',
      safety: ['Restore a clean VM snapshot before each campaign.', 'Keep file-writing tools inside a disposable directory.'],
    },
  },
  'rytunex-winui': {
    priority: 10,
    rationale: 'Native Windows utility with many WinUI controls; valuable only in read-only navigation mode.',
    adapter: {
      host: 'x86 Windows VM reached through black@zgx-5a09.local then strix; Visual Studio 2022 with Windows App SDK',
      setup: ['dotnet restore'],
      artifact: 'Windows application build output',
      launch: ['Build and launch the startup project with Release signing disabled'],
      reproit: 'reproit scan --windows --record',
      safety: ['Restore a clean VM snapshot after each run.', 'Never fuzz tweak/apply/system-modification controls.'],
    },
  },
};

function classify(target) {
  if (selected[target.id]) return { decision: 'promote', ...selected[target.id] };
  if (reject.has(target.id)) return {
    decision: 'reject',
    rationale: 'Framework, library, boilerplate, curated list, or test infrastructure rather than a runnable end-user app.',
  };
  if (unsafe.has(target.id)) return {
    decision: 'defer-unsafe',
    rationale: 'Product can alter networking, remote hosts, VPN/proxy state, or other external/system state; requires a disposable isolated host and action denylist.',
  };
  if (heavy.has(target.id)) return {
    decision: 'defer-heavy',
    rationale: 'Runnable end-user product, but its build, services, packaging, or system integration is too expensive for the first qualification wave.',
  };
  return {
    decision: 'qualify-later',
    rationale: 'Likely runnable end-user app, but needs a repository-specific smoke build and non-destructive action policy before promotion.',
  };
}

const candidates = catalog.targets
  .filter((target) => target.needsConfiguration === true && platforms.has(target.platform))
  .map((target) => ({
    id: target.id,
    platform: target.platform,
    repository: target.repository,
    revision: target.revision,
    starsAtSelection: target.starsAtSelection,
    ...classify(target),
  }))
  .sort((a, b) => a.id.localeCompare(b.id));

const reviews = candidates.map((candidate) => {
  const decision = candidate.decision === 'reject' ? 'reject' : 'defer';
  const review = {
    id: candidate.id,
    decision,
    reason: candidate.rationale,
  };
  if (candidate.decision === 'promote') {
    review.reason = `${candidate.rationale} Deferred until lab.mjs can express native app configuration, launch lifecycle, and host-worker routing.`;
    review.priority = candidate.priority;
    review.qualificationPlan = candidate.adapter;
  }
  if (candidate.decision !== decision) review.researchDecision = candidate.decision;
  return review;
});

const output = {
  schemaVersion: 1,
  generatedFrom: 'targets.json',
  policy: {
    immutableRevisionRequired: true,
    destructiveFuzzingDefault: false,
    androidEmulatorJankOracles: 'excluded',
    androidResetBetweenRuns: true,
    windowsResetBetweenRuns: true,
    credentialsAllowed: false,
    externalSideEffectsAllowed: false,
  },
  summary: Object.fromEntries(
    [...new Set(reviews.map((review) => review.decision))]
      .sort()
      .map((decision) => [decision, reviews.filter((review) => review.decision === decision).length]),
  ),
  reviews,
};

const outputPath = resolve(root, 'reviews/desktop-mobile.json');
await mkdir(dirname(outputPath), { recursive: true });
await writeFile(outputPath, `${JSON.stringify(output, null, 2)}\n`);
