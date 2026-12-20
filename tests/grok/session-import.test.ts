import { describe, expect, it } from "vitest";
import { parseGrokSessionArtifact } from "../../src/grok/session-import";
import { HttpError } from "../../src/errors";

describe("parseGrokSessionArtifact", () => {
  it("parses nested credentials JSON with default OIDC metadata", () => {
    const parsed = parseGrokSessionArtifact(JSON.stringify({
      tokens: {
        access_token: "gat",
        refresh_token: "grt",
        expires_at: "2099-01-01T00:00:00.000Z"
      },
      email: "g@example.com"
    }));
    expect(parsed).toMatchObject({
      access_token: "gat",
      refresh_token: "grt",
      oidc_client_id: "b1a00492-073a-47ea-816f-4c329264a828",
      import_source: "grok_session"
    });
    expect(parsed).not.toHaveProperty("oidc_issuer");
  });

  it("rejects unsupported issuer", () => {
    expect(() => parseGrokSessionArtifact(JSON.stringify({
      access_token: "gat",
      oidc_issuer: "https://evil.example"
    }))).toThrow(HttpError);
  });
});
