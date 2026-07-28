import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const LAB_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const RECORD = resolve(
  LAB_ROOT,
  '../reproit-cli/validation/field/qualification/infrastructure.json',
);
const PREVIEW_TARGETS = [
  'flutter-ios', 'flutter-android', 'react-native-ios', 'react-native-android',
  'compose-android', 'swiftui-ios', 'macos-ax', 'windows-wpf',
  'windows-avalonia', 'windows-winui', 'linux-gtk', 'linux-qt-widgets',
  'linux-qt-quick', 'linux-wxwidgets', 'electron-linux', 'tauri-linux',
];

test('the retained qualification record covers every Preview atomic target', async () => {
  const record = JSON.parse(await readFile(RECORD, 'utf8'));
  assert.equal(record.schemaVersion, 1);
  assert.equal(record.gate, 'S2-infrastructure-qualification');
  for (const target of PREVIEW_TARGETS) {
    assert.ok(record.byTarget[target], `${target} has no infrastructure probe`);
  }
});

test('every probe records its exact command and an output digest', async () => {
  const record = JSON.parse(await readFile(RECORD, 'utf8'));
  assert.ok(record.probes.length >= 8);
  for (const probe of record.probes) {
    assert.ok(probe.command.length > 0, `${probe.id} has no command`);
    assert.match(probe.outputSha256, /^sha256:[a-f0-9]{64}$/);
    assert.equal(typeof probe.reachable, 'boolean');
    if (!probe.reachable) {
      assert.equal(probe.blockerCode, 'environment-unreachable');
    } else {
      assert.equal(probe.blockerCode, null);
    }
  }
});

test('an unreachable probe is never silently reported as reachable', async () => {
  const record = JSON.parse(await readFile(RECORD, 'utf8'));
  const reachable = record.probes.filter((probe) => probe.reachable).length;
  assert.equal(reachable, record.reachableProbes);
  assert.equal(record.probes.length, record.totalProbes);
});
