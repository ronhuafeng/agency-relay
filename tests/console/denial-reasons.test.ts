import { describe, expect, it } from "vitest";
import { denialReason } from "../../src/console/denial-reasons";

describe("words for a refusal before dispatch", () => {
  // The codes Relay itself answers an identified key with before any provider is called.
  it.each([
    "video_job_not_found", "xai_file_not_found", "invalid_voice_setting", "remote_token_required", "client_request_aborted",
    "credential_lifecycle_changed", "missing_credential_binding", "invalid_credential_binding", "missing_credential_token",
    "missing_access_token", "codex_token_refresh_failed", "grok_token_refresh_failed", "subscription_daily_usage_exhausted",
    "subscription_daily_usage_unavailable", "upstream_identity_unavailable"
  ])("says %s in words", code => {
    expect(denialReason(code)).toMatch(/\p{Script=Han}/u);
    expect(denialReason(code)).not.toContain(code);
  });

  it("leaves an HTTP status code and a code it does not own as they are", () => {
    for (const code of ["404", "provider_native_code", "constructor"]) expect(denialReason(code)).toBe(code);
  });
});
