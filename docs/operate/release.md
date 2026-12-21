# Release and rollback

This page owns release operations. Do not change live data, secrets or traffic merely because documentation or an implementation issue exists.

Use the current workflow and native CLI help for exact deployment commands; do not invent flags. Record real operation identities and results in the owning release issue/PR rather than a second local release ledger.

## Pre-release

Confirm the intended repository revision and clean working tree. Use [verification](../develop/gates.md): relevant static checks and deterministic tests first; bounded live evidence only where an actual deployment boundary is in scope. Record the current Cloudflare deployment/version before switching traffic.

Documentation-only changes do not require provider probes, a Worker deployment or a D1 migration. A code merge is not a successful rollout.

## Database changes

Use the native Wrangler migration path. List pending migrations against the intended D1 database, apply them in ascending order, then read back the migration list and the affected schema/data invariants. A local schema test does not establish deployed D1 state. Do not run a migration again after an unknown outcome until its authoritative state is reconciled.

Every account is explicitly a human or a service, and the database rejects a change of kind. A rollback target must preserve account kinds, session epochs, RBAC, ownership and fail-closed credit policy. Database changes must preserve existing keys, bindings, policies and usage unless their change is explicitly authorized.

Keep one-time upgrade proofs only while the upgrade is pending. Once its effects are confirmed, remove copies of retired writers and completed transition tests. Test the current schema and current operations instead. Migration files remain inputs to Wrangler and fresh database construction; they are not a development narrative.

## Acceptance evidence

Record the deployed revision and the actual release and Live results in the owning release issue. Keep tests bounded and revoke temporary keys. For the Feishu console, use the deployed redirect, organization mailbox, and session. A mocked token exchange does not prove the live Feishu app. Verify xAI with explicitly delegated temporary authority only where needed; do not probe broad shared-team operations merely to get a green smoke.

## Worker release mechanism

The [CI workflow](../../.github/workflows/ci.yml) builds one candidate per checkout:
Console runtime assets, binding types and the final Worker bundle.
Its manifest binds file digests to the actual Git SHA and tree. Type, runtime,
design and browser jobs download and verify that same candidate by the upload's
immutable Artifact ID. Attempts have separate artifact names; reruns do not
overwrite earlier evidence or select a package by a mutable name. Browser fixtures
still bundle their Node-only test adapter; they do not regenerate Console assets.
The final Worker bundle also receives a no-bundle local runtime smoke. A PR merge
checkout is not relabeled as the standalone head SHA.

After all required jobs succeed on a push to `main`, the reusable
[release workflow](../../.github/workflows/release.yml) automatically uploads that
same Worker bundle with `--no-bundle`. It does not rebuild or fall back to source.
Release jobs are serialized and reject a superseded main SHA. Candidate artifacts
are retained for 30 days; deployed packages and scalar deployment evidence are
retained as `worker-<SHA>` GitHub Releases. A release archive proves package
retention and deployment readback, not that later health/readiness checks passed;
read the linked Actions result as well.

The workflow reads production before upload and again before cutover. It requires
an identified single-version deployment, a D1 migration ledger that names exactly the
repository's migration files, required
secrets, exact variables/DB bindings, stable Durable Object namespaces and runtime
flags. A
configuration change (in `wrangler.jsonc` or the private production settings), a
migration or an authored egress-proxy change stops automatic release. After applying
the migration, and with the proxy deployment ordered as described below, an operator approves the release by running CI on
`main` through `workflow_dispatch` with `approve_config_change`; that run releases
the same way, still checks the D1 migration ledger, and skips
only the comparisons against the running version. It never applies migrations, changes routes, deploys egress,
rotates credentials or rolls back automatically. The preceding version remains
the code recovery target only while its schema and authority stay compatible.
An unknown upload/deployment result requires readback before another write.

An approval run does not build or verify a candidate that is already verified. It
looks for a completed earlier run of the CI workflow for a push or dispatch on `main`
at the same commit in which every job other than the release jobs passed in the latest
attempt; a failed, cancelled or skipped job disqualifies the run, whatever its name.
From that run it takes the one candidate uploaded while the build job of that attempt
ran, by its immutable Artifact ID. The release job downloads that artifact and
verifies its manifest against the checked-out SHA and tree and every file digest
before it reads production, then releases as usual. Such an approval run proves the
release steps only: the migration ledger, the uploaded version's identity, cutover,
readback and smoke. The verification evidence is the earlier run, which
`release-evidence.json` names as `candidateRun`. When no run qualifies, for example
because the blocked run's jobs are still running, its candidate has expired or it
failed verification, the approval run builds, verifies and releases in full.

On a push to `main` and on an approval run, the `Release preflight` job makes the same
production reads as soon as the candidate is built, so a release that will be refused
is reported within about a minute while the verification jobs keep running. It runs
the `check` phase of [release control](../../scripts/release-control.ts), which
uploads, deploys and writes nothing. It is an early report only. The release job does
not depend on it and still makes its own reads before upload and before cutover;
production can change between the two, and the release job's result decides.

