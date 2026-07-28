import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildRecallFunnel,
  recallFunnelFromTargets,
} from '../src/recall-funnel.mjs';

test('recall funnel reports and prioritizes the largest measured drop-off', () => {
  const funnel = buildRecallFunnel({
    observed: 100,
    captured: 80,
    eligible: 70,
    executed: 40,
    exact: 35,
    minimized: 30,
    fixed: 20,
    guarded: 20,
  });
  assert.deepEqual(funnel.largestDropoff, {
    stage: 'executed',
    dropped: 30,
    reason: 'recall_drop_executed',
  });
  assert.equal(funnel.stages[1].fromPrevious, 0.8);
});

test('recall funnel rejects impossible stage growth', () => {
  assert.throws(() => buildRecallFunnel({
    observed: 1,
    captured: 2,
    eligible: 0,
    executed: 0,
    exact: 0,
    minimized: 0,
    fixed: 0,
    guarded: 0,
  }), /captured cannot exceed observed/);
});

test('target reports are filtered cumulatively through all eight stages', () => {
  const gates = {
    violation: true,
    deterministicAffectedReplay: true,
    affectedExecutionReached: true,
    exactAffectedIdentity: true,
    minimized: true,
    deterministicFixedNegativeControl: true,
    fixedExecutionReached: true,
  };
  const funnel = recallFunnelFromTargets([{
    phases: [{ evidence: { counts: { VIOLATION: 1 } } }],
    promotions: [{ status: 'promotion_ready', gates }],
  }]);
  assert.deepEqual(funnel.stages.map((stage) => stage.count), [1, 1, 1, 1, 1, 1, 1, 1]);
});
