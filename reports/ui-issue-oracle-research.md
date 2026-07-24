# UI issue research for zero-false-positive oracles

Date: 2026-07-19

## Question and standard

This review mined closed GitHub issues from representative applications already
present in `reproit-lab/targets.json`. It looked for historical bugs that could
teach Reproit new oracles. GitHub was read only. No issues, comments, labels, or
other repository state were changed.

The admission rule is intentionally strict:

- `VIOLATION` requires application-owned, machine-readable evidence of a
  specific contract breach.
- A screenshot, a pixel difference, a subjective appearance judgment, or a
  timeout by itself is never sufficient.
- Environment, fixture, action, and application version must be recorded.
- If the contract or causal provenance cannot be established, emit `ABSTAIN`.

"Application-owned" includes the application's process result, structured log,
protocol response, accessibility or DOM state, terminal output, persisted
state, and filesystem mutations causally attributed to the application. A test
fixture may supply the declared precondition, but cannot invent the observed
failure.

## Verdict vocabulary

- **Direct**: a general oracle can emit from unambiguous machine evidence.
- **Contract-gated**: useful, but only when the target adapter declares the
  expected operation, state, or semantic relationship.
- **Abstain**: the historical issue suggests a probe, but the available signal
  is not sufficient for a strict violation.

## Issue candidates

