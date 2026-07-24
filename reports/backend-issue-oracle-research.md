# Backend issue oracle research

Date: 2026-07-19

## Scope and decision rule

This audit sampled 20 closed GitHub issues from Actual Budget, Appwrite,
Supabase, Sentry, and Grafana. GitHub reported `stateReason: COMPLETED` for every
included issue at review time. Search and issue inspection were read-only.

The zero-false-positive rule is strict:

> Report `VIOLATION` only when Reproit can prove that an application-owned
> contract was violated using owned inputs, actions, and observations.
> Otherwise report `ABSTAIN`.

An issue being real, reproducible, or previously fixed is not enough to make a
generic oracle safe. The oracle must also know the applicable contract and rule
out allowed propagation delay, retries, canonicalization, authorization policy,
and external-service behavior.

Feasibility labels:

- `READY`: deterministic owned fixture plus direct postcondition can prove it.
- `CONDITIONAL`: safe only after explicit preconditions are established.
- `RESEARCH`: useful signal, but no generic zero-FP proof is available yet.

## Highest-value oracle families

1. State-preserving migration: identity, cardinality, and content survive a
   declared successful migration.
2. API semantic round trip: accepted writes remain semantically equivalent on
   read, including zero, false, empty collections, and escaped identifiers.
3. Authorization convergence: an acknowledged policy change controls the next
   request after a declared consistency window.
4. Idempotent retry and no-op: retries do not inflate completion counts, and a
   no-op does not create durable mutations.
5. Pagination completeness: walking a stable snapshot returns every unique row
   exactly once.
6. Cross-service identity: the same valid token resolves to the same principal
   at every service that declares support for that token type.
7. Delivery cardinality: one logical trigger and one active route produce the
   configured number of externally captured deliveries.
8. Resource lifecycle: shutdown releases owned state and repeated init/shutdown
   returns to the same baseline.

## Issue-derived candidates

### Actual Budget

#### 1. No-op bank sync creates unbounded CRDT writes

