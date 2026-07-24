# Zero-false-positive oracle research

Date: 2026-07-19

## Executive conclusion

Reproit can add useful UI and backend oracles without weakening its zero-false-positive rule, but
only by treating an oracle as a proof checker, not a bug classifier. A repeated anomaly is still an
anomaly. It becomes a `VIOLATION` only when all of these are present:

1. An application-owned contract. This can be authored Reproit configuration, an API schema, a
   database constraint, an application-emitted invariant, or semantics the application explicitly
   adopted by publishing a platform role, state, action, or protocol field.
2. An authoritative observation. Examples are an OS crash report for the owned process, the
   platform accessibility tree, exact HTTP bytes, a DBMS constraint result, or broker protocol
   state. Screenshots, log wording, CSS class names, and model opinions are not authoritative.
3. Exact correlation and complete scope. The witness identifies the application build, operation,
   resource or UI element, actor, state, and observation boundary. A partial trace cannot prove an
   absence.
4. A deterministic predicate. The evaluator compares typed values or ordered events. It does not
   infer meaning from text, layout convention, latency, or repository naming.
5. Clean replay of the same oracle identity and fingerprint before promotion.

If any premise is absent, the only correct result is `ABSTAIN`. `SATISFIED` also requires complete
positive evidence for the exact predicate. It must not mean "no violation was noticed."

The strongest near-term additions are cross-platform semantic contract validation, Android ANR and
iOS watchdog attribution, HTTP framing and no-body conformance, OpenAPI response coverage, AsyncAPI
message validation, DBMS constraint validation, and queue settlement or transaction checks. Many
high-value functional bugs, such as wrong copy, clipped content, blank screens, ineffective actions,
and stale state, need a small authored postcondition rather than a heuristic.

## Why generic bug taxonomies are discovery input, not proof

Empirical work confirms that important bugs are not limited to crashes:

