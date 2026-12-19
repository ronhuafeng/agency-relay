import { expect, it } from "vitest";
import { attachmentDownload } from "../live/codex/attachment";

it("routes only recognized Estuary content through the authenticated host", () => {
  for (const prefix of ["", "/backend-api/", "https://chatgpt.com/__codex-api/"]) {
    expect(attachmentDownload(prefix + "estuary/content?id=test")).toEqual({
      url: "https://api.trustedtunnel.app/backend-api/estuary/content?id=test", relay: true
    });
  }
});

it("keeps signed storage downloads separate from Relay authentication", () => {
  for (const url of ["https://a.oaiusercontent.com/a?b=1", "https://a.blob.core.windows.net/a"]) {
    expect(attachmentDownload(url)).toEqual({ url, relay: false });
  }
});

it.each(["https://a.oaiusercontent.com.example.org/", "http://a.oaiusercontent.com/",
  "//a.oaiusercontent.com/", "https://a.blob.core.windows.net:444/", "https://user@chatgpt.com/estuary/content",
  "/backend-api/tbo", "https://other.example/estuary/content"])("rejects an untrusted download %s", url => {
  expect(() => attachmentDownload(url)).toThrow();
});