The public Wrangler file is a local build template. Production jobs materialize
an ignored `.wrangler.production.json` from that verified template and the
repository secret `WRANGLER_PRODUCTION_SETTINGS`. Supply a JSON
object with `name` (Worker name), `databaseName`, `databaseId`, `routes` (the
existing Wrangler route array), and `vars` with exactly
`ADMIN_DASHBOARD_HOST`, `CONSOLE_EMAIL_DOMAIN` and `RUNTIME_MCP_ORIGIN`, plus
`egressProxyServiceId`, the production egress VPC Service UUID. The public
template declares no VPC Service because local `wrangler dev` cannot emulate one; the
`EGRESS_PROXY` binding exists only in the production configuration. Include the MCP and console Custom Domains in `routes`.
The MCP origin is HTTPS without a trailing slash. The candidate archive contains
the local template. The production file and Wrangler command output stay on
the release runner. Public results omit production configuration values.

Repository Secrets `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` authorize
Worker version upload/deployment and read-only D1 ledger verification;
`ADMIN_SECRET` is used only for operator readiness. PR jobs receive no release
credentials. `CLOUDFLARE_API_TOKEN` is an account-owned token limited to Workers
Scripts Edit (version upload/deployment and readback), D1 Read (the preflight
`d1_migrations` query) and Connectivity Directory Bind (uploading a version with the
`EGRESS_PROXY` VPC Service binding). Do not widen its authority to bypass a blocked
preflight; creating or editing VPC Services, tunnels, routes or DNS is operator work
with separate credentials.

Use one computed Git SHA for artifact identity. Upload a version with message exactly `release $GIT_SHA`, inspect version bindings/secrets-presence/compatibility flags, deploy the intended version to 100% traffic with the same annotation, and read back deployment status.

Full `wrangler deploy` can require access to every routed zone, including the dashboard custom domain. Prefer version upload/deploy for code when appropriate; route changes require an identity authorized for the affected zones. Release control requires the `global_fetch_strictly_public` runtime flag for provider fetches.

