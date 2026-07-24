#!/usr/bin/env node
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const API = 'https://api.github.com';
const SEARCHES = Object.freeze([
  { framework: 'react', platform: 'web', query: 'topic:react stars:>=1000' },
  { framework: 'vue', platform: 'web', query: 'topic:vue stars:>=1000' },
  { framework: 'svelte', platform: 'web', query: 'topic:svelte stars:>=1000' },
  { framework: 'electron', platform: 'electron', query: 'topic:electron stars:>=1000' },
  { framework: 'tauri', platform: 'tauri', query: 'topic:tauri stars:>=1000' },
  { framework: 'flutter', platform: 'flutter', query: 'topic:flutter stars:>=1000' },
  { framework: 'android', platform: 'android', query: 'topic:android-app stars:>=1000' },
  { framework: 'tui', platform: 'tui', query: 'topic:tui stars:>=1000' },
  { framework: 'winui', platform: 'winui', query: 'topic:winui stars:>=1000' },
]);

const option = (argv, name, fallback = null) => {
  const i = argv.indexOf(name);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : fallback;
};
const slug = (value) => value.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const apiHeaders = (token) => ({
  Accept: 'application/vnd.github+json', 'User-Agent': 'reproit-lab-discovery', 'X-GitHub-Api-Version': '2022-11-28',
  ...(token ? { Authorization: `Bearer ${token}` } : {}),
});

async function githubJson(url, { fetchImpl = fetch, token = '', sleep = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  const response = await fetchImpl(url, { headers: apiHeaders(token) });
  const remaining = Number(response.headers.get('x-ratelimit-remaining'));
  const reset = Number(response.headers.get('x-ratelimit-reset'));
  if (!response.ok) {
    const body = await response.text();
    if ((response.status === 403 || response.status === 429) && remaining === 0) {
      const wait = Number.isFinite(reset) ? Math.max(0, reset - Math.floor(Date.now() / 1000)) : null;
      throw new Error(`GitHub API rate limit exhausted${wait == null ? '' : `; resets in ${wait}s`}`);
    }
    throw new Error(`GitHub API ${response.status}: ${body.slice(0, 300)}`);
  }
  if (Number.isFinite(remaining) && remaining > 0 && remaining <= 2) await sleep(1000);
  return response.json();
}

function eligibleRepository(repo, minStars) {
  return !repo.archived && !repo.fork && repo.stargazers_count >= minStars &&
    Boolean(repo.license?.spdx_id && repo.license.spdx_id !== 'NOASSERTION') &&
    /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo.full_name || '');
}

async function discover({ fetchImpl = fetch, token = '', minStars = 1000, perSearch = 10, searches = SEARCHES, sleep } = {}) {
  const found = new Map();
  for (const search of searches) {
    const query = `${search.query} archived:false fork:false`;
    const url = `${API}/search/repositories?q=${encodeURIComponent(query)}&sort=stars&order=desc&per_page=${Math.min(100, perSearch)}`;
    const result = await githubJson(url, { fetchImpl, token, sleep });
    for (const repo of result.items || []) {
      const key = (repo.full_name || '').toLowerCase();
      if (!eligibleRepository(repo, minStars) || found.has(key)) continue;
      const commit = await githubJson(`${API}/repos/${repo.full_name}/commits/${encodeURIComponent(repo.default_branch)}`, { fetchImpl, token, sleep });
      if (!/^[0-9a-f]{40}$/.test(commit.sha || '')) throw new Error(`${repo.full_name}: GitHub returned an invalid commit SHA`);
      found.set(key, {
        id: `${slug(repo.name)}-${search.platform}`, fullName: repo.full_name,
        repository: `https://github.com/${repo.full_name}.git`, revision: commit.sha,
        defaultBranch: repo.default_branch, starsAtSelection: repo.stargazers_count,
        license: repo.license.spdx_id, platform: search.platform, framework: search.framework,
        language: repo.language || null, homepage: repo.homepage || null, description: repo.description || null,
      });
    }
  }
  return { schemaVersion: 1, candidates: [...found.values()].sort((a, b) => b.starsAtSelection - a.starsAtSelection || a.fullName.localeCompare(b.fullName)) };
}

