import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyPrepareResults,
  applySmokeResults,
  buildCohort,
  createCampaign,
} from '../src/campaign100.mjs';

test('the checked-in inventory yields an exact bounded 100-target cohort', () => {
  const campaign = createCampaign();
  assert.equal(campaign.targets.length, 100);
  assert.deepEqual(campaign.summary.byPlatform, {
    android: 5,
    electron: 15,
    flutter: 10,
    tauri: 15,
    tui: 15,
    web: 35,
    winui: 5,
  });
  assert.equal(campaign.summary.byMetadataStatus.qualify, 10);
  const eligibleStatuses = new Set([
    'ready_for_prepare',
    'prepared',
    'smoke_completed',
    'smoke_coverage_gap',
    'smoke_finding_candidate',
    'smoke_target_bug_candidate',
    'smoke_setup_failure',
    'smoke_target_failure',
    'smoke_tool_failure',
    'smoke_incomplete',
  ]);
  const eligible = campaign.targets.filter((target) =>
    target.metadataStatus === 'qualify');
  assert.equal(eligible.length, 10);
  assert.ok(eligible.every((target) => eligibleStatuses.has(target.executionStatus)));
  const summarizedEligible = Object.entries(campaign.summary.byExecutionStatus)
    .filter(([status]) => eligibleStatuses.has(status))
    .reduce((sum, [, count]) => sum + count, 0);
  assert.equal(summarizedEligible, 10);
  for (const target of eligible.filter((candidate) =>
    candidate.executionStatus === 'smoke_completed')) {
    assert.equal(target.smoke.status, 'pass');
    assert.equal(target.smoke.complete, true);
    assert.ok(target.smoke.screensScanned > 0);
    assert.deepEqual(target.smoke.coverageGaps, []);
  }
  for (const target of eligible.filter((candidate) =>
    candidate.executionStatus.endsWith('_failure'))) {
    assert.notEqual(target.smoke.status, 'pass');
    assert.ok(target.smoke.coverageGaps.length > 0);
  }
});

test('scan results preserve exact evidence and fail closed on coverage gaps', () => {
  const targets = [
    { id: 'healthy', revision: 'a', metadataStatus: 'qualify', executionStatus: 'prepared' },
    { id: 'unknown', revision: 'b', metadataStatus: 'qualify', executionStatus: 'prepared' },
    { id: 'broken', revision: 'c', metadataStatus: 'qualify', executionStatus: 'prepared' },
    { id: 'setup', revision: 'd', metadataStatus: 'qualify', executionStatus: 'prepared' },
  ];
  const report = {
    targets: [
      {
        id: 'healthy', status: 'pass', phases: [{
          kind: 'scan', status: 'pass', complete: true, screensScanned: 4, issues: 0,
          evidence: {
            status: 'SATISFIED',
            counts: { VIOLATION: 0, SATISFIED: 2, ABSTAIN: 0 },
            source: 'explicit_outcome',
          },
        }],
      },
      {
        id: 'unknown', status: 'pass', phases: [{
          kind: 'scan', status: 'pass', complete: true, screensScanned: 2, issues: 0,
          evidence: {
            status: 'unreported',
            counts: { VIOLATION: 0, SATISFIED: 0, ABSTAIN: 0 },
            source: 'missing_evidence_outcome',
          },
        }],
      },
      {
        id: 'broken', status: 'tool_failure', failure: { kind: 'tool' }, phases: [{
          kind: 'scan', status: 'tool_failure', complete: false, screensScanned: null,
          issues: null,
          evidence: {
            status: 'unreported',
            counts: { VIOLATION: 0, SATISFIED: 0, ABSTAIN: 0 },
          },
        }],
      },
      {
        id: 'setup', status: 'setup_failure', failure: { kind: 'setup' }, phases: [],
      },
    ],
  };
  const updated = applySmokeResults(targets, report);
  assert.equal(updated[0].executionStatus, 'smoke_completed');
  assert.equal(updated[0].smoke.evidence.counts.SATISFIED, 2);
  assert.deepEqual(updated[0].smoke.coverageGaps, []);
  assert.equal(updated[1].executionStatus, 'smoke_coverage_gap');
  assert.deepEqual(updated[1].smoke.coverageGaps, ['missing_evidence_outcome']);
  assert.equal(updated[2].executionStatus, 'smoke_tool_failure');
  assert.ok(updated[2].smoke.coverageGaps.includes('tool_failure'));
  assert.ok(updated[2].smoke.coverageGaps.includes('scan_not_complete'));
  assert.equal(updated[3].executionStatus, 'smoke_setup_failure');
  assert.ok(updated[3].smoke.coverageGaps.includes('missing_scan_phase'));
  assert.ok(updated[3].smoke.coverageGaps.includes('setup_failure'));
});

test('prepare results advance only eligible targets and preserve setup evidence', () => {
  const targets = [
    { id: 'ready', executionStatus: 'ready_for_prepare' },
    { id: 'blocked', executionStatus: 'blocked_known_defect' },
  ];
  const report = {
    targets: [
      { id: 'ready', status: 'prepared', setup: [{ exitCode: 0 }] },
      { id: 'blocked', status: 'prepared', setup: [{ exitCode: 0 }] },
    ],
  };
  const updated = applyPrepareResults(targets, report);
  assert.deepEqual(updated[0].prepare, {
    status: 'prepared', setupCommands: 1, successfulCommands: 1,
  });
  assert.equal(updated[0].executionStatus, 'prepared');
  assert.equal(updated[1].executionStatus, 'blocked_known_defect');
});

test('cohort construction refuses an undersized platform inventory', () => {
  const manifest = {
    targets: [{
      id: 'one-web', platform: 'web', starsAtSelection: 1000,
      needsConfiguration: false, target: 'http://127.0.0.1/',
    }],
  };
  assert.throws(() => buildCohort(manifest, [], { web: 2 }), /requested 2, found 1/);
});
