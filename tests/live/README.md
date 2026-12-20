# Live validation

All files under this directory use actual Agency Relay API keys and deployed Provider/Worker endpoints. They **must not** fall back to mocks or interpret a Provider-side failure as task completion.

## Codex API examples

Use a scoped Relay test key in `LIVE_ONLY_CODEX_SURFACE_API_KEY`. Never pass ChatGPT tokens to these examples. They spend real credits. For a CLI-free run choose **Codex-API** in [Live](../../.github/workflows/live.yml), or run the explicit files below with the pinned Node and pnpm versions. An unfiltered Live run includes external clients.

```sh
pnpm exec vitest run --config vitest.live.config.ts tests/live/codex/catalog.test.ts tests/live/codex/contract.test.ts tests/live/codex/core.test.ts tests/live/codex/realtime.test.ts tests/live/codex/media.test.ts tests/live/codex/video.test.ts
```

| Scope | Executable examples and evidence |
| --- | --- |
| Codex-API | [Catalog](codex/catalog.test.ts), [HTTP compatibility and WebSocket responses](codex/contract.test.ts), [SSE and compaction](codex/core.test.ts), plus Realtime, Media and Video. A unary HTTP 400 is reported as skipped, with no inference claim. Malformed requests have separate rejection checks. |
| Codex-Realtime | [Call and observers](codex/realtime.test.ts) and [session requests](codex/live-session.ts). Speak to the assistant, receive audio and observe speech events on the data channel and both Sideband routes. Also check standalone Realtime audio. Requested names do not prove which model served the call. |
| Codex-Media | [Media](codex/media.test.ts) uses FFmpeg. Transcribe the fixture, recognize inline images and audio, create and upload a file, confirm it, compare downloaded bytes and recognize the file by ID. Decode a voice preview, search for image links and edit a generated image. Signed transfers use no bearer. The test upload may remain upstream because this surface has no delete operation. |
| Codex-Video | [Camera conversation](#video-conversation) with microphone input, client delegation and spoken output. |
| Codex-Diagnostics | [Diagnostics](codex/diagnostics.test.ts) runs separately. Install Chromium with `pnpm exec playwright install chromium`. Probe independent speech, PDF screenshot bytes, Live POST and standalone Live sockets. This job reports unconfirmed capabilities separately from the stable API checks. |
| Codex-Personal | [Personal routes](codex/personal.test.ts) plus Realtime and exploratory diagnostics under a dedicated personal key. Manual only. |
| Codex-Services | [Personal service queries](codex/services.test.ts). Separate manual job on main with a dedicated personal key. |

## Personal service queries

Run `pnpm exec vitest run --config vitest.live.config.ts tests/live/codex/services.test.ts`
with `LIVE_PERSONAL_CHATGPT_TEST_KEY`. The examples use synthetic threads, a synthetic
trace and a seven-day report window. Each admission uses Relay credit and the summary
request can consume model quota. Override `LIVE_MEMORY_MODEL` for another available model.
List plugins before loading app or skill details. Obtain readable account skills from the
installed catalog. Set `LIVE_REMOTE_ENVIRONMENT_ID` only for an existing environment you own.
Missing resources are skipped. The MCP example negotiates the protocol without calling tools.
A rejected request remains visible as a failure even if another query works.

The suite omits email, feedback, analytics submission, quota consumption, device registration,
pairing, authorization changes, plugin changes and upload URL creation. Local tests use
synthetic identities and an isolated upstream for these transports. No personal key belongs in
a checked-in configuration, report or workflow input.

## Personal subscription

Use an owner-issued Relay key bound to the member’s personal ChatGPT connection.
The local example assumes `LIVE_PERSONAL_CHATGPT_TEST_KEY` is already available in the process environment.
Keep OAuth tokens, key files and real room IDs outside the checkout.

```sh
export LIVE_ONLY_CODEX_SURFACE_API_KEY="$LIVE_PERSONAL_CHATGPT_TEST_KEY"
LIVE_REAPPLY_VOICE=1 pnpm exec vitest run --config vitest.live.config.ts tests/live/codex/personal.test.ts tests/live/codex/realtime.test.ts tests/live/codex/diagnostics.test.ts
```

The manual `Codex-Personal` workflow on `main` requires a separately provisioned
`LIVE_PERSONAL_CHATGPT_TEST_KEY` secret. It never uses the team key. It sends no
real room ID. It may spend credits and reports unavailable API operations as failures.
Only dispatch it for an authorized test subscription.

| Task | Result and limits |
| --- | --- |
| Realtime and Live | Check the WebRTC call with both Sideband routes and the standalone Realtime WebSocket separately from standalone Live WebSockets. A Live session denial does not imply a failed Sideband connection. |
| Voice preference | With `LIVE_REAPPLY_VOICE=1`, read the selected voice, PATCH the same value with an empty body and read it again. This checks acceptance of an unchanged setting. |
| Realtime client credential | Request a 60-second credential, check value, expiry and no-store handling in memory. Issuance does not establish a downstream connection. |
| Room attachment | Locally set `LIVE_PERSONAL_CHATGPT_TEST_ROOM` to an isolated messaging room you own and filter with `-t 'uploads one private'`. A synthetic PNG remains there. Read its metadata and fetch Estuary content via Relay or use the issued HTTPS storage URL without credentials. Reject redirects. Local attachment checks require FFmpeg to compare decoded pixels. |
| Content variants | The issuer can select `content`, `decryption_proxy` or `public_content/enc/{id}`. Never construct alternate signed URLs. A successful download covers only the issued variant. |
| Rejections | Random missing IDs exercise upload, metadata, three content routes and video status separately. These checks do not count as successful resource use. |

Do not retry uncertain creates. Keep media, credentials, SDP, signed links, transcripts and provider bodies out of logs and uploaded artifacts.

## Dot messaging

The manual `Codex-Dot` scope runs [the Dot API client](codex/dot.test.ts) on main with
`LIVE_PERSONAL_CHATGPT_TEST_KEY`. It checks discovery, account inventory, room membership,
history, automation listing, SSE and the provider-issued notification socket. It signals
presence but never sends messages or changes read receipts. Use a dedicated personal test key.

```sh
pnpm exec vitest run --config vitest.live.config.ts tests/live/codex/dot.test.ts
```

For a separately authorized local write, set `LIVE_DOT_WRITE=1`. This selects the primary
personally owned Dot or the only eligible personal entry. It sends a typing heartbeat,
leaves one synthetic image and one message, adds and removes a reaction and marks the
message read. Confirm the send by request ID in history even if the acknowledgement failed. Filter retries by test name. Never repeat an uncertain upload or message.
Opening a shared viewer DM requires separate permission, `LIVE_DOT_SHARED_DM=1` and
`LIVE_SHARED_DOT_ID`. It does not select that DM for personal writes.

## Video conversation

Install Chromium with `pnpm exec playwright install chromium` for Codex-Video and Codex-API.
The [camera example](codex/video.test.ts) sends a canvas and recorded speech over WebRTC.
The application listens for a spoken reply. If the server delegates, the client can send
its current frame to Responses and return the description to the call.
A natural acknowledgement is a valid conversational turn. This test makes no claim
about visual accuracy, simultaneous speech or which model processed a frame.
See the [Live system card](https://deploymentsafety.openai.com/gpt-live-1-2)
and [conversation guide](https://developers.openai.com/api/docs/guides/live-prompting).

```sh
pnpm exec vitest run --config vitest.live.config.ts tests/live/codex/video.test.ts
```

## Selection and ownership

`.github/workflows/live.yml` is the single entry point. Each normal job selects a single test file. The manual personal scope groups the three API files above. Focused STT reuses one test in the WebSocket file. Jobs that wait for the same parent, and that no other job waits for, are legs of one matrix: Grok Audio and Files, and the seven xAI capabilities after Responses. Each leg is still a separate job with its own file and timeout, and a failed leg does not cancel the others. [The Live configuration](../../vitest.live.config.ts) runs files one at a time. `.github/actions/setup/action.yml` only prepares the pinned Node/pnpm environment for these jobs; it does not select or wrap tests.

`needs` follows a result dependency, not a directory:

- In Full, Reachability checks `/healthz` on the three production hosts before the normal provider graph.
- Codex runs Catalog, then Contract, then Responses. Realtime and the Codex CLI wait for Responses.
- Grok runs Catalog, then Responses. Audio, Files, Images, Videos and the Grok text CLI wait for Responses. The Grok image CLI waits for Images. The Grok video CLI waits for Videos. The video owner check uses the separate `agency-relay-2` Grok key. It does not create a user or use the admin secret.
- xAI runs Catalog, then Responses. Audio, Files, Images, Videos, WebSocket, Resources and Public URL wait for Responses. Responses also receives the Grok surface key because that file checks cross-surface denial.
- Authority · Access waits only for Reachability. Authority · Credits waits only for Reachability; it creates its own user.
- Accounting · Billing waits until every Job that can write the Codex Responses, Grok Responses, Grok Images or Grok Videos ledgers has finished. It still runs when one of those Jobs failed, and it does not run after cancellation. Its own calls must be the only new rows in that window.

Schedules and manual Full runs use the normal graph. Codex Media, Video, Diagnostics and Personal are manual only. One scope runs at a time. A failed parent skips its children. Each file runs once. A new Live file needs its own Job, or its own leg in a matrix whose parent it shares, and an explicit `needs` edge. Do not add it by widening a directory glob.

Credit-Reconciliation runs only
the fixed Credit reconciliation Job: three successful Responses invocations,
one Grok provider-rejected model invocation, one wrong-grant denial and required
free catalog/operator reads. It changes no permissions, policies or bindings and
has no paid retries. Its dedicated-user operator snapshots prove projection
deltas only. Final acceptance also requires independent, exact-owner D1 receipt
and audit identity readback by the release operator, as specified in
[Credit operations](../../docs/operate/credits.md#live-acceptance). A Job PASS alone
is not a complete receipt-identity proof or a full Live PASS.

Full uses one Realtime call with the first configured model. Codex-Realtime runs both requested models and the independent socket. A focused pass does not establish full Live acceptance.

xAI-Audio selects only the STT case in
[WebSocket](xai/websocket.test.ts). It sends the same fixture as the normal job.

The PCM16 WAV reader accepts observed unknown-size data declarations
`0x7fffffff` and `0xffffffff` using actual remaining bytes. Ordinary declared
lengths still require complete data; empty or silent samples remain invalid.

## Success evidence

Start with one ordinary user action. State what the user can do with the result. A transport check proves reachability only. Keep attribution, timing, style and accuracy out of availability gates.

| Action | Minimum evidence |
| --- | --- |
| Discover or retrieve | A selectable catalog ID, matching detail, or the documented collection for a list. A team with no files, batches or custom voices may return an empty list. Health checks prove liveness only. |
| Generate text or continue a conversation | A successful terminal state and nonempty output. Compaction also needs the retained fact in a continuation. Tokenization must reconstruct the input. |
| Produce and edit media | Install FFmpeg. Decode real pixels, compare source and edit after decoding, and decode consecutive video frames. This does not measure adherence to art direction or full playback integrity. |
| Share a file | Check anonymous bytes on the [documented CDN](https://docs.grok.com/developers/files/public-urls), revoke access, confirm anonymous denial and verify the private original still works. |
| Verify policy or billing | Check the specified denial, resource ownership or ledger effects exactly. These checks do not prove successful inference. CLI completion is separate from direct API coverage. |

External-client tests use isolated synthetic HOME directories with real scoped API keys; CI operator credentials must not be inherited by the installer process. Tests that create external resources must clean their own IDs in failure paths where the Provider API supports it.

Codex compaction must produce a nonempty opaque item and complete a subsequent
request that uses it to recover prior synthetic context. Accept either
`response.output_item.done` or the final response output as the item carrier;
trigger and completion event names alone are insufficient. Keep the item and
continuation output in memory and use secret-safe failure assertions.

xAI compact proof keeps the complete returned output array unchanged and appends
one question that does not repeat the synthetic fact. The continuation must
complete and recover that fact. TTS and conversational speech must return usable audio.
STT needs a nonempty transcript. Streaming STT accepts text in the terminal event or
a final segment followed by completion. Tentative partials alone are insufficient.
The [STT event contract](https://docs.x.ai/developers/model-capabilities/audio/speech-to-text)
defines final segments separately from completion. Voice conversations do not require captions.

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

### Online verification scenarios

Keep the independent operation reference when removing a plan. Add a reference and an explicit safe disposition for each new method. The SQL and catalog tests in `tests/router/verification.test.ts` run in normal CI. Browser projects exercise the two panels against synthetic data. Neither needs a personal credential.

For a fixed read, check the grant, owner, binding, credential generation, effective route and charge. Update the probe revision when changing the scenario or minimum usable result. Use only a bounded response and a product-level oracle, such as a selectable model or voice. Keep unavailable actions visible and explain the prerequisite. Never substitute an adjacent success, a handshake or a rejection for task evidence. Never persist payloads or credentials.

The server allows 12 starts per actor per minute and eight concurrent leases, deduplicates active checks, and times out after eight seconds without retries. A lost lease expires after 15 seconds. Refresh before deciding whether another attempt is appropriate. Local Live examples use a separate API key supplied at runtime and do not write online verification history.
