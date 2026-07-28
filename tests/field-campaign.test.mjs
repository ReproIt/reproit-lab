import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import {
  CAMPAIGN_PHASES,
  FAILURE_KINDS,
  benchmarkDocument,
  runFieldCampaign,
  validateCampaignSpec,
} from '../src/field-campaign.mjs';

const LAB_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const CLI_ROOT = resolve(LAB_ROOT, '../reproit-cli');
const CHECKER = resolve(CLI_ROOT, 'validation/field/check-benchmark.py');
const NODE = process.execPath;
const IDENTITY = 'electron:renderer-ipc-drop';

// A campaign adapter is just bounded argv. This one is a real subprocess that
// emits the typed observation contract, so the machinery is exercised end to
// end rather than stubbed out.
const OBSERVE = `
const role = process.env.REPROIT_CAMPAIGN_ROLE;
const run = Number(process.env.REPROIT_CAMPAIGN_RUN);
process.stdout.write(JSON.stringify({
  observationReached: true,
  cleanLaunch: true,
  identity: role === 'affected' ? ${JSON.stringify(IDENTITY)} : null,
  exceptions: [],
  jsHeapMiB: 40 + run,
  elapsedSeconds: 1.5 + run / 10,
}));
`;

function trivial(argv, timeoutMs = 30_000) {
  return { argv, env: {}, timeoutMs };
}

function spec(overrides = {}) {
  const phases = {};
  for (const name of CAMPAIGN_PHASES) {
    phases[name] = trivial([NODE, '-e', 'process.exit(0)']);
  }
  phases.observe = trivial([NODE, '-e', OBSERVE]);
  return {
    target: 'electron-linux',
    workRoot: overrides.workRoot,
    evidenceRoot: overrides.evidenceRoot,
    application: {
      id: 'demo-app-one',
      repository: 'https://github.com/example/demo-one',
      issueUrl: 'https://github.com/example/demo-one/issues/42',
      affectedRevision: 'a'.repeat(40),
      fixedRevision: 'b'.repeat(40),
      authority: 'authored-contract',
      expectedIdentity: IDENTITY,
      neighboringLegalBehavior: 'the adjacent legal IPC round trip still completes',
      minimizedAction: 'click #send once with the renderer detached',
      memoryMeasurement: 'js-heap',
      ...overrides.application,
    },
    phases: { ...phases, ...overrides.phases },
  };
}

async function workspace() {
  const root = await mkdtemp(resolve(tmpdir(), 'reproit-field-'));
  return {
    root,
    workRoot: root,
    evidenceRoot: resolve(root, 'validation/field/evidence'),
    async dispose() {
      await rm(root, { recursive: true, force: true });
    },
  };
}

function validateWithCli(benchmarkPath, root) {
  const script = `
import importlib.util, json, sys
from pathlib import Path
spec = importlib.util.spec_from_file_location("cb", ${JSON.stringify(CHECKER)})
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
document = json.loads(Path(${JSON.stringify(benchmarkPath)}).read_text())
module.validate(document, root=Path(${JSON.stringify(root)}))
print("VALID")
`;
  return spawnSync('python3', ['-c', script], { encoding: 'utf8' });
}

test('the phase list is the documented S1 lifecycle in order', () => {
  assert.deepEqual(CAMPAIGN_PHASES, [
    'prepare', 'reset', 'build', 'launch', 'readiness', 'trigger',
    'observe', 'minimize', 'control', 'cleanup', 'retain',
  ]);
});

test('a spec must declare every phase with bounded argv and timeout', () => {
  const base = spec({ workRoot: '/tmp/x', evidenceRoot: '/tmp/x/e' });
  assert.doesNotThrow(() => validateCampaignSpec(base));

  const missing = spec({ workRoot: '/tmp/x', evidenceRoot: '/tmp/x/e' });
  delete missing.phases.retain;
  assert.throws(() => validateCampaignSpec(missing), /must declare exactly/);

  for (const bad of [
    { argv: [], env: {}, timeoutMs: 1000 },
    { argv: ['ok'], env: {}, timeoutMs: 10 },
    { argv: ['ok'], env: {}, timeoutMs: 7_200_000 },
    { argv: ['ok'], env: { A: 1 }, timeoutMs: 1000 },
  ]) {
    const candidate = spec({ workRoot: '/tmp/x', evidenceRoot: '/tmp/x/e' });
    candidate.phases.trigger = bad;
    assert.throws(() => validateCampaignSpec(candidate));
  }
});

