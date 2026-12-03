import { pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';

const branchName = 'automation/plugin-revisions';
const branchRef = `refs/heads/${branchName}`;
const marketplace = '.agents/plugins/marketplace.json';
const oid = /^[a-f0-9]{40}$/;
const commandOptions = { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] };

/** Decide whether a scheduled plugin revision update may open another review PR. */
export function pluginUpdateProposal({ changed, openHeadRefs }) {
  if (typeof changed !== 'boolean') throw new Error('changed must be boolean');
  if (!Array.isArray(openHeadRefs) || openHeadRefs.some((ref) => typeof ref !== 'string')) {
    throw new Error('open proposal list is unavailable');
  }
  if (!changed) return { action: 'skip', reason: 'unchanged' };
  if (openHeadRefs.some((ref) => ref === branchName || ref.startsWith('automation/plugin-revisions-'))) {
    return { action: 'skip', reason: 'pending' };
  }
  return { action: 'open', reason: 'changed' };
}

// Report only allowlisted failure facts. gh stderr can contain credentials,
// remote response bodies or arbitrary command output and must never be echoed.
export function proposalFailure(error) {
  const stderr = typeof error?.stderr === 'string' ? error.stderr : '';
  let reason = 'unclassified';
  if (/GitHub Actions is not permitted to create or approve pull requests/i.test(stderr)) reason = 'actions-pr-creation-disabled';
  else if (/Resource not accessible by integration/i.test(stderr)) reason = 'resource-not-accessible';
  else if (/Bad credentials|HTTP 401/i.test(stderr)) reason = 'authentication-rejected';
  else if (/API rate limit exceeded|secondary rate limit/i.test(stderr)) reason = 'rate-limited';
  else if (/No commits between/i.test(stderr)) reason = 'no-commits-between-refs';
  else if (error?.code === 'ENOENT') reason = 'gh-unavailable';
  const status = Number.isInteger(error?.status) ? `; exit=${error.status}` : '';
  return `${reason}${status}`;
}

/** Reconcile the remote identity before and after a single create attempt. */
export function createPluginUpdateProposal({ repository, branch, sha, run = execFileSync }) {
  if (!/^[\w.-]+\/[\w.-]+$/.test(repository ?? '')
    || !(branch === branchName || /^automation\/plugin-revisions-\d+-\d+$/.test(branch ?? ''))
    || !/^[a-f0-9]{40}$/.test(sha ?? '')) {
    throw new Error('invalid plugin proposal identity');
  }
  const options = commandOptions;
  const preserved = `preserved ${branch} at ${sha}. Reconcile it before retrying.`;
  const confirmed = `Confirmed an open review PR for ${branch} at ${sha}. Review and approve its required workflows before merge.`;
  const read = () => {
    try {
      const proposals = branchHistory(repository, branch, run);
      // A stable ref can have older, completed reviews. Only a closed PR at the
      // current SHA or an open PR can describe this creation attempt.
      return proposals.filter(pr => branch !== branchName || pr.state !== 'closed'
        || pr.head.sha === sha);
    } catch (error) {
      throw new Error(`PR readback failed; ${preserved} ${error.message}`);
    }
  };
  const matches = (proposals) => proposals.length === 1
    && proposals[0]?.state === 'open'
    && sameEndpoints(proposals[0], repository, branch)
    && proposals[0]?.head?.sha === sha;
  // A previous invocation may have committed its effect but lost its response.
  // Closed or changed proposals are not permission to create another one.
  const existing = read();
  if (matches(existing)) return confirmed;
  if (existing.length !== 0) throw new Error(`Existing PR identity is not the expected open proposal; ${preserved}`);
  let failure = 'create returned success';
  try {
    run('gh', ['pr', 'create', '--repo', repository, '--draft', '--base', 'main', '--head', branch,
      '--title', 'chore(plugins): update upstream plugin revisions',
      '--body', 'Automated plugin revision proposal for human review. Related: #16, roadmap #15. Do not merge until all required checks on the candidate pass; bot-created PR checks may require Actions approval.'], options);
  } catch (error) {
    failure = `create failed (${proposalFailure(error)})`;
  }
  // A nonzero exit is not proof that GitHub rejected the write. Read back once;
  // neither repeat the creation nor delete a potentially successful PR's head.
  let proposals;
  try {
    proposals = read();
  } catch (error) {
    throw new Error(`${error.message} ${failure}.`);
  }
  if (!matches(proposals)) throw new Error(`Expected PR not confirmed; ${preserved} ${failure}.`);
  return confirmed;
}