function validateCandidates(data) {
  if (data?.schemaVersion !== 1 || !Array.isArray(data.candidates)) throw new Error('unsupported candidates schema');
  const repositories = new Set();
  for (const candidate of data.candidates) {
    if (!/^[a-z0-9][a-z0-9-]+$/.test(candidate.id)) throw new Error(`invalid candidate id: ${candidate.id}`);
    if (!/^https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\.git$/.test(candidate.repository)) throw new Error(`${candidate.id}: invalid repository`);
    if (!/^[0-9a-f]{40}$/.test(candidate.revision)) throw new Error(`${candidate.id}: revision must be a full SHA`);
    if (!(candidate.starsAtSelection >= 1000) || !candidate.license) throw new Error(`${candidate.id}: popularity and license are required`);
    const key = candidate.repository.toLowerCase();
    if (repositories.has(key)) throw new Error(`${candidate.id}: duplicate repository`);
    repositories.add(key);
  }
}

function importCandidates(manifest, candidateData) {
  validateCandidates(candidateData);
  const repositories = new Set(manifest.targets.map((t) => t.repository.toLowerCase()));
  const ids = new Set(manifest.targets.map((t) => t.id));
  const imported = [];
  for (const candidate of candidateData.candidates) {
    if (repositories.has(candidate.repository.toLowerCase())) continue;
    let id = candidate.id;
    for (let suffix = 2; ids.has(id); suffix += 1) id = `${candidate.id}-${suffix}`;
    const target = {
      id, tier: 'candidate', enabled: false, needsConfiguration: true, platform: candidate.platform,
      repository: candidate.repository, revision: candidate.revision, starsAtSelection: candidate.starsAtSelection,
      license: candidate.license,
      tags: [...new Set(['discovered', candidate.framework, candidate.language?.toLowerCase()].filter(Boolean))].sort(),
      discovery: { fullName: candidate.fullName, defaultBranch: candidate.defaultBranch },
    };
    manifest.targets.push(target); imported.push(target); ids.add(id); repositories.add(candidate.repository.toLowerCase());
  }
  manifest.targets.sort((a, b) => a.id.localeCompare(b.id));
  return imported;
}

async function main(argv = process.argv.slice(2)) {
  const usage = 'usage: discovery.mjs discover [--min-stars 1000] [--per-search 10] [--output candidates.json] | import [--input candidates.json] [--targets targets.json]';
  if (argv.includes('--help') || argv.includes('-h')) {
    console.log(usage);
    return;
  }
  const command = argv[0] || 'discover';
  if (command === 'discover') {
    const output = resolve(option(argv, '--output', 'candidates.json'));
    const minStars = Number(option(argv, '--min-stars', '1000'));
    const perSearch = Number(option(argv, '--per-search', '10'));
    if (!Number.isInteger(minStars) || minStars < 1000 || !Number.isInteger(perSearch) || perSearch < 1 || perSearch > 100) throw new Error('invalid discovery limits');
    const data = await discover({ token: process.env.GITHUB_TOKEN || '', minStars, perSearch });
    writeFileSync(output, JSON.stringify(data, null, 2) + '\n');
    console.log(`wrote ${data.candidates.length} disabled candidates to ${output}`);
  } else if (command === 'import') {
    const input = resolve(option(argv, '--input', 'candidates.json'));
    const targetPath = resolve(option(argv, '--targets', 'targets.json'));
    const data = JSON.parse(readFileSync(input, 'utf8'));
    const manifest = JSON.parse(readFileSync(targetPath, 'utf8'));
    const imported = importCandidates(manifest, data);
    const { validateTargetManifest } = await import('./lab.mjs');
    validateTargetManifest(manifest);
    writeFileSync(targetPath, JSON.stringify(manifest, null, 2) + '\n');
    console.log(`imported ${imported.length} disabled targets into ${targetPath}`);
  } else throw new Error(usage);
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) main().catch((error) => { console.error(error?.stack || error); process.exitCode = 1; });
export { SEARCHES, discover, eligibleRepository, githubJson, importCandidates, validateCandidates };