test('a full campaign emits benchmark JSON the CLI validator accepts', async () => {
  const area = await workspace();
  try {
    const first = await runFieldCampaign(spec(area));
    assert.equal(first.status, 'passed', JSON.stringify(first.failure));
    assert.equal(first.cleanupPassed, true);

    const second = await runFieldCampaign(spec({
      ...area,
      application: {
        id: 'demo-app-two',
        repository: 'https://github.com/example/demo-two',
        issueUrl: 'https://github.com/example/demo-two/issues/7',
      },
    }));
    assert.equal(second.status, 'passed', JSON.stringify(second.failure));

    const document = benchmarkDocument('electron-linux', [
      first.benchmark,
      second.benchmark,
    ]);
    assert.equal(document.status, 'complete');
    const benchmarkPath = resolve(area.root, 'benchmark.json');
    await writeFile(benchmarkPath, `${JSON.stringify(document, null, 2)}\n`);

    const result = validateWithCli(benchmarkPath, area.root);
    assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
    assert.match(result.stdout, /VALID/);
  } finally {
    await area.dispose();
  }
});

test('one completed application yields a pending, not complete, benchmark', async () => {
  const area = await workspace();
  try {
    const only = await runFieldCampaign(spec(area));
    const document = benchmarkDocument('electron-linux', [only.benchmark]);
    assert.equal(document.status, 'pending');
  } finally {
    await area.dispose();
  }
});

test('two applications from one repository are not independent', async () => {
  const area = await workspace();
  try {
    const first = await runFieldCampaign(spec(area));
    const second = await runFieldCampaign(spec({
      ...area,
      application: { id: 'demo-app-two', issueUrl: 'https://github.com/example/demo-one/issues/9' },
    }));
    assert.throws(
      () => benchmarkDocument('electron-linux', [first.benchmark, second.benchmark]),
      /independent repositories/,
    );
  } finally {
    await area.dispose();
  }
});

test('an affected run that does not reproduce the exact identity fails typed', async () => {
  const area = await workspace();
  try {
    const drifted = spec(area);
    drifted.phases.observe = trivial([NODE, '-e', `
      process.stdout.write(JSON.stringify({
        observationReached: true, cleanLaunch: true,
        identity: process.env.REPROIT_CAMPAIGN_ROLE === 'affected' ? 'other:identity' : null,
        exceptions: [], jsHeapMiB: 40, elapsedSeconds: 1,
      }));`]);
    const result = await runFieldCampaign(drifted);
    assert.equal(result.status, 'failed');
    assert.equal(result.failure.kind, FAILURE_KINDS.identityDrifted);
    assert.equal(result.cleanupPassed, true);
    assert.equal(result.benchmark, null);
  } finally {
    await area.dispose();
  }
});

test('a fixed control that still fails is reported, never silently passed', async () => {
  const area = await workspace();
  try {
    const broken = spec(area);
    broken.phases.observe = trivial([NODE, '-e', `
      process.stdout.write(JSON.stringify({
        observationReached: true, cleanLaunch: true,
        identity: ${JSON.stringify(IDENTITY)},
        exceptions: [], jsHeapMiB: 40, elapsedSeconds: 1,
      }));`]);
    const result = await runFieldCampaign(broken);
    assert.equal(result.status, 'failed');
    assert.equal(result.failure.kind, FAILURE_KINDS.identityPresentAfterFix);
  } finally {
    await area.dispose();
  }
});

test('an unreached observation is not a reproduction', async () => {
  const area = await workspace();
  try {
    const unreached = spec(area);
    unreached.phases.observe = trivial([NODE, '-e', `
      process.stdout.write(JSON.stringify({
        observationReached: false, cleanLaunch: true, identity: null,
        exceptions: [], jsHeapMiB: 40, elapsedSeconds: 1,
      }));`]);
    const result = await runFieldCampaign(unreached);
    assert.equal(result.failure.kind, FAILURE_KINDS.observationUnreached);
  } finally {
    await area.dispose();
  }
});

