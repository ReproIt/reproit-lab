#!/usr/bin/env node
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { validateTargetManifest } from './lab.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const VALID = new Set(['qualify', 'reject', 'defer']);
const ADAPTER_KEYS = ['setup', 'serve', 'readyUrl', 'target', 'workingDirectory', 'tier'];
const REVIEW_TAGS = new Set(['reviewed', 'qualified', 'reject', 'defer']);

function loadReviews(dir) {
  if (!existsSync(dir)) return [];
  const out = [];
  for (const file of readdirSync(dir).filter((f) => f.endsWith('.json')).sort()) {
    const body = JSON.parse(readFileSync(join(dir, file), 'utf8'));
    const entries = Array.isArray(body) ? body : body.reviews;
    if (!Array.isArray(entries)) throw new Error(`${file}: expected an array or {reviews:[]}`);
    for (const entry of entries) {
      if (!entry?.id || !VALID.has(entry.decision) || !entry.reason) throw new Error(`${file}: invalid review entry`);
      out.push({ ...entry, source: file });
    }
  }
  const seen = new Set();
  for (const r of out) {
    if (seen.has(r.id)) throw new Error(`duplicate review for ${r.id}`);
    seen.add(r.id);
  }
  return out.sort((a, b) => a.id.localeCompare(b.id));
}

function applyReviews(manifest, reviews) {
  const byId = new Map(manifest.targets.map((t) => [t.id, t]));
  const adapterTags = new Set(reviews.flatMap((review) => review.adapter?.tags || []));
  for (const review of reviews) {
    const target = byId.get(review.id);
    if (!target) throw new Error(`review references unknown target: ${review.id}`);
    for (const key of ADAPTER_KEYS) delete target[key];
    const previousAppliedTags = new Set(target.review?.appliedTags || []);
    target.tags = (target.tags || []).filter((tag) => !REVIEW_TAGS.has(tag) && !adapterTags.has(tag) && !previousAppliedTags.has(tag));
    target.enabled = false;
    target.review = {
      decision: review.decision,
      reason: review.reason,
      source: review.source,
      ...(review.adapter?.tags?.length ? { appliedTags: review.adapter.tags } : {}),
    };
    if (review.decision === 'qualify') {
      const adapter = review.adapter || {};
      if (target.platform === 'web' && (!adapter.serve || !adapter.readyUrl || !adapter.target)) {
        throw new Error(`${target.id}: qualified web target needs serve, readyUrl, and target`);
      }
      Object.assign(target, adapter);
      target.needsConfiguration = false;
      target.tags = [...new Set([...(target.tags || []), 'reviewed', 'qualified'])].sort();
    } else {
      target.needsConfiguration = true;
      target.tags = [...new Set([...(target.tags || []), 'reviewed', review.decision])].sort();
    }
  }
  validateTargetManifest(manifest);
  return manifest;
}

function writeSummary(manifest, reviews, reportDir) {
  mkdirSync(reportDir, { recursive: true });
  const counts = Object.fromEntries([...VALID].sort().map((d) => [d, reviews.filter((r) => r.decision === d).length]));
  const pending = manifest.targets.filter((t) => t.needsConfiguration && !t.review).length;
  const data = { schemaVersion: 1, counts, pending, reviews: reviews.map(({ id, decision, reason, source }) => ({ id, decision, reason, source })) };
  writeFileSync(join(reportDir, 'review.json'), JSON.stringify(data, null, 2) + '\n');
  const lines = ['# Candidate Review', '', `Qualified: ${counts.qualify}  Rejected: ${counts.reject}  Deferred: ${counts.defer}  Pending: ${pending}`, '', '| Target | Decision | Reason |', '|---|---|---|'];
  for (const r of reviews) lines.push(`| ${r.id} | ${r.decision} | ${r.reason.replace(/\|/g, '\\|')} |`);
  writeFileSync(join(reportDir, 'review.md'), lines.join('\n') + '\n');
}

function main(argv = process.argv.slice(2)) {
  const reviewsDir = resolve(ROOT, argv[0] || 'reviews');
  const targetsPath = resolve(ROOT, argv[1] || 'targets.json');
  const manifest = JSON.parse(readFileSync(targetsPath, 'utf8'));
  const reviews = loadReviews(reviewsDir);
  applyReviews(manifest, reviews);
  writeFileSync(targetsPath, JSON.stringify(manifest, null, 2) + '\n');
  writeSummary(manifest, reviews, join(ROOT, 'reports'));
  console.log(`applied ${reviews.length} reviews to ${targetsPath}`);
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  try { main(); } catch (error) { console.error(error?.stack || error); process.exitCode = 1; }
}

export { applyReviews, loadReviews, writeSummary };