| # | Repository and issue | Bug pattern | Framework / platform | Oracle verdict and required evidence |
|---:|---|---|---|---|
| 1 | [actualbudget/actual #1495](https://github.com/actualbudget/actual/issues/1495) | Two browser clients enter a persistent `SyncError: out-of-sync` state after creating a budget. | React web app, browser workers, sync backend | **Direct for the terminal error state.** Emit only when the application's structured log or worker event reports its own terminal sync error after a bounded, completed sync operation. A mere delay is `ABSTAIN`. |
| 2 | [actualbudget/actual #4039](https://github.com/actualbudget/actual/issues/4039) | Account linking receives an error payload but proceeds to a white screen instead of presenting the failure. | React web app, GoCardless integration | **Contract-gated.** Capture the application-owned response and route state. Emit if the response declares an error while the workflow records success or enters a success-only route with no error state. Blank pixels alone must abstain. |
| 3 | [AppFlowy-IO/AppFlowy #75](https://github.com/AppFlowy-IO/AppFlowy/issues/75) | `Ctrl+Backspace` fails to delete the preceding word. | Flutter desktop editor | **Contract-gated.** The adapter must declare an editable text action. Emit only when accessibility/editor state proves focus and selection, the app acknowledges the key event, and its text model remains unchanged. Otherwise abstain because shortcuts can be remapped or intentionally intercepted. |
| 4 | [AppFlowy-IO/AppFlowy #7872](https://github.com/AppFlowy-IO/AppFlowy/issues/7872) | After upgrade, the app chooses a new data directory and no longer exposes existing user data. | Flutter desktop, local persistence | **Contract-gated.** Seed an application-created document, record its stable app identifier, upgrade, then query the application's own document index. Emit only if migration reports success while that identifier is absent. Files merely existing on disk are not enough. |
| 5 | [AppFlowy-IO/AppFlowy #8766](https://github.com/AppFlowy-IO/AppFlowy/issues/8766) | Packaged app fails at launch because `libmpv.so.1` is missing. | Flutter Linux package | **Direct.** A nonzero process exit with the dynamic loader's missing-library diagnostic is an objective launch violation when the target contract declares the package runnable on that image. This is a reusable packaged-launch oracle. |
| 6 | [localsend/localsend #1309](https://github.com/localsend/localsend/issues/1309) | An SVG transfer accepted by the sender fails on iPad with an unsupported-format error. | Flutter, iPadOS, LocalSend protocol | **Contract-gated.** Use two controlled peers and a content-hashed fixture. Emit when the receiver accepts the transfer contract but later emits an application-owned unsupported-format failure, or reports completion without the same hash. A network timeout abstains. |
| 7 | [localsend/localsend #2359](https://github.com/localsend/localsend/issues/2359) | A file offered by Android "Share via link" cannot be downloaded after acceptance. | Flutter Android plus HTTP web receiver | **Contract-gated.** Correlate offer ID, acceptance event, HTTP response, and file hash. Emit only on an explicit application error, a completed response with a bad hash, or a success record with no artifact. Waiting indefinitely is only a liveness probe and must abstain. |
| 8 | [Molunerfinn/PicGo #415](https://github.com/Molunerfinn/PicGo/issues/415) | Shell-context upload works when PicGo is stopped but fails when an instance is already running. | Electron, Windows shell integration, IPC | **Contract-gated.** Invoke the registered upload command with a local fake upload service and correlation ID. Emit if PicGo acknowledges the IPC request but records failure before any configured transport attempt, or reports success without the fixture hash. Shell launch failure alone is outside the app. |
| 9 | [Molunerfinn/PicGo #872](https://github.com/Molunerfinn/PicGo/issues/872) | PicGo's local upload HTTP endpoint accepts a request but never responds. | Electron, macOS arm64, local HTTP server | **Contract-gated.** Timeout alone cannot violate the zero-FP rule. Emit only if PicGo's request lifecycle records a terminal state without writing the required HTTP response, or if an instrumented request handler exits while the socket remains unresolved. Otherwise `ABSTAIN`. |
| 10 | [DevToys-app/DevToys #1023](https://github.com/DevToys-app/DevToys/issues/1023) | YAML-to-JSON conversion emits a comma decimal separator, producing wrong JSON under some locales. | .NET / desktop, locale-sensitive converter | **Direct.** Feed valid YAML with a scalar float. Emit when DevToys marks conversion successful but its output fails JSON parsing or parses to a value not semantically equal to the input scalar. This is an excellent deterministic transformation oracle. |
| 11 | [DevToys-app/DevToys #342](https://github.com/DevToys-app/DevToys/issues/342) | Base64 decoding corrupts UTF-8 text containing a BOM. | .NET / Windows desktop | **Direct.** Decode known bytes and compare the application's output bytes or Unicode scalar sequence with the standard Base64 result. Emit only after the tool reports successful decoding. No visual judgment is involved. |
| 12 | [DevToys-app/DevToys #185](https://github.com/DevToys-app/DevToys/issues/185) | Negative-number base conversion returns the wrong value. | .NET / Windows desktop | **Direct.** Parse the application's successful output in the selected radix and compare the mathematical integer with the input. This generalizes to reversible encoder, decoder, and converter metamorphic oracles. |
| 13 | [slidevjs/slidev #2534](https://github.com/slidevjs/slidev/issues/2534) | A closed goto dialog remains visible when its result list grows beyond the viewport. | Vue, browser DOM, UnoCSS | **Direct when semantic state is exposed.** Emit if application-owned DOM/ARIA state says the dialog is closed or hidden while a descendant remains hit-testable, focusable, or intersects the viewport. Pixels and class-name heuristics alone abstain. |
| 14 | [slidevjs/slidev #2519](https://github.com/slidevjs/slidev/issues/2519) | Goto autocomplete results render while the component has no active input. | Vue, browser DOM | **Contract-gated.** Emit only when the component exposes inactive/closed state and its result options remain accessible, focusable, or pointer-interactive. DOM presence without a semantic hidden-state contract is not a violation. |
| 15 | [slidevjs/slidev #1282](https://github.com/slidevjs/slidev/issues/1282) | Rapid navigation during transitions leaves slides permanently empty. | Vue, browser transitions | **Contract-gated.** Record Slidev's current slide ID and transition-complete event. Emit if the application reports a settled, nonempty slide whose DOM has no rendered content nodes. A blank screenshot or an in-progress transition must abstain. |
| 16 | [jarun/nnn #1692](https://github.com/jarun/nnn/issues/1692) | Nerd or emoji display modes duplicate letters in filenames. | C TUI, macOS terminals | **Direct with terminal provenance.** Seed unique ASCII filenames and compare the app's finalized PTY text cells with the filenames it reports for the current directory. Emit for duplicated printable cells only after stripping ANSI control sequences and proving one row maps to one app entry. |
| 17 | [jarun/nnn #2091](https://github.com/jarun/nnn/issues/2091) | A failure path can free the same allocation twice. | C TUI, native memory safety | **Direct.** An application crash with ASan's double-free classification, or an equivalent allocator diagnostic causally tied to the run, is a generic memory-safety violation. A static suspicion without runtime evidence abstains. |
| 18 | [jarun/nnn #2115](https://github.com/jarun/nnn/issues/2115) | Inverted selection becomes incorrect after changing directories. | C TUI, filesystem navigation | **Contract-gated.** Seed a known directory, invoke the app's invert-selection action, change directory, and read its selection export or FIFO. Emit only when the app's own selected set violates the declared complement relation. Screen highlighting alone is insufficient. |
| 19 | [ClementTsang/bottom #2147](https://github.com/ClementTsang/bottom/issues/2147) | Disk I/O graph starts with a unit inconsistent with the rendered series. | Rust TUI, Linux/macOS/Windows telemetry | **Contract-gated.** Emit if the application's structured sample metadata declares one unit while the corresponding app-rendered label declares another. Comparing against an external OS monitor is not zero-FP evidence because sampling windows differ. |
| 20 | [ClementTsang/bottom #1341](https://github.com/ClementTsang/bottom/issues/1341) | Arrow navigation does not work immediately when CPU is the configured default widget. | Rust TUI | **Contract-gated.** The adapter must identify the focused widget and supported navigation command. Emit when the app acknowledges the key, remains in the same stable state, and declares an enabled adjacent target. Merely seeing no screen change must abstain. |
| 21 | [sxyazi/yazi #4056](https://github.com/sxyazi/yazi/issues/4056) | Windows console output uses the wrong low-surrogate boundary. | Rust TUI, Win32 console | **Direct.** Exercise scalar values around `U+DC00` through the app's console writer and compare the application-emitted UTF-16 units with the Unicode encoding contract. Invalid or substituted units are objective protocol violations. |
| 22 | [sxyazi/yazi #4026](https://github.com/sxyazi/yazi/issues/4026) | Rendering non-ASCII filenames corrupts terminal layout. | Rust TUI, terminal protocol | **Direct for protocol corruption, contract-gated for layout.** Emit on invalid UTF-8, malformed escape sequences, impossible cursor coordinates, or a PTY model invariant failure caused by app output. Width disagreements for valid graphemes must abstain unless terminal capability data fixes the width contract. |
| 23 | [sxyazi/yazi #4097](https://github.com/sxyazi/yazi/issues/4097) | In tmux 3.7a, the file-list region is blank while other UI regions render. | Rust TUI, macOS, tmux | **Contract-gated.** Seed files and require an application-owned listing count or current-entry state. Emit if Yazi reports entries and a completed draw but its PTY accessibility map exposes zero list rows. A blank region inferred from pixels alone abstains. |
| 24 | [yorukot/superfile #577](https://github.com/yorukot/superfile/issues/577) | Pasting a copied file after deleting the source leaves progress stuck at `NaN%`. | Go Bubble Tea TUI | **Direct.** `NaN`, infinity, a value below zero, or a value above 100 in an application-declared percentage field is an impossible-state oracle. Require semantic field identification, not OCR of arbitrary text. The missing-source error itself is expected and not a violation. |
| 25 | [yorukot/superfile #1242](https://github.com/yorukot/superfile/issues/1242) | Left or right arrow confirms a destructive delete dialog. | Go Bubble Tea TUI, Linux | **Contract-gated and high value.** Record dialog state and app input mapping, seed a disposable file, then send one arrow event. Emit if the application causally removes the file without a confirm action. The filesystem mutation and action trace provide stronger evidence than the screen. |
| 26 | [yorukot/superfile #528](https://github.com/yorukot/superfile/issues/528) | Repeated deletion of the last file panics with index out of range. | Go Bubble Tea TUI | **Direct.** A nonzero exit with the Go runtime's application panic and index-out-of-range diagnostic is a generic crash violation. The run must exclude an intentional signal or harness kill. |
| 27 | [darrenburns/posting #236](https://github.com/darrenburns/posting/issues/236) | Moving focus to another window injects text at the cursor. | Python Textual TUI, Wayland | **Direct with causal input tracing.** Emit if the application's input value changes while the trace contains no text-producing key, paste, IME commit, or programmatic-set action, and the app attributes the mutation to a mouse/focus event. This is a reusable unauthorized-input mutation oracle. |
| 28 | [darrenburns/posting #242](https://github.com/darrenburns/posting/issues/242) | Blurring the URL input crashes with a `TypeError`. | Python Textual TUI | **Direct.** An unhandled application exception caused by a bounded focus action is a generic crash violation. Preserve the traceback, process status, widget/action trace, and dependency versions. |
| 29 | [darrenburns/posting #227](https://github.com/darrenburns/posting/issues/227) | Keyboard scrolling lets the focused header row move outside the visible response viewport. | Python Textual TUI | **Direct when Textual exposes geometry.** Emit if the application accessibility/widget tree proves the focused row's rectangle is outside its scroll viewport after scrolling settles, while the row remains the active focus target. Terminal pixels alone abstain. |

## Highest-value oracle families

The issue set supports seven families worth implementing, in this order:

1. **Unhandled failure oracle**
   - Evidence: nonzero application exit, uncaught exception, panic, sanitizer, or
     allocator diagnostic.
   - Covers: AppFlowy #8766, nnn #2091, superfile #528, Posting #242.
   - Strictness: exclude harness signals, setup failures, and expected exits.

2. **Deterministic transformation oracle**
   - Evidence: application input, declared operation, successful application
     output, and a parser or mathematical equivalence check.
   - Covers: DevToys #1023, #342, and #185.
   - This is the best immediate zero-FP backend oracle because the contract is
     explicit and independently computable.

3. **Impossible semantic value oracle**
   - Evidence: typed application field plus invalid domain value.
   - Covers: superfile #577 (`NaN%`) and similar counters, ratios, timestamps,
     byte sizes, and progress values.
   - Never scan arbitrary text for `NaN`; require field identity and type.

4. **Semantic visibility and focus oracle**
   - Evidence: application state says closed, hidden, settled, or focused, plus
     DOM/accessibility/widget geometry that contradicts it.
   - Covers: Slidev #2534, #2519, #1282, Yazi #4097, Posting #227.
   - Do not infer state from CSS class names, color, or screenshots.

5. **Causal action and mutation oracle**
   - Evidence: a complete action trace plus a persisted or model mutation that
     is forbidden for that action.
   - Covers: superfile #1242 and Posting #236.
   - This can catch destructive-action bugs safely in disposable fixtures.

6. **Protocol and encoding oracle**
   - Evidence: application-emitted bytes or protocol frames that violate a
     negotiated, versioned contract.
   - Covers: Yazi #4056 and #4026, plus LocalSend transfer integrity.
   - Capability negotiation must be recorded to avoid terminal-width and
     platform ambiguity.

7. **Workflow state-machine oracle**
   - Evidence: correlated application states and terminal outcomes for a
     declared workflow.
   - Covers: Actual #1495/#4039, LocalSend #1309/#2359, and PicGo #415/#872.
   - A timeout alone is never enough. Require an explicit contradictory state,
     terminal error, bad artifact hash, or success-without-artifact condition.

## Suggested implementation slices

### Slice A: generic, low-risk

- Normalize crashes from web console, native process, Go panic, Rust panic,
  Python traceback, .NET exception, ASan, and dynamic loader diagnostics.
- Add typed impossible-value checks for progress and bounded numeric fields.
- Add deterministic transformation adapters with input/output capture and
  semantic comparison.

These can emit `VIOLATION` without target-specific visual knowledge.

### Slice B: semantic UI contracts

- Add a cross-platform semantic element record with role, stable identity,
  visibility, focus, enabled state, bounds, viewport, and app-declared state.
- Implement hidden-but-interactive, focused-outside-viewport, and
  settled-content-missing checks.
- Require two independent application-owned facts for each contradiction.

### Slice C: causal state and persistence

- Correlate every mutation with the exact input action and application process.
- Provide disposable fixture assertions for created, deleted, renamed, and
  content-hashed files.
- Add workflow correlation IDs for HTTP, IPC, sync, and transfer operations.

## Explicit exclusions

The search also returned many reports about colors, spacing, font size,
subjective layout quality, or screenshots with no machine-readable state. They
were excluded. Examples such as "UI too small," theme appearance, low contrast,
or an unattractive panel cannot meet this rule without an explicit application
accessibility or layout contract. They should remain fuzzing observations or
manual review prompts, never automatic violations.

## Bottom line

The historical issues contain several genuine zero-FP opportunities. The most
promising are deterministic converter correctness, unhandled application
failures, typed impossible values, terminal protocol violations, and causally
forbidden mutations. Blank screens, stalled workflows, missing-looking UI, and
visual regressions only become safe when Reproit also captures a contradictory
application-owned state or contract. Without that second fact, the correct
result is `ABSTAIN`.
