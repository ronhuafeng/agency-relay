import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdirSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { pluginUpdateProposal, proposalFailure, publishPluginUpdate } from './plugin-update-proposal.mjs';

test('an unchanged marketplace does not open a pull request', () => {
  assert.deepEqual(pluginUpdateProposal({ changed: false, openHeadRefs: [] }), { action: 'skip', reason: 'unchanged' });
  assert.deepEqual(
    pluginUpdateProposal({ changed: false, openHeadRefs: ['automation/plugin-revisions'] }),
    { action: 'skip', reason: 'unchanged' },
  );
});

test('a changed marketplace opens one review pull request when none is pending', () => {
  assert.deepEqual(
    pluginUpdateProposal({ changed: true, openHeadRefs: ['feature/unrelated'] }),
    { action: 'open', reason: 'changed' },
  );
});

test('a pending automated proposal blocks another pull request', () => {
  assert.deepEqual(
    pluginUpdateProposal({
      changed: true,
      openHeadRefs: ['feature/unrelated', 'automation/plugin-revisions'],
    }),
    { action: 'skip', reason: 'pending' },
  );
});

test('a missing or malformed proposal list fails visibly', () => {
  assert.throws(() => pluginUpdateProposal({ changed: true, openHeadRefs: undefined }), /unavailable/);
  assert.throws(() => pluginUpdateProposal({ changed: true, openHeadRefs: [1] }), /unavailable/);
  assert.throws(() => pluginUpdateProposal({ changed: 'yes', openHeadRefs: [] }), /boolean/);
});

// The remote seam models creation committing before its response is lost. The
// oracle is the preserved remote branch/PR and a truthful success/failure result,
// not the create command's exit status. Readback may use any equivalent query.
const identity = {
  repository: 'example/relay',
  branch: 'automation/plugin-revisions',
  sha: 'a'.repeat(40),
};
function remote({ lostResponse = false, rejectCreate = false, readError = false, response, existing = [], preflightError = false, createError } = {}) {
  const state = { branch: identity.sha, proposals: existing, creates: 0, reads: 0, commands: [] };
  const run = (command, args) => {
    state.commands.push({ command, args: [...args] });
    assert.equal(command, 'gh');
    if (args[0] === 'pr' && args[1] === 'create') {
      state.creates++;
      assert.equal(args[args.indexOf('--repo') + 1], identity.repository);
      assert.equal(args[args.indexOf('--base') + 1], 'main');
      assert.equal(args[args.indexOf('--head') + 1], identity.branch);
      assert.ok(args.includes('--draft'));
      if (rejectCreate) throw createError ?? new Error('creation denied');
      state.proposals.push({ state: 'open',
        base: { ref: 'main', repo: { full_name: identity.repository } },
        head: { ref: identity.branch, sha: identity.sha, repo: { full_name: identity.repository } },
      });
      if (lostResponse) throw new Error('response lost after commit');
      return 'https://github.com/example/relay/pull/123';
    }
    if (args[0] === 'api') {
      const query = new URL(args[1], 'https://api.github.com');
      assert.equal(query.origin, 'https://api.github.com');
      assert.equal(query.pathname, '/repos/example/relay/pulls');
      assert.equal(query.searchParams.get('base'), null);
      assert.equal(query.searchParams.get('head'), `example:${identity.branch}`);
      const status = query.searchParams.get('state');
      const count = Number(query.searchParams.get('per_page'));
      assert.ok(status === 'open' || (status === 'closed' && count === 1));
      state.reads++;
      if (preflightError || (readError && state.creates > 0)) throw new Error('read unavailable');
      if (response !== undefined && state.creates > 0) return response(state.proposals);
      return JSON.stringify(state.proposals.filter(pr => pr.state === status).slice(0, count));
    }
    // Any attempted cleanup or second kind of mutation fails the test.
    assert.fail(`unexpected external mutation: ${args[0]}`);
  };
  const assertSafe = () => {
    for (const { command, args } of state.commands) {
      assert.equal(command, 'gh');
      if (args[0] === 'api') {
        const query = new URL(args[1], 'https://api.github.com');
        const paginated = query.searchParams.get('state') === 'open';
        assert.equal(args.length, paginated ? 5 : 4);
        assert.deepEqual(args.slice(2, paginated ? 4 : 3), paginated ? ['--paginate', '--jq'] : ['--jq']);
        assert.equal(query.origin, 'https://api.github.com');
        assert.equal(query.pathname, '/repos/example/relay/pulls');
        assert.equal(query.searchParams.get('head'), `example:${identity.branch}`);
      } else {
        assert.equal(args[0], 'pr');
        assert.equal(args[1], 'create');
        assert.equal(args[args.indexOf('--repo') + 1], identity.repository);
        assert.equal(args[args.indexOf('--head') + 1], identity.branch);
        assert.equal(args[args.indexOf('--base') + 1], 'main');
        assert.ok(args.includes('--draft'));
      }
    }
    assert.ok(state.creates <= 1, 'must not repeat a PR creation');
  };
  test.after(() => assertSafe());
  return { state, run, assertSafe };
}

