import assert from 'node:assert/strict';
import { access } from 'node:fs/promises';
import { resolve } from 'node:path';
import test from 'node:test';
import { APPLICATIONS, buildSpec } from '../src/electron-campaign.mjs';
import { CAMPAIGN_PHASES, validateCampaignSpec } from '../src/field-campaign.mjs';

// The campaigns are only useful if they stay adapter-conformant without running
// Docker, so these are contract tests over the declared specs.

const ids = Object.keys(APPLICATIONS);

test('electron-linux declares two independent applications', () => {
  assert.equal(ids.length, 2);
  const repositories = new Set(ids.map((id) => APPLICATIONS[id].repository));
  assert.equal(repositories.size, 2, 'both applications must come from different repositories');
});

for (const id of ids) {
  test(`${id} satisfies the field adapter contract`, () => {
    const spec = buildSpec(id);
    validateCampaignSpec(spec);
    assert.equal(spec.target, 'electron-linux');
    assert.deepEqual(Object.keys(spec.phases).sort(), [...CAMPAIGN_PHASES].sort());
  });

  test(`${id} runs the application offline`, () => {
    const spec = buildSpec(id);
    const online = Object.entries(spec.phases)
      .filter(([, phase]) => phase.argv.join(' ').includes('docker run'))
      .filter(([, phase]) => !phase.argv.join(' ').includes('--network none'))
      .map(([name]) => name);
    // The build phase compiles the subject and needs its package registry; the
    // application itself is only ever launched with --network none.
    assert.deepEqual(online, ['build']);
  });

  test(`${id} owns named containers and proves their removal`, () => {
    const spec = buildSpec(id);
    const launch = spec.phases.launch.argv.join(' ');
    assert.match(launch, new RegExp(`--name ${spec.phases.launch.env.CAMPAIGN_CONTAINER}\\b`));
    assert.match(launch, /--platform linux\/amd64/);
    for (const name of ['cleanup', 'retain']) {
      assert.ok(spec.phases[name].env.CAMPAIGN_CONTAINER, `${name} has no primary container`);
      assert.ok(spec.phases[name].env.CAMPAIGN_MIN_CONTAINER, `${name} has no minimization container`);
    }
  });

  test(`${id} invokes scripts and assets that exist`, async () => {
    const spec = buildSpec(id);
    for (const name of CAMPAIGN_PHASES) {
      const script = spec.phases[name].argv.find(
        (entry) => entry.endsWith('.sh') && entry.startsWith('/'),
      );
      if (script) await access(script);
    }
    const probe = spec.phases.launch.env.CAMPAIGN_PROBE;
    await access(resolve(probe, 'probe-electron.mjs'));
    // The stage script is a container path; check the host copy behind it.
    const stage = APPLICATIONS[id].stage.replace('/field/', '');
    await access(resolve(spec.phases.launch.env.CAMPAIGN_FIELD, stage));
    const fixture = APPLICATIONS[id].fixtureDir;
    if (fixture) await access(resolve(probe, 'fixtures', fixture, 'index.html'));
  });
}
