# OSS-100 deferred desktop qualification

Date: 2026-07-19

## Scope and evidence

This review covers the 30 targets in `reports/oss-100.json` whose platform is
Electron or Tauri and whose metadata status is `defer`.

The review was deliberately offline. It used only the pinned revisions and
metadata in `targets.json`, `candidates.json`, `reports/oss-100.json`, and
`reviews/desktop-mobile.json`. It did not contact GitHub, contact maintainers,
run a deployed service, or modify `targets.json`.

No pinned source checkout or Git mirror is present locally for any of these 30
targets. The only repository-specific desktop adapter data available locally is
the earlier proposal for PicGo, Pot Desktop, and SwitchHosts. As a result, this
report distinguishes proposed adapters from verified adapters.

## Result

- 30 deferred desktop targets reviewed.
- 3 have credentials-free, local-only smoke scopes and bounded adapter
  proposals: PicGo, Pot Desktop, and SwitchHosts.
- 0 are currently promotable to an enabled lab target.
- 27 lack a pinned local checkout and a repository-specific adapter that can be
  verified without remote access.
- 3 of those 27 are additionally excluded by the current non-destructive policy
  because their purpose is to alter proxy, VPN, DNS, or hosts state.

The three proposed candidates are suitable only for restricted smoke scopes:

- `picgo-electron`: Navigate settings, lists, dialogs, and tray UI with an empty
  isolated home. Exclude provider setup, credentials, clipboard upload, file
  upload, and remote request actions. The adapter is proposed, not
  source-verified.
- `pot-desktop-tauri`: Navigate settings, menus, and windows with an empty
  isolated home. Exclude translation, OCR, external services, autostart, and
  global-hotkey mutation. The adapter is proposed, not source-verified.
- `switchhosts-electron`: Navigate the local UI with an empty isolated home.
  Exclude privilege prompts and all create, edit, apply, activate, import, sync,
  and hosts-file actions. The adapter is proposed, not source-verified. The
  catalog platform must change from Electron to Tauri after source verification.

The bounded lifecycle and safety data is in
`reviews/oss-100-desktop-adapters.proposed.json`.

## Promotion blockers for the three adapter candidates

1. `src/lab.mjs` currently models web servers and command-line targets. It does
   not model native application configuration, window-based readiness, launch
   process ownership, or host-worker routing for Electron and Tauri.
2. The lab manifest and runner do not currently express an action allowlist or
   denylist. Written safety notes therefore cannot prevent a scanner or fuzzer
   from invoking uploads, external translation, privilege prompts, or hosts-file
   mutation.
3. No pinned checkout exists locally for the three repositories. Package-manager
   lockfiles, package scripts, Tauri version, application identity, readiness,
   and shutdown behavior cannot be verified at the selected revisions.
4. The earlier SwitchHosts review identifies the product as Tauri, while the
   catalog labels it Electron. The platform correction must be verified against
   the pinned source before enabling it.

These are hard blockers, not merely missing test results. A safe next wave needs
the already-pinned source objects made available locally, then a read-only source
inspection and bounded build/launch smoke. Remote checkout was intentionally not
attempted in this review.

## Remaining targets and exact current blockers

### Explicitly unsafe under the current policy

The pinned review classifies `clash-party-electron`, `dev-sidecar-electron`, and
`clash-nyanpasu-tauri` as networking/proxy products that can alter external or
system state. No disposable host isolation or executable action denylist is
available.

### Locally classified as too expensive for this wave

The exact available evidence for the following targets is only the pinned
`defer-heavy` review. There is no local checkout with which to narrow the build,
service, packaging, or system-integration blocker.

- `vscode-electron`
- `upscayl-electron`
- `siyuan-electron`
- `trilium-electron`
- `pear-desktop-electron`
- `zulip-electron`
- `desktop-electron`
- `theia-electron`
- `seelen-ui-tauri`
- `arnis-tauri`
- `rustdesk-server-tauri`

### Insufficient local adapter evidence

For each target below, the exact blocker is the same: the local inventory has a
pinned revision and generic `qualify-later` reason, but no source checkout,
lockfile evidence, verified setup command, verified launch command, readiness
condition, teardown behavior, or enforceable non-destructive action policy.

- `motrix-electron`
- `responsively-app-electron`
- `deskreen-electron`
- `cc-switch-tauri`
- `pake-tauri`
- `readest-tauri`
- `opcode-tauri`
- `bongocat-tauri`
- `yaak-tauri`
- `nuclear-tauri`
- `pakeplus-tauri`
- `note-gen-tauri`
- `dbx-tauri`

Descriptions alone are not enough to claim that these applications are
credentials-free, local-only, or non-destructive. No build or launch command is
proposed for them until their pinned source is available locally.

## Qualification gate

A desktop target should move from this report into `targets.json` only after all
of the following are demonstrated at its pinned revision:

1. Immutable source objects are present locally and the checked-out commit
   matches the catalog revision.
2. Dependency installation is lockfile-enforced and has an explicit timeout.
3. Build and launch commands are verified with explicit timeouts and bounded
   output.
4. Native-window readiness and process-tree teardown are verified.
5. The run uses an isolated home, config, cache, data, and temporary directory.
6. The executable action policy prevents credentials, remote requests,
   privilege escalation, autostart, global system mutation, and writes outside
   the disposable worktree.
7. A credentials-free, local-only smoke completes and teardown leaves no child
   process, tray process, global hotkey, autostart entry, or system-file change.
