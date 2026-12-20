import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

/*
 * The post-deploy release smoke runs on plain Node, after the new Worker already
 * serves traffic. A module it imports that only a bundler can resolve (an
 * extensionless runtime import, a JSON import without its attribute) fails that
 * smoke with every health check unrun. Load the same modules the same way here,
 * before release.
 */
it("loads every source module the release smoke imports on plain Node", () => {
  const workflow = readFileSync(".github/workflows/release.yml", "utf8");
  const modules = [...workflow.matchAll(/await import\("(\.\/src\/[^"]+\.ts)"\)/g)].map(match => match[1]);
  expect(modules).toContain("./src/plans/execution-plans.ts");
  const script = modules.map(module => `await import(${JSON.stringify(module)});`).join("\n");
  const run = spawnSync(process.execPath, ["--input-type=module", "-e", script], { encoding: "utf8" });
  expect(run.stderr).toBe("");
  expect(run.status).toBe(0);
});
