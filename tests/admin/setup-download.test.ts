import { describe, expect, it } from "vitest";
import { consoleResponse } from "../../src/console/dashboard";

import { buildClientSetupFiles } from "../../src/console/client-setup";
import { createTestD1 } from "../support/sqlite-d1";
import { seedCredential, seedKey, seedUser } from "../support/rows";

describe("one-time setup downloads", () => {
  it.each([
    ["surface:codex"],
    ["surface:grok"],
    ["surface:xai"],
    ["surface:codex", "surface:grok", "surface:xai"]
  ].map(scopes => [scopes]))("delivers every byte of the granted client files for %j", async scopes => {
    const db = createTestD1();
    try {
      // A created key's one-time package opens on that key's own page.
      seedUser(db, { id: "Alex", email: "alex@example.test" });
      seedCredential(db, { id: "shared-codex", label: "Shared Codex" });
      seedCredential(db, { id: "shared-grok", capability_source: "grok", label: "Shared Grok" });
      db.sqlite.prepare("INSERT INTO xai_connection_access (user_id, credential_id, updated_at) VALUES ('Alex', 'shared-grok', '2026-09-12T09:00:00Z')").run();
      seedKey(db, { id: "new-key", user_id: "Alex", key_prefix: "cfwd_test",
        bindings: Object.fromEntries(scopes.map(scope => [scope, scope === "surface:codex" ? "shared-codex" : "shared-grok"])) });
      const token = "cfwd_" + "synthetic_only_".repeat(8);
      const response = await consoleResponse({
        env: { DB: db.binding, CONSOLE_HOST: "admin.example.test" } as Env,
        url: new URL("https://admin.example.test/admin?view=people&person=Alex&key=new-key"),
        identity: { actorKind: "console", email: "operator@example.test", userId: null, role: "admin", requestId: null },
        now: new Date("2026-09-12T09:00:00Z"), requestId: "download-integrity",
        loadCodexAccount: async () => { throw new Error("No provider read expected"); },
        mutationFlash: { kind: "key_created", token, key_id: "new-key", key_prefix: "cfwd_test", user_id: "Alex", person: "alex@example.test", grants: scopes }
      });
      const html = await response.text();
      const downloads = [...html.matchAll(/href="(data:text\/plain[^\"]+)" download="([^\"]+)"/g)];
      const files = buildClientSetupFiles({ token, scopes });
      expect(downloads).toHaveLength(scopes.length);
      expect(downloads.map(match => match[2]).sort()).toEqual(files.map(file => file.filename).sort());
      for (const file of files) {
        const attribute = downloads.find(match => match[2] === file.filename)?.[1];
        if (!attribute) throw new Error(`Missing download ${file.filename}`);
        const entities: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', "#039": "'", "#39": "'", "#x27": "'" };
        const url = attribute.replace(/&(amp|lt|gt|quot|#039|#39|#x27);/g, (_match, entity: string) => { const decoded = entities[entity]; if (decoded === undefined) throw new Error("Unknown entity"); return decoded; });
        expect(url.length).toBeGreaterThan(256);
        const content = decodeURIComponent(url.slice("data:text/plain;charset=utf-8,".length));
        expect(Buffer.from(content)).toEqual(Buffer.from(file.content));
        expect(content).toContain(token);
      }
    } finally { db.close(); }
  });
});
