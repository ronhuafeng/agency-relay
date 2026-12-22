import { describe, expect, it } from "vitest";
import {
  normalizeCodexImport,
  parseCodexSessionArtifact
} from "../../src/codex/session-import";
import { HttpError } from "../../src/errors";

describe("parseCodexSessionArtifact", () => {
  it("parses Codex auth.json tokens nested shape", () => {
    const parsed = parseCodexSessionArtifact(JSON.stringify({
      tokens: {
        access_token: "at_live",
        refresh_token: "rt_live",
        id_token: "idt_live",
        expires_at: "2099-01-01T00:00:00.000Z"
      },
      email: "user@example.com",
      chatgpt_account_id: "acct_123"
    }), new Date("2026-07-28T00:00:00.000Z"));

    expect(parsed).toMatchObject({
      access_token: "at_live",
      refresh_token: "rt_live",
      id_token: "idt_live",
      email: "user@example.com",
      account_id: "acct_123",
      import_source: "codex_session"
    });
    expect(parsed.warnings.some((w) => w.includes("sessionToken"))).toBe(false);

  });

  // An import that states no expiry gets Relay's one default and says so; a stated one is kept.
  it("reports a defaulted expiry for a session and for fields alike", () => {
    const now = new Date("2026-07-28T00:00:00.000Z");
    const defaulted = "2026-07-28T01:00:00.000Z";
    const session = normalizeCodexImport({ session: JSON.stringify({ tokens: { access_token: "at", refresh_token: "rt" }, email: "user@example.com" }) }, now);
    expect(session).toMatchObject({ import_source: "codex_session", expires_at_defaulted: true,
      token: { access_token: "at", refresh_token: "rt", upstream_email: "user@example.com", expires_at: defaulted } });
    expect(normalizeCodexImport({ access_token: "at" }, now)).toMatchObject({ import_source: "manual_fields", expires_at_defaulted: true, token: { expires_at: defaulted } });
    const stated = "2026-07-28T05:00:00.000Z";
    expect(normalizeCodexImport({ session: JSON.stringify({ access_token: "at", expires_at: stated }) }, now))
      .toMatchObject({ expires_at_defaulted: false, token: { expires_at: stated } });
    expect(normalizeCodexImport({ access_token: "at", expires_at: stated }, now))
      .toMatchObject({ expires_at_defaulted: false, token: { expires_at: stated } });
    // The operator may name the account and email a pasted session belongs to.
    expect(normalizeCodexImport({ session: JSON.stringify({ access_token: "at", email: "a@example.com" }), email: "b@example.com", upstream_account_id: "acct" }, now).token)
      .toMatchObject({ upstream_email: "b@example.com", upstream_account_id: "acct" });
  });

  it("ignores sessionToken and accepts bare access token", () => {
    const withSession = parseCodexSessionArtifact(JSON.stringify({
      access_token: "at_only",
      session_token: "not_a_refresh"
    }));
    expect(withSession.refresh_token).toBeUndefined();
    expect(withSession.warnings.join(" ")).toMatch(/sessionToken/i);

    const bare = parseCodexSessionArtifact("plain_access_token_value");
    expect(bare.access_token).toBe("plain_access_token_value");
    expect(bare.import_source).toBe("access_token_only");
  });

  it("rejects expired access tokens", () => {
    expect(() => parseCodexSessionArtifact(JSON.stringify({
      access_token: "at",
      expires_at: "2020-01-01T00:00:00.000Z"
    }), new Date("2026-07-28T00:00:00.000Z"))).toThrow(HttpError);
  });
});