- Source: [actualbudget/actual#8390](https://github.com/actualbudget/actual/issues/8390)
- Pattern: idempotency, durability, unbounded append-only growth.
- Placement: Actual sync adapter plus SQLite/CRDT evidence reader.
- Candidate invariant: after a provider returns an identical transaction set,
  canonical transaction rows and durable CRDT message count must not change.
- Evidence: owned provider fixture, pre/post canonical rows, and pre/post message
  identities from the same disposable budget.
- Feasibility: `CONDITIONAL`. This is zero-FP only when the provider response is
  byte-stable and the application declares the second sync semantically no-op.
  Metadata heartbeats or nondeterministic provider fields require `ABSTAIN`.

#### 2. Off-budget import loses the supplied account association

- Source: [actualbudget/actual#8401](https://github.com/actualbudget/actual/issues/8401)
- Pattern: API postcondition, relational integrity.
- Placement: Node API adapter and Actual database/API readback observer.
- Candidate invariant: every accepted imported transaction has `account_id`
  equal to the valid account supplied in the request.
- Evidence: owned off-budget account ID, accepted import response, and readback
  of the created transaction by stable transaction ID.
- Feasibility: `READY`. A missing or different account is a direct contract
  violation. If the API reports partial rejection, Reproit must `ABSTAIN` rather
  than infer success.

#### 3. Upgrade leaves a query-visible schema mismatch

- Source: [actualbudget/actual#7710](https://github.com/actualbudget/actual/issues/7710)
- Pattern: migration completeness and schema compatibility.
- Placement: Compose lifecycle, SQLite schema reader, and application API probe.
- Candidate invariant: after the application declares migration success, every
  column referenced by the shipped query set exists and seeded rows remain
  queryable.
- Evidence: pinned old-version fixture, migration completion marker, schema
  snapshot, row identities, and post-upgrade API query.
- Feasibility: `READY` for pinned upgrade pairs. Never treat a transient startup
  query failure before migration completion as a violation.

#### 4. Running balance remains stale after transaction mutation

- Source: [actualbudget/actual#8475](https://github.com/actualbudget/actual/issues/8475)
- Pattern: cache invalidation and derived-state consistency.
- Placement: Actual semantic adapter with UI/API readback and transaction ledger.
- Candidate invariant: after an acknowledged edit and quiescence, displayed
  running balances equal the deterministic prefix sums of visible transactions.
- Evidence: owned transactions, acknowledged edit, stable ordering keys, ledger
  amounts, and accessibility/API balance values.
- Feasibility: `CONDITIONAL`. Reproit must know the account's ordering, cleared
  balance rules, and update-settled signal. Otherwise it must `ABSTAIN`.

### Appwrite

#### 5. Migration loses HTML document content

- Source: [appwrite/appwrite#2800](https://github.com/appwrite/appwrite/issues/2800)
- Pattern: migration durability and serialization.
- Placement: Appwrite Compose adapter plus source/destination API snapshots.
- Candidate invariant: a successful migration preserves document IDs and the
  canonical value of every schema-declared field.
- Evidence: generated documents containing HTML and edge-case strings, source
  snapshot, migration completion, and destination snapshot.
- Feasibility: `READY`. Compare canonical typed values, not raw JSON formatting.
  Removed or transformed fields must be declared in a migration manifest.

#### 6. Retried chunk upload inflates completion count and corrupts the file

- Source: [appwrite/appwrite#8402](https://github.com/appwrite/appwrite/issues/8402)
- Pattern: idempotent retry, serialization, and durable object integrity.
- Placement: fault-injecting HTTP proxy plus Appwrite Storage API adapter.
- Candidate invariant: `chunksUploaded <= chunksTotal`, every logical chunk
  index is represented once, and the downloaded object hash equals the source.
- Evidence: owned payload hash, deterministic interrupted request, retry trace,
  file model, and final download bytes.
- Feasibility: `READY`. A successful upload response plus a count overflow or
  content-hash mismatch is conclusive.

#### 7. Revoked function execute permission stays effective until redeploy

- Source: [appwrite/appwrite#10542](https://github.com/appwrite/appwrite/issues/10542)
- Pattern: authorization cache invalidation.
- Placement: Appwrite Functions and Auth API adapter.
- Candidate invariant: after the permission update is acknowledged and the
  documented consistency window expires, the revoked principal cannot execute.
- Evidence: principal identity, before/after policy readback, server timestamp,
  declared convergence window, and execution response.
- Feasibility: `CONDITIONAL`. Without a documented or measured authoritative
  convergence boundary, a successful immediate request is not zero-FP.

### Supabase

#### 8. CSV export duplicates primary keys

- Source: [supabase/supabase#27102](https://github.com/supabase/supabase/issues/27102)
- Pattern: serialization cardinality and identity preservation.
- Placement: Studio export adapter plus CSV parser and Postgres snapshot reader.
- Candidate invariant: for a stable table snapshot, exported primary-key
  multiset equals the database primary-key set exactly.
- Evidence: transactionally seeded table, source PK set, downloaded CSV bytes,
  declared CSV dialect, and parsed PK multiset.
- Feasibility: `READY`. Run against a quiescent owned table and reject malformed
  CSV before comparing it.

#### 9. Queue pagination hides rows sharing a timestamp

- Source: [supabase/supabase#47015](https://github.com/supabase/supabase/issues/47015)
- Pattern: pagination completeness and non-unique cursor handling.
- Placement: Supabase Queue API/Studio data adapter plus Postgres snapshot.
- Candidate invariant: traversing a stable queue returns every message ID once,
  even when more than one page shares the cursor timestamp.
- Evidence: one owned batch with identical `enqueued_at`, authoritative ID set,
  page requests, cursor values, and returned ID multiset.
- Feasibility: `READY`. Freeze producers and consumers during the snapshot.

#### 10. Queue mutation SQL fails to escape literals

- Source: [supabase/supabase#44554](https://github.com/supabase/supabase/issues/44554)
- Pattern: serialization, SQL construction, and mutation containment.
- Placement: Studio queue adapter, Postgres catalog snapshot, and SQL audit log.
- Candidate invariant: a valid queue name is treated as one literal value, and a
  queue mutation changes only the named queue and its expected catalog objects.
- Evidence: generated valid edge-case names, pre/post catalog identities,
  response, and database audit statement if available.
- Feasibility: `CONDITIONAL`. A syntax error is conclusive only for names the
  public contract accepts. Suspected injection based on request text alone must
  not be reported.

#### 11. Signing-key migration yields different principals across services

- Source: [supabase/supabase#46303](https://github.com/supabase/supabase/issues/46303)
- Pattern: authorization, protocol compatibility, and cross-service consistency.
- Placement: Supabase Auth, PostgREST, Storage, and Realtime adapters.
- Candidate invariant: a JWT issued by the configured active key resolves to its
  `sub` at every service that declares the algorithm and token class supported.
- Evidence: owned signing-key configuration, JWKS, issued token, token claims,
  and service-specific principal probes.
- Feasibility: `READY` in a disposable self-hosted stack. A service without an
  explicit support contract causes `ABSTAIN`, not `VIOLATION`.

### Sentry

#### 12. One metric alert produces duplicate notifications

- Source: [getsentry/sentry#104492](https://github.com/getsentry/sentry/issues/104492)
- Pattern: duplicate delivery, deletion tombstone, and route lifecycle.
- Placement: Sentry alert adapter plus an owned Slack-compatible webhook sink.
- Candidate invariant: one logical threshold transition, one active rule, and
  one route produce exactly the configured number of notification identities.
- Evidence: rule IDs and status, one injected metric transition, captured HTTP
  requests, notification IDs, and the settled evaluation window.
- Feasibility: `CONDITIONAL`. Retries can be legitimate. The sink must correlate
  stable logical delivery IDs or Sentry must declare at-most-once delivery.

#### 13. PUT/GET alert serialization drops accepted fields

- Source: [getsentry/sentry#115160](https://github.com/getsentry/sentry/issues/115160)
- Pattern: API semantic round trip and serializer drift.
- Placement: Sentry REST contract adapter with endpoint-specific canonicalizer.
- Candidate invariant: fields accepted and persisted by PUT remain semantically
  present in the following GET unless documented as write-only or normalized.
- Evidence: owned rule, successful PUT, GET, and versioned canonicalization map.
- Feasibility: `READY` for `fallthroughType`, tagged-event `value`, and named
  condition fields. Raw JSON equality is unsafe because ordering and defaults
  may be normalized.

#### 14. Valid Bearer token is ignored by an endpoint

- Source: [getsentry/sentry#112778](https://github.com/getsentry/sentry/issues/112778)
- Pattern: authorization protocol routing.
- Placement: Sentry Auth API adapter.
- Candidate invariant: a non-expired token issued by the same deployment, with
  required scope for `/api/0/auth/`, resolves to its expected principal.
- Evidence: token issuer, expiry, scopes, principal ID, endpoint contract, and
  HTTP response.
- Feasibility: `READY`. Do not generalize across token types or org-token
  allowlists without explicit endpoint support.

#### 15. Serializer strips numeric zero

- Source: [getsentry/sentry#110426](https://github.com/getsentry/sentry/issues/110426)
- Pattern: falsy-value serialization and API round trip.
- Placement: JSON boundary oracle reusable across REST and GraphQL adapters.
- Candidate invariant: schema-valid `0`, `false`, and empty collections retain
  their typed meaning through validation, persistence, and readback.
- Evidence: endpoint schema, accepted request, response, and stored/read value.
- Feasibility: `READY` when the schema explicitly permits the value. A 4xx is not
  a violation when the schema excludes it.

#### 16. Idle consumer grows to 9.3 GB

- Source: [getsentry/sentry#115357](https://github.com/getsentry/sentry/issues/115357)
- Pattern: resource lifecycle and unbounded retained memory.
- Placement: Linux cgroup/process observer plus Kafka traffic accounting.
- Candidate invariant: no generic invariant is currently safe. Memory may grow
  because of allocator behavior, caches, compaction, or configured retention.
- Evidence needed: cgroup ownership, traffic count, heap attribution, repeated
  controlled plateaus, and an application-declared bound or leak signature.
- Feasibility: `RESEARCH`. RSS slope or a threshold alone cannot satisfy the
  zero-FP rule. This oracle should emit `ABSTAIN` until retained owned objects or
  a declared memory bound proves the violation.

### Grafana

#### 17. Successful migration deletes every migrated dashboard

- Source: [grafana/grafana#126013](https://github.com/grafana/grafana/issues/126013)
- Pattern: migration durability, destructive reconciliation, and survivor set.
- Placement: Grafana Docker upgrade adapter plus SQLite/API snapshots.
- Candidate invariant: after successful migration and reconciliation, the set
  of non-deleted source dashboard UIDs equals the destination survivor set.
- Evidence: disposable source clone, migration marker, source UIDs, destination
  UIDs, resource history, and completed reconciliation marker.
- Feasibility: `READY`. This is one of the strongest campaign oracles because
  stable identities and exact counts prove the loss without visual judgment.

#### 18. OAuth user identity fails to survive an upgrade

- Source: [grafana/grafana#70203](https://github.com/grafana/grafana/issues/70203)
- Pattern: migration, identity uniqueness, and authorization continuity.
- Placement: Grafana versioned upgrade adapter plus a local deterministic OIDC
  provider.
- Candidate invariant: the same issuer and subject map to the same existing user
  after upgrade, without creating a duplicate or rejecting a valid login.
- Evidence: owned OIDC issuer, stable `iss` and `sub`, pre-upgrade user identity,
  migration success, login result, and post-upgrade user rows.
- Feasibility: `READY` with a local IdP and pinned upgrade pair. Email-based
  linking or changed provider configuration invalidates the precondition.

#### 19. Generated SQL fails for a valid identifier containing spaces

- Source: [grafana/grafana#117497](https://github.com/grafana/grafana/issues/117497)
- Pattern: identifier serialization and generated-query validity.
- Placement: SQL-expression generator adapter and the same parser/executor used
  by Grafana.
- Candidate invariant: for every schema-valid reference ID, generated SQL parses
  and resolves to exactly that logical source relation.
- Evidence: generated valid identifier, generated SQL, parser result, and result
  relation identity.
- Feasibility: `READY`. Restrict generation to identifiers accepted by the
  creating API. Parser errors for deliberately invalid IDs require `ABSTAIN`.

#### 20. Identifier quoting is non-idempotent or fails to escape delimiters

- Source: [grafana/grafana#123183](https://github.com/grafana/grafana/issues/123183)
- Pattern: serialization and dialect-specific quoting.
- Placement: property oracle in the SQL generation layer, parameterized by
  declared database dialect.
- Candidate invariant: quoting then parsing yields the original identifier, and
  quoting an already quoted identifier does not change its meaning.
- Evidence: dialect, generated identifier corpus, quoted token, parser AST, and
  round-trip value.
- Feasibility: `READY` at the library boundary. Do not apply MySQL quoting rules
  to ANSI, PostgreSQL, SQLite, or datasource-specific dialects.

## Recommended implementation order

### Tier 1: implement now

These are direct, deterministic, and broadly reusable:

1. API semantic round-trip oracle.
2. Migration survivor-set oracle.
3. Primary-key and content multiset oracle for export/migration.
4. Stable-snapshot pagination completeness oracle.
5. Chunk retry integrity oracle.
6. Cross-service JWT principal oracle.
7. Dialect-aware identifier round-trip oracle.

### Tier 2: implement behind explicit contracts

These require target adapter declarations:

1. Authorization convergence window.
2. No-op mutation and idempotency keys.
3. Derived balance formulas and quiescence signals.
4. Notification delivery cardinality and retry semantics.
5. SQL mutation containment for accepted identifiers.

### Tier 3: keep as research probes

Resource leak detection should collect evidence but return `ABSTAIN` unless an
application-specific bound or retained-object proof exists. Generic RSS limits,
log error matching, HTTP 5xx detection, and timeout detection are not zero-FP
application oracles by themselves.

## Framework model

Every oracle should have the same result contract:

```json
{
  "outcome": "VIOLATION | SATISFIED | ABSTAIN",
  "contract": "versioned target-declared contract id",
  "preconditions": [],
  "ownedEvidence": [],
  "expected": {},
  "observed": {},
  "abstainReason": null
}
```

Required safeguards:

- `SATISFIED` means the named contract was exercised and held. It does not mean
  the application is bug-free.
- Missing schemas, ambiguous consistency windows, unsupported token types,
  external provider drift, and non-quiescent datasets force `ABSTAIN`.
- Comparisons use typed canonical values and stable identities, never screenshots
  or raw JSON text when semantic normalization is allowed.
- State-changing trials run only in disposable workspaces with pre/post snapshots
  and guaranteed cleanup.
- A candidate must reproduce on three clean resets before campaign promotion,
  but repetition never repairs a missing contract.

## Bottom line

Nineteen of the 20 sampled issues yield a practical `READY` or narrowly scoped
`CONDITIONAL` oracle. The strongest general investments are semantic round-trip,
migration survivor sets, pagination completeness, retry integrity, and
cross-service identity. Resource thresholds and generic error detection remain
useful discovery signals, but they must not be promoted as zero-FP violations.
