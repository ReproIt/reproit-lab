import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import {
  normalizeCheck,
  resolveTargetDefinition,
  validateCheck,
} from '../src/self-dogfood-guard.mjs';

const LAB_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const TARGETS_PATH = resolve(LAB_ROOT, 'self-dogfood/guard-targets.json');

const EXPLICIT = {
  name: 'explicit-target',
  guardId: 'rep_b1ab0f0eb617',
  invocation: 'explicit',
};
const SUITE = {
  name: 'suite-target',
  guardId: 'rep_40f619ef4a2c',
  invocation: 'suite',
};

function verification(attempts) {
  return {
    contract: 'exact-observation-v1',
    observationReachedRuns: attempts,
    cleanLaunchRuns: attempts,
    exactIdentityRuns: 0,
  };
}

function explicitCheck(attempts) {
  return {
    command: 'check',
    id: EXPLICIT.guardId,
    outcome: 'pass',
    runs: Array.from({ length: attempts }, () => ({ verdict: 'not_reproduced' })),
    verification: verification(attempts),
  };
}

function suiteCheck(attempts) {
  return {
    command: 'check',
    outcome: 'pass',
    repros: [
      {
        id: SUITE.guardId,
        status: 'required',
        outcome: 'pass',
        total: attempts,
        verdicts: Array.from({ length: attempts }, () => 'not_reproduced'),
        verification: verification(attempts),
      },
    ],
  };
}

function baseDefinition(overrides = {}) {
  return {
    caseId: 'dog_example',
    casePath: 'self-dogfood/cases/dog_example.json',
    guardId: 'rep_b1ab0f0eb617',
    repositoryRoot: '../reproit-cli',
    repositoryUrl: 'https://github.com/ReproIt/reproit.git',
    binaryPath: '../reproit-cli/target/debug/reproit',
    providerSource: 'validation/self-dogfood/cli-backend-root.mjs',
    invocation: 'explicit',
    timeoutMs: 300_000,
    ...overrides,
  };
}

test('the explicit and suite invocations normalize to one verdict record', () => {
  const fromExplicit = normalizeCheck(explicitCheck(3), EXPLICIT, 3);
  const fromSuite = normalizeCheck(suiteCheck(3), SUITE, 3);
  assert.deepEqual(fromExplicit.verdicts, fromSuite.verdicts);
  assert.deepEqual(fromExplicit.verification, fromSuite.verification);
  assert.equal(fromExplicit.invocation, 'explicit');
  assert.equal(fromSuite.invocation, 'suite');
  validateCheck(fromExplicit, 3);
  validateCheck(fromSuite, 3);
});

test('a suite result is rejected when any other required guard failed', () => {
  const raw = suiteCheck(3);
  raw.outcome = 'fail';
  assert.throws(() => validateCheck(normalizeCheck(raw, SUITE, 3), 3), /non-reproduction/);
});

test('a suite result that omits or duplicates the guard fails closed', () => {
  const missing = suiteCheck(3);
  missing.repros = [{ ...missing.repros[0], id: 'rep_0000ffff1111' }];
  assert.throws(() => normalizeCheck(missing, SUITE, 3), /exactly one/);
  const duplicated = suiteCheck(3);
  duplicated.repros = [...duplicated.repros, duplicated.repros[0]];
  assert.throws(() => normalizeCheck(duplicated, SUITE, 3), /exactly one/);
  const empty = suiteCheck(3);
  empty.repros = [];
  assert.throws(() => normalizeCheck(empty, SUITE, 3), /no saved repros/);
});

test('a quarantined suite guard cannot satisfy a required contract', () => {
  const raw = suiteCheck(3);
  raw.repros[0].status = 'quarantined';
  assert.throws(() => normalizeCheck(raw, SUITE, 3), /not required/);
});

test('a short run budget is rejected in both invocations', () => {
  assert.throws(() => normalizeCheck(suiteCheck(2), SUITE, 3), /full budget/);
  assert.throws(() => validateCheck(normalizeCheck(explicitCheck(2), EXPLICIT, 3), 3),
    /non-reproduction/);
});

test('a reproduced or unreached run can never satisfy the guard contract', () => {
  const reproduced = explicitCheck(3);
  reproduced.runs[1].verdict = 'reproduced';
  assert.throws(() => validateCheck(normalizeCheck(reproduced, EXPLICIT, 3), 3),
    /non-reproduction/);

  const unreached = explicitCheck(3);
  unreached.verification.observationReachedRuns = 2;
  assert.throws(() => validateCheck(normalizeCheck(unreached, EXPLICIT, 3), 3),
    /non-reproduction/);

  const dirtyLaunch = explicitCheck(3);
  dirtyLaunch.verification.cleanLaunchRuns = 2;
  assert.throws(() => validateCheck(normalizeCheck(dirtyLaunch, EXPLICIT, 3), 3),
    /non-reproduction/);

  const identitySeen = explicitCheck(3);
  identitySeen.verification.exactIdentityRuns = 1;
  assert.throws(() => validateCheck(normalizeCheck(identitySeen, EXPLICIT, 3), 3),
    /non-reproduction/);

  const wrongContract = explicitCheck(3);
  wrongContract.verification.contract = 'loose-v0';
  assert.throws(() => validateCheck(normalizeCheck(wrongContract, EXPLICIT, 3), 3),
    /non-reproduction/);
});

test('non-check output and mismatched guard ids fail closed', () => {
  assert.throws(() => normalizeCheck({ command: 'run' }, EXPLICIT, 3), /not a check record/);
  const other = explicitCheck(3);
  other.id = 'rep_0000ffff1111';
  assert.throws(() => normalizeCheck(other, EXPLICIT, 3), /different guard/);
});

test('target definitions are bounded and reject unsafe configuration', () => {
  assert.doesNotThrow(() => resolveTargetDefinition(baseDefinition(), 'ok'));
  assert.throws(() => resolveTargetDefinition(undefined, 'ghost'), /unknown guard target/);
  assert.throws(
    () => resolveTargetDefinition(baseDefinition({ guardId: 'rep_nope' }), 'x'),
    /guard id is invalid/,
  );
  assert.throws(
    () => resolveTargetDefinition(baseDefinition({ invocation: 'shell' }), 'x'),
    /explicit or suite/,
  );
  assert.throws(
    () => resolveTargetDefinition(baseDefinition({ timeoutMs: 7_200_000 }), 'x'),
    /between 1s and 1h/,
  );
  assert.throws(
    () => resolveTargetDefinition(baseDefinition({ repositoryUrl: '' }), 'x'),
    /repositoryUrl is required/,
  );
  for (const unsafe of ['/etc/passwd', '../escape.mjs', 'a//b.mjs']) {
    assert.throws(
      () => resolveTargetDefinition(baseDefinition({ providerSource: unsafe }), 'x'),
      /normalized relative path/,
    );
  }
});

test('every committed guard target resolves and names a distinct guard', async () => {
  const registry = JSON.parse(await readFile(TARGETS_PATH, 'utf8'));
  assert.equal(registry.schemaVersion, 1);
  const names = Object.keys(registry.targets);
  assert.ok(names.length >= 2, 'the registry must cover CLI and Cloud');
  const guards = new Set();
  const cases = new Set();
  for (const name of names) {
    const target = resolveTargetDefinition(registry.targets[name], name);
    assert.ok(guards.add(target.guardId), `${name} reuses a guard id`);
    assert.ok(cases.add(target.caseId), `${name} reuses a case id`);
  }
});