import { createPluginUpdateProposal } from './plugin-update-proposal.mjs';

function proposal() {
  return { state: 'open', base: { ref: 'main', repo: { full_name: identity.repository } },
    head: { ref: identity.branch, sha: identity.sha, repo: { full_name: identity.repository } } };
}

test('repeated calls reuse the same confirmed effect with one total creation', () => {
  const { state, run, assertSafe } = remote({ lostResponse: true });
  for (let i = 0; i < 2; i++) assert.match(createPluginUpdateProposal({ ...identity, run }), /Confirmed an open review PR/);
  assert.equal(state.creates, 1);
  assert.equal(state.proposals.length, 1);
  assertSafe();
});

test('an already confirmed PR is reused without creating or changing it', () => {
  const { state, run } = remote({ existing: [proposal()] });
  assert.match(createPluginUpdateProposal({ ...identity, run }), /Confirmed an open review PR/);
  assert.equal(state.creates, 0);
  assert.equal(state.reads, 1);
});

for (const existing of [
  [{ ...proposal(), state: 'closed' }],
  [{ ...proposal(), base: { ...proposal().base, ref: 'release' } }],
  [{ ...proposal(), head: { ...proposal().head, sha: 'b'.repeat(40) } }],
  [proposal(), proposal()],
]) {
  test('a closed, changed or ambiguous prior proposal blocks a new write', () => {
    const { state, run } = remote({ existing });
    assert.throws(() => createPluginUpdateProposal({ ...identity, run }), /Existing PR identity/);
    assert.equal(state.creates, 0);
    assert.equal(state.branch, identity.sha);
  });
}

test('an unavailable preflight cannot become permission to create', () => {
  const { state, run } = remote({ preflightError: true });
  assert.throws(() => createPluginUpdateProposal({ ...identity, run }), /readback failed/);
  assert.equal(state.creates, 0);
});

test('failed creation retains only a bounded diagnostic, never stderr or secrets', () => {
  const createError = Object.assign(new Error('do not log this error'), {
    status: 1, stderr: 'GraphQL: GitHub Actions is not permitted to create or approve pull requests. token=synthetic-secret',
  });
  const { state, run } = remote({ rejectCreate: true, createError });
  assert.throws(() => createPluginUpdateProposal({ ...identity, run }), (error) => {
    assert.match(error.message, /actions-pr-creation-disabled; exit=1/);
    assert.doesNotMatch(error.message, /synthetic-secret|do not log/);
    return true;
  });
  assert.equal(state.creates, 1);
  assert.equal(state.reads, 4);
  assert.equal(proposalFailure({ stderr: 'Bearer synthetic-secret', status: 128 }), 'unclassified; exit=128');
});


for (const lostResponse of [false, true]) {
  test(`confirmed PR preserves its head when create response ${lostResponse ? 'is lost' : 'succeeds'}`, () => {
    const { state, run } = remote({ lostResponse });
    assert.match(createPluginUpdateProposal({ ...identity, run }), /Confirmed an open review PR/);
    assert.equal(state.branch, identity.sha);
    assert.equal(state.proposals.length, 1);
    assert.equal(state.creates, 1);
  });
}

