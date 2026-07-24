# OSS-10 qualified target execution

Generated from preserved local artifacts on 2026-07-19. No application was launched and no
evidence was overwritten while producing this report.

## Result

All ten qualified targets have preserved scan output. Nine have complete three-seed fuzz output
with no findings. Slidev has a valid scan `VIOLATION`, while its fuzz command is a tool failure and
has no valid structured fuzz outcome.

`ABSTAIN` means that the available evidence supports neither authoritative satisfaction nor an
authoritative violation. It is not classified as clean satisfaction in this report. Phrases such as
"clean seed" below describe the command's no-finding result only.

## Scan

| Target | Status | Screens | Issues | Evidence V/S/A (evaluated) |
|---|---:|---:|---:|---:|
| `slidev-web` | `VIOLATION` | 1 | 1 | 1/0/2 (3) |
| `nnn-tui` | `ABSTAIN`, no findings | 28 | 0 | 0/0/0 (0) |
| `vert-web` | `ABSTAIN`, no findings | 5 | 0 | 0/0/28 (28) |
| `pokemon-cards-css-web` | `ABSTAIN`, no findings | 2 | 0 | 0/0/12 (12) |
| `yazi-tui` | `ABSTAIN`, no findings | 43 | 0 | 0/0/0 (0) |
| `fx-tui` | `ABSTAIN`, no findings | 56 | 0 | 0/0/0 (0) |
| `superfile-tui` | `ABSTAIN`, no findings | 43 | 0 | 0/0/0 (0) |
| `bottom-tui` | `ABSTAIN`, no findings | 27 | 0 | 0/0/0 (0) |
| `tig-tui` | `ABSTAIN`, no findings | 48 | 0 | 0/0/0 (0) |
| `posting-tui` | `ABSTAIN`, no findings | 35 | 0 | 0/0/0 (0) |
| **Total** | 10 complete | **288** | **1** | **1/0/42 (43)** |

Slidev's `/` route triggered the `blank-screen` oracle: the 1280 by 720 viewport had zero visible
text nodes and zero tappable controls. Its raw structured command output records one `VIOLATION`
and two `ABSTAIN` evaluations. The preserved normalized phase report records the same
`VIOLATION`, but counts `ABSTAIN` as zero. Both forms are retained in the JSON report rather than
silently replacing one with the other.

The other nine scans completed with no findings. Their evidence status is `ABSTAIN`; only Vert and
Pokemon Cards emitted evaluated abstentions. The seven TUI scans emitted no evaluated evidence
outcomes despite scanning 280 screens collectively.

## Fuzz

| Target | Status | Seeds run/requested | Found | Evidence V/S/A (evaluated) |
|---|---:|---:|---:|---:|
| `slidev-web` | tool failure | unreported | unknown | 0/0/0 (0), unreported |
| `nnn-tui` | complete, no findings | 3/3 | false | 0/0/0 (0), `ABSTAIN` |
| `vert-web` | complete, no findings | 3/3 | false | 0/0/76 (76), `ABSTAIN` |
| `pokemon-cards-css-web` | complete, no findings | 3/3 | false | 0/0/30 (30), `ABSTAIN` |
| `yazi-tui` | complete, no findings | 3/3 | false | 0/0/0 (0), `ABSTAIN` |
| `fx-tui` | complete, no findings | 3/3 | false | 0/0/0 (0), `ABSTAIN` |
| `superfile-tui` | complete, no findings | 3/3 | false | 0/0/0 (0), `ABSTAIN` |
| `bottom-tui` | complete, no findings | 3/3 | false | 0/0/0 (0), `ABSTAIN` |
| `tig-tui` | complete, no findings | 3/3 | false | 0/0/0 (0), `ABSTAIN` |
| `posting-tui` | complete, no findings | 3/3 | false | 0/0/0 (0), `ABSTAIN` |
| **Valid outcomes** | **9 complete, 1 failed** | **27/27** | **9 false** | **0/0/106 (106)** |

The nnn fuzz run completed all three requested seeds. Each seed was logged as clean, the structured
result has `found: false`, and the evidence status is `ABSTAIN` with zero evaluated outcomes.

The root batch of Vert, Pokemon Cards, Yazi, fx, Superfile, bottom, tig, and Posting completed all
24 requested seeds with `found: false`. Their aggregate fuzz evidence is 106 `ABSTAIN`, zero
`SATISFIED`, and zero `VIOLATION`. Superfile seed 3 logged one finding filtered out by the
configured oracle selection before the seed completed clean; it is not reported as a finding.

Slidev fuzz exited with code 1 after reporting that the jointly minimized causal capsule failed its
final clean confirmation. The normalized phase report classifies this as a `tool_failure` at
`reproit_command`, with evidence `unreported`. An intermediate crash candidate remains in the
preserved evidence tree, but it did not pass confirmation and is not classified as a fuzz finding.

## Preserved sources

Per-target `scan.stdout.log`, `scan.stderr.log`, `fuzz.stdout.log`, and `fuzz.stderr.log` files
under `artifacts/<target>/` are the primary command records. Slidev also has preserved normalized
reports at `artifacts/slidev-web/scan-valid.report.json` and
`artifacts/slidev-web/fuzz-valid.report.json`. Exact source paths are listed per phase in the JSON
report.
