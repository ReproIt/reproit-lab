#!/usr/bin/env node

// electron-linux field campaigns (gate STABLE-ELECTRON-LINUX).
//
// Two independent applications, one adapter. Every phase is a bounded argv over
// Docker; the worker is x86_64 and the application is always launched with
// --network none. Each campaign owns exactly two containers, both removed by the
// cleanup phase on every exit path.
//
//   responsively-fullscreen-1441  the webview preload claimed the f key, so the
//                                 character never reached a focused text field
//                                 in the previewed page.
//   upscayl-image-format-1257     the settings tab wrote the export format to
//                                 localStorage as a bare string on top of a
//                                 JSON-encoded entry, so the setting silently
//                                 reverted on the next load.
//
// usage: node src/electron-campaign.mjs <application-id>

import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { benchmarkDocument, runFieldCampaign } from './field-campaign.mjs';

const LAB_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const CLI_ROOT = resolve(LAB_ROOT, '../reproit-cli');
const FIELD = resolve(LAB_ROOT, 'field/electron-linux');
const WORK_ROOT = resolve(LAB_ROOT, '.work/electron-campaign');
const PLAYWRIGHT = resolve(CLI_ROOT, 'runners/web/node_modules');
const PROBE = resolve(CLI_ROOT, 'validation/field');
const EVIDENCE_ROOT = resolve(CLI_ROOT, 'validation/field/evidence');
const BENCHMARK = resolve(CLI_ROOT, 'validation/field/electron-linux.json');

const IMAGE = 'reproit-field-electron-linux:amd64';

// The adapter gives every phase a private HOME, which hides the Docker CLI's
// plugin directory and silently drops the campaign onto the legacy builder --
// which ignores platform selection and would build a native arm64 worker.
// Point the CLI back at the real configuration explicitly.
const DOCKER_CONFIG = process.env.DOCKER_CONFIG
  ?? resolve(process.env.HOME ?? '/root', '.docker');

export const APPLICATIONS = {
  'responsively-fullscreen-1441': {
    repository: 'https://github.com/responsively-org/responsively-app',
    issueUrl: 'https://github.com/responsively-org/responsively-app/issues/1441',
    affected: '48a6013c06c714fbacdfba9c3263f7622e672f75',
    fixed: 'bf1993b5677523a428d7ed190d3a8580f17c523f',
    authority: 'platform',
    identity: 'webview-keydown:f-suppressed-in-focused-text-input',
    subject: 'responsively',
    stage: '/field/stage-responsively.sh',
    depsMarker: 'desktop-app/node_modules',
    install: 'cd /work/desktop-app && yarn install --frozen-lockfile --network-timeout 600000',
    appBin: '/work/desktop-app/release/build/linux-unpacked/responsivelyapp',
    scenario: 'webview-text-input',
    fixtureDir: 'electron-text-input',
    neighboringLegalBehavior:
      'a different printable key in the same focused guest text input still reaches the page',
    minimizedAction:
      'focus the previewed page text input and deliver one f key through the webview',
  },
  'upscayl-image-format-1257': {
    repository: 'https://github.com/upscayl/upscayl',
    issueUrl: 'https://github.com/upscayl/upscayl/issues/1225',
    affected: '86c144b1e3311c26c241c20d8b0a625462542cad',
    fixed: 'd736736e3cb9a2cf6ca8b06c0f95034abeb812e3',
    authority: 'authored-contract',
    identity: 'settings:save-image-as-not-restored-after-reload',
    subject: 'upscayl',
    stage: '/field/stage-upscayl.sh',
    depsMarker: 'node_modules',
    install: 'cd /work && npm ci --no-audit --no-fund',
    appBin: '/work/dist/linux-unpacked/upscayl',
    scenario: 'settings-persistence',
    fixtureDir: null,
    neighboringLegalBehavior:
      'another setting stored through the same JSON-encoded mechanism still survives a reload',
    minimizedAction:
      'click the JPG export-format button in Settings, then reload the renderer',
  },
};

function probeArgv(container, verb) {
  return ['docker', 'exec', container, 'node', '/probe/probe-electron.mjs', 'ask', verb];
}

