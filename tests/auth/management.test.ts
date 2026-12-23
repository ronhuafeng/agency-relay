import { describe, expect, it } from "vitest";
import { TOKEN_REFRESH_LEAD_MS } from "../../src/auth/credential-policy";
import {
  actionButtonLabel,
  actionsForState,
  operatorHintForState,
  projectCredential,
  statusToneForState,
  type AuthManagementAction,
  type AuthManagementState,
  type CredentialProjectionInput
} from "../../src/console/auth-management";
import type { CredentialStatus } from "../../src/auth/credential-policy";

describe("credential management projection", () => {
  const nowMs = Date.parse("2026-07-28T12:00:00.000Z");
  type Observed = { status: CredentialStatus; expires_at: string | null; last_refresh_at: string | null; upstream_email?: string | null; label?: string; admission_state?: "enabled" | "paused" };
  const chatgpt = (credential: Observed) => ({ capability_source: "chatgpt" as const, admission_state: "enabled" as const, upstream_email: null, label: "ChatGPT", ...credential });
  const grok = (credential: Observed) => ({ capability_source: "grok" as const, admission_state: "enabled" as const, upstream_email: null, label: "Grok", ...credential });

  it("maps doc §4 action table for every steady state", () => {
    const table: Record<AuthManagementState, { primary: string[]; secondary: string[] }> = {
      absent: { primary: ["connect"], secondary: ["logout"] },
      revoked: { primary: ["connect"], secondary: [] },
      active: { primary: ["refresh"], secondary: ["reauth", "logout"] },
      expiring_soon: { primary: ["refresh"], secondary: ["reauth", "logout"] },
      expired: { primary: ["refresh"], secondary: ["reauth", "logout"] },
      retiring: { primary: ["refresh"], secondary: ["reauth", "logout"] },
      reauth_required: { primary: ["reauth"], secondary: ["logout"] },
      authorizing: {
        primary: ["continue_authorize", "save_redirect"],
        secondary: ["cancel"]
      }
    };
    for (const [state, expected] of Object.entries(table)) {
      const actions = actionsForState(state as AuthManagementState);
      expect(actions.primaryActions).toEqual(expected.primary);
      expect(actions.secondaryActions).toEqual(expected.secondary);
    }
  });

  it("projects a ChatGPT credential without stored token material as absent", () => {
    const p = projectCredential({ credential: chatgpt({ status: "pending_credential", expires_at: null, last_refresh_at: null }), nowMs });
    expect(p.state).toBe("absent");
    expect(p.primaryActions).toEqual(["connect"]);
    expect(p.secondaryActions).toEqual(["logout"]);
    expect(p.authorizeUrl).toBeNull();
  });

  it("projects active ChatGPT with refresh + reauth + logout", () => {
    const p = projectCredential({
      credential: chatgpt({
        status: "active",
        expires_at: "2026-08-01T06:08:02.000Z",
        last_refresh_at: "2026-07-22T06:08:00.000Z",
        upstream_email: "op@example.com"
      }),
      nowMs
    });
    expect(p.state).toBe("active");
    expect(p.primaryActions).toEqual(["refresh"]);
    expect(p.secondaryActions).toEqual(["reauth", "logout"]);
    expect(p.email).toBe("op@example.com");
    expect(p.label).toBeNull();
    expect(p.reauthReplacesActive).toBe(true);
  });

  it("projects expiring_soon within lead window", () => {
    const expires = new Date(nowMs + TOKEN_REFRESH_LEAD_MS - 60_000).toISOString();
    const p = projectCredential({ credential: chatgpt({ status: "active", expires_at: expires, last_refresh_at: null }), nowMs });
    expect(p.state).toBe("expiring_soon");
    expect(p.primaryActions).toContain("refresh");
  });

  it("projects reauth_required with Re-auth primary", () => {
    const p = projectCredential({
      credential: chatgpt({ status: "reauth_required", expires_at: null, last_refresh_at: null, upstream_email: "x@y.z" }),
      nowMs
    });
    expect(p.state).toBe("reauth_required");
    expect(p.primaryActions).toEqual(["reauth"]);
    expect(p.secondaryActions).toEqual(["logout"]);
  });

  describe.each(["ChatGPT", "Grok"])("%s expiry observation", (client) => {
    const project = (status: CredentialStatus, expires_at: string | null, pending = false) => {
      const common = { status, expires_at, last_refresh_at: null };
      const oauthPending = pending ? { session_id: "pending", authorize_url: "https://example.test/login" } : null;
      return projectCredential({ credential: client === "ChatGPT" ? chatgpt(common) : grok({ ...common, label: "Team" }), oauthPending, nowMs });
    };

    it.each([
      [-1, "expired"],
      [0, "expired"],
      [1, "expiring_soon"],
      [TOKEN_REFRESH_LEAD_MS, "expiring_soon"],
      [TOKEN_REFRESH_LEAD_MS + 1, "active"]
    ] as const)("distinguishes an expiry %i ms from observation as %s", (offset, state) => {
      const expiry = new Date(nowMs + offset).toISOString();
      const p = project("active", expiry);
      expect(p.state).toBe(state);
      expect(p.expiresAt).toBe(expiry);
      expect(p.primaryActions).toEqual(["refresh"]);
      expect(p.secondaryActions).toEqual(["reauth", "logout"]);
      expect(p.reauthReplacesActive).toBe(true);
      if (state === "expired") {
        expect(p.statusLabel).toBe("授权已到期");
        expect(operatorHintForState(p.state)).toBeNull();
        expect(statusToneForState(p.state)).toBe("bad");
      }
    });

    it.each([null, "not-a-date"])("does not invent an expiry from %s", (expiry) => {
      expect(project("active", expiry).state).toBe("active");
    });

    it.each([
      ["pending_credential", "absent"], ["revoked", "revoked"], ["retiring", "retiring"], ["reauth_required", "reauth_required"]
    ] as const)("keeps %s authoritative over a past expiry", (status, state) => {
      expect(project(status, new Date(nowMs - 1000).toISOString()).state).toBe(state);
    });

    it("keeps an in-progress sign-in above an expired observation", () => {
      const p = project("active", new Date(nowMs - 1000).toISOString(), true);
      expect(p.state).toBe("authorizing");
      expect(p.primaryActions).toEqual(["continue_authorize", "save_redirect"]);
    });
  });

  it("oauth pending forces authorizing over stored active", () => {
    const p = projectCredential({
      credential: chatgpt({ status: "active", expires_at: "2026-08-01T00:00:00.000Z", last_refresh_at: null, upstream_email: "op@example.com" }),
      oauthPending: {
        session_id: "oauth_abc",
        authorize_url: "https://auth.openai.com/oauth/authorize?x=1"
      },
      nowMs
    });
    expect(p.state).toBe("authorizing");
    expect(p.primaryActions).toEqual(["continue_authorize", "save_redirect"]);
    expect(p.secondaryActions).toEqual(["cancel"]);
    expect(p.sessionId).toBe("oauth_abc");
    expect(p.authorizeUrl).toContain("auth.openai.com");
    expect(p.email).toBe("op@example.com");
    expect(p.reauthReplacesActive).toBe(true);
    expect(p.statusLabel).toBe("正在完成重新连接");
  });

  it("projects Grok revoked as Connect only, named by its label", () => {
    const p = projectCredential({
      credential: grok({ status: "revoked", expires_at: null, last_refresh_at: null, label: "grok-production", upstream_email: "hidden@example.test" }),
      nowMs
    });
    expect(p.state).toBe("revoked");
    expect(p.primaryActions).toEqual(["connect"]);
    expect(p.label).toBe("grok-production");
    expect(p.email).toBeNull();
    expect(p.admissionState).toBeNull();
  });

  it("projects Grok authorizing with pending only for that credential flash", () => {
    const p = projectCredential({
      credential: grok({ status: "active", expires_at: "2026-08-01T00:00:00.000Z", last_refresh_at: "2026-07-20T00:00:00.000Z", label: "grok-production" }),
      oauthPending: {
        session_id: "oauth_g",
        authorize_url: "https://auth.x.ai/oauth2/authorize?c=1"
      },
      nowMs
    });
    expect(p.state).toBe("authorizing");
    expect(p.authorizeUrl).toContain("auth.x.ai");
    expect(p.admissionState).toBeNull();
  });

  it("exposes product-language status labels for every steady state", () => {
    const label = (credential: Observed, source: (credential: Observed) => CredentialProjectionInput["credential"] = chatgpt) => projectCredential({ credential: source(credential), nowMs }).statusLabel;
    expect(label({ status: "pending_credential", expires_at: null, last_refresh_at: null })).toBe("授权未完成");
    expect(label({ status: "active", expires_at: "2026-08-01T00:00:00.000Z", last_refresh_at: null })).toBe("已连接");
    expect(label({ status: "retiring", expires_at: null, last_refresh_at: null })).toBe("退役中");
    expect(label({ status: "reauth_required", expires_at: null, last_refresh_at: null })).toBe("需要重新连接");
    expect(label({ status: "revoked", expires_at: null, last_refresh_at: null, label: "g" }, grok)).toBe("已断开");
  });

  it("maps every action to a short operator button label", () => {
    const labels: Record<AuthManagementAction, string> = {
      connect: "连接",
      refresh: "刷新连接",
      reauth: "重新连接",
      logout: "断开",
      continue_authorize: "打开登录",
      save_redirect: "保存回调地址",
      cancel: "取消"
    };
    for (const [action, label] of Object.entries(labels)) {
      expect(actionButtonLabel(action as AuthManagementAction)).toBe(label);
    }
  });

  it("returns operator hints only for action-needed steady states", () => {
    expect(operatorHintForState("absent")).toBeNull();
    expect(operatorHintForState("revoked")).toBeNull();
    expect(operatorHintForState("active")).toBeNull();
    expect(operatorHintForState("authorizing")).toBeNull();
    expect(operatorHintForState("expiring_soon")).toBeNull();
    expect(operatorHintForState("expired")).toBeNull();
    expect(operatorHintForState("retiring")).toBeNull();
    expect(operatorHintForState("reauth_required")).toMatch(/重新登录/);
  });

  it("maps status tones to existing token classes only", () => {
    expect(statusToneForState("active")).toBe("ok");
    expect(statusToneForState("reauth_required")).toBe("bad");
    expect(statusToneForState("expired")).toBe("bad");
    expect(statusToneForState("expiring_soon")).toBe("warn");
    expect(statusToneForState("retiring")).toBe("warn");
    expect(statusToneForState("absent")).toBe("neutral");
    expect(statusToneForState("revoked")).toBe("neutral");
    expect(statusToneForState("authorizing")).toBe("neutral");
  });
});


it.each(["active", "reauth_required", "revoked"] as const)("keeps %s credential health and recovery independent from admission pause", status => {
  const credential = {capability_source:"chatgpt" as const,status,admission_state:"paused" as const,expires_at:null,last_refresh_at:null,upstream_email:null,label:"ChatGPT"};
  const input = {credential,nowMs:Date.parse("2026-07-28T12:00:00.000Z")};
  const paused = projectCredential(input);
  const enabled = projectCredential({...input,credential:{...credential,admission_state:"enabled"}});
  expect(paused.admissionState).toBe("paused"); expect(enabled.admissionState).toBe("enabled");
  expect(paused.state).toBe(status); expect(enabled.state).toBe(status);
  expect(paused.primaryActions).toEqual(enabled.primaryActions); expect(paused.secondaryActions).toEqual(enabled.secondaryActions);
  const pending = projectCredential({...input,oauthPending:{session_id:"synthetic",authorize_url:"https://example.test/login"}});
  expect(pending.state).toBe("authorizing"); expect(pending.admissionState).toBe("paused");
});
