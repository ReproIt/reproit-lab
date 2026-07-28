#!/usr/bin/env node

import { createHash } from 'node:crypto';
import { readdir, readFile, realpath, stat } from 'node:fs/promises';
import { dirname, relative, resolve } from 'node:path';
import {
  MAX_SELF_DOGFOOD_CASE_BYTES,
  selfDogfoodSummary,
  validateSelfDogfoodCase,
} from './self-dogfood.mjs';

const MAX_CASE_FILES = 256;

function sha256(bytes) {
  return `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
}

async function casePaths(inputPaths) {
  const paths = [];
  for (const inputPath of inputPaths) {
    const absolute = resolve(inputPath);
    const metadata = await stat(absolute);
    if (metadata.isFile()) {
      paths.push(absolute);
      continue;
    }
    if (!metadata.isDirectory()) {
      throw new Error(`${inputPath} is not a regular file or directory`);
    }
    const entries = await readdir(absolute, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.isFile() && entry.name.endsWith('.json')) {
        paths.push(resolve(absolute, entry.name));
      }
    }
  }
  paths.sort();
  if (paths.length === 0) throw new Error('no self-dogfood case files found');
  if (paths.length > MAX_CASE_FILES) {
    throw new Error(`self-dogfood validation is bounded to ${MAX_CASE_FILES} files`);
  }
  return paths;
}

async function loadCase(path) {
  const bytes = await readFile(path);
  if (bytes.length > MAX_SELF_DOGFOOD_CASE_BYTES) {
    throw new Error(`${path} exceeds the self-dogfood case byte limit`);
  }
  const campaign = JSON.parse(bytes.toString('utf8'));
  validateSelfDogfoodCase(campaign);
  return campaign;
}

async function verifyFileDigest(repositoryRoot, path, expectedSha256) {
  const absolute = resolve(repositoryRoot, path);
  const canonicalRoot = await realpath(repositoryRoot);
  const canonicalPath = await realpath(absolute);
  const escaped = relative(canonicalRoot, canonicalPath);
  if (
    escaped === '..'
    || escaped.startsWith('../')
    || resolve(canonicalRoot, escaped) !== canonicalPath
  ) {
    throw new Error(`${path} escapes the self-dogfood repository`);
  }
  const bytes = await readFile(canonicalPath);
  if (bytes.length > MAX_SELF_DOGFOOD_CASE_BYTES) {
    throw new Error(`${path} exceeds the self-dogfood evidence byte limit`);
  }
  const actualSha256 = sha256(bytes);
  if (actualSha256 !== expectedSha256) {
    throw new Error(`${path} digest is ${actualSha256}, expected ${expectedSha256}`);
  }
}

async function verifyDigests(casePath, campaign) {
  const repositoryRoot = resolve(dirname(casePath), '../..');
  const expected = new Map([[campaign.provider.path, campaign.provider.sha256]]);
  const add = (path, digest) => {
    const existing = expected.get(path);
    if (existing && existing !== digest) {
      throw new Error(`${path} is declared with conflicting digests`);
    }
    expected.set(path, digest);
  };
  for (const run of [...campaign.affectedRuns, ...campaign.fixedRuns]) {
    add(run.evidencePath, run.evidenceSha256);
  }
  for (const control of campaign.controls) {
    add(control.evidencePath, control.evidenceSha256);
  }
  if (campaign.guard) {
    add(campaign.guard.evidencePath, campaign.guard.evidenceSha256);
  }
  for (const [path, digest] of expected) {
    await verifyFileDigest(repositoryRoot, path, digest);
  }
  return expected.size;
}

async function validateFiles(inputPaths) {
  const paths = await casePaths(inputPaths);
  const summaries = [];
  for (const path of paths) {
    const campaign = await loadCase(path);
    const verifiedDigests = await verifyDigests(path, campaign);
    summaries.push({ path, ...selfDogfoodSummary(campaign), verifiedDigests });
  }
  process.stdout.write(`${JSON.stringify({ schemaVersion: 1, cases: summaries }, null, 2)}\n`);
}

async function main(argv) {
  const [command, ...inputPaths] = argv;
  if (command !== 'validate' || inputPaths.length === 0) {
    throw new Error('usage: self-dogfood-cli.mjs validate CASE_OR_DIRECTORY...');
  }
  await validateFiles(inputPaths);
}

main(process.argv.slice(2)).catch((error) => {
  process.stderr.write(`self-dogfood: ${error.message}\n`);
  process.exitCode = 1;
});
