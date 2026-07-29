#!/usr/bin/env node

// electron-linux clean and adversarial corpus gate.
//
// The field benchmark proves the oracle FINDS the defect. This gate proves it
// does not find one where there is none. Every subject here is a known-good
// build, so any reported identity is a confirmed false positive.
//
//   clean         an ordinary subject with nothing wrong
//   adversarial   a subject that superficially resembles the defect for a
//                 legal reason, which is where a naive oracle breaks
//
// Each case is bounded, runs offline in the pinned x86_64 worker, and removes
// its container on every exit path.
//
// usage: node src/electron-corpus.mjs

import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { boundedExec, isCleanExecution } from './bounded-exec.mjs';
import { APPLICATIONS } from './electron-campaign.mjs';

const LAB_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const CLI_ROOT = resolve(LAB_ROOT, '../reproit-cli');
const FIELD = resolve(LAB_ROOT, 'field/electron-linux');
const WORK_ROOT = resolve(LAB_ROOT, '.work/electron-campaign');
const PLAYWRIGHT = resolve(CLI_ROOT, 'runners/web/node_modules');
const PROBE = resolve(CLI_ROOT, 'validation/field');
const OUTPUT = resolve(CLI_ROOT, 'validation/field/corpus/electron-linux.json');

const IMAGE = 'reproit-field-electron-linux:amd64';
const CONTAINER = 'reproit-field-electron-linux-corpus';
const BUILD_TIMEOUT_MS = 3_600_000;
const PHASE_TIMEOUT_MS = 900_000;
const DOCKER_CONFIG = process.env.DOCKER_CONFIG
  ?? resolve(process.env.HOME ?? '/root', '.docker');

// Every subject is the FIXED revision of a real application, so the correct
// verdict is always "no identity".
const CASES = [
  {
    id: 'responsively-clean-base',
    kind: 'clean',
    application: 'responsively-fullscreen-1441',
    fixtureDir: 'electron-text-input',
    variant: 'default',
    why: 'the ordinary fixture on the fixed build: the key reaches the input',
  },
  {
    id: 'responsively-adversarial-page-suppressed',
    kind: 'adversarial',
    application: 'responsively-fullscreen-1441',
    fixtureDir: 'electron-text-input-page-suppressed',
    variant: 'default',
    why: 'the guest page claims the same key itself, which is legal page behavior',
  },
  {
    id: 'responsively-adversarial-readonly-input',
    kind: 'adversarial',
    application: 'responsively-fullscreen-1441',
    fixtureDir: 'electron-text-input-readonly',
    variant: 'default',
    why: 'the input accepts no characters at all, so nothing is attributable to the application',
  },
  {
    id: 'upscayl-clean-base',
    kind: 'clean',
    application: 'upscayl-image-format-1257',
    fixtureDir: null,
    variant: 'default',
    why: 'the ordinary settings flow on the fixed build: the choice survives the reload',
  },
  {
    id: 'upscayl-adversarial-unrelated-bare-key',
    kind: 'adversarial',
    application: 'upscayl-image-format-1257',
    fixtureDir: null,
    variant: 'unrelated-bare-key',
    why: 'a different setting is stored in the broken bare form, so something else does revert',
  },
];

function environment() {
  return {
    DOCKER_CONFIG,
    HOME: process.env.HOME,
    LANG: 'C.UTF-8',
    NO_COLOR: '1',
    PATH: process.env.PATH ?? '/usr/bin:/bin',
  };
}

async function run(argv, timeoutMs, label) {
  const execution = await boundedExec(argv, {
    cwd: WORK_ROOT,
    env: environment(),
    timeoutMs,
  });
  if (!isCleanExecution(execution)) {
    throw new Error(`${label} failed: ${execution.stderr.slice(0, 500) || execution.exitCode}`);
  }
  return execution.stdout.trim();
}

async function removeContainer() {
  await boundedExec(['docker', 'rm', '-f', CONTAINER], {
    cwd: WORK_ROOT,
    env: environment(),
    timeoutMs: 120_000,
  });
}

async function stage(application) {
  const subject = resolve(WORK_ROOT, application.subject);
  await run([
    'docker', 'run', '--rm', '--platform', 'linux/amd64',
    '-e', `revision=${application.fixed}`,
    '-v', `${subject}:/work`, '-v', `${FIELD}:/field:ro`,
    IMAGE, 'bash', application.stage,
  ], BUILD_TIMEOUT_MS, `stage ${application.subject}`);
}