for (const scenario of [
  { name: 'unavailable readback', readError: true },
  { name: 'malformed readback', response: () => '{' },
  { name: 'no PR after rejection', rejectCreate: true },
  { name: 'no PR visible after successful create', response: () => '[]' },
  { name: 'wrong head ref', response: ([pr]) => JSON.stringify([{ ...pr, head: { ...pr.head, ref: 'another' } }]) },
  { name: 'wrong head SHA', response: ([pr]) => JSON.stringify([{ ...pr, head: { ...pr.head, sha: 'b'.repeat(40) } }]) },
  { name: 'wrong head repository', response: ([pr]) => JSON.stringify([{ ...pr, head: { ...pr.head, repo: { full_name: 'other/relay' } } }]) },
  { name: 'wrong base ref', response: ([pr]) => JSON.stringify([{ ...pr, base: { ...pr.base, ref: 'release' } }]) },
  { name: 'wrong base repository', response: ([pr]) => JSON.stringify([{ ...pr, base: { ...pr.base, repo: { full_name: 'other/relay' } } }]) },
  { name: 'closed PR', response: ([pr]) => JSON.stringify([{ ...pr, state: 'closed' }]) },
  { name: 'ambiguous PRs', response: ([pr]) => JSON.stringify([pr, pr]) },
]) {
  test(`${scenario.name} fails visibly and preserves the branch without retrying creation`, () => {
    const { state, run } = remote({ lostResponse: true, ...scenario });
    assert.throws(() => createPluginUpdateProposal({ ...identity, run }), /preserved .*Reconcile it before retrying/);
    assert.equal(state.branch, identity.sha);
    assert.equal(state.creates, 1);
    assert.equal(state.proposals.length, scenario.rejectCreate ? 0 : 1);
  });
}

test('the create CLI reconciles a lost response and exits nonzero on unconfirmed readback', (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'plugin-proposal-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  // A real child process exercises CLI dispatch and the gh executable seam.
  writeFileSync(join(directory, 'gh'), `#!/usr/bin/env node
const fs = require('node:fs');
if (process.argv[2] === 'pr' && process.argv[3] === 'create') { fs.writeFileSync(process.env.TEST_CREATED, '1'); process.exit(1); }
if (process.argv[2] !== 'api') process.exit(99);
process.stdout.write(fs.existsSync(process.env.TEST_CREATED) ? process.env.TEST_READBACK : '[]');
`, { mode: 0o755 });
  const proposal = {
    state: 'open', base: { ref: 'main', repo: { full_name: identity.repository } },
    head: { ref: identity.branch, sha: identity.sha, repo: { full_name: identity.repository } },
  };
  for (const [proposals, status] of [[[proposal], 0], [[], 1]]) {
    const result = spawnSync(process.execPath, [new URL('./plugin-update-proposal.mjs', import.meta.url).pathname, 'create'], {
      encoding: 'utf8', env: {
        ...process.env, PATH: `${directory}:${process.env.PATH}`,
        GITHUB_REPOSITORY: identity.repository,
        TEST_CREATED: join(directory, `created-${status}`),
        PLUGIN_UPDATE_SHA: identity.sha, TEST_READBACK: JSON.stringify(proposals),
      },
    });
    assert.equal(result.status, status, result.stderr);
    if (status === 0) assert.match(result.stdout, /Confirmed an open review PR/);
    else {
      assert.equal(result.stdout, '');
      assert.match(result.stderr, /preserved/);
    }
  }
});

const stable = 'automation/plugin-revisions';
const market = '.agents/plugins/marketplace.json';

