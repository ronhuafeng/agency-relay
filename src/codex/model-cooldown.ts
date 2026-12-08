import { HttpError } from "../errors";
import type { TokenAuthority } from "../auth/token-authority";

// A lost caller must not hold the recovery slot indefinitely.
const PROBE_LEASE_MS = 10 * 60 * 1000;

interface ModelCooldown {
  retryAt: number;
  probe?: { id: string; expiresAt: number };
}

export function claimCodexModelProbe(storage: SyncKvStorage, model: string, now: number) {
  const key = `codex-model:${model}`;
  const state = storage.get<ModelCooldown>(key);
  if (!state) return { probeId: null, retryAt: null };
  if (state.retryAt > now) return { probeId: null, retryAt: state.retryAt };
  if (state.probe && state.probe.expiresAt > now) {
    // Recovery can complete long before the lease ends.
    return { probeId: null, retryAt: Math.min(state.probe.expiresAt, now + 5_000) };
  }

  const probe = { id: crypto.randomUUID(), expiresAt: now + PROBE_LEASE_MS };
  storage.put(key, { retryAt: state.retryAt, probe });
  return { probeId: probe.id, retryAt: null };
}

export function recordCodexModelOverload(storage: SyncKvStorage, model: string, retryAt: number, now: number) {
  if (!Number.isSafeInteger(retryAt) || retryAt <= now) return;
  const key = `codex-model:${model}`;
  const state = storage.get<ModelCooldown>(key);
  if (!state || retryAt > state.retryAt) storage.put(key, { retryAt });
}

export function finishCodexModelProbe(storage: SyncKvStorage, model: string, probeId: string, completed: boolean) {
  const key = `codex-model:${model}`;
  const state = storage.get<ModelCooldown>(key);
  if (state?.probe?.id !== probeId) return;
  if (completed) {
    storage.delete(key);
  } else {
    storage.put(key, { retryAt: state.retryAt });
  }
}

export function createCodexModelCooldown(
  env: Env,
  ctx: Pick<ExecutionContext, "waitUntil">,
  model: string,
  now: () => Date,
  requestId: string
) {
  let authority: DurableObjectStub<TokenAuthority> | undefined;
  let probeId: string | null = null;
  let overloadWrite: Promise<void> | undefined;

  const schedule = (write: Promise<void>) => {
    const task = write.catch(() => {
      console.error(JSON.stringify({ event: "codex_model_cooldown_write_failed" }));
    });
    ctx.waitUntil(task);
    return task;
  };

  return {
    async beforeCreditAdmission(connectionId: string) {
      // Reuse the binding and storage class in a separate object from credential refresh.
      authority = env.TOKEN_AUTHORITY.get(env.TOKEN_AUTHORITY.idFromName(`codex-model-cooldown:${connectionId}`));
      const decision = await authority.claimCodexModelProbe(model).catch(() => {
        throw new HttpError(503, "Model availability check unavailable", "server_error", "codex_model_cooldown_unavailable");
      });
      if (decision.retryAt === null) {
        probeId = decision.probeId;
        return;
      }

      const remainingMs = Math.max(0, decision.retryAt - now().getTime());
      console.log(JSON.stringify({
        event: "codex_model_cooldown_rejected",
        request_id: requestId,
        codex_auth_id: connectionId,
        requested_model: model,
        retry_after_ms: remainingMs
      }));
      throw new HttpError(503, "This model is temporarily unavailable", "server_error", "codex_model_cooling_down", {
        headers: new Headers({ "Retry-After": String(Math.max(1, Math.ceil(remainingMs / 1000))) })
      });
    },
    onOverload(retryAt: number) {
      if (authority) overloadWrite = schedule(authority.recordCodexModelOverload(model, retryAt));
    },
    finish(completed: boolean) {
      if (!authority || !probeId) return;
      const stub = authority;
      const id = probeId;
      probeId = null;
      schedule((async () => {
        await overloadWrite;
        await stub.finishCodexModelProbe(model, id, completed);
      })());
    }
  };
}
