import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const readJson = (path) => JSON.parse(readFileSync(join(root, path), 'utf8'));
const report = readJson('reports/oss-10-execution.json');
const campaign = readJson('reports/oss-100.json');

const sum = (values) => values.reduce((total, value) => total + value, 0);
const evidenceTotal = (evidence) =>
  evidence.VIOLATION + evidence.SATISFIED + evidence.ABSTAIN;

test('OSS-10 execution report covers exactly the qualified immutable cohort', () => {
  const expected = campaign.targets
    .filter((target) => target.metadataStatus === 'qualify')
    .map((target) => [target.id, target.revision])
    .sort();
  const actual = report.targets
    .map((target) => [target.id, target.revision])
    .sort();

  assert.deepEqual(actual, expected);
  assert.equal(report.targets.length, 10);
  assert.equal(report.sourcePolicy.preservedLocalArtifactsOnly, true);
  assert.equal(report.sourcePolicy.applicationsExecuted, false);
});

test('scan and fuzz aggregates preserve exact evidence counts', () => {
  const scans = report.targets.map((target) => target.scan);
  const validFuzz = report.targets
    .map((target) => target.fuzz)
    .filter((phase) => phase.status === 'complete_no_findings');

  assert.equal(sum(scans.map((phase) => phase.screensScanned)), 288);
  assert.equal(sum(scans.map((phase) => phase.issues)), 1);
  assert.deepEqual(report.summary.scan.evidence, {
    VIOLATION: 1,
    SATISFIED: 0,
    ABSTAIN: 42,
    evaluated: 43,
  });
  assert.equal(validFuzz.length, 9);
  assert.equal(sum(validFuzz.map((phase) => phase.seedsRun)), 27);
  assert.deepEqual(report.summary.fuzz.evidence, {
    VIOLATION: 0,
    SATISFIED: 0,
    ABSTAIN: 106,
    evaluated: 106,
  });

  for (const target of report.targets) {
    assert.equal(evidenceTotal(target.scan.evidence), target.scan.evidence.evaluated);
    assert.equal(evidenceTotal(target.fuzz.evidence), target.fuzz.evidence.evaluated);
    for (const source of [...target.scan.sourceArtifacts, ...target.fuzz.sourceArtifacts]) {
      assert.equal(existsSync(join(root, source)), true, `${target.id}: missing ${source}`);
    }
  }
});

test('special cases and ABSTAIN semantics fail closed', () => {
  const byId = Object.fromEntries(report.targets.map((target) => [target.id, target]));

  assert.equal(byId['slidev-web'].scan.evidenceStatus, 'VIOLATION');
  assert.equal(byId['slidev-web'].scan.issues, 1);
  assert.equal(byId['slidev-web'].fuzz.status, 'tool_failure');
  assert.equal(byId['slidev-web'].fuzz.evidenceStatus, 'unreported');

  assert.equal(byId['nnn-tui'].scan.screensScanned, 28);
  assert.equal(byId['nnn-tui'].fuzz.seedsRun, 3);
  assert.equal(byId['nnn-tui'].fuzz.found, false);

  const rootBatch = report.targets.filter((target) =>
    target.cohort === 'root-batch-eight');
  assert.equal(rootBatch.length, 8);
  assert.ok(rootBatch.every((target) => target.fuzz.complete));
  assert.ok(rootBatch.every((target) => target.fuzz.found === false));
  assert.ok(rootBatch.every((target) => target.fuzz.evidenceStatus === 'ABSTAIN'));

  for (const target of report.targets) {
    for (const phase of [target.scan, target.fuzz]) {
      if (phase.evidenceStatus !== 'ABSTAIN') continue;
      assert.equal(phase.evidence.SATISFIED, 0);
      assert.notEqual(phase.status, 'satisfied');
    }
  }
});