function sameEndpoints(pr, repository, branch) {
  return pr.base?.repo?.full_name === repository && pr.base?.ref === 'main'
    && pr.head?.repo?.full_name === repository && pr.head?.ref === branch;
}

// gh emits each page separately. Keep only the reviewed fields and parse one
// JSON array per page, including the empty array returned for no matches.
function readRows(repository, query, projection, run, paginate = true) {
  const args = ['api', `/repos/${repository}/${query}`, ...(paginate ? ['--paginate'] : []),
    '--jq', `map(${projection}) | @json`];
  try {
    const raw = run('gh', args, commandOptions).trim();
    const pages = raw.split('\n').map(line => JSON.parse(line));
    if (pages.some(page => !Array.isArray(page))) throw new Error('Invalid page');
    return pages.flat();
  } catch (error) {
    throw new Error(`Proposal metadata unavailable (${proposalFailure(error)})`);
  }
}

function branchHistory(repository, branch, run) {
  const head = encodeURIComponent(`${repository.split('/')[0]}:${branch}`);
  function read(state, limit) {
    const query = `pulls?state=${state}&head=${head}&sort=created&direction=desc&per_page=${limit}`;
    const rows = readRows(repository, query, '{number,state,merged_at,head:{ref:.head.ref,sha:.head.sha,repo:{full_name:.head.repo.full_name}},base:{ref:.base.ref,repo:{full_name:.base.repo.full_name}}}', run, limit !== 1);
    if (rows.some(pr => !['open', 'closed'].includes(pr?.state)
      || !oid.test(pr.head?.sha) || typeof pr.head.ref !== 'string' || typeof pr.base?.ref !== 'string')) {
      throw new Error('Invalid PR history');
    }
    return rows;
  }
  if (branch !== branchName) return read('all', 100);
  // Review history on the stable branch grows indefinitely. The complete open
  // set owns current review; only the newest closed decision governs a retry.
  const open = read('open', 100);
  return open.length ? open : read('closed', 1);
}

// A reproducible Git object lets a later runner recognize the commit it would
// have produced. A manual amend, merge, extra path, or different parent fails
// this test. No token, run-local state or branch-name-only trust is involved.
function proposalCommit(git, base, tree) {
  const timestamp = git(['show', '-s', '--format=%ct', base]) + ' +0000';
  const bot = 'github-actions[bot]';
  const email = '41898282+github-actions[bot]@users.noreply.github.com';
  return git(['-c', 'commit.gpgSign=false', 'commit-tree', tree, '-p', base, '-m',
    'chore(plugins): update upstream plugin revisions', '-m', 'Agency-Relay-Plugin-Proposal: v1'], {
    ...process.env, GIT_AUTHOR_NAME: bot, GIT_AUTHOR_EMAIL: email, GIT_AUTHOR_DATE: timestamp,
    GIT_COMMITTER_NAME: bot, GIT_COMMITTER_EMAIL: email, GIT_COMMITTER_DATE: timestamp,
  });
}

