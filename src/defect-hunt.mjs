#!/usr/bin/env node

// Gate S2 step 1: find candidate defects, not candidate repositories.
//
// A promotion needs an exact affected revision and an exact fixed revision for
// a real third-party bug. `candidates.json` only lists repositories, so this
// tool turns a repository into candidate *defects* by finding merged
// bug-fixing pull requests that close a real issue, then reading the merge
// commit and its first parent as the fixed and affected revisions.
//
// It rejects the things that cannot become field evidence: dependency bumps,
// translation syncs, pure refactors, docs, and any PR with no closing issue.
// A candidate that survives here is still only a candidate; it must then build
// deterministically and reproduce natively before it can be selected.

import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { boundedExec, requireCleanExecution } from './bounded-exec.mjs';

const SOURCE_ROOT = dirname(fileURLToPath(import.meta.url));
const LAB_ROOT = resolve(SOURCE_ROOT, '..');
const CANDIDATES_PATH = resolve(LAB_ROOT, 'candidates.json');
const OUTPUT_PATH = resolve(LAB_ROOT, 'defect-candidates.json');
const GH_TIMEOUT_MS = 120_000;
const MAX_PRS_PER_REPO = 100;

// Titles that can never be field evidence for a UI target.
const REJECT_TITLE = [
  [/^(chore|docs|style|test|ci|build|refactor|perf)\b/i, 'not a bug fix'],
  [/\bdeps\b|dependenc|renovate|dependabot|bump /i, 'dependency bump'],
  [/translations? update|weblate|i18n sync/i, 'translation sync'],
  [/^revert\b/i, 'revert'],
  [/changelog|release notes|version bump/i, 'release chore'],
];

function sha256(text) {
  return `sha256:${createHash('sha256').update(text).digest('hex')}`;
}

async function gh(args, { allowFailure = false } = {}) {
  const execution = await boundedExec(['gh', ...args], {
    cwd: LAB_ROOT,
    timeoutMs: GH_TIMEOUT_MS,
    env: {
      HOME: process.env.HOME,
      PATH: process.env.PATH ?? '/usr/bin:/bin',
      GH_TOKEN: process.env.GH_TOKEN ?? '',
      NO_COLOR: '1',
    },
  });
  if (allowFailure && execution.exitCode !== 0) return null;
  requireCleanExecution(execution, `gh ${args[0]}`);
  return execution.stdout;
}

// One GraphQL round trip per repository: merged PRs with their merge commit,
// its first parent, and the issues they close.
const QUERY = `
query($owner: String!, $name: String!, $count: Int!) {
  repository(owner: $owner, name: $name) {
    licenseInfo { spdxId }
    defaultBranchRef { name }
    pullRequests(states: MERGED, first: $count, orderBy: {field: UPDATED_AT, direction: DESC}) {
      nodes {
        number
        title
        url
        mergedAt
        mergeCommit {
          oid
          parents(first: 2) { nodes { oid } }
        }
        closingIssuesReferences(first: 3) {
          nodes { number url title labels(first: 20) { nodes { name } } }
        }
      }
    }
  }
}`;

