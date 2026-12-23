import { describe, expect, it } from "vitest";
import {
  buildClientSetupTemplates,
  buildClientSetupFiles,
  CLIENT_SETUP_TOKEN_PLACEHOLDER,
  productAccessFromScopes,
  productAccessLabels
} from "../../src/console/client-setup";

describe("client setup projection", () => {
  it("projects human product access without exposing grant syntax", () => {
    const scopes = [
      "surface:codex",
      "surface:unknown"
    ];
    expect(productAccessFromScopes(scopes)).toEqual({
      codex: true,
      grok: false,
      xai: false
    });
    expect(productAccessLabels(scopes)).toEqual(["Codex"]);
  });

  it("builds only the client files authorized by the new key", () => {
    const files = buildClientSetupFiles({
      token: "cfwd_example",
      scopes: [
        "surface:codex",
        "surface:grok",
        "surface:xai",
        "surface:unknown"
      ]
    });

    expect(files.map((file) => file.client)).toEqual(["codex", "grok", "xai"]);
    expect(files.find((file) => file.client === "codex")?.content).toContain(
      'model = "gpt-6.2-sol"'
    );
    expect(files.find((file) => file.client === "codex")?.content).toContain(
      'base_url = "https://api.trustedtunnel.app/backend-api/codex"'
    );
    expect(files.find((file) => file.client === "codex")?.content).toContain(
      'model_catalog_url = "https://api.trustedtunnel.app/backend-api/codex/models"'
    );
    expect(files.find((file) => file.client === "codex")?.content).toContain(
      'capabilities.remote_compaction = "v2"'
    );
    expect(files.find((file) => file.client === "codex")?.content).toContain(
      'name = "Agency Relay Codex"'
    );
    expect(files.find((file) => file.client === "codex")?.content).toContain(
      "experimental_bearer_token"
    );
    const rootConfig = files.find(file => file.client === "codex")?.content.split("[model_providers.")[0];
    expect(rootConfig).toContain('experimental_realtime_ws_base_url = "wss://api.trustedtunnel.app/v1"');
    // Accounts are administrator-owned; member setup must not imply permission
    // to reconnect provider credentials (experience.md: Administrator Accounts).
    // Assert only the design.md vocabulary terms (the admin-owned 上游连接 and its ChatGPT 连接) and the
    // absence of the member-side 重新连接 action; the surrounding sentence is free copy.
    const codexConfig = files.find((file) => file.client === "codex")?.content;
    expect(codexConfig).toContain("「上游连接」");
    expect(codexConfig).toContain("ChatGPT 连接");
    expect(codexConfig).not.toContain("重新连接");
    const grokConfig = files.find((file) => file.client === "grok")?.content;
    expect(grokConfig).toContain(
      'base_url = "https://grok.trustedtunnel.app/v1"'
    );
    expect(grokConfig).toContain(
      '[endpoints]\nxai_api_base_url = "https://grok.trustedtunnel.app/v1"'
    );
    expect(grokConfig).toContain('default = "agency-grok"');
    expect(grokConfig).toContain('[model.agency-grok]\nmodel = "grok-4.7"');
    expect(grokConfig).toContain('name = "Agency Relay Grok"');
    expect(grokConfig).toContain("「上游连接」");
    expect(grokConfig).toContain("Grok 连接");
    expect(grokConfig).not.toContain("重新连接");
    const xaiEnv = files.find((file) => file.client === "xai")?.content;
    expect(xaiEnv).toContain('XAI_API_KEY="cfwd_example"');
    // xAI API runs on the Grok connection; the file names that connection, not a separate credential.
    expect(xaiEnv).toContain("「上游连接」");
    expect(xaiEnv).toContain("Grok 连接");
    expect(xaiEnv).not.toContain("重新连接");
    expect(xaiEnv).toContain('XAI_BASE_URL="https://xai.trustedtunnel.app/v1"');
    // xAI API reads its environment from the project, so its file has no install path to offer for copying.
    expect(files.map((file) => [file.client, file.installTarget])).toEqual([["codex", "~/.codex/config.toml"], ["grok", "~/.grok/config.toml"], ["xai", null]]);
    for (const file of files) {
      expect(file.content).toContain("cfwd_example");
      expect(file.content).not.toContain("surface:");
    }
  });

  it("accepts a current catalog model without changing the service address", () => {
    const files = buildClientSetupFiles({
      token: "cfwd_example",
      scopes: ["surface:codex", "surface:grok"],
      models: { codex: "gpt-5.6-sol", grok: "grok-4.6" }
    });
    expect(files.find((file) => file.client === "codex")?.content).toContain('model = "gpt-5.6-sol"');
    expect(files.find((file) => file.client === "codex")?.content).toContain('base_url = "https://api.trustedtunnel.app/backend-api/codex"');
    expect(files.find((file) => file.client === "grok")?.content).toContain('model = "grok-4.6"');
    expect(files.find((file) => file.client === "grok")?.content).toContain('base_url = "https://grok.trustedtunnel.app/v1"');
    expect(() => buildClientSetupFiles({
      token: "cfwd_example",
      scopes: ["surface:codex"],
      models: { codex: "gpt-5.6-sol\nmodel_provider" }
    })).toThrow("Invalid client setup model");
  });

  it("does not invent setup files for ungranted clients", () => {
    const files = buildClientSetupFiles({
      token: "cfwd_grok_only",
      scopes: ["surface:grok"]
    });
    expect(files.map((file) => file.client)).toEqual(["grok"]);
  });

  it("provides local-only templates without a real credential", () => {
    const templates = buildClientSetupTemplates();
    expect(templates).toHaveLength(3);
    expect(templates.every((file) => file.content.includes(CLIENT_SETUP_TOKEN_PLACEHOLDER))).toBe(true);
    expect(JSON.stringify(templates)).not.toContain("cfwd_");
  });
});
