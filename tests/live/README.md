# Live validation

All files under this directory use actual Agency Relay API keys and deployed Provider/Worker endpoints. They **must not** fall back to mocks or interpret a Provider-side failure as task completion.

## Codex API examples

Use a scoped Relay test key in `MINI_ONLY_CODEX_SURFACE_API_KEY`. Never pass ChatGPT tokens to these examples. They spend real credits. For a CLI-free run choose **Codex-API** in [Live](../../.github/workflows/live.yml), or run the explicit files below with the pinned Node and pnpm versions. An unfiltered Live run includes external clients.

```sh
pnpm exec vitest run --config vitest.live.config.ts --no-file-parallelism tests/live/codex/catalog.test.ts tests/live/codex/contract.test.ts tests/live/codex/core.test.ts tests/live/codex/realtime.test.ts tests/live/codex/media.test.ts
```

| Scope | Executable examples and evidence |
| --- | --- |
| Codex-API | [Catalog](codex/catalog.test.ts), [HTTP compatibility and WebSocket responses](codex/contract.test.ts), [SSE and compaction](codex/core.test.ts), plus both stable scopes below. A controlled unary rejection only tests compatibility. |
| Codex-Realtime | [Call and observers](codex/realtime.test.ts) and [session requests](codex/live-session.ts). Send a different phrase during non-silent output. Verify overlap and both input transcripts on the data channel and both observers. Also check standalone Realtime audio and transcription. Requested names do not prove which model served the call. |
| Codex-Media | [Media](codex/media.test.ts) uses FFmpeg. Transcribe the fixture, recognize inline images and audio, create and upload a file, confirm it, compare downloaded bytes and recognize the file by ID. Decode a voice preview, search for image links and edit a generated image. Signed transfers use no bearer. The test upload may remain upstream because this surface has no delete operation. |
| Codex-Diagnostics | [Diagnostics](codex/diagnostics.test.ts) runs separately. Install Chromium with `pnpm exec playwright install chromium`. Probe independent speech, PDF screenshot bytes, Live POST, standalone Live sockets and two changing H.264 scenes per model. The canvas uses no camera. Rejections, missing media and incorrect visual answers fail this job. |

Run one scope locally by selecting only its test file. No workflow supplies a personal test credential. For separately authorized **local** private probes, set `MINI_PERSONAL_CHATGPT_TEST_KEY` to an owner-bound Relay test key and filter the diagnostics file with `-t`:

- `LIVE_REAPPLY_VOICE=1` and `-t 'reapplies'` send the selected value and read it back. This checks acceptance of an unchanged setting only.
- `MINI_PERSONAL_CHATGPT_TEST_ROOM` and `-t 'uploads one private'` require an isolated room you own. The probe leaves one synthetic image there and follows only the issued first-party content path. Other Estuary variants remain untested.

Do not retry uncertain creates. Keep media, credentials, SDP, signed links, transcripts and provider bodies out of logs and uploaded artifacts.

## Selection and ownership

`.github/workflows/live.yml` is the single entry point. Each current `tests/live/**/*.test.ts` file is one fixed Job. There is no matrix. `.github/actions/setup-live/action.yml` only prepares the pinned Node/pnpm environment; it does not select or wrap tests.

`needs` follows a result dependency, not a directory:

- In Full, Reachability checks `/healthz` on the three production hosts before the normal provider graph.
- Codex runs Catalog, then Contract, then Responses. Realtime and the Codex CLI wait for Responses.
- Grok runs Catalog, then Responses. Audio, Files, Images, Videos and the Grok text CLI wait for Responses. The Grok image CLI waits for Images. The Grok video CLI waits for Videos. The video owner check uses the separate `agency-relay-2` Grok key. It does not create a user or use the admin secret.
- xAI runs Catalog, then Responses. Audio, Files, Images, Videos, WebSocket, Resources and Public URL wait for Responses. Responses also receives the Grok surface key because that file checks cross-surface denial.
- Authority · Access waits only for Reachability. Authority · Credits waits only for Reachability; it creates its own user.
- Accounting · Billing waits until every Job that can write the Codex Responses, Grok Responses, Grok Images or Grok Videos ledgers has finished. It still runs when one of those Jobs failed, and it does not run after cancellation. Its own calls must be the only new rows in that window.