// A defect candidate must look like a bug fix, not merely "not a chore".
// Either the title is fix-shaped or the closing issue is labelled as a defect.
const FIX_TITLE = /^(fix|bugfix|hotfix)\b|^fix[(:]|\bfixes?\b|\bregression\b/i;
const BUG_LABEL = /^(bug|defect|regression|crash|type:\s*bug|kind\/bug|bug report)$/i;

export function classifyPullRequest(pullRequest) {
  const title = pullRequest.title ?? '';
  for (const [pattern, reason] of REJECT_TITLE) {
    if (pattern.test(title)) return { accepted: false, reason };
  }
  const issueNodes = pullRequest.closingIssuesReferences?.nodes ?? [];
  const labels = issueNodes.flatMap((issue) =>
    (issue.labels?.nodes ?? []).map((label) => label.name));
  if (!FIX_TITLE.test(title) && !labels.some((label) => BUG_LABEL.test(label))) {
    return { accepted: false, reason: 'not a bug fix: neither fix-shaped nor bug-labelled' };
  }
  const merge = pullRequest.mergeCommit;
  if (!merge?.oid) return { accepted: false, reason: 'no merge commit' };
  const parents = merge.parents?.nodes ?? [];
  if (parents.length === 0) return { accepted: false, reason: 'merge commit has no parent' };
  const issues = issueNodes;
  if (issues.length === 0) {
    return { accepted: false, reason: 'closes no issue, so it has no external authority' };
  }
  const issue = issues[0];
  return {
    accepted: true,
    fixedRevision: merge.oid,
    // First parent of the merge commit is the tree without the fix.
    affectedRevision: parents[0].oid,
    issueUrl: issue.url,
    issueTitle: issue.title,
    issueLabels: (issue.labels?.nodes ?? []).map((label) => label.name),
  };
}

export async function huntRepository(fullName, count = MAX_PRS_PER_REPO) {
  const [owner, name] = fullName.split('/');
  if (!owner || !name) throw new Error(`bad repository name: ${fullName}`);
  const raw = await gh(
    [
      'api', 'graphql',
      '-f', `query=${QUERY}`,
      '-F', `owner=${owner}`,
      '-F', `name=${name}`,
      '-F', `count=${count}`,
    ],
    { allowFailure: true },
  );
  if (raw === null) {
    return { repository: fullName, error: 'graphql query failed', candidates: [], rejected: [] };
  }
  const payload = JSON.parse(raw);
  const repository = payload.data?.repository;
  if (!repository) {
    return { repository: fullName, error: 'repository not visible', candidates: [], rejected: [] };
  }
  const candidates = [];
  const rejected = [];
  for (const pullRequest of repository.pullRequests?.nodes ?? []) {
    const verdict = classifyPullRequest(pullRequest);
    if (!verdict.accepted) {
      rejected.push({
        pullRequest: pullRequest.number,
        title: pullRequest.title,
        reason: verdict.reason,
      });
      continue;
    }
    candidates.push({
      id: `${name.toLowerCase()}-${pullRequest.number}`,
      repository: `https://github.com/${fullName}`,
      license: repository.licenseInfo?.spdxId ?? null,
      pullRequest: pullRequest.number,
      pullRequestUrl: pullRequest.url,
      title: pullRequest.title,
      mergedAt: pullRequest.mergedAt,
      issueUrl: verdict.issueUrl,
      issueTitle: verdict.issueTitle,
      issueLabels: verdict.issueLabels,
      affectedRevision: verdict.affectedRevision,
      fixedRevision: verdict.fixedRevision,
      qualification: 'unqualified',
    });
  }
  return {
    repository: fullName,
    license: repository.licenseInfo?.spdxId ?? null,
    defaultBranch: repository.defaultBranchRef?.name ?? null,
    error: null,
    candidates,
    rejected,
  };
}

async function repositoriesForPlatform(platform) {
  const listing = JSON.parse(await readFile(CANDIDATES_PATH, 'utf8'));
  return listing.candidates
    .filter((entry) => entry.platform === platform)
    .map((entry) => ({ fullName: entry.fullName, license: entry.license }));
}

async function main(argv) {
  const [platform, ...rest] = argv;
  if (!platform) throw new Error('usage: defect-hunt.mjs PLATFORM [--limit N]');
  const limitIndex = rest.indexOf('--limit');
  const limit = limitIndex === -1 ? MAX_PRS_PER_REPO : Number.parseInt(rest[limitIndex + 1], 10);
  const repositories = await repositoriesForPlatform(platform);
  const results = [];
  for (const { fullName } of repositories) {
    const result = await huntRepository(fullName, limit);
    results.push(result);
    process.stderr.write(
      `${fullName}: ${result.candidates.length} candidate(s), `
      + `${result.rejected.length} rejected${result.error ? ` (${result.error})` : ''}\n`,
    );
  }
  const all = results.flatMap((result) => result.candidates);
  const report = {
    schemaVersion: 1,
    platform,
    repositoriesScanned: results.length,
    candidateCount: all.length,
    candidates: all,
    perRepository: results.map((result) => ({
      repository: result.repository,
      license: result.license ?? null,
      error: result.error,
      candidates: result.candidates.length,
      rejected: result.rejected.length,
    })),
  };
  report.digest = sha256(JSON.stringify(report.candidates));
  const output = OUTPUT_PATH.replace('.json', `-${platform}.json`);
  await mkdir(dirname(output), { recursive: true });
  await writeFile(output, `${JSON.stringify(report, null, 2)}\n`, { mode: 0o644 });
  process.stdout.write(`${JSON.stringify({
    platform,
    repositoriesScanned: report.repositoriesScanned,
    candidateCount: report.candidateCount,
    output,
  }, null, 2)}\n`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch((error) => {
    process.stderr.write(`defect hunt: ${error.message}\n`);
    process.exitCode = 1;
  });
}