Durable Object class lifecycle changes require `wrangler deploy`; `versions upload`
cannot apply them. This command publishes the version and switches traffic, so
verify its actual Version ID and Deployment ID immediately afterwards. After a
class lifecycle migration, Cloudflare cannot roll back to a version before that
migration. A forward recovery build must retain the new class/binding and current
schema while restoring the required behavior. Do not delete the namespace to
recover code. See [Cloudflare's lifecycle deployment contract](https://developers.cloudflare.com/workers/versions-and-deployments/gradual-deployments/with-durable-objects/#durable-object-class-lifecycle-changes).

After cutover, the `smoke` phase of [release control](../../scripts/release-control.ts) checks Worker `/healthz` on the zone routes, operator `/admin/readiness` with every dependency ready (including `egress_proxy: configured`), and that each deployed Console asset has the candidate's bytes. A Cloudflare location can serve the previous version for seconds after cutover, so each asset that does not match yet is read again after doubling waits (2 s, capped at 16 s, at most 60 s in total per asset); every attempt is logged, and the phase fails, naming the asset path, only if the bytes never match. A changed client surface also needs its own exact reachability check. Models reachability is not a completed task. Changed Responses/transport paths require their owning bounded semantic evidence, not unrelated clients' release state.

## Diagnose before modifying authority

A red smoke blocks acceptance of the affected surface but does not identify its cause. Record the last proven stage: deployed version, Worker health, egress health/accept, Agency Relay authorization/admission, credential readiness, provider status/terminal event and semantic result.

A timeout or missing task result is not evidence that ChatGPT credentials are wrong. Use [transport debug](debug-transport.md) and the smallest next diagnostic gate. Do not repeatedly submit paid operations for a favorable sample. Read-only state/log inspection is not another product operation.

## Egress proxy operations

The egress proxy is the Node process in `deploy/egress-proxy/`. On the node it lives in
`~/egress-proxy` and runs as `egress-proxy.service`; `egress-tunnel.service` runs its
cloudflared connector. The production node is accessed through the operator's SSH alias
`egress-sg`. Use that alias for maintenance; resolve its address and SSH identity
from the operator's private configuration, not a hardcoded IP or key path.

The Worker reaches the node only through the `EGRESS_PROXY` Workers VPC Service
([invariant](../develop/responses.md#forwarding-and-egress)), an `http` Service on the `egress-sg` tunnel
targeting the proxy at `127.0.0.1:8789`, and authenticates with the secret
`EGRESS_PROXY_SECRET`. The node has no public Worker-facing hostname.
The connector must stay on cloudflared 2025.7.0 or later with the QUIC protocol and
outbound UDP 7844. Before an update, read back the Tunnel connector, local service
and active artifact directory on `egress-sg`.

Use release-identified directories, with `current` selecting the active release.
Keep the proxy and cloudflared units active/enabled; unit definitions remain under
`deploy/egress-proxy/`. Read the Tunnel readiness address from its service
configuration. `.env` and `.tunnel-token` in the service directory are
service-user-only. Worker and proxy `EGRESS_PROXY_SECRET` must agree. The proxy is
redeployed only when its own code or the Worker-to-proxy protocol changes
([design](../develop/responses.md#forwarding-and-egress)); [verification gates](../develop/gates.md)
select its checks.

For a `cloudflared` security update, follow the [official update guide](https://developers.cloudflare.com/tunnel/guides/update-cloudflared/)
and preserve the installation method: use the same package manager for managed
packages, or the official updater for a standalone binary. Select a release that
includes the required security fixes and verify the downloaded artifact before
restarting `egress-tunnel.service`. A connector-only update does not require a
proxy restart or a Worker deployment. Stopping a connector can interrupt active
SSE requests; do not promise connection continuity from replica count alone.

After restart, verify the running process executable's version, both services'
active/enabled state, Tunnel `/ready`, local proxy `/healthz`, and operator readiness.
Health checks prove reachability, not a completed Provider task. Record the exact
release and readback evidence in the maintenance commit or owning issue, not a
separate current-version ledger. Do not silently restore a version excluded by the
security advisory if recovery is needed.

Creating or editing a VPC Service requires Connectivity Directory Admin; attaching
it to a Worker requires Bind, and any account member with Bind can attach it to any
Worker, so `EGRESS_PROXY_SECRET` remains the egress authentication. `wrangler vpc
service update` replaces the whole configuration: read the full Service back after
every write. To replace the Service, create the new one and read it back, set
`egressProxyServiceId` in the private production settings, release with an approved
configuration change, and run a bounded smoke whose transport trace correlates the
Worker outcome with egress acceptance and outcome. Recover with a previous VPC-bound
version or by restoring the Service, tunnel or proxy.

### Deploy or roll back the egress proxy

A proxy release is the committed runtime files of one commit, `deploy/egress-proxy/*.mjs`
and `egress-protocol.json`, stored in `~/egress-proxy/releases/<full SHA>/` on
`egress-sg`. `current` is a symlink to the active release, and `egress-proxy.service`
runs `current/server.mjs`.

1. On a clean checkout of the commit to deploy, run the egress checks that
   [verification gates](../develop/gates.md) select.
2. Read back the node: `readlink ~/egress-proxy/current` (this is the rollback
   target), both units active, and `curl -s 127.0.0.1:8789/healthz` returning `ok`.
3. Create `releases/<SHA>/` and copy the runtime files into it. Never overwrite an
   existing release directory. Compare `sha256sum` on the node with the checkout.
4. Switch and restart:
   `ln -sfn ~/egress-proxy/releases/<SHA> ~/egress-proxy/current`, then
   `sudo systemctl restart egress-proxy.service`. The outgoing process closes its listener on
   SIGTERM or SIGINT. It keeps admitted streams open until they finish or
   `EGRESS_PROXY_DRAIN_TIMEOUT_MS` expires (default 25000 ms). New connections
   are refused. Requests arriving on an existing connection, including
   `/healthz`, receive 503 while draining. A clean drain exits 0. At the
   deadline it closes the remaining connections and exits 1. Look for
   `egress_drain_started` and, on timeout, `egress_drain_timeout` in the
   journal. Keep the deadline below the supervisor stop timeout (30 seconds
   in the supplied systemd unit).
5. Verify: the unit is active, `/healthz` returns `ok`, `readlink current` names the
   new SHA, and one bounded request shows `egress_request_accepted` and
   `egress_transport_outcome` in the proxy journal with the Worker's transport trace
   and its `origin` being the upstream origin. The proxy never logs a path.
6. If the change also needs a Worker release, approve it as described above. Neither
   side carries compatibility code for the other's previous version, so order the two
   deployments by what each side requires: a side that only starts sending what the
   other ignores goes first, and a side that starts requiring something goes after
   its counterpart sends it.
7. To roll back, point `current` at the previous release directory, restart, and
   repeat step 5. Roll back in the reverse of the deployment order.

When a unit file under `deploy/egress-proxy/` changes, install it to
`/etc/systemd/system/` and run `sudo systemctl daemon-reload` before the restart.
Record the deployed SHA and the readback in the owning issue.

## Rollback

Roll traffic by an explicit prior version ID with a clear annotation. Worker code rollback does not roll back D1 schema, secrets, TokenAuthority state, revoked keys, changed emails, or external provider effects.

Choose a schema-compatible prior version; when none exists, restrict access or stop affected traffic until safe recovery is established.

A safety rollback can be correct before root cause is known. Record it as a risk response, not proof of an unverified diagnosis. Never print secrets, pass them on CLI argv, or commit operator `.env`/local `.dev.vars`.