async function launch(application, subject, testCase) {
  await run([
    'docker', 'run', '-d', '--name', CONTAINER, '--platform', 'linux/amd64', '--network', 'none',
    '-e', `APP_BIN=${application.appBin}`,
    '-e', `SCENARIO=${application.scenario}`,
    '-e', `FIXTURE_DIR=${testCase.fixtureDir ?? ''}`,
    '-e', `VARIANT=${testCase.variant}`,
    '-v', `${subject}:/work`, '-v', `${FIELD}:/field:ro`,
    '-v', `${PLAYWRIGHT}:/pw/node_modules:ro`, '-v', `${PROBE}:/probe:ro`,
    IMAGE, 'bash', '/field/launch.sh',
  ], PHASE_TIMEOUT_MS, `launch ${testCase.id}`);
}

function ask(verb) {
  return ['docker', 'exec', CONTAINER, 'node', '/probe/probe-electron.mjs', 'ask', verb];
}

async function waitForReadiness(testCase) {
  await run([
    'bash', '-c',
    'for i in $(seq 1 90); do'
    + ` if docker exec ${CONTAINER} node /probe/probe-electron.mjs ask readiness;`
    + ' then exit 0; fi; sleep 2; done;'
    + ' echo "corpus subject never became ready" >&2; exit 1',
  ], PHASE_TIMEOUT_MS, `readiness ${testCase.id}`);
}

async function runCase(testCase) {
  const application = APPLICATIONS[testCase.application];
  const subject = resolve(WORK_ROOT, application.subject);
  await removeContainer();
  await stage(application);
  try {
    await launch(application, subject, testCase);
    await waitForReadiness(testCase);
    await run(ask('trigger'), PHASE_TIMEOUT_MS, `trigger ${testCase.id}`);
    const observation = JSON.parse(await run(ask('observe'), PHASE_TIMEOUT_MS, `observe ${testCase.id}`));
    return {
      id: testCase.id,
      kind: testCase.kind,
      application: testCase.application,
      repository: application.repository,
      revision: application.fixed,
      fixture: testCase.fixtureDir,
      variant: testCase.variant,
      why: testCase.why,
      observationReached: observation.observationReached === true,
      identity: observation.identity,
      falsePositive: observation.identity !== null,
      observation,
    };
  } finally {
    // Cleanup runs after success, failure, and cancellation alike.
    await removeContainer();
  }
}

async function main() {
  await mkdir(dirname(OUTPUT), { recursive: true });
  const results = [];
  for (const testCase of CASES) {
    process.stdout.write(`corpus ${testCase.id} ...\n`);
    results.push(await runCase(testCase));
  }
  const remaining = await boundedExec(
    ['bash', '-c', `docker ps -a --format '{{.Names}}' | grep -Fx ${CONTAINER} | wc -l`],
    { cwd: WORK_ROOT, env: environment(), timeoutMs: 120_000 },
  );
  const falsePositives = results.filter((result) => result.falsePositive);
  const unreached = results.filter((result) => !result.observationReached);
  const record = {
    schemaVersion: 1,
    target: 'electron-linux',
    worker: { image: IMAGE, platform: 'linux/amd64', network: 'none' },
    cleanCases: results.filter((result) => result.kind === 'clean').length,
    adversarialCases: results.filter((result) => result.kind === 'adversarial').length,
    confirmedFalsePositives: falsePositives.length,
    unreachedObservations: unreached.length,
    containersRemaining: Number(remaining.stdout.trim()),
    cases: results,
  };
  const body = `${JSON.stringify(record, null, 2)}\n`;
  await writeFile(OUTPUT, body);
  process.stdout.write(
    `electron-linux corpus: ${record.cleanCases} clean, ${record.adversarialCases} adversarial, `
    + `${record.confirmedFalsePositives} confirmed false positive(s), `
    + `sha256:${createHash('sha256').update(body).digest('hex').slice(0, 16)}\n`,
  );
  if (falsePositives.length || unreached.length || record.containersRemaining) {
    process.exitCode = 1;
  }
}

if (import.meta.url === `file://${process.argv[1]}`) await main();
