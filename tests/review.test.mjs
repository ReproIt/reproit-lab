import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { applyReviews, loadReviews, writeSummary } from '../src/review.mjs';

const sha = '0123456789abcdef0123456789abcdef01234567';
const target = (id, platform = 'web') => ({
  id,
  tier: 'candidate',
  enabled: false,
  needsConfiguration: true,
  platform,
  repository: `https://github.com/example/${id}.git`,
  revision: sha,
  starsAtSelection: 5000,
  license: 'MIT',
  tags: ['discovered'],
});

test('reviews qualify runnable targets and retain rejected targets as disabled candidates', () => {
  const manifest = { schemaVersion: 1, defaults: {}, targets: [target('site'), target('tool', 'tui')] };
  applyReviews(manifest, [
    {
      id: 'site', decision: 'qualify', reason: 'self-contained demo', source: 'web.json',
      adapter: { setup: ['npm ci'], serve: 'npm run dev', readyUrl: 'http://127.0.0.1:4173/', target: 'http://127.0.0.1:4173/' },
    },
    { id: 'tool', decision: 'reject', reason: 'library only', source: 'tui.json' },
  ]);
  assert.equal(manifest.targets[0].needsConfiguration, false);
  assert.equal(manifest.targets[0].enabled, false);
  assert.equal(manifest.targets[0].serve, 'npm run dev');
  assert.deepEqual(manifest.targets[0].tags, ['discovered', 'qualified', 'reviewed']);
  assert.equal(manifest.targets[1].needsConfiguration, true);
  assert.equal(manifest.targets[1].review.decision, 'reject');
});

test('qualified web reviews require a complete loopback adapter', () => {
  const manifest = { schemaVersion: 1, defaults: {}, targets: [target('site')] };
  assert.throws(
    () => applyReviews(manifest, [{ id: 'site', decision: 'qualify', reason: 'app', source: 'web.json', adapter: { serve: 'npm start' } }]),
    /needs serve, readyUrl, and target/,
  );
});

test('re-review removes stale qualified adapter fields and tags', () => {
  const manifest = { schemaVersion: 1, defaults: {}, targets: [{
    ...target('site'), needsConfiguration: false, tier: 'A', setup: ['npm ci'], serve: 'npm start',
    readyUrl: 'http://127.0.0.1:3000/', target: 'http://127.0.0.1:3000/',
    tags: ['discovered', 'qualified', 'reviewed'],
  }] };
  applyReviews(manifest, [{ id: 'site', decision: 'defer', reason: 'needs isolation', source: 'web.json' }]);
  assert.equal(manifest.targets[0].needsConfiguration, true);
  assert.equal(manifest.targets[0].serve, undefined);
  assert.equal(manifest.targets[0].target, undefined);
  assert.deepEqual(manifest.targets[0].tags, ['defer', 'discovered', 'reviewed']);
});

test('review loading is deterministic and rejects duplicate decisions', () => {
  const dir = mkdtempSync(join(tmpdir(), 'reproit-reviews-'));
  writeFileSync(join(dir, 'b.json'), JSON.stringify([{ id: 'z', decision: 'defer', reason: 'heavy' }]));
  writeFileSync(join(dir, 'a.json'), JSON.stringify({ reviews: [{ id: 'a', decision: 'reject', reason: 'docs' }] }));
  assert.deepEqual(loadReviews(dir).map((r) => r.id), ['a', 'z']);
  writeFileSync(join(dir, 'c.json'), JSON.stringify([{ id: 'a', decision: 'qualify', reason: 'duplicate' }]));
  assert.throws(() => loadReviews(dir), /duplicate review for a/);
});

test('summary records counts and pending candidates', () => {
  const dir = mkdtempSync(join(tmpdir(), 'reproit-summary-'));
  mkdirSync(join(dir, 'reports'));
  const manifest = { targets: [target('pending'), { ...target('reviewed'), review: { decision: 'reject' } }] };
  const reviews = [{ id: 'reviewed', decision: 'reject', reason: 'not an app', source: 'web.json' }];
  writeSummary(manifest, reviews, join(dir, 'reports'));
  const report = JSON.parse(readFileSync(join(dir, 'reports', 'review.json'), 'utf8'));
  assert.deepEqual(report.counts, { defer: 0, qualify: 0, reject: 1 });
  assert.equal(report.pending, 1);
});
