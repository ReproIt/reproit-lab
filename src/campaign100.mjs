#!/usr/bin/env node
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

const PLATFORM_QUOTAS = Object.freeze({
  web: 35,
  tui: 15,
  electron: 15,
  tauri: 15,
  flutter: 10,
  android: 5,
  winui: 5,
});

const DECISION_ORDER = Object.freeze({ qualify: 0, defer: 1, reject: 2, unreviewed: 3 });

function loadReviews(root = ROOT) {
  const paths = ['web.json', 'tui.json', 'desktop-mobile.json'];
  return paths.flatMap((name) => {
    const value = JSON.parse(readFileSync(join(root, 'reviews', name), 'utf8'));
    return Array.isArray(value) ? value : value.reviews;
  });
}

function buildCohort(manifest, reviews, quotas = PLATFORM_QUOTAS) {
  const reviewById = new Map(reviews.map((review) => [review.id, review]));
  const targets = [];
  for (const [platform, quota] of Object.entries(quotas)) {
    const candidates = manifest.targets
      .filter((target) => target.platform === platform)
      .sort((left, right) => {
        const leftDecision = reviewById.get(left.id)?.decision ?? 'unreviewed';
        const rightDecision = reviewById.get(right.id)?.decision ?? 'unreviewed';
        return DECISION_ORDER[leftDecision] - DECISION_ORDER[rightDecision]
          || right.starsAtSelection - left.starsAtSelection
          || left.id.localeCompare(right.id);
      });
    if (candidates.length < quota) {
      throw new Error(`${platform}: requested ${quota}, found ${candidates.length}`);
    }
    targets.push(...candidates.slice(0, quota));
  }

  return targets.map((target) => {
    const review = reviewById.get(target.id);
    const decision = review?.decision ?? 'unreviewed';
    const configured = !target.needsConfiguration && Boolean(target.target);
    let metadataStatus = decision;
    if (decision === 'qualify' && !configured) metadataStatus = 'blocked_configuration';
    const executionStatus = metadataStatus === 'qualify'
      ? 'ready_for_prepare'
      : 'not_eligible';
    return {
      id: target.id,
      platform: target.platform,
      repository: target.repository,
      revision: target.revision,
      starsAtSelection: target.starsAtSelection,
      license: target.license,
      metadataStatus,
      executionStatus,
      reviewReason: review?.reason ?? 'No completed safety review.',
    };
  });
}

function summarize(targets) {
  const countBy = (key) => Object.fromEntries(
    [...new Set(targets.map((target) => target[key]))]
      .sort()
      .map((value) => [value, targets.filter((target) => target[key] === value).length]),
  );
  return {
    selected: targets.length,
    byPlatform: countBy('platform'),
    byMetadataStatus: countBy('metadataStatus'),
    byExecutionStatus: countBy('executionStatus'),
  };
}

function applyPrepareResults(targets, labReport) {
  const resultById = new Map((labReport?.targets ?? []).map((result) => [result.id, result]));
  return targets.map((target) => {
    const result = resultById.get(target.id);
    if (!result || target.executionStatus !== 'ready_for_prepare') return target;
    if (result.status === 'prepared') {
      return {
        ...target,
        executionStatus: 'prepared',
        prepare: {
          status: 'prepared',
          setupCommands: result.setup.length,
          successfulCommands: result.setup.filter((step) => step.exitCode === 0).length,
        },
      };
    }
    if (result.status === 'setup_failure' || result.status === 'tool_failure') {
      return {
        ...target,
        executionStatus: result.status,
        prepare: { status: result.status, setup: result.setup ?? [] },
      };
    }
    return target;
  });
}

function mergePersistedState(targets, persistedCampaign) {
  const persistedById = new Map(
    (persistedCampaign?.targets ?? []).map((target) => [target.id, target]),
  );
  return targets.map((target) => {
    const persisted = persistedById.get(target.id);
    if (!persisted || persisted.revision !== target.revision) return target;
    if (persisted.executionStatus === 'blocked_known_defect') return target;
    return {
      ...target,
      executionStatus: persisted.executionStatus ?? target.executionStatus,
      ...(persisted.prepare ? { prepare: persisted.prepare } : {}),
      ...(persisted.smoke ? { smoke: persisted.smoke } : {}),
    };
  });
}

function smokeCoverageGaps(result, phase) {
  const gaps = [];
  if (!phase) gaps.push('missing_scan_phase');
  if (result.status === 'setup_failure') gaps.push('setup_failure');
  if (result.status === 'target_failure') gaps.push('target_failure');
  if (result.status === 'tool_failure' || phase?.status === 'tool_failure') {
    gaps.push('tool_failure');
  }
  if (result.status === 'incomplete' || phase?.status === 'incomplete') {
    gaps.push('incomplete_scan');
  }
  if (phase?.complete !== true) gaps.push('scan_not_complete');
  if (!Number.isInteger(phase?.screensScanned) || phase.screensScanned <= 0) {
    gaps.push('missing_screen_coverage');
  }
  if (!['VIOLATION', 'SATISFIED', 'ABSTAIN'].includes(phase?.evidence?.status)) {
    gaps.push('missing_evidence_outcome');
  }
  return [...new Set(gaps)];
}

