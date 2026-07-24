import test from 'node:test';
import assert from 'node:assert/strict';
import { discover, githubJson, importCandidates, validateCandidates } from '../src/discovery.mjs';
import { validateTargetManifest } from '../src/lab.mjs';

const sha = '0123456789abcdef0123456789abcdef01234567';
const response = (body, { status = 200, remaining = '50' } = {}) => new Response(
  typeof body === 'string' ? body : JSON.stringify(body),
  { status, headers: { 'content-type': 'application/json', 'x-ratelimit-remaining': remaining, 'x-ratelimit-reset': '4102444800' } },
);

test('discovery filters unsafe repositories, pins commits, and sorts deterministically', async () => {
  const repos = [
    { name: 'small', full_name: 'x/small', stargazers_count: 999, archived: false, fork: false, license: { spdx_id: 'MIT' }, default_branch: 'main' },
    { name: 'Beta', full_name: 'org/Beta', stargazers_count: 2000, archived: false, fork: false, license: { spdx_id: 'Apache-2.0' }, default_branch: 'trunk', language: 'TypeScript' },
    { name: 'alpha', full_name: 'org/alpha', stargazers_count: 3000, archived: false, fork: false, license: { spdx_id: 'MIT' }, default_branch: 'main', language: 'JavaScript' },
    { name: 'fork', full_name: 'x/fork', stargazers_count: 9000, archived: false, fork: true, license: { spdx_id: 'MIT' }, default_branch: 'main' },
  ];
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(url);
    if (url.includes('/search/')) return response({ items: repos });
    return response({ sha });
  };
  const data = await discover({ fetchImpl, searches: [{ framework: 'react', platform: 'web', query: 'topic:react stars:>=1000' }], perSearch: 10 });
  assert.deepEqual(data.candidates.map((c) => c.fullName), ['org/alpha', 'org/Beta']);
  assert.equal(data.candidates[0].revision, sha);
  assert.equal(calls.filter((url) => url.includes('/commits/')).length, 2);
  assert.match(calls[0], /archived%3Afalse/);
});

test('candidate import is disabled, validated, idempotent, and resolves id collisions', () => {
  const candidate = {
    id: 'demo-web', fullName: 'org/demo', repository: 'https://github.com/org/demo.git', revision: sha,
    defaultBranch: 'main', starsAtSelection: 5000, license: 'MIT', platform: 'web', framework: 'react', language: 'TypeScript',
  };
  const candidates = { schemaVersion: 1, candidates: [candidate] };
  validateCandidates(candidates);
  const manifest = { schemaVersion: 1, defaults: {}, targets: [{
    id: 'demo-web', enabled: false, platform: 'tui', repository: 'https://github.com/other/demo.git', revision: sha,
    starsAtSelection: 1000, license: 'MIT', tags: [],
  }] };
  const imported = importCandidates(manifest, candidates);
  assert.equal(imported[0].id, 'demo-web-2');
  assert.equal(imported[0].enabled, false);
  assert.equal(imported[0].needsConfiguration, true);
  assert.equal(importCandidates(manifest, candidates).length, 0);
  assert.doesNotThrow(() => validateTargetManifest(manifest));
  manifest.targets[1].enabled = true;
  assert.throws(() => validateTargetManifest(manifest), /unconfigured targets cannot be enabled/);
});

test('candidate validation rejects mutable revisions and duplicate repositories', () => {
  const base = { id: 'demo-web', repository: 'https://github.com/org/demo.git', revision: sha, starsAtSelection: 1000, license: 'MIT' };
  assert.throws(() => validateCandidates({ schemaVersion: 1, candidates: [{ ...base, revision: 'main' }] }), /full SHA/);
  assert.throws(() => validateCandidates({ schemaVersion: 1, candidates: [base, { ...base, id: 'other-web' }] }), /duplicate repository/);
});

test('GitHub rate exhaustion fails clearly without retrying indefinitely', async () => {
  const fetchImpl = async () => response({ message: 'rate limited' }, { status: 403, remaining: '0' });
  await assert.rejects(githubJson('https://api.github.com/search/repositories', { fetchImpl }), /rate limit exhausted/);
});