Schedules and manual Full runs use the normal graph. Media and Diagnostics are manual only. The selector rejects conflicting choices. Keep Full selected when using a legacy boolean. A failed parent skips its children. Each file runs once. A new Live file needs its own Job and an explicit `needs` edge. Do not add it by widening a directory glob.

Credit-Reconciliation or legacy `credit_reconciliation_only=true` with the other selectors false runs only
the fixed Credit reconciliation Job: three successful Responses invocations,
one Grok provider-rejected model invocation, one wrong-grant denial and required
free catalog/operator reads. It changes no permissions, policies or bindings and
has no paid retries. Its dedicated-user operator snapshots prove projection
deltas only. Final acceptance also requires independent, exact-owner D1 receipt
and audit identity readback by the release operator, as specified in
[Credit operations](../../docs/operate/credits.md#live-acceptance). A Job PASS alone
is not a complete receipt-identity proof or a full Live PASS.

Full and the legacy `realtime_only=true` selector use one call with the first configured model. The latter runs only Realtime. Use Codex-Realtime for both requested models and the independent socket. A focused pass does not establish full Live acceptance.

xAI-Audio or legacy `audio_diagnostic=true` selects one xAI STT WebSocket
using the same checked-in spoken fixture and outcome oracle as the normal
WebSocket gate. No TTS, HTTP STT or catalog call runs. All normal graph jobs are
unselected. The job emits fixture lengths/format, event counts and transcript-match
booleans only. Success establishes this STT operation, not full Audio or Live
acceptance. This selection needs separate operator authorization; it does not
retry the full graph.

The PCM16 WAV reader accepts observed unknown-size data declarations
`0x7fffffff` and `0xffffffff` using actual remaining bytes. Ordinary declared
lengths still require complete data; empty or silent samples remain invalid.

## Success evidence

Use a completed Provider terminal state, real response content, completed SSE, a validated media artifact, or a completed asynchronous video job as appropriate. A 200 status, SSE Content-Type, open route, empty result collection, or unsuccessful terminal state **alone** is not a completed task.

External-client tests use isolated synthetic HOME directories with real scoped API keys; CI operator credentials must not be inherited by the installer process. Tests that create external resources must clean their own IDs in failure paths where the Provider API supports it.

Codex compaction must produce a nonempty opaque item and complete a subsequent
request that uses it to recover prior synthetic context. Accept either
`response.output_item.done` or the final response output as the item carrier;
trigger and completion event names alone are insufficient. Keep the item and
continuation output in memory and use secret-safe failure assertions.

xAI compact proof keeps the complete returned output array unchanged and appends
one question that does not repeat the synthetic fact. The continuation must
complete and recover that fact. HTTP and WebSocket speech proof requires actual
audio samples and the known spoken fixture's transcript, not just an open route
or a completion event. STT requires `transcript.done` plus a known-phrase match
in its terminal text or one individual locked `transcript.partial` with boolean
`is_final=true`. Unlocked text and phrases assembled from separate partials do
not establish the result. The provider's [STT event contract](https://docs.x.ai/developers/model-capabilities/audio/speech-to-text)
defines locked chunks separately from completion. WebSocket Responses requires generated text and a
successful terminal state; Voice requires audio, its assistant transcript and
completion. Chunk counts and chunk boundaries do not decide success.

Failure assertions expose only safe scalar/boolean projections or fixed errors,
not whole provider/client bodies. Credits cleanup attempts every owned key and
personal policy removal, confirms their effects, and preserves both task and
cleanup failures. The created test user, revoked-key records and usage/audit
history remain as metadata; there is no user-deletion endpoint in this workflow.

The Codex CLI gate uses the unchanged official non-interactive installer with its
supported GitHub Releases source in an isolated HOME. Native curl controls own
connection and transfer stalls: 10-second connection establishment, and 60 seconds
below 1 byte/s. There is no installation wall-clock deadline. CLI execution retains
its separate limit; the CI Job still has its declared overall cancellation bound.

## Coverage limits

This suite still does **not** establish successful xAI Batch submission/results/cancel, deferred Chat completion retrieval, Documents Search, or creation of realtime client secrets. Those shared-authority workflows require explicit valid fixtures and honest independent outcome oracles before being counted as covered. Deployed Feishu login and production MCP authorization are separate release acceptance boundaries.

See [surfaces](../../docs/product/surfaces.md) for the exact Plan allowlists and [verification gates](../../docs/develop/gates.md) for the L2/L3 evidence boundary. No executed Live history or key availability is inferred from this source tree.
