import assert from 'node:assert/strict';
import test from 'node:test';
import {
  selfDogfoodSummary,
  validateSelfDogfoodCase,
} from '../src/self-dogfood.mjs';

const CONTROLLER_REVISION = '1'.repeat(40);
const AFFECTED_REVISION = '2'.repeat(40);
const FIXED_REVISION = '3'.repeat(40);
const CONTROLLER_SHA = `sha256:${'a'.repeat(64)}`;
const AFFECTED_SHA = `sha256:${'b'.repeat(64)}`;
const FIXED_SHA = `sha256:${'c'.repeat(64)}`;
const PROVIDER_SHA = `sha256:${'d'.repeat(64)}`;

function run(ordinal, subject, verdict, identity) {
  return {
    ordinal,
    runId: `${subject.revision.slice(0, 8)}-${ordinal}`,
    controllerRevision: CONTROLLER_REVISION,
    controllerSha256: CONTROLLER_SHA,
    providerSha256: PROVIDER_SHA,
    subjectRevision: subject.revision,
    subjectSha256: subject.sha256,
    verdict,
    observationReached: true,
    identity,
    evidencePath: `artifacts/self-dogfood/run-${ordinal}.json`,
    evidenceSha256: `sha256:${String(ordinal).repeat(64)}`,
    cleanupAttempted: true,
    cleanupPassed: true,
  };
}

function selfDogfoodCase(status = 'draft') {
  const affected = {
    repository: 'https://github.com/ReproIt/reproit',
    revision: AFFECTED_REVISION,
    sha256: AFFECTED_SHA,
  };
  const fixed = {
    repository: 'https://github.com/ReproIt/reproit',
    revision: FIXED_REVISION,
    sha256: FIXED_SHA,
  };
  const campaign = {
    schemaVersion: 1,
    id: 'dog_cli_backend_root',
    status,
    attempts: 3,
    controller: {
      repository: 'https://github.com/ReproIt/reproit',
      revision: CONTROLLER_REVISION,
      sha256: CONTROLLER_SHA,
    },
    subject: { affected, fixed },
    authority: {
      kind: 'regression-test',
      reference: 'crates/reproit/src/workflows/doctor.rs',
      summary: 'doctor must print a non-empty absolute backend project root',
    },
    expected: {
      identity: 'doctor:blank-backend-project-root',
      observationPoint: 'doctor/backend-project-root',
    },
    provider: {
      id: 'cli-backend-root',
      path: 'self-dogfood/providers/cli-backend-root.mjs',
      sha256: PROVIDER_SHA,
    },
    blocker: null,
    affectedRuns: [],
    fixedRuns: [],
    controls: [],
    guard: null,
  };
  if (['reproduced', 'fixed', 'guarded'].includes(status)) {
    campaign.affectedRuns = [1, 2, 3].map((ordinal) =>
      run(ordinal, affected, 'reproduced', campaign.expected.identity));
  }
  if (['fixed', 'guarded'].includes(status)) {
    campaign.fixedRuns = [1, 2, 3].map((ordinal) =>
      run(ordinal, fixed, 'not-reproduced', null));
    campaign.controls = [{
      name: 'doctor-reaches-backend-checks',
      passed: true,
      evidencePath: 'artifacts/self-dogfood/control.json',
      evidenceSha256: `sha256:${'e'.repeat(64)}`,
    }];
  }
  if (status === 'guarded') {
    campaign.guard = {
      id: 'rep_123456789abc',
      path: '.reproit/repros/123456789abc',
      repository: 'https://github.com/ReproIt/reproit',
      status: 'required',
      evidencePath: 'artifacts/self-dogfood/guard.json',
      evidenceSha256: `sha256:${'f'.repeat(64)}`,
    };
  }
  return campaign;
}

test('draft case validates without claiming execution evidence', () => {
  assert.equal(validateSelfDogfoodCase(selfDogfoodCase()).status, 'draft');
});

test('guarded case requires exact affected, fixed, control, and guard evidence', () => {
  const campaign = selfDogfoodCase('guarded');
  assert.deepEqual(selfDogfoodSummary(campaign), {
    id: 'dog_cli_backend_root',
    status: 'guarded',
    affectedRuns: 3,
    fixedRuns: 3,
    controls: 1,
    guarded: true,
  });
});

test('controller cannot be the same artifact as either subject', () => {
  const campaign = selfDogfoodCase();
  campaign.controller.sha256 = campaign.subject.fixed.sha256;
  assert.throws(
    () => validateSelfDogfoodCase(campaign),
    /controller artifact must differ/,
  );
});

test('affected proof cannot use a similar or different identity', () => {
  const campaign = selfDogfoodCase('reproduced');
  campaign.affectedRuns[1].identity = 'doctor:some-other-failure';
  assert.throws(
    () => validateSelfDogfoodCase(campaign),
    /every affected run must reproduce the exact identity/,
  );
});

test('fixed proof must reach the observation point', () => {
  const campaign = selfDogfoodCase('fixed');
  campaign.fixedRuns[0].observationReached = false;
  assert.throws(
    () => validateSelfDogfoodCase(campaign),
    /every fixed run must reach the observation cleanly/,
  );
});

test('blocked cases require a typed blocker', () => {
  const campaign = selfDogfoodCase('blocked');
  assert.throws(() => validateSelfDogfoodCase(campaign), /blocker must be an object/);
  campaign.blocker = {
    code: 'unsupported-capability',
    detail: 'requires unavailable hardware',
  };
  assert.equal(validateSelfDogfoodCase(campaign).status, 'blocked');
});

test('unknown fields are rejected', () => {
  const campaign = selfDogfoodCase();
  campaign.controller.command = ['cargo', 'run'];
  assert.throws(
    () => validateSelfDogfoodCase(campaign),
    /controller keys must equal/,
  );
});

test('evidence paths cannot escape the repository', () => {
  const campaign = selfDogfoodCase('reproduced');
  campaign.affectedRuns[0].evidencePath = '../outside.json';
  assert.throws(
    () => validateSelfDogfoodCase(campaign),
    /must be a normalized relative path/,
  );
});