- A 2025 study manually analyzed 2,808 reports across 948 open-source mobile apps. It found 1,006
  common-sense violations and grouped them into UI content, UI layout, and interaction categories.
  Those categories are excellent fuzzing targets, but "common sense" is not an application-owned
  contract and therefore cannot independently produce a confirmed Reproit finding.
  [Fan et al., TOSEM 2025](https://doi.org/10.1145/3709356)
- A study of 423 database-access bugs found five main root-cause groups: SQL queries, schema, API,
  configuration, and query results. Query, schema, and API causes covered 84.2 percent of the studied
  bugs. These categories point Reproit toward contract surfaces, especially schema constraints and
  typed query results.
  [Liu, Mondal, and Chen, database-access bug study](https://arxiv.org/abs/2405.15008)
- A cloud-system study and TaxDC work show that distributed failures frequently involve complex
  sequences and concurrency. A log message or timeout alone cannot prove these failures. Reproit
  needs a declared temporal, atomicity, ordering, or conservation contract plus a complete trace.
  [What Bugs Live in the Cloud?](https://www.usenix.org/publications/login/aug15/gunawi)
- Research using multimodal models as Android functional-bug oracles reports useful detection but
  also randomness and false positives. A model can prioritize states and propose a contract; it
  must not issue `VIOLATION` by itself.
  [Ju et al., Android non-crash functional bugs](https://arxiv.org/abs/2407.19053)

This yields a useful product split:

| Layer | Purpose | Allowed output |
| --- | --- | --- |
| Detector | Find unusual states from pixels, text, timing, logs, diffs, or a model | Candidate only |
| Contract suggester | Propose a precise invariant or postcondition for review | Draft contract |
| Oracle | Evaluate authoritative evidence against an adopted exact contract | `VIOLATION`, `SATISFIED`, `ABSTAIN` |
| Reproducer | Replay the minimized sequence and require the same proof identity | Promotion status |

## Candidate audit

### Tier A: sound with existing platform or application declarations

These can meet the rule when their stated gates are enforced.

| Candidate identity | Exact machine witness | Authority and zero-FP gate | Result policy | Framework insertion points |
| --- | --- | --- | --- | --- |
| `semantic-required-name:<element>` | A visible, enabled semantic element has a role whose adopted specification requires an accessible name, and the platform-computed name is empty | The application chose the role. Use the platform-computed name, not raw label attributes. Restrict native platforms to roles covered by an explicit Reproit or platform audit rule | Empty name is `VIOLATION`; a nonempty computed name is `SATISFIED`; unsupported role, hidden element, unsettled tree, or missing computation is `ABSTAIN` | Web AX tree; Android `AccessibilityNodeInfo`; iOS XCTest accessibility snapshot; Windows UIA; Linux AT-SPI |
| `semantic-required-parent:<element>` | A semantic role is outside every required accessibility parent or lacks a required owned child after the tree settles | Only normative role relationships or an authored native relationship contract count | Exact mismatch is `VIOLATION`; complete match is `SATISFIED`; incomplete or virtualized tree is `ABSTAIN` | Web WAI-ARIA first; native only when an adapter exposes an equivalent explicit contract |
| `semantic-range-domain:<element>` | Published minimum exceeds maximum, or the published current numeric value is outside the closed published range | The application authored the semantic min, max, and value through ARIA, UIA RangeValue, Android RangeInfo, AT-SPI Value, or an iOS adjustable-value contract | Contradiction is `VIOLATION`; all three valid typed values in range are `SATISFIED`; missing, nonnumeric, defaulted, or transient values are `ABSTAIN` | All accessibility-tree runners |
| `semantic-trait-conflict:<element>` | The application publishes a combination the platform explicitly defines as mutually exclusive | Keep an allowlist of specification-defined contradictions. Do not infer conflicts from appearance | Listed contradiction is `VIOLATION`; listed compatible combination is `SATISFIED`; every unlisted combination is `ABSTAIN` | iOS traits initially, then role-specific web and UIA rules |
| `native-crash:<process>:<signature>` | OS-owned crash artifact names the owned process and build, with exception, signal, or fatal assertion | Process ownership, build identity, clean pre-run crash store, and time interval must all match | Matching crash is `VIOLATION`; observed clean process exit within a complete lifecycle is `SATISFIED`; ambiguous ownership or old artifact is `ABSTAIN` | Android logcat/dropbox/ApplicationExitInfo; iOS simulator crash reports; Windows WER/event stream; Linux wait status/core metadata; TUI PTY child status |
| `android-anr:<process>:<cluster>` | Android records an ANR exit reason or owned ANR trace during the exact action interval | An OS ANR record is authoritative, but high host load can be a system cause. Require emulator health and attribution; classify system-caused evidence separately | App-attributed ANR is `VIOLATION`; complete responsive boundary can satisfy only an authored responsiveness rule; missing record is `ABSTAIN` | Android runner using `ApplicationExitInfo`, logcat, ANR traces, and Perfetto when attribution is disputed |
| `ios-watchdog:<process>:<reason>` | An OS-generated crash or termination report identifies the app and watchdog or task-timeout reason | Require full OS report, owned build, and lifecycle correlation. Memory-pressure background termination is not automatically an app bug | Attributed watchdog violation is `VIOLATION`; unrelated or ambiguous termination is `ABSTAIN` | iOS simulator/device diagnostic collection |
| `http-prohibited-body:<exchange>` | Exact response bytes contain a message body for HEAD, 1xx, 204, or 304 where HTTP semantics prohibit one | The HTTP specification is the adopted wire contract. Capture framing and bytes before client normalization | Contradictory bytes are `VIOLATION`; a fully captured conforming exchange is `SATISFIED`; HTTP version or framing ambiguity is `ABSTAIN` | HTTP reverse proxy, browser network adapter, backend SDK |
| `http-framing:<exchange>` | Declared framing contradicts captured bytes, such as an invalid Content-Length or incomplete chunked message | Evaluate the applicable HTTP version and transfer semantics. Distinguish peer violation from capture truncation | Exact contradiction is `VIOLATION`; complete conforming frame is `SATISFIED`; truncated capture or intermediary rewrite is `ABSTAIN` | HTTP wire adapter before decompression |
| `openapi-undocumented-response:<operation>` | A contract-valid request receives a status for which the operation has neither an exact response nor a matching range nor `default` | The checked-in or served OpenAPI document is application-owned. Resolve references and pin its digest | Missing response coverage is `VIOLATION`; matching documented response is `SATISFIED`; invalid spec, unmatched server/base URL, or uncorrelated operation is `ABSTAIN` | HTTP/OpenAPI adapter |
| `openapi-response-schema:<operation>:<status>` | Status, media type, or decoded response contradicts the exact documented response schema | Use OAS 3.1 schema semantics and exact operation selection. Do not infer required response headers that OAS did not declare | Schema contradiction is `VIOLATION`; complete match is `SATISFIED`; unsupported vocabulary or ambiguous content negotiation is `ABSTAIN` | HTTP/OpenAPI adapter |
| `graphql-response-conformance:<operation>` | Response shape, selected fields, nullability propagation, or error path violates the pinned GraphQL schema and normalized request | GraphQL's application-specific type system is the contract. A populated `errors` array alone is allowed and is not a bug | Normative shape contradiction is `VIOLATION`; conforming complete response is `SATISFIED`; business error or incomplete incremental delivery is `ABSTAIN` | HTTP and WebSocket GraphQL adapters |
| `asyncapi-message-schema:<channel>:<message>` | Captured payload, application headers, content type, or correlation-ID location contradicts the pinned AsyncAPI message contract | The AsyncAPI document is application-owned. Select one exact channel, operation direction, message, and schema format | Exact contradiction is `VIOLATION`; complete match is `SATISFIED`; unresolved schema, custom unsupported format, encrypted payload, or ambiguous message choice is `ABSTAIN` | Kafka, AMQP, MQTT, NATS, WebSocket, and SDK event adapters |
| `database-constraint-state:<database>:<constraint>` | A DBMS validation command proves persisted rows violate a declared enabled constraint | Use DBMS-owned catalogs and validation under a pinned snapshot. Never infer constraints from names or ORM models alone | DBMS-proven invalid state is `VIOLATION`; successful validation is `SATISFIED`; disabled, `NOT VALID`, partial, unsupported, or racing validation is `ABSTAIN` | PostgreSQL first, then engine-specific DB adapters |
| `database-commit-contract:<operation>` | A committed operation leaves exact rows or values outside an authored postcondition under the same strong snapshot | The postcondition must identify DB, tables, keys, isolation, and observation boundary. Existing round-trip and atomicity contracts cover much of this | Exact mismatch is `VIOLATION`; exact match is `SATISFIED`; replica lag or incomplete transaction scope is `ABSTAIN` | Backend SDK plus DB adapter |
| `queue-settlement-transition:<delivery>` | An AMQP delivery moves from settled back to unsettled, or another captured transition contradicts the negotiated protocol state machine | Broker frames are authoritative only with a complete connection/link trace and stable delivery identity | Impossible transition is `VIOLATION`; complete valid trace is `SATISFIED`; reconnect or incomplete unsettled map is `ABSTAIN` | AMQP protocol adapter |
| `queue-transaction-visibility:<transaction>` | A rolled-back transactional publish becomes visible, or an uncommitted record is delivered to a consumer explicitly configured for committed-only reads | Require broker configuration evidence, transaction identity, offsets, and full produce/consume trace | Contradiction is `VIOLATION`; complete correct visibility is `SATISFIED`; ordinary at-least-once delivery or missing config is `ABSTAIN` | Kafka transactional adapter and AMQP transaction adapter |
| `sanitizer-diagnostic:<kind>:<signature>` | A structured ASan, HWASan, MSan, LSan, TSan, UBSan, or platform main-thread diagnostic names application code in the owned build | The instrumented runtime is authoritative for its specific predicate. Pin tool and suppression config, and retain the report | Structured unsuppressed diagnostic is `VIOLATION`; absence can be `SATISFIED` only for the executed bounded workload; unsupported instrumentation is `ABSTAIN` | Native, mobile simulator, desktop, backend, and Linux container builds |

Authoritative foundations for these candidates include:

- WAI-ARIA defines required names, required states, owned elements, context roles, and accessible-name
  computation. WCAG 2.2 also requires programmatically determinable name, role, and value for user
  interface components. [WAI-ARIA 1.2](https://www.w3.org/TR/wai-aria/),
  [WCAG 2.2, Name Role Value](https://www.w3.org/TR/WCAG22/#name-role-value)
- Android exposes the application-authored accessibility node tree, including actions, content
  descriptions, state, and range information. Android also documents OS-owned crash and ANR
  evidence, including `ApplicationExitInfo` on API 30 and later.
  [AccessibilityNodeInfo](https://developer.android.com/reference/android/view/accessibility/AccessibilityNodeInfo),
  [Android ANR diagnosis](https://developer.android.com/topic/performance/anrs/diagnose-and-fix-anrs)
- Apple defines labels, values, traits, and accessibility audits, and documents OS crash-report
  fields and watchdog termination classes. Apple explicitly warns against mutually exclusive trait
  combinations.
  [UIAccessibilityElement traits](https://developer.apple.com/documentation/uikit/uiaccessibilityelement/accessibilitytraits),
  [Accessibility audits](https://developer.apple.com/documentation/accessibility/performing-accessibility-audits-for-your-app),
  [Apple crash reports](https://developer.apple.com/documentation/xcode/examining-the-fields-in-a-crash-report)
- Windows UI Automation exposes role-independent control patterns and their state properties.
  [UIA control patterns](https://learn.microsoft.com/en-us/dotnet/framework/ui-automation/ui-automation-control-patterns-overview),
  [UIA properties](https://learn.microsoft.com/en-us/windows/win32/winauto/uiauto-propertiesoverview)
- AT-SPI defines application-published names, roles, states, relations, values, and actionable
  interfaces over D-Bus.
  [AT-SPI Accessible](https://gnome.pages.gitlab.gnome.org/at-spi2-core/devel-docs/doc-org.a11y.atspi.Accessible.html),
  [AT-SPI Action](https://gnome.pages.gitlab.gnome.org/at-spi2-core/devel-docs/doc-org.a11y.atspi.Action.html)
- HTTP semantics define status meaning and message-body restrictions.
  [RFC 9110](https://www.rfc-editor.org/rfc/rfc9110.html)
- OpenAPI response objects and Schema Objects provide application-owned status and payload
  contracts based on JSON Schema.
  [OpenAPI 3.1](https://spec.openapis.org/oas/v3.1.0.html),
  [JSON Schema 2020-12](https://json-schema.org/specification)
- GraphQL gives each service an application-specific type system and normatively defines execution
  and response conformance. Execution errors are part of the protocol, so their mere presence is
  not a violation.
  [GraphQL specification](https://spec.graphql.org/October2021/)
- PostgreSQL exposes check, primary-key, unique, foreign-key, exclusion, and other constraints, and
  can validate previously unvalidated constraints by scanning persisted rows.
  [PostgreSQL constraints](https://www.postgresql.org/docs/current/ddl-constraints.html),
  [ALTER TABLE validation](https://www.postgresql.org/docs/current/sql-altertable.html)
- AsyncAPI defines machine-readable channels, operations, messages, application headers, payloads,
  schema formats, and correlation IDs.
  [AsyncAPI 3.0](https://www.asyncapi.com/docs/reference/specification/v3.0.0)
- AMQP defines delivery and settlement state, while Kafka documents the additional configuration
  required for idempotent and transactional guarantees.
  [AMQP transport](https://docs.oasis-open.org/amqp/core/v1.0/cos01/amqp-core-transport-v1.0-cos01.html),
  [Kafka producer guarantees](https://kafka.apache.org/28/javadoc/org/apache/kafka/clients/producer/KafkaProducer.html)
- Apple documents ASan, TSan, main-thread checking, and UBSan as runtime diagnostics for concrete
  classes of faults.
  [Xcode runtime diagnostics](https://developer.apple.com/documentation/xcode/diagnosing-memory-thread-and-crash-issues-early)

### Tier B: high value, but sound only after explicit application contracts

These are valuable bug families. None can safely infer intent from the UI or API alone.

| Candidate | Required authored authority | Exact witness | Why it otherwise abstains |
| --- | --- | --- | --- |
| Action has no effect | `action-effect` postcondition naming route, state token, resource, or event | Accepted action plus settled observation contradicts exact postcondition | Buttons may intentionally be no-ops, disabled by policy, open external UI, or have effects outside observed state |
| Focus trap or unreachable control | Allowed focus region and exit action, or a complete finite focus graph contract | Every declared exit transition remains inside the forbidden region, or target is unreachable in the complete graph | Modal dialogs intentionally trap focus; dynamic UI makes sampled graphs incomplete |
| Clipped or obscured content | Element-specific visibility, safe-area, or geometry contract | Settled global rectangles violate exact authored bounds | Clipping, scrolling, overlays, badges, and offscreen content are often intentional |
| Blank or wrong screen | Route state contract with required element, state token, or renderer outcome | Owned route settles without required evidence, or renderer emits a correlated fatal exception | A visually blank route can be intentional; screenshot emptiness is not intent |
| Wrong copy, unit, date, locale, or icon | Exact content projection, localization catalog, or domain formatter contract | Rendered semantic value differs from authored projection | Natural-language plausibility and visual convention are not proof |
| Loading spinner never ends | Authored completion event and bounded deadline under a controlled deterministic fixture | Deadline passes with no completion event and complete backend trace | Real networks and long-running jobs have no universal correct deadline |
| Duplicate submission | Authored maximum effect count and mutation identity | One activation scope produces more effects than allowed | Retries and multiple writes may be deliberate; two similar requests may be different operations |
| State lost on rotation, background, restart, or navigation | State-preservation boundary and exact token/projection | Before and after values differ across a completed boundary | Ephemeral state is often intentionally discarded |
| Stale read or eventual-consistency failure | Consistency model and observation boundary | Read result violates declared monotonic, read-your-writes, or bounded-staleness predicate | Eventual consistency permits temporary mismatch |
| Authorization or tenant leak | Principal-resource matrix, snapshot identity, and protected projection | Denied principal receives protected data or cross-tenant effect | Names such as `admin`, `private`, and `tenantId` do not define policy |
| Transaction atomicity | Operation failure boundary plus exact before-state projections | Failed operation commits a forbidden partial effect | Some APIs explicitly support partial success |
| Lost update or conservation failure | Version rule or conservation equation | Complete overlapping transaction trace violates exact transition | Last-write-wins and approximate counters may be intended |
| Idempotency failure | Exact request/key scope and durable effect or replay-response rule | Same key and request produces a forbidden second effect or differing exact replay | HTTP method names alone do not define business idempotency |
| Queue duplicate, loss, or reordering | Delivery guarantee, partition/key scope, deduplication window, and complete offset boundary | Trace violates the exact declared guarantee | At-least-once permits duplicates; multiple partitions do not provide global order; retention and compaction permit absence |
| Dead-letter misuse | Retry budget, retryability classifier, and final routing contract | Message moves to a forbidden destination or exceeds exact attempts | Broker DLQ policy is application-specific |
| Cache staleness | Cache-key dimensions, validator semantics, freshness or invalidation boundary | Response bytes or version violate exact key or boundary | Stale-while-revalidate and application freshness policies vary |
| Performance regression | Pinned hardware/load/environment plus application SLO and statistical decision rule | Complete run exceeds authored bound under valid experiment | A timing spike is environment-dependent, and repetition alone does not prove product intent |

Several Tier B mechanisms already exist in Reproit's `contract`, state-preservation, backend effect,
authorization, atomicity, concurrency, and lifecycle families. The research supports extending their
adapters and contract-authoring ergonomics, not creating competing heuristic oracle IDs.

### Tier C: never confirm without a contract

These signals should guide exploration or generate a proposed contract. By themselves they cannot
meet the rule:

- blank screenshots, visual asymmetry, overlap, clipping, low contrast, or unexpected whitespace;
- `[object Object]`, `undefined`, stack-like text, spelling, suspicious copy, or log words such as
  `error`, `fatal`, and `exception`;
- browser console errors, failed requests, 404, 5xx, GraphQL `errors`, or a rejected promise;
- slow frames, high memory, CPU spikes, retries, duplicate-looking calls, or long loading states;
- cross-browser, cross-device, or cross-version divergence;
- model judgments, common-sense rules, issue-label frequency, or similarity to a prior bug;
- nonzero TUI or CLI exit codes, since applications use them for ordinary validation and user error;
- missing accessibility metadata on native roles unless a platform or authored rule requires it;
- a queue redelivery, out-of-order messages across partitions, or a database serialization abort.

One current rule deserves tightening: a repeatable 5xx response is not universally a zero-FP bug.
HTTP 5xx means the server reports an error or inability, but an application may intentionally and
documentedly return 500, 503, or another 5xx condition. `server-error` should confirm only when the
pinned application contract excludes that response, or when a more specific authored invariant is
violated. Otherwise it is a candidate and the oracle returns `ABSTAIN`.

Likewise, a failed same-origin asset request is conclusive only if an application-owned manifest or
loaded document semantics establish that the resource is required for the tested state. Prefetch,
fallback, optional fonts, source maps, and abandoned requests are normal counterexamples.

## Framework insertion design

### Web, Electron, and browser-backed Tauri

Collect one settled evidence bundle per state:

- DOM and browser-computed accessibility tree with backend node IDs;
- exact route and document identity;
- network request and response bytes before application decoding when available;
- first-party uncaught exception and renderer process status;
- authored contracts resolved to stable element and operation identities.

Run semantic checks on the computed accessibility tree, not on raw `aria-*` text alone. Run HTTP
checks at the network adapter. Electron can add renderer and main-process crash ownership. Tauri
must `ABSTAIN` for evidence its WebDriver surface cannot obtain, such as authoritative document HTTP
status.

### Android

Use a reset AVD and record API level, architecture, application ID, build digest, permissions, and
device health. The UI adapter reads `AccessibilityNodeInfo` through UiAutomator/Appium. A separate OS
evidence adapter clears and captures logcat, ANR traces, tombstones, and `ApplicationExitInfo` for
the exact package and interval. Perfetto is supporting attribution evidence, not itself an intent
oracle. Reset between clean replay attempts.

### iOS

Use a reset simulator with pinned runtime, bundle ID, build, permissions, and crash-report directory.
XCTest/Appium supplies accessibility elements, labels, values, traits, enabled state, and geometry.
`simctl` and the simulator diagnostic store supply application crash and watchdog records. Treat
Apple's audit output as authoritative only for the exact documented audit predicate; retain the
underlying element evidence rather than promoting a human-readable warning string.

### Windows UIA

Run in the native Windows VM. Correlate UIA elements to the owned process ID and top-level window.
Read UIA Name, ControlType, IsEnabled, IsKeyboardFocusable, bounding rectangle, and advertised
control patterns. Evaluate only specification-defined pattern invariants or application contracts.
An unsupported pattern is not a failure. Capture Windows Error Reporting or event evidence for
crashes, but do not call a temporarily unresponsive UIA request a hang without an OS state or an
authored responsiveness boundary.

### Linux AT-SPI

Run GUI targets with the accessibility bus enabled in the bounded Docker worker. Correlate the
AT-SPI application root and process. Snapshot `Accessible`, `Action`, `State`, `Relation`, and
`Value` interfaces after event quiescence. Virtualized or defunct objects force `ABSTAIN`. Native
signals and wait status remain a separate process oracle.

### TUI and terminal applications

The PTY adapter owns terminal negotiation, decodes the byte stream, and maintains the exact grid,
cursor, modes, input sequence, child process, and wait status. Safe default proof is limited to an
owned fatal signal, uncaught runtime crash, malformed output against an explicitly adopted terminal
protocol, or an authored grid/state/action contract. A nonzero exit, empty grid, strange text,
unsupported mouse mode, or lack of transitions is not automatically an application bug. Runner and
terminal-emulator protocol mistakes must be reported as Reproit infrastructure defects.

### HTTP and backend runtimes

Put transport checks at a byte-preserving reverse proxy or SDK boundary and semantic checks after
exact operation selection. Pin OpenAPI, GraphQL, JSON Schema, protobuf, or application contract
digests. Store request bytes, response bytes, status, headers, principal, operation ID, effect scope,
build, and trace completeness. Framework adapters for Express, FastAPI, Django, Rails, Spring,
ASP.NET, Axum, Go, and others should emit one common typed event model. Framework names and handler
names never supply authority.

### Databases

Use least-privilege read-only inspection for acquisition campaigns. Pin engine/version, database,
schema digest, snapshot, and constraint identity. Prefer DBMS validation commands and catalog state
over ORM inference. Mutation-based atomicity or concurrency campaigns require disposable databases,
seed fixtures, explicit authorization, strong isolation metadata, exact before/after projections,
and guaranteed teardown.

### Queues and streams

Capture protocol and application layers separately:

- protocol identity: broker, cluster, topic/queue, partition/link, producer/consumer, transaction,
  delivery tag or offset, settlement/ack, and reconnect epoch;
- application identity: AsyncAPI digest, channel, operation direction, message schema, correlation
  ID, actor, and authored delivery guarantee;
- completeness: start offsets or unsettled map, end boundary, retention/compaction configuration,
  consumer isolation, and all reconnects.

Schema contradictions can be checked per complete message. Ordering, loss, duplicates, and
exactly-once claims require the full declared scope and configuration. Kafka idempotence does not by
itself prove end-to-end exactly-once processing; committed-only consumption and transactional effect
boundaries are also required.

## Recommended implementation order

1. Add a shared `semantic-contract` evaluator for required names and numeric range contradictions.
   Start with web WAI-ARIA because its role requirements and computed-name algorithm are normative.
2. Map the same typed evidence into Android, iOS, UIA, and AT-SPI, but enable only rules backed by
   each platform's explicit audit requirements. Do not assume every platform role matches ARIA.
3. Add Android ANR and iOS watchdog evidence as process-owned native-crash subtypes with stale
   artifact and host-health gates.
4. Add HTTP prohibited-body/framing and OpenAPI undocumented-response checks. Tighten generic
   `server-error` so documented 5xx behavior abstains.
5. Add AsyncAPI message schema and direction validation. Then add AMQP settlement state and Kafka
   transactional visibility as protocol-specific checks.
6. Add a read-only PostgreSQL constraint validator on disposable campaign databases. Generalize
   only after a second engine demonstrates the common evidence shape.
7. Build contract suggestions from heuristic candidates and repository issue research. Suggestions
   remain reviewable drafts until adopted by the application or campaign manifest.

## Required negative tests before any oracle ships

Every oracle needs counterexamples proving it abstains on legitimate behavior:

- hidden, disabled, virtualized, transient, and defaulted accessibility nodes;
- modal focus containment, intentional blank routes, optional assets, and deferred loading;
- documented 4xx and 5xx responses, GraphQL business errors, partial and incremental responses;
- HTTP proxy rewriting, capture truncation, compression, HEAD, 204, 304, and connection close;
- DB constraints that are disabled, deferred, or intentionally `NOT VALID`;
- queue reconnects, redelivery, at-least-once operation, multiple partitions, compaction, retention,
  consumer-group rebalance, and transaction abort;
- stale crash reports, OS kills, user termination, memory pressure, and unhealthy emulators;
- nonzero CLI exits used for input errors and ordinary control flow.

The positive fixture must produce one exact `VIOLATION`; the negative fixture must produce
`SATISFIED` only with complete proof; every incomplete or ambiguous fixture must produce `ABSTAIN`.
