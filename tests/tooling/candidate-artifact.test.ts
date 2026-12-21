import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { findVerifiedCandidate, sealCandidate, verifiedCandidate, verifyCandidate, type CiArtifact, type CiJob, type CiRun } from "../../scripts/candidate-artifact";

it("binds all shipped bytes to the candidate source and rejects tampering, missing and extra files", () => {
  const directory = mkdtempSync(join(tmpdir(), "candidate-"));
  const sha = "1".repeat(40), tree = "2".repeat(40);
  const put = (path: string, value = "fixture") => { mkdirSync(dirname(join(directory, path)), { recursive: true }); writeFileSync(join(directory, path), value); };
  try {
    for (const path of ["src/console/generated/client.ts", "dist/worker/index.js", "worker-configuration.d.ts", "wrangler.jsonc"]) put(path);
    const candidate = sealCandidate(directory, sha, tree);
    expect(() => verifyCandidate(directory, candidate, sha, tree)).not.toThrow();
    expect(() => verifyCandidate(directory, candidate, "3".repeat(40), tree)).toThrow("identity mismatch");
    expect(() => verifyCandidate(directory, candidate, sha, "3".repeat(40))).toThrow("identity mismatch");
    put("dist/worker/index.js", "altered");
    expect(() => verifyCandidate(directory, candidate, sha, tree)).toThrow("digest mismatch");
    put("dist/worker/index.js");
    put("dist/worker/unexpected.js");
    expect(() => verifyCandidate(directory, candidate, sha, tree)).toThrow("inventory");
    rmSync(join(directory, "dist/worker/unexpected.js"));
    rmSync(join(directory, "dist/worker/index.js"));
    expect(() => verifyCandidate(directory, candidate, sha, tree)).toThrow("Missing Worker");
    symlinkSync(join(directory, "wrangler.jsonc"), join(directory, "dist/worker/index.js"));
    expect(() => verifyCandidate(directory, candidate, sha, tree)).toThrow("symlink");
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

describe("the candidate an approval may release without verifying it again", () => {
  const sha = "a".repeat(40), workflow = ".github/workflows/ci.yml";
  const run: CiRun = { id: 7, head_sha: sha, head_branch: "main", event: "push", path: workflow, status: "completed" };
  const job = (name: string, conclusion: string | null = "success", started_at = "2026-01-01T00:02:00Z", completed_at = "2026-01-01T00:05:00Z"): CiJob =>
    ({ name, conclusion, started_at, completed_at });
  const build = job("Build candidate", "success", "2026-01-01T00:01:00Z", "2026-01-01T00:01:30Z");
  const verification = [build, job("Runtime contracts"), job("browser / webkit shard 2 of 6"), job("browser / WebKit cross-engine contracts")];
  // A blocked release fails its own jobs; they are not evidence about the candidate.
  const blockedRelease = [job("Release preflight", "failure"), job("release / deploy", "failure"), job("release verified candidate", "skipped")];
  const artifact = (id: number, name: string, created_at: string, changes: Partial<CiArtifact> = {}): CiArtifact =>
    ({ id, name, expired: false, created_at, workflow_run: { id: run.id, head_sha: sha }, ...changes });
  const candidate = artifact(41, `candidate-${sha}-1`, "2026-01-01T00:01:25Z");
  const captures = artifact(40, "browser-webkit-shard-2-of-6-attempt-1", "2026-01-01T00:01:26Z");

  it("is the candidate of a completed main run whose verification jobs all passed, whatever its release jobs did", () => {
    expect(verifiedCandidate(sha, workflow, run, [...verification, ...blockedRelease], [captures, candidate])).toBe(41);
    expect(verifiedCandidate(sha, workflow, { ...run, event: "workflow_dispatch" }, verification, [candidate])).toBe(41);
  });

  it.each<[string, Partial<CiRun>]>([
    ["another commit", { head_sha: "b".repeat(40) }],
    ["a pull request", { event: "pull_request" }],
    ["another branch", { head_branch: "topic" }],
    ["another workflow", { path: ".github/workflows/live.yml" }],
    ["a run that is still in progress", { status: "in_progress" }]
  ])("rejects a run for %s", (_, changes) => {
    expect(verifiedCandidate(sha, workflow, { ...run, ...changes }, verification, [candidate])).toBeNull();
  });

  it.each<[string, CiJob[]]>([
    ["a failed shard", [...verification, job("browser / webkit shard 3 of 6", "failure")]],
    ["a cancelled job", [...verification, job("Source integrity", "cancelled")]],
    ["verification an approval run skipped", [build, job("Runtime contracts", "skipped"), job("browser", "skipped")]],
    ["an unfinished job", [...verification, job("Design enforcement", null)]],
    ["a failed job this rule has never seen", [...verification, job("Supply chain", "failure")]],
    ["no build", verification.slice(1)]
  ])("rejects a run with %s", (_, jobs) => {
    expect(verifiedCandidate(sha, workflow, run, jobs, [candidate])).toBeNull();
  });

  it("selects only the candidate uploaded by the build whose result the latest attempt kept", () => {
    // A full rerun builds again: its jobs verified the second candidate, not the first.
    const rebuilt = { ...build, started_at: "2026-01-01T01:00:00Z", completed_at: "2026-01-01T01:00:30Z" };
    const second = artifact(52, `candidate-${sha}-2`, "2026-01-01T01:00:25Z");
    expect(verifiedCandidate(sha, workflow, run, [rebuilt, ...verification.slice(1)], [candidate, second])).toBe(52);
    expect(verifiedCandidate(sha, workflow, run, [rebuilt, ...verification.slice(1)], [candidate])).toBeNull();
    expect(verifiedCandidate(sha, workflow, run, verification, [{ ...candidate, expired: true }])).toBeNull();
    expect(verifiedCandidate(sha, workflow, run, verification, [{ ...candidate, workflow_run: { id: 8, head_sha: sha } }])).toBeNull();
    expect(verifiedCandidate(sha, workflow, run, verification, [{ ...candidate, name: `candidate-${"b".repeat(40)}-1` }])).toBeNull();
    expect(verifiedCandidate(sha, workflow, run, verification, [captures])).toBeNull();
  });

  it("reads the newest earlier run that qualifies and never the approval run itself", async () => {
    const runs = [{ ...run, id: 9 }, { ...run, id: 8 }, run, { ...run, id: 6 }];
    const read = (failing: number, listedJobs = verification.length) => async (path: string) => {
      const id = Number(path.match(/\/runs\/(\d+)\//)?.[1]);
      if (path.startsWith("/actions/workflows/ci.yml/runs?")) return { workflow_runs: runs };
      if (path.includes("/jobs?")) return { total_count: listedJobs, jobs: id === failing ? [build, job("Runtime contracts", "failure")] : verification };
      return { artifacts: [{ ...candidate, id: id * 10, workflow_run: { id, head_sha: sha } }] };
    };
    // Run 9 is the approval run and run 8 failed verification, so run 7 is the newest that qualifies.
    await expect(findVerifiedCandidate(sha, workflow, 9, read(8))).resolves.toEqual({ artifact: 70, run: 7 });
    // A job list that is not complete cannot show that every job passed.
    await expect(findVerifiedCandidate(sha, workflow, 9, read(8, verification.length + 1))).resolves.toBeNull();
  });
});
