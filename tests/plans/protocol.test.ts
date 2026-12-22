import { describe, expect, it } from "vitest";
import { surfaceGrantsField } from "../../src/control/input";
import { hasReservedCredentialQuery } from "../../src/proxy/protocol";

describe("Execution Plan protocol", () => {
  it("detects reserved credential query names", () => {
    expect(hasReservedCredentialQuery(new URL("https://api.trustedtunnel.app/v1/models?api_key=x"))).toBe(true);
    expect(hasReservedCredentialQuery(new URL("https://api.trustedtunnel.app/v1/models?foo=1"))).toBe(false);
  });

  it("issues only grants of the surface catalog", () => {
    expect(() => surfaceGrantsField({ grants: ["surface:codex", "not-a-surface-grant"] })).toThrow(expect.objectContaining({ code: "invalid_surface_grants" }));
    expect(surfaceGrantsField({ grants: ["surface:codex"] })).toEqual(["surface:codex"]);
  });
});