export function buildSpec(id) {
  const application = APPLICATIONS[id];
  if (!application) throw new Error(`unknown application ${id}`);
  const subject = resolve(WORK_ROOT, application.subject);
  const container = `reproit-field-electron-linux-${application.subject}`;
  const minContainer = `${container}-min`;
  const runtime = [
    `-e APP_BIN=${application.appBin}`,
    `-e SCENARIO=${application.scenario}`,
    `-e FIXTURE_DIR=${application.fixtureDir ?? ''}`,
  ].join(' ');

  const shared = {
    DOCKER_CONFIG,
    CAMPAIGN_IMAGE: IMAGE,
    CAMPAIGN_CONTAINER: container,
    CAMPAIGN_MIN_CONTAINER: minContainer,
    CAMPAIGN_SUBJECT: subject,
    CAMPAIGN_REPOSITORY: application.repository,
    CAMPAIGN_FIELD: FIELD,
    CAMPAIGN_PLAYWRIGHT: PLAYWRIGHT,
    CAMPAIGN_PROBE: PROBE,
    CAMPAIGN_AFFECTED: application.affected ?? '',
    CAMPAIGN_IDENTITY: application.identity,
    CAMPAIGN_STAGE: application.stage,
    CAMPAIGN_DEPS_MARKER: application.depsMarker,
    CAMPAIGN_INSTALL: application.install,
    CAMPAIGN_RETAIN: resolve(WORK_ROOT, `${id}.retain.txt`),
    APP_BIN: application.appBin,
    SCENARIO: application.scenario,
    FIXTURE_DIR: application.fixtureDir ?? '',
  };

  const phases = {
    prepare: { argv: ['bash', `${FIELD}/prepare.sh`], env: shared, timeoutMs: 3_600_000 },
    reset: {
      argv: ['bash', '-c', `docker rm -f ${container} ${minContainer} >/dev/null 2>&1; true`],
      env: shared,
      timeoutMs: 120_000,
    },
    build: {
      argv: [
        'bash', '-c',
        'docker run --rm --platform linux/amd64 -e revision="$revision"'
        + ` -v "${subject}:/work" -v "${FIELD}:/field:ro" ${IMAGE}`
        + ` bash ${application.stage}`,
      ],
      env: shared,
      timeoutMs: 3_600_000,
    },
    launch: {
      argv: [
        'bash', '-c',
        `docker run -d --name ${container} --platform linux/amd64 --network none ${runtime}`
        + ` -v "${subject}:/work" -v "${FIELD}:/field:ro"`
        + ` -v "${PLAYWRIGHT}:/pw/node_modules:ro" -v "${PROBE}:/probe:ro"`
        + ` ${IMAGE} bash /field/launch.sh`,
      ],
      env: shared,
      timeoutMs: 300_000,
    },
    readiness: {
      argv: [
        'bash', '-c',
        'for i in $(seq 1 90); do'
        + ` if docker exec ${container} node /probe/probe-electron.mjs ask readiness;`
        + ' then exit 0; fi;'
        + ' sleep 2; done; echo "probe never became ready" >&2; exit 1',
      ],
      env: shared,
      timeoutMs: 900_000,
    },
    trigger: { argv: probeArgv(container, 'trigger'), env: shared, timeoutMs: 300_000 },
    observe: { argv: probeArgv(container, 'observe'), env: shared, timeoutMs: 300_000 },
    minimize: { argv: ['bash', `${FIELD}/minimize.sh`], env: shared, timeoutMs: 3_600_000 },
    control: { argv: ['bash', `${FIELD}/control.sh`], env: shared, timeoutMs: 900_000 },
    cleanup: { argv: ['bash', `${FIELD}/cleanup.sh`], env: shared, timeoutMs: 600_000 },
    retain: { argv: ['bash', `${FIELD}/retain.sh`], env: shared, timeoutMs: 300_000 },
  };

  return {
    target: 'electron-linux',
    workRoot: WORK_ROOT,
    evidenceRoot: EVIDENCE_ROOT,
    application: {
      id,
      repository: application.repository,
      issueUrl: application.issueUrl,
      affectedRevision: application.affected,
      fixedRevision: application.fixed,
      authority: application.authority,
      expectedIdentity: application.identity,
      neighboringLegalBehavior: application.neighboringLegalBehavior,
      minimizedAction: application.minimizedAction,
      memoryMeasurement: 'js-heap',
    },
    phases,
  };
}

// Each completed application is retained separately, so the benchmark is always
// rebuilt from whatever has actually passed rather than from this run alone.
async function writeBenchmark() {
  const entries = await readdir(WORK_ROOT);
  const applications = [];
  for (const id of Object.keys(APPLICATIONS)) {
    if (!entries.includes(`${id}.benchmark.json`)) continue;
    const body = await readFile(resolve(WORK_ROOT, `${id}.benchmark.json`), 'utf8');
    applications.push(JSON.parse(body));
  }
  const document = benchmarkDocument('electron-linux', applications);
  await writeFile(BENCHMARK, `${JSON.stringify(document, null, 2)}\n`);
  return document;
}

async function main() {
  const id = process.argv[2];
  if (!id) throw new Error(`usage: electron-campaign.mjs <${Object.keys(APPLICATIONS).join('|')}>`);
  await mkdir(WORK_ROOT, { recursive: true });
  const result = await runFieldCampaign(buildSpec(id));
  await writeFile(
    resolve(WORK_ROOT, `${id}.result.json`),
    `${JSON.stringify(result, null, 2)}\n`,
  );
  if (result.status !== 'passed') {
    process.stderr.write(`${JSON.stringify(result.failure, null, 2)}\n`);
    process.exitCode = 1;
    return;
  }
  await writeFile(
    resolve(WORK_ROOT, `${id}.benchmark.json`),
    `${JSON.stringify(result.benchmark, null, 2)}\n`,
  );
  const document = await writeBenchmark();
  process.stdout.write(
    `electron-linux campaign passed: ${id} (benchmark ${document.status}, `
    + `${document.applications.length} application(s))\n`,
  );
}

if (import.meta.url === `file://${process.argv[1]}`) await main();