export function publishPluginUpdate({ repository, base, run = execFileSync }) {
  if (!/^[\w.-]+\/[\w.-]+$/.test(repository ?? '') || !oid.test(base)) throw new Error('Invalid repository or main SHA');
  function git(args, env = process.env) {
    try {
      return run('git', ['-c', 'credential.helper=', '-c', 'credential.helper=!gh auth git-credential', ...args],
        { ...commandOptions, env }).trim();
    } catch (error) {
      throw new Error(`Git ${args[0]} failed (${proposalFailure(error)})`);
    }
  }
  const refs = () => new Map(git(['ls-remote', '--heads', 'origin', 'refs/heads/main', branchRef])
    .split('\n').filter(Boolean).map(line => line.split('\t').reverse()));
  const current = () => {
    const heads = refs();
    if (heads.get('refs/heads/main') !== base) throw new Error('Verified main candidate is superseded');
    return heads.get(branchRef) ?? '';
  };
  const open = () => {
    const result = readRows(repository, 'pulls?state=open&per_page=100', '{head:.head.ref,repo:.head.repo.full_name}', run);
    if (result.some(pr => typeof pr?.head !== 'string'
      || !(pr.repo === null || typeof pr.repo === 'string'))) throw new Error('Open PR metadata unavailable');
    const headRefs = result.filter(pr => pr.repo === repository).map(pr => pr.head);
    return pluginUpdateProposal({ changed: true, openHeadRefs: headRefs }).action === 'skip';
  };
  const pending = 'An automated plugin-update PR is open. Its review head was left in place.';
  if (git(['rev-parse', 'HEAD']) !== base) throw new Error('Checkout differs from the verified main SHA');
  const wanted = git(['hash-object', marketplace]);
  if (wanted === git(['rev-parse', `${base}:${marketplace}`])) return 'No upstream plugin changes.';
  if (open()) return pending;

  const previous = current();
  const history = branchHistory(repository, branchName, run);
  if (history.some(pr => pr.state === 'open')) return pending;
  const latest = history[0];
  if (latest && !latest.merged_at && sameEndpoints(latest, repository, branchName)) {
    if (!Number.isSafeInteger(latest.number)) throw new Error('Invalid closed PR identity');
    const files = readRows(repository, `pulls/${latest.number}/files?per_page=2`, '{filename,sha}', run, false);
    if (files.length === 1 && files[0].filename === marketplace && files[0].sha === wanted) {
      return 'The latest review closed this plugin selection. Waiting for different upstream revisions.';
    }
  }
  if (previous) {
    git(['fetch', '--no-tags', '--refmap=', 'origin', branchRef]);
    const parent = git(['show', '-s', '--format=%P', previous]);
    if (!oid.test(parent) || git(['diff', '--name-only', parent, previous]) !== marketplace
      || proposalCommit(git, parent, git(['rev-parse', `${previous}^{tree}`])) !== previous) {
      throw new Error('Stable plugin branch has an unrecognized head; preserved for its owner');
    }
    git(['merge-base', '--is-ancestor', parent, base]);
  }

  git(['add', '--', marketplace]);
  if (git(['diff', '--cached', '--name-only', base]) !== marketplace) throw new Error('Candidate contains unrelated changes');
  const candidate = proposalCommit(git, base, git(['write-tree']));
  if (current() !== previous) throw new Error('Stable plugin branch changed during verification');
  if (open()) return pending;
  let pushFailure = '';
  if (previous !== candidate) {
    try {
      git(['push', `--force-with-lease=${branchRef}:${previous}`, 'origin', `${candidate}:${branchRef}`]);
    } catch (error) { pushFailure = error.message; }
  }
  if (current() !== candidate) throw new Error(`Stable plugin branch publication was not confirmed. ${pushFailure}`.trim());
  // The ref and the PR are separate GitHub writes. No outcome deletes the ref.
  return createPluginUpdateProposal({ repository, branch: branchName, sha: candidate, run });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const repository = process.env.GITHUB_REPOSITORY;
    const mode = process.argv[2];
    let result;
    if (mode === 'publish') result = publishPluginUpdate({ repository, base: process.env.GITHUB_SHA });
    else if (mode === 'create') result = createPluginUpdateProposal({ repository,
      branch: process.env.PLUGIN_UPDATE_BRANCH, sha: process.env.PLUGIN_UPDATE_SHA });
    else throw new Error('Expected publish or create');
    process.stdout.write(`${result}\n`);
  } catch (error) {
    process.stderr.write(`${error.stderr === undefined ? error.message : proposalFailure(error)}\n`);
    process.exitCode = 1;
  }
}
