# OSS-100 deferred web adapter review

Date: 2026-07-19

Scope: the 18 `web` targets whose `metadataStatus` is `defer` in
`reports/oss-100.json`. This review did not start an application, contact a remote
repository, or modify `targets.json`.

## Result

No target currently meets the evidence and safety gate for an adapter proposal.
There are therefore no proposed `targets.json` patches in this report.

- `nextchat-web` has a local mirror and worktree at the exact selected revision.
  Source inspection confirms that it can proxy or directly issue requests to many
  external services. The current lab does not provide outbound network isolation
  or an action deny-list.
- The other 17 selected targets have neither a mirror under `.cache/git` nor a
  worktree under `.work`. Their catalog blockers remain credible, but adapter
  commands cannot be validated against the immutable revision without contacting
  the remote repository, which this review was explicitly prohibited from doing.

Absence of a checkout is an evidence blocker, not a claim that a target can never
be adapted. Any later promotion review must first make the pinned revision
available locally, then inspect and validate that exact source.

## Campaign gate observations

The current harness provides useful but incomplete controls for these targets:

- `src/lab.mjs` accepts a web target when its configured target URL is loopback.
  It does not prove that the target server binds only to loopback.
- `safeEnv()` passes a reduced environment and gives the child a disposable home,
  so ambient application and cloud credentials are not inherited.
- Setup and run commands have timeouts, bounded output, and process-group cleanup.
- There is no child-process or browser egress policy. A loopback application can
  still contact public services, and browser requests can leave loopback.
- There is no per-target UI action deny-list. Automated exploration can activate
  submit, playback, deployment, download, or administration controls.
- The harness has no declarative lifecycle for auxiliary databases, caches,
  object stores, mock APIs, seeded accounts, or disposable application fixtures.

These missing controls are decisive for the external-side-effect targets below.
The auxiliary-service limitation is decisive where a representative screen cannot
be reached without a stateful stack.

## Target findings

### `freecodecamp-web`

- Checkout: absent at revision `1e192373bb7092a1732b01aceab38d98a3a99131`.
- Blocker: representative learner flows require the API, database, seeded
  curriculum/user state, and coordinated frontend/backend processes. The lab has
  no bounded auxiliary-service and fixture lifecycle.
- Decision: keep deferred. No adapter proposal can be validated from local source.

### `immich-web`

- Checkout: absent at revision `557189d7a8c182b3f4271bb31db2228f3844b68b`.
- Blocker: useful photo-management screens depend on the server, database, cache,
  and deterministic disposable media fixtures. A frontend-only launch would not
  represent the application, while the required stack is outside the current lab
  lifecycle.
- Decision: keep deferred.

### `vue-element-admin-web`

- Checkout: absent at revision `6858a9ad67483025f6a9432a926beb9327037be3`.
- Blocker: the reviewed revision has no lockfile and uses a remote mock/login API.
  That makes dependency installation non-deterministic and runtime exploration
  non-isolated. The lab cannot replace the API with a verified local fixture or
  block fallback egress.
- Decision: keep deferred.

### `nextchat-web`

- Checkout: present; `HEAD` exactly matches
  `706a18b95b714ab29b2a4842d3b9ff4f887935d5`. The worktree has only the existing
  untracked `.reproit/` directory, and the repository contains `yarn.lock`.
- Source evidence: `next.config.mjs` rewrites application routes to public OpenAI,
  Azure OpenAI, Google, Anthropic, Alibaba, and Google Fonts endpoints. Client code
  also contains direct public fetches, including the MCP market endpoint, update
  checks, prompt loading, sharing, and text-to-speech. The composer can reach the
  provider proxy routes even when the inherited environment contains no API key.
- Blocker: loopback binding and empty credentials do not prevent external requests.
  The current browser runner has neither egress denial nor a rule forbidding send,
  share, update, MCP, or text-to-speech actions.
- Decision: keep deferred. Do not propose an adapter until both browser and server
  process egress are fail-closed, or the exact pinned source is patched to replace
  every external route with a bounded loopback fixture and risky actions are denied.

### `ruview-web`

- Checkout: absent at revision `e6f26e9ac982aadaa18c8271ec65d29a302e49ec`.
- Blocker: representative behavior needs native wireless capture or hardware plus
  backend services. Static browser UI coverage would misrepresent product behavior,
  and no deterministic hardware fixture is configured.
- Decision: keep deferred.

### `union-web`

- Checkout: absent at revision `a934195d1ff218ced97354836266180e1ff6b6a9`.
- Blocker: representative workflows require blockchain network services, wallet
  state, and a configured local stack. The lab does not provide disposable wallets,
  bounded chain services, or an action policy preventing transactions.
- Decision: keep deferred.

### `superset-web`

- Checkout: absent at revision `3818152191286f3d6e35f7273a17fa3048611641`.
- Blocker: useful analytics screens require Python services, a metadata database,
  authentication, and seeded datasets. The lab cannot bootstrap and tear down that
  stateful stack as part of a target adapter.