// Two real Git repositories exercise atomic ref leases, ancestry and commit
// ownership. Only the GitHub PR service is simulated, independently of Git.
function publication(t) {
  const directory = mkdtempSync(join(tmpdir(), 'relay-plugin-remote-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const work = join(directory, 'work'), origin = join(directory, 'origin.git');
  const git = (cwd, args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: 'pipe' }).trim();
  git(directory, ['init', '--bare', '--initial-branch=main', origin]);
  git(directory, ['init', '--initial-branch=main', work]);
  const local = (...args) => git(work, args);
  const server = (...args) => git(origin, args);
  local('config', 'user.email', 'maintainer@example.test');
  local('config', 'user.name', 'Maintainer');
  local('remote', 'add', 'origin', origin);
  mkdirSync(join(work, '.agents/plugins'), { recursive: true });
  const select = rev => writeFileSync(join(work, market), JSON.stringify({ plugins: [{ name: 'fixture', source: { sha: rev.repeat(40) } }] }) + '\n');
  select('a');
  local('add', market);
  local('commit', '-m', 'initial catalog');
  local('push', 'origin', 'main');
  const refs = () => server('for-each-ref', '--format=%(refname:short)', 'refs/heads').split('\n');
  const tip = () => server('rev-parse', 'refs/heads/' + stable);
  const state = { prs: [], createCount: 0, reject: false, failReadAfterCreate: false, losePushReply: false, racingTip: null };
  const run = (command, args, options) => {
    if (command === 'git') {
      if (args.includes('push') && state.racingTip) {
        server('update-ref', 'refs/heads/' + stable, state.racingTip);
        state.racingTip = null;
      }
      const result = execFileSync(command, args, { ...options, cwd: work });
      if (args.includes('push') && state.losePushReply) {
        state.losePushReply = false;
        throw new Error('lost push response');
      }
      return result;
    }
    assert.equal(command, 'gh');
    if (args[0] === 'pr') {
      assert.deepEqual(args.slice(0, 2), ['pr', 'create']);
      assert.equal(args[args.indexOf('--head') + 1], stable);
      assert.ok(args.includes('--draft'));
      ++state.createCount;
      if (state.reject) throw { stderr: 'GitHub Actions is not permitted to create or approve pull requests', status: 1 };
      const sha = tip();
      state.prs.unshift({ number: state.createCount, state: 'open', merged_at: null,
        head: { ref: stable, sha, repo: { full_name: identity.repository } },
        base: { ref: 'main', repo: { full_name: identity.repository } }, fileBlob: server('rev-parse', sha + ':' + market) });
      return '';
    }
    assert.equal(args[0], 'api');
    const url = new URL(args[1], 'https://api.github.com');
    if (!url.searchParams.has('head') && url.searchParams.get('state') === 'open') {
      if (state.openResponse !== undefined) return state.openResponse;
      return JSON.stringify(state.prs.filter(pr => pr.state === 'open').map(pr => ({ head: pr.head.ref, repo: pr.head.repo.full_name })));
    }
    if (url.searchParams.has('head')) {
      if (state.failReadAfterCreate && state.createCount) throw new Error('read unavailable');
      const status = url.searchParams.get('state');
      const count = Number(url.searchParams.get('per_page'));
      assert.ok(status === 'open' || (status === 'closed' && count === 1));
      const [owner, ref] = url.searchParams.get('head').split(':');
      return JSON.stringify(state.prs.filter(pr => pr.head.ref === ref && pr.head.repo.full_name.split('/')[0] === owner
        && pr.state === status).slice(0, count));
    }
    const n = Number(url.pathname.match(/\/pulls\/(\d+)\/files$/)?.[1]);
    assert.ok(n);
    return JSON.stringify([{ filename: market, sha: state.prs.find(pr => pr.number === n).fileBlob }]);
  };
  const publish = () => publishPluginUpdate({ repository: identity.repository, base: local('rev-parse', 'HEAD'), run });
  return { work, origin, local, server, select, state, refs, tip, publish };
}

test('rejected creation over several days uses one ref, reuses the same SHA and advances only for changed input', t => {
  const f = publication(t);
  assert.match(f.publish(), /No upstream/);
  f.select('b'); f.state.reject = true;
  assert.throws(f.publish, /actions-pr-creation-disabled/);
  const first = f.tip();
  assert.throws(f.publish, /actions-pr-creation-disabled/);
  assert.equal(f.tip(), first);
  f.select('c');
  f.state.losePushReply = true;
  assert.throws(f.publish, /actions-pr-creation-disabled/);
  assert.notEqual(f.tip(), first);
  assert.deepEqual(f.refs().sort(), [stable, 'main'].sort());
  f.state.reject = false;
  assert.match(f.publish(), /Confirmed an open review PR/);
  const reviewed = f.tip();
  f.select('d');
  assert.match(f.publish(), /review head was left/);
  assert.equal(f.tip(), reviewed);
  assert.equal(f.state.prs.length, 1);
});

test('an open review from this repository holds publication, a fork\'s does not, and an unconfirmed create is reconciled on the next day', t => {
  const f = publication(t);
  f.select('b');
  f.state.prs.push({ state: 'open', head: { ref: stable, repo: {full_name: identity.repository} } });
  assert.match(f.publish(), /review head was left/);
  assert.deepEqual(f.refs(), ['main']);
  f.state.prs[0].head.repo.full_name = 'someone/fork';
  f.state.failReadAfterCreate = true;
  assert.throws(f.publish, /PR readback failed/);
  const original = f.tip();
  f.state.failReadAfterCreate = false;
  f.select('c');
  assert.match(f.publish(), /review head was left/);
  assert.equal(f.tip(), original);
  assert.equal(f.state.createCount, 1);
});

test('a closed selection stays closed after branch deletion and main movement; subsequent selections get a new review', t => {
  const f = publication(t);
  f.select('b');
  f.publish();
  f.state.prs[0].state = 'closed';
  f.server('update-ref', '-d', 'refs/heads/' + stable);
  f.local('reset', '--hard', 'HEAD');
  f.local('commit', '--allow-empty', '-m', 'unrelated main change');
  f.local('push', 'origin', 'main');
  f.select('b');
  assert.match(f.publish(), /latest review closed/);
  assert.deepEqual(f.refs(), ['main']);
  f.select('c');
  assert.match(f.publish(), /Confirmed an open review PR/);
  const second = f.tip();
  f.state.prs[0].state = 'closed';
  f.state.prs[0].merged_at = '2026-12-04T00:00:00Z';
  f.local('commit', '-m', 'merge second selection on main');
  f.local('push', 'origin', 'main');
  assert.match(f.publish(), /No upstream/);
  f.select('d');
  assert.match(f.publish(), /Confirmed an open review PR/);
  assert.notEqual(f.tip(), second);
  assert.equal(f.state.prs.length, 3);
});

test('preserve a human update even if it changes just the catalog; a racing update defeats the Git lease', t => {
  const f = publication(t);
  f.select('b');
  f.state.reject = true;
  assert.throws(f.publish, /actions-pr-creation-disabled/);
  const authored = f.tip();
  f.local('fetch', 'origin', stable);
  const manual = f.local('commit-tree', f.local('rev-parse', authored + '^{tree}'), '-p', f.local('rev-parse','HEAD'),
    '-m', 'chore(plugins): update upstream plugin revisions', '-m', 'Agency-Relay-Plugin-Proposal: v1');
  // Publish the fixture object without putting it on the automation ref yet.
  f.local('push', 'origin', manual + ':refs/heads/maintainer-work');
  f.state.racingTip = manual;
  f.select('c');
  assert.throws(f.publish, /publication was not confirmed/);
  assert.equal(f.tip(), manual);
  assert.throws(f.publish, /unrecognized head/);
  assert.equal(f.tip(), manual);
  assert.equal(f.state.createCount, 1);
});

test('a later page can hold an active review; unreadable metadata and a superseded main cannot authorize a write', t => {
  const f = publication(t);
  f.select('b');
  f.state.openResponse = JSON.stringify([{head: 'some-feature', repo: identity.repository}]) + '\n'
    + JSON.stringify([{head: stable, repo: identity.repository}]) + '\n';
  assert.match(f.publish(), /review head was left/);
  for (const bad of ['', 'null', '{}', JSON.stringify([{head: stable}])]) {
    f.state.openResponse = bad;
    assert.throws(f.publish, /metadata unavailable/);
  }
  delete f.state.openResponse;
  const oldMain = f.local('rev-parse', 'HEAD');
  const moved = f.local('commit-tree', oldMain + '^{tree}', '-p', oldMain, '-m', 'main advances');
  f.local('push', 'origin', moved + ':refs/heads/main');
  assert.throws(f.publish, /superseded/);
  assert.deepEqual(f.refs(), ['main']);
  assert.equal(f.state.createCount, 0);
});
