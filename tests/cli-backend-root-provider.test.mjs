import assert from 'node:assert/strict';
import test from 'node:test';
import {
  classifyDoctorOutput,
  providerDefinition,
} from '../self-dogfood/providers/cli-backend-root.mjs';

function execution(document, overrides = {}) {
  return {
    exitCode: 0,
    signal: null,
    timedOut: false,
    stdout: JSON.stringify(document),
    stderr: '',
    stdoutTruncated: false,
    stderrTruncated: false,
    error: null,
    cleanupAttempted: true,
    cleanupPassed: true,
    ...overrides,
  };
}

function doctor(configDetail) {
  return {
    checks: [
      {
        name: 'config',
        ok: true,
        required: true,
        detail: configDetail,
        fix: null,
      },
      {
        name: 'schema',
        ok: true,
        required: true,
        detail: 'openapi.yaml (1 operation(s))',
        fix: null,
      },
    ],
    command: 'doctor',
    ok: true,
    repairs: [],
  };
}

test('blank backend root is the exact historical failure identity', () => {
  const result = classifyDoctorOutput(
    execution(doctor('backend project root ')),
    '/tmp/fixture',
  );
  assert.equal(result.verdict, 'reproduced');
  assert.equal(result.identity, providerDefinition.identity);
  assert.equal(result.observationReached, true);
  assert.equal(result.controlsPassed, true);
});

test('the canonical fixture root is a reached non-reproduction', () => {
  const result = classifyDoctorOutput(
    execution(doctor('backend project root /tmp/fixture')),
    '/tmp/fixture',
  );
  assert.equal(result.verdict, 'not-reproduced');
  assert.equal(result.identity, null);
  assert.equal(result.observationReached, true);
  assert.equal(result.controlsPassed, true);
});

test('a different root is not mistaken for the historical identity', () => {
  const result = classifyDoctorOutput(
    execution(doctor('backend project root /tmp/other')),
    '/tmp/fixture',
  );
  assert.equal(result.verdict, 'different-failure');
  assert.equal(result.identity, null);
  assert.equal(result.observationReached, true);
});

test('truncated output is infrastructure failure, not a product verdict', () => {
  const result = classifyDoctorOutput(
    execution(doctor('backend project root '), { stdoutTruncated: true }),
    '/tmp/fixture',
  );
  assert.equal(result.verdict, 'infrastructure-failed');
  assert.equal(result.observationReached, false);
});