test('malformed observation output fails closed', async () => {
  const area = await workspace();
  try {
    const garbage = spec(area);
    garbage.phases.observe = trivial([NODE, '-e', 'process.stdout.write("not json")']);
    const result = await runFieldCampaign(garbage);
    assert.equal(result.failure.kind, FAILURE_KINDS.observationMalformed);
  } finally {
    await area.dispose();
  }
});

test('a hung phase is bounded, classified, and still cleaned up', async () => {
  const area = await workspace();
  try {
    const hung = spec(area);
    hung.phases.trigger = trivial([NODE, '-e', 'setInterval(() => {}, 1000)'], 1_000);
    const result = await runFieldCampaign(hung);
    assert.equal(result.failure.kind, FAILURE_KINDS.phaseTimedOut);
    assert.equal(result.cleanupPassed, true);
  } finally {
    await area.dispose();
  }
});

test('cancellation stops the campaign and cleanup still runs', async () => {
  const area = await workspace();
  try {
    const slow = spec(area);
    slow.phases.build = trivial([NODE, '-e', 'setTimeout(() => {}, 60000)'], 60_000);
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 150);
    const result = await runFieldCampaign(slow, { signal: controller.signal });
    assert.equal(result.status, 'failed');
    assert.equal(result.failure.kind, FAILURE_KINDS.cancelled);
    assert.equal(result.cleanupPassed, true);
  } finally {
    await area.dispose();
  }
});

test('a failing cleanup is reported rather than swallowed', async () => {
  const area = await workspace();
  try {
    const dirty = spec(area);
    dirty.phases.cleanup = trivial([NODE, '-e', 'process.exit(3)']);
    const result = await runFieldCampaign(dirty);
    assert.equal(result.status, 'failed');
    assert.equal(result.failure.kind, FAILURE_KINDS.cleanupFailed);
    assert.equal(result.cleanupPassed, false);
  } finally {
    await area.dispose();
  }
});

test('an unavailable-memory campaign must not invent a heap number', async () => {
  const area = await workspace();
  try {
    const invented = spec({ ...area, application: { memoryMeasurement: 'unavailable' } });
    const result = await runFieldCampaign(invented);
    assert.equal(result.failure.kind, FAILURE_KINDS.observationMalformed);

    const honest = spec({ ...area, application: { memoryMeasurement: 'unavailable' } });
    honest.phases.observe = trivial([NODE, '-e', `
      process.stdout.write(JSON.stringify({
        observationReached: true, cleanLaunch: true,
        identity: process.env.REPROIT_CAMPAIGN_ROLE === 'affected'
          ? ${JSON.stringify(IDENTITY)} : null,
        exceptions: [], jsHeapMiB: null, elapsedSeconds: 2,
      }));`]);
    const passed = await runFieldCampaign(honest);
    assert.equal(passed.status, 'passed', JSON.stringify(passed.failure));
    assert.equal(passed.benchmark.metrics.peakMemoryMiB, null);
    assert.equal(passed.benchmark.metrics.memoryMeasurement, 'unavailable');
  } finally {
    await area.dispose();
  }
});

test('the retained trace records every phase execution with digests', async () => {
  const area = await workspace();
  try {
    const result = await runFieldCampaign(spec(area));
    assert.equal(result.status, 'passed');
    // prepare + 6 runs x 6 per-run phases + minimize, control, cleanup, retain
    assert.equal(result.trace.length, 1 + 6 * 6 + 4);
    for (const entry of result.trace) {
      assert.match(entry.stdoutSha256, /^sha256:[a-f0-9]{64}$/);
      assert.equal(entry.outputTruncated, false);
      assert.equal(entry.timedOut, false);
    }
    const review = await readFile(resolve(area.evidenceRoot, 'demo-app-one.md'), 'utf8');
    assert.match(review, /# electron-linux field campaign: demo-app-one/);
    assert.match(review, /Expected identity: electron:renderer-ipc-drop/);
    for (const phase of CAMPAIGN_PHASES) {
      assert.ok(review.includes(`| ${phase} |`), `trace omits ${phase}`);
    }
  } finally {
    await area.dispose();
  }
});