- Decision: keep deferred.

### `memos-web`

- Checkout: absent at revision `a9ac008a689cf45b977ae47d904ac5392f055851`.
- Blocker: useful flows require a Go server, persistent database, and deterministic
  account bootstrap. The current target schema has no fixture/bootstrap phase or
  ephemeral data ownership contract, so exploration could not start from a known
  credentials-free state.
- Decision: keep deferred pending pinned-source review and a disposable local
  bootstrap design.

### `coolify-web`

- Checkout: absent at revision `e7dff30b7c998c301fd91bd169727b90c59ec291`.
- Blocker: this infrastructure manager requires multiple services and privileged
  host/container integration. Automated UI actions can create, deploy, or destroy
  resources. A disposable home and loopback URL do not contain those host effects.
- Decision: keep deferred.

### `gitea-web`

- Checkout: absent at revision `f803f8e26946aceb2e3e309ea85dd90a19205f88`.
- Blocker: representative screens require a built server, deterministic database,
  repository fixture, and account bootstrap. The lab lacks an owned fixture phase
  and an action policy for repository/account mutations.
- Decision: keep deferred pending a validated ephemeral single-node configuration.

### `appwrite-web`

- Checkout: absent at revision `f962b03a6ecab2e69e59dbb21676346cb5eccdea`.
- Blocker: the console is meaningful only with the backend Docker services and a
  bootstrapped project. That is a stateful multi-service lifecycle, and console
  exploration can perform administrative mutations.
- Decision: keep deferred.

### `plane-web`

- Checkout: absent at revision `dc9d80b2d2a499b967f0b541e083b283f463719f`.
- Blocker: representative project-management flows require API, database, cache,
  object storage, and seeded account/workspace state. Those services and fixtures
  are not owned or bounded by the current adapter lifecycle.
- Decision: keep deferred.

### `cobalt-web`

- Checkout: absent at revision `a636575b09de1fc55d9b8cd98cac88f5f2f16b42`.
- Blocker: the frontend depends on a media-download API and third-party media
  services. Exploration can initiate downloads or contact public origins. No
  verified loopback API fixture or fail-closed egress policy exists.
- Decision: keep deferred.

### `vue2-elm-web`

- Checkout: absent at revision `b85ff0220366be863868269177a4abf74c7a85ca`.
- Blocker: the legacy frontend depends on a separate API and includes external map
  and payment-like workflows. The lab cannot prove those paths stay local or deny
  side-effecting actions.
- Decision: keep deferred.

### `ruoyi-vue-pro-web`

- Checkout: absent at revision `e4e460d563a3b6f0b5255f9b061b258128ffd822`.
- Blocker: representative enterprise-admin coverage needs the Java backend,
  database, Redis, and seeded permission/account state. The current lab cannot
  provision that stack or constrain administrative mutations.
- Decision: keep deferred.

### `filebrowser-web`

- Checkout: absent at revision `fe7efb2e6afe66774cd86a5b0a03033bd514d0c0`.
- Blocker: a credible smoke requires a built Go server, disposable filesystem root,
  and deterministic authentication bootstrap. The target schema cannot declare and
  verify that filesystem containment or bootstrap state.
- Decision: keep deferred. This remains a plausible future candidate once the exact
  revision is locally available and fixture containment can be validated.

### `yesplaymusic-web`

- Checkout: absent at revision `df075cca247eab7bf8686155cb8cc9a1f4c7e271`.
- Blocker: search, login, and playback use unofficial or third-party services, and
  automated exploration can trigger those actions. Empty inherited credentials do
  not prevent public traffic.
- Decision: keep deferred until fail-closed egress and action denial exist.

### `chat-ui-web`

- Checkout: absent at revision `ffa7f16258691c555f895c7b4e8367047c038743`.
- Blocker: representative chat requires a model endpoint and MongoDB. A real model
  endpoint violates the credentials-free/local-only gate; no verified bounded
  loopback model fixture and database lifecycle are available.
- Decision: keep deferred.

## Re-review prerequisites

Before proposing any adapter from this set:

1. Place a local mirror containing the exact selected commit in `.cache/git`.
2. Inspect the immutable worktree for bind flags, dependency lockfiles, runtime
   endpoints, telemetry/update checks, destructive controls, and fixture paths.
3. Require the launched server to bind only to `127.0.0.1`, not merely configure a
   loopback `target` URL.
4. For network-capable applications, deny non-loopback egress for both the browser
   and all target process descendants. Treat a denied request as recorded evidence,
   not as permission to fall through.
5. Add explicit denied UI actions or a target-owned deterministic local stub for
   submit, playback, download, deployment, wallet, and administration surfaces.
6. Give every stateful service and fixture an explicit size/time bound and teardown
   owner, then verify cleanup on success, failure, and timeout.
