import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { appendFileSync, lstatSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const roots = ["src/console/generated", "dist/worker", "worker-configuration.d.ts", "wrangler.jsonc"];
export interface Candidate {
  sha: string;
  tree: string;
  files: Record<string, string>;
}
function files(root: string, path: string): string[] {
  const stat = lstatSync(join(root, path));
  if (stat.isSymbolicLink()) throw new Error("Candidate contains a symlink");
  if (stat.isDirectory()) return readdirSync(join(root, path)).sort().flatMap(name => files(root, `${path}/${name}`));
  if (!stat.isFile()) throw new Error("Candidate contains a non-file");
  return [path];
}
function inventory(root: string): Record<string, string> {
  return Object.fromEntries(roots.flatMap(path => files(root, path)).sort().map(path =>
    [path, createHash("sha256").update(readFileSync(join(root, path))).digest("hex")]));
}
export function sealCandidate(root: string, sha: string, tree: string): Candidate {
  if (!/^[a-f0-9]{40}$/.test(sha) || !/^[a-f0-9]{40}$/.test(tree)) throw new Error("Invalid source identity");
  const candidate = { sha, tree, files: inventory(root) };
  if (!candidate.files["dist/worker/index.js"]) throw new Error("Missing Worker bundle");
  return candidate;
}
export function verifyCandidate(root: string, candidate: Candidate, sha: string, tree: string): void {
  const actual = sealCandidate(root, sha, tree);
  if (candidate.sha !== sha || candidate.tree !== tree) throw new Error("Candidate source identity mismatch");
  const expected = Object.entries(candidate.files).sort();
  if (JSON.stringify(expected) !== JSON.stringify(Object.entries(actual.files).sort())) throw new Error("Candidate file inventory or digest mismatch");
}
export interface CiRun { id: number; head_sha: string; head_branch: string | null; event: string; path: string; status: string | null }
export interface CiJob { name: string; conclusion: string | null; started_at: string | null; completed_at: string | null }
export interface CiArtifact { id: number; name: string; expired: boolean; created_at: string | null; workflow_run?: { id?: number; head_sha?: string } | null }
const BUILD_JOB = "Build candidate";
/** Jobs that act on production instead of verifying the candidate, by the names CI gives them. Every other
 * job of a run verifies it, so a release job renamed in the workflow but not here only stops the reuse. */
const RELEASE_JOBS = new Set(["Release preflight", "release", "release / deploy", "release verified candidate", "release verified candidate / deploy"]);
/**
 * The Artifact ID of the candidate that `run` built from `sha` on main and verified in full, or
 * null. The run must be a completed run of `workflow` for a push or dispatch on main at exactly
 * that commit, so that its job list is final. In its latest attempt every job except the release
 * jobs must have passed: a failed, cancelled or skipped job leaves the candidate unverified, and a
 * job this function does not know counts as one that must pass.
 *
 * A rerun keeps the build's result unless it runs the build again, and then it runs every
 * dependent job again too. So the jobs of the latest attempt all downloaded the candidate that the
 * build job of that attempt uploaded: the one this run created while that job was running.
 */
export function verifiedCandidate(sha: string, workflow: string, run: CiRun, jobs: CiJob[], artifacts: CiArtifact[]): number | null {
  if (run.status !== "completed" || run.head_sha !== sha || run.head_branch !== "main" || run.path !== workflow ||
      !["push", "workflow_dispatch"].includes(run.event)) return null;
  const verifying = jobs.filter(job => !RELEASE_JOBS.has(job.name));
  const builds = verifying.filter(job => job.name === BUILD_JOB);
  if (builds.length !== 1 || verifying.some(job => job.conclusion !== "success")) return null;
  const started = Date.parse(builds[0].started_at ?? ""), completed = Date.parse(builds[0].completed_at ?? "");
  const uploaded = artifacts.filter(artifact => {
    const created = Date.parse(artifact.created_at ?? "");
    return new RegExp(`^candidate-${sha}-[0-9]+$`).test(artifact.name) && created >= started && created <= completed;
  });
  if (uploaded.length !== 1 || uploaded[0].expired || uploaded[0].workflow_run?.id !== run.id || uploaded[0].workflow_run.head_sha !== sha) return null;
  return uploaded[0].id;
}
/** The newest earlier run of `workflow` that verified a candidate of `sha` in full, read through the repository's Actions API. */
export async function findVerifiedCandidate(sha: string, workflow: string, currentRun: number, api: (path: string) => Promise<unknown>): Promise<{ artifact: number; run: number } | null> {
  const listed = await api(`/actions/workflows/${workflow.split("/").at(-1)}/runs?head_sha=${sha}&branch=main&per_page=100`) as { workflow_runs: CiRun[] };
  for (const run of listed.workflow_runs) {
    if (run.id === currentRun) continue;
    const { total_count, jobs } = await api(`/actions/runs/${run.id}/jobs?filter=latest&per_page=100`) as { total_count: number; jobs: CiJob[] };
    // A partial job list cannot show that every job passed.
    if (total_count !== jobs.length) continue;
    const { artifacts } = await api(`/actions/runs/${run.id}/artifacts?per_page=100`) as { artifacts: CiArtifact[] };
    const artifact = verifiedCandidate(sha, workflow, run, jobs, artifacts);
    if (artifact !== null) return { artifact, run: run.id };
  }
  return null;
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const git = (ref: string) => execFileSync("git", ["rev-parse", ref], { encoding: "utf8" }).trim();
  const sha = git("HEAD"), tree = git("HEAD^{tree}");
  if (process.argv[2] === "seal") {
    execFileSync("git", ["diff", "--exit-code", "HEAD"], { stdio: "pipe" });
    const candidate = sealCandidate(".", sha, tree);
    writeFileSync("candidate.json", JSON.stringify(candidate, null, 2) + "\n");
    // The archive holds exactly the sealed inventory, so verification covers every shipped byte.
    execFileSync("tar", ["-czf", "candidate.tar.gz", "candidate.json", ...Object.keys(candidate.files)]);
  } else if (process.argv[2] === "verify") {
    verifyCandidate(".", JSON.parse(readFileSync("candidate.json", "utf8")), sha, tree);
  } else if (process.argv[2] === "reuse") {
    // GITHUB_WORKFLOW_REF is `owner/repository/<workflow path>@<ref>`.
    const { GITHUB_API_URL, GITHUB_REPOSITORY, GITHUB_WORKFLOW_REF, GITHUB_RUN_ID, GITHUB_OUTPUT, GH_TOKEN } = process.env;
    const workflow = GITHUB_WORKFLOW_REF?.split("@")[0].split("/").slice(2).join("/");
    if (!GITHUB_API_URL || !GITHUB_REPOSITORY || !workflow || !GITHUB_RUN_ID || !GITHUB_OUTPUT || !GH_TOKEN) throw new Error("Missing Actions context");
    const found = await findVerifiedCandidate(sha, workflow, Number(GITHUB_RUN_ID), async path => {
      const response = await fetch(`${GITHUB_API_URL}/repos/${GITHUB_REPOSITORY}${path}`, {
        headers: { Authorization: `Bearer ${GH_TOKEN}`, Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28" },
        signal: AbortSignal.timeout(30_000), redirect: "error"
      });
      if (!response.ok) throw new Error(`CI run read failed: HTTP ${response.status}`);
      return response.json();
    });
    if (found) appendFileSync(GITHUB_OUTPUT, `artifact_id=${found.artifact}\nrun_id=${found.run}\n`);
    console.log(found
      ? `Run ${found.run} built and verified this commit's candidate; reusing artifact ${found.artifact}.`
      : "No earlier run verified a candidate of this commit in full; building and verifying it in this run.");
  } else throw new Error("Expected seal, verify or reuse");
}