function applySmokeResults(targets, labReport) {
  const resultById = new Map((labReport?.targets ?? []).map((result) => [result.id, result]));
  return targets.map((target) => {
    const result = resultById.get(target.id);
    if (!result) return target;
    if (target.metadataStatus !== 'qualify') return target;
    const phase = (result.phases ?? []).find((candidate) => candidate.kind === 'scan');
    const gaps = smokeCoverageGaps(result, phase);
    const resultStatus = result.status ?? 'tool_failure';
    let executionStatus = `smoke_${resultStatus}`;
    if (resultStatus === 'pass' && gaps.length) executionStatus = 'smoke_coverage_gap';
    if (resultStatus === 'pass' && !gaps.length) executionStatus = 'smoke_completed';
    return {
      ...target,
      executionStatus,
      smoke: {
        status: resultStatus,
        phaseStatus: phase?.status ?? 'missing',
        complete: phase?.complete === true,
        screensScanned: Number.isInteger(phase?.screensScanned)
          ? phase.screensScanned
          : null,
        issues: Number.isInteger(phase?.issues) ? phase.issues : null,
        evidence: {
          status: phase?.evidence?.status ?? 'unreported',
          counts: phase?.evidence?.counts ?? {
            VIOLATION: 0,
            SATISFIED: 0,
            ABSTAIN: 0,
          },
          source: phase?.evidence?.source ?? 'missing_evidence_outcome',
        },
        coverageGaps: gaps,
        ...(result.failure ? { failure: result.failure } : {}),
      },
    };
  });
}

function renderMarkdown(campaign) {
  const lines = [
    '# OSS 100-application campaign',
    '',
    `Generated: ${campaign.generatedDate}`,
    '',
    'This is a resumable qualification funnel. Metadata rejection and deferral are not scan',
    'results. Only reviewed, configured, healthy targets proceed to execution.',
    '',
    '## Counts',
    '',
    `- Selected: ${campaign.summary.selected}`,
    `- Metadata: ${JSON.stringify(campaign.summary.byMetadataStatus)}`,
    `- Execution: ${JSON.stringify(campaign.summary.byExecutionStatus)}`,
    '',
    '| Target | Platform | Metadata | Execution | Smoke |',
    '|---|---|---|---|---|',
  ];
  for (const target of campaign.targets) {
    lines.push(
      `| ${target.id} | ${target.platform} | ${target.metadataStatus} | `
      + `${target.executionStatus} | ${target.smoke?.status ?? '-'} |`,
    );
  }
  lines.push(
    '',
    '## Resume protocol',
    '',
    '1. Prepare only targets marked `ready_for_prepare`.',
    '2. Record setup failures separately and do not scan them.',
    '3. Smoke-scan prepared targets with one bounded scan phase.',
    '4. Treat missing structured results, zero useful coverage, readiness failure, or a known',
    '   error screen as incomplete or target failure, never as a clean application result.',
    '5. Run three fuzz seeds only after launch and coverage qualification.',
    '6. Keep upstream filing manual. This campaign never contacts maintainers.',
    '',
  );
  return lines.join('\n');
}

function createCampaign(root = ROOT) {
  const manifest = JSON.parse(readFileSync(join(root, 'targets.json'), 'utf8'));
  let targets = buildCohort(manifest, loadReviews(root));
  const campaignPath = join(root, 'reports', 'oss-100.json');
  try {
    const persisted = JSON.parse(readFileSync(campaignPath, 'utf8'));
    targets = mergePersistedState(targets, persisted);
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error;
  }
  const latestPath = join(root, 'reports', 'latest.json');
  try {
    const latest = JSON.parse(readFileSync(latestPath, 'utf8'));
    targets = applyPrepareResults(targets, latest);
    const hasScan = latest.targets?.some((result) =>
      result.phases?.some((phase) => phase.kind === 'scan'));
    if (hasScan) targets = applySmokeResults(targets, latest);
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error;
  }
  return {
    schemaVersion: 1,
    campaign: 'oss-100',
    generatedDate: new Date().toISOString().slice(0, 10),
    selectionPolicy: {
      quotas: PLATFORM_QUOTAS,
      ordering: 'qualified first, then deferred, rejected, and unreviewed; stars descending',
      immutableRevisions: true,
      maintainerContact: false,
    },
    summary: summarize(targets),
    targets,
  };
}

function main() {
  const campaign = createCampaign();
  const jsonPath = join(ROOT, 'reports', 'oss-100.json');
  const markdownPath = join(ROOT, 'reports', 'oss-100.md');
  writeFileSync(jsonPath, `${JSON.stringify(campaign, null, 2)}\n`);
  writeFileSync(markdownPath, renderMarkdown(campaign));
  console.log(`wrote ${campaign.targets.length} targets to ${jsonPath}`);
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) main();

export {
  PLATFORM_QUOTAS,
  applyPrepareResults,
  applySmokeResults,
  buildCohort,
  createCampaign,
  mergePersistedState,
  renderMarkdown,
  summarize,
};
