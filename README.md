# Reproit Lab

Reproit Lab stress-tests Reproit against popular open-source applications. It
clones immutable revisions into an ignored cache, builds disposable worktrees,
runs bounded scans and fuzz campaigns, replays emitted findings, and produces a
deterministic summary.

This is complementary to `reproit-corpus`:

- the corpus contains small apps with planted defects and exact expectations;
- the lab exercises real production applications whose behavior is not known in
  advance, so every finding remains a candidate until replay and review.

## Safety

- Every target is an allowlisted GitHub HTTPS repository pinned to a full commit
  SHA, has at least 1,000 stars at selection, and declares a license.
- Web fuzz targets must be loopback-local. The harness refuses public URLs.
- Child processes receive a reduced environment and a disposable `HOME`; cloud,
  GitHub, SSH-agent, browser-profile, and application credentials are not passed.
- Commands have fixed wall-clock and output bounds. Complete process groups are
  terminated on timeout.
- Target repositories, package caches, app data, Reproit evidence, and cloud
  volumes are gitignored.
- TUI Git clients run only inside generated disposable repositories.
- Android emulator jank is known environment noise. Android targets run with the
  jank oracle disabled and must not produce confirmed jank bugs without physical
  hardware or an independent machine-invariant signal.
- Do not enable a target until its setup and destructive-action surface have been
  reviewed. Never add real credentials or personal data.

## Quick Start

Build Reproit first:

```sh
cd ../reproit-cli
cargo build -p reproit
cd ../reproit-lab
```

Inspect the catalog and run the enabled smoke set:

```sh
npm run list
npm run lab -- prepare
npm run lab -- run --phase scan
npm run lab -- run
```

Select explicit targets or a tag:

```sh
npm run lab -- run --targets actual-budget-web
npm run lab -- run --targets lazygit-tui --phase fuzz
npm run lab -- run --tag web --phase scan
```

Override the binary without changing the manifest:

```sh
REPROIT_BIN=/absolute/path/to/reproit npm run lab -- run
```

Results:

- `reports/latest.json`: deterministic aggregate result;
- `reports/latest.md`: human summary;
- `artifacts/<target>/`: raw stdout, stderr, server, and replay logs;
- `.work/`: disposable source worktrees and isolated homes;
- `.cache/git/`: reusable bare Git mirrors.

The default campaign uses three independent fuzz seeds. Every emitted finding
is then checked with three replay attempts. These are minimum trust gates, not
confidence scores; increasing either count is allowed, reducing one below three
is rejected by manifest validation.

Clean disposable work, or everything including source mirrors:

```sh
npm run lab -- clean
npm run lab -- clean --all
```

## Target Catalog

`targets.json` contains the pinned catalog. Enabled targets form the default
smoke set; heavier desktop/mobile targets remain disabled until their host worker
is available. Current coverage includes web, TUI, Electron, Tauri, Flutter,
Android, and WinUI applications.

### GitHub discovery

Generate a deterministic review queue from GitHub's repository API:

```sh
GITHUB_TOKEN=... npm run discover -- --min-stars 5000 --per-search 20
npm run import
```

`GITHUB_TOKEN` is optional but recommended because anonymous API requests have a
much lower rate limit. The token is read only from the environment and is never
written. Discovery searches supported framework topics, rejects forks, archived
projects, missing or ambiguous licenses, and repositories below the star
threshold, then resolves each default branch to a full commit SHA. Results are
sorted deterministically in the gitignored `candidates.json`.

Import skips repositories already in `targets.json`, resolves ID collisions, and
adds candidates with `enabled: false` and `needsConfiguration: true`. These
entries cannot be enabled until their build, local launch target, permissions,
and destructive-action surface have been reviewed and configured. Framework
labels come from explicit discovery queries rather than repository-name guesses.

Required fields:

- stable `id` and `platform`;
- GitHub clone `repository` and full 40-character `revision`;
- `starsAtSelection` and `license` provenance;
- setup commands and a local target;
- tags describing framework, cost, and safety constraints.

### Stateful and native targets

The campaign harness has explicit lifecycle primitives for targets that are not
one host process:

- `serviceStack` runs a source-relative Compose file under a unique validated
  project name, waits for declared health checks, seeds fixtures with argv-only
  commands, keeps the stack alive through scan and fuzz, then removes containers,
  volumes, and orphans on every exit path.
- HTTP readiness is accepted only when the listening process group belongs to
  the detached server launched for that run. A healthy unrelated process on the
  same port is not readiness evidence.
- `nativeRunner` specifications produce bounded reset, start, readiness,
  preparation, and cleanup plans for Android emulators, iOS simulators, the
  `black` to `strix` to Windows guest route, and digest-pinned Linux containers.

Native plans record immutable device, application, image, and architecture
identities. A target remains disabled until its generated plan is connected to
the Reproit platform target and its non-destructive action policy is reviewed.

When updating a revision, review upstream build instructions and application
permissions. Star counts are selection provenance, not a mutable runtime gate.

## Classification and promotion

The report schema separates `setup_failure` (dependency/build preparation),
`target_failure` (the application could not launch or stay ready), `tool_failure`
(Reproit did not return its structured result), and `incomplete` coverage. A
zero exit code without structured `check` JSON is never interpreted as a fix or
successful non-reproduction.

Evidence and reproduction have independent vocabularies:

- evidence: `VIOLATION`, `SATISFIED`, or `ABSTAIN`;
- reproduction: `reproduced`, `not_reproduced`, `stale`, or `flaky`;
- missing structured replay output: internal `could_not_replay`.

`reports/latest.json` is schema version 2. Candidate promotion records include
the pinned, fixed, and current-main revisions, shrink status, replay counts,
exact observation counters, and a fail-closed gate map. A candidate remains
`needs_evidence` until all of the following are independently recorded:

- an authoritative `VIOLATION`;
- at least three affected-revision replays, all with the exact identity;
- at least three fixed-revision replays, all cleanly `not_reproduced`;
- clean launch and observation-point reachability for every affected and fixed run;
- a verified minimized trace;
- verified neighboring behavior, to reject over-broad oracles;
- evaluation on the immutable pinned, fixed, and current `main` revisions;
- manual evidence review.

The harness intentionally leaves fixed, current-main, neighboring-behavior, and
manual-review gates unset. A campaign reviewer must run those comparisons and
record the decision. A pinned-revision process cannot silently claim readiness.
A replay is necessary but not enough: manually review evidence before labeling
a result as a target application bug.
Use these final review categories:

- confirmed target bug;
- Reproit false positive;
- Reproit false negative or coverage gap;
- runner performance failure;
- environment noise or setup limitation;
- non-reproducible.

Finding IDs are intentionally excluded from baseline comparison. Compare stable
oracle/invariant/trigger fingerprints instead when extending the report schema.

## Self-Hosted Cloud Dogfood

The cloud workflow creates a uniquely named Compose project, bootstraps a
throwaway app/key, checks health and readiness, runs the existing authenticated
ingest-to-bucket-to-package smoke, scans the local dashboard, and always destroys
containers and volumes:

```sh
npm run cloud
```

It defaults to `http://127.0.0.1:18080`. Override collisions with
`CLOUD_PORT=18081`. Bootstrap secrets remain only in a permission-restricted,
gitignored work directory and are never printed.

The current cloud Compose stack does not yet provide a managed worker service or
a shared `/jobs` checkout mount. Therefore this workflow validates the self-host
API, bucket/package path, and dashboard, but does not pretend to validate remote
job execution. Add that only after cloud and worker share a read-only target mount
and the worker supports a bounded one-job lifecycle.
