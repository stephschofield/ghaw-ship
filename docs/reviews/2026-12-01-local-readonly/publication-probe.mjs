import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { resolve, join, relative } from 'node:path';
import { publishReview, approve } from '../../../scripts/ghaw-ship/publisher.mjs';
import { binding, newState } from '../../../scripts/ghaw-ship/core.mjs';
import { writeJson } from '../../../scripts/ghaw-ship/io.mjs';

const repo = 'owner/repo';
const sha = n => String(n).repeat(40);
const read = name => JSON.parse(readFileSync(new URL(`../../../.github/ghaw-ship/${name}.json`, import.meta.url)));

async function setup(t, overrides = {}, evidence = {}) {
  const config = { ...read('config'), enabled: true, ...overrides };
  const policy = { ...read('policy'), requiredChecks: [{ name: 'CI', appId: 1 }] };
  const context = { repository: repo, pr: 1, head: sha(1), base: sha(2),
    configSha: sha(3), policySha: sha(4), trustedSha: sha(5) };
  const request = { key: 'request', context, config, policy, generation: 0 };
  const state = { ...newState(), currentRequest: 'request', reservations: [{ key: 'request' }] };
  let ledger = { version: 1, prs: { 1: state }, admissions: [] };
  let stateSha = sha(6);
  const writes = [];
  const pr = { number: 1, state: 'open', draft: false, title: 'Docs change', body: '',
    user: { login: 'author' }, base: { ref: 'main', sha: sha(2) },
    head: { ref: 'topic', sha: sha(1), repo: { full_name: repo } },
    labels: [{ name: 'ghaw-ship' }], mergeable: true, changed_files: 1 };
  const root = resolve('docs/reviews/2026-12-01-local-readonly/probe-publication');
  await mkdir(root, { recursive: true });
  const dir = await mkdtemp(join(root, 'publication-'));
  await writeJson(join(dir, 'ship-data/request.json'), request);
  await writeJson(join(dir, 'ship-result/review.json'), { version: 1, binding: binding(context),
    complete: true, summary: 'Inspected the changed documentation and referenced commands.', findings: [], rejected: [] });
  const oldCwd = process.cwd();
  const oldFetch = globalThis.fetch;
  process.chdir(dir);
  t.after(async () => {
    process.chdir(oldCwd);
    globalThis.fetch = oldFetch;
    assert.ok(relative(root, dir) && !relative(root, dir).startsWith('..'));
    await rm(dir, { recursive: true, force: true });
  });
  const file = (value, fileSha) => {
    const text = JSON.stringify(value);
    return { type: 'file', encoding: 'base64', content: Buffer.from(text).toString('base64'),
      size: Buffer.byteLength(text), sha: fileSha };
  };
  globalThis.fetch = async (url, options) => {
    assert.ok(url.startsWith('https://api.github.com/'));
    const path = new URL(url).pathname;
    const method = options.method;
    let data;
    if (path === '/graphql') {
      const body = JSON.parse(options.body);
      if (body.query.startsWith('mutation')) {
        assert.equal(body.variables.input.expectedHeadOid, stateSha);
        assert.equal(body.variables.input.branch.branchName, config.stateBranch);
        ledger = JSON.parse(Buffer.from(body.variables.input.fileChanges.additions[0].contents, 'base64').toString('utf8'));
        stateSha = (BigInt(`0x${stateSha}`) + 1n).toString(16).padStart(40, '0');
        data = { data: { createCommitOnBranch: { commit: { oid: stateSha } } } };
      } else data = { data: { repository: { pullRequest: { reviewDecision: null, baseRef: { branchProtectionRule: {
        requiresApprovingReviews: false, requiredApprovingReviewCount: 0, requiresCodeOwnerReviews: false,
        requiresCommitSignatures: false, dismissesStaleReviews: true,
        requiredStatusCheckContexts: ['ghaw-ship/policy'],
        requiredStatusChecks: [{ context: 'ghaw-ship/policy', app: { databaseId: 15368 } }],
        ...evidence.protection
      } } } } } };
    } else if (method === 'POST') {
      const body = JSON.parse(options.body);
      writes.push({ path, body, authorization: options.headers.authorization });
      data = path.endsWith('/reviews') ? { commit_id: body.commit_id,
        state: body.event === 'APPROVE' ? 'APPROVED' : 'COMMENTED',
        user: { login: config.approverLogin }, html_url: 'https://github.com/owner/repo/pull/1#review-1' } : { id: 100 };
    } else if (path === `/repos/${repo}`) data = { default_branch: 'main' };
    else if (path.endsWith('/git/ref/heads/main')) data = { object: { sha: sha(5) } };
    else if (path.endsWith(`/git/ref/heads/${config.stateBranch}`)) data = { object: { sha: stateSha } };
    else if (path.endsWith('/config.json')) data = file(config, sha(3));
    else if (path.endsWith('/policy.json')) data = file(policy, sha(4));
    else if (path.endsWith('/state.json')) data = file(ledger, stateSha);
    else if (path.endsWith('/pulls/1')) data = pr;
    else if (path.endsWith('/pulls/1/files')) data = [{ filename: 'docs/guide.md', status: 'modified',
      additions: 1, deletions: 1, sha: sha(7), patch: '@@ -1 +1 @@\n-old\n+new' }];
    else if (path.includes('/check-runs')) data = { check_runs: [
      { id: 10, name: 'CI', app: { id: 1 }, head_sha: sha(1), status: 'completed', conclusion: 'success' },
      { id: 11, name: 'ghaw-ship/policy', app: { id: evidence.policyCheckAppId ?? 15368 },
        head_sha: sha(1), status: 'completed', conclusion: 'success' }
    ] };
    else if (path.endsWith('/rules/branches/main') || path.endsWith('/comments') || path.endsWith('/reviews')) data = [];
    else throw new Error(`Unmocked GitHub request: ${method} ${path}`);
    return new Response(JSON.stringify(data), { status: 200 });
  };
  return { config, context, pr, writes, ledger: () => ledger, env: {
    GITHUB_REPOSITORY: repo, GITHUB_RUN_ID: '99', GH_TOKEN: 'synthetic-control-token',
    GHAW_SHIP_ENABLED: 'true', GHAW_SHIP_PUBLICATION: 'true', GHAW_SHIP_ENFORCEMENT: 'true',
    GHAW_SHIP_APPROVAL: 'true', GH_AW_SAFE_OUTPUTS_STAGED: 'false',
    SHIP_APPROVER_LOGIN: config.approverLogin, SHIP_APPROVER_TOKEN: 'synthetic-approver-token'
  } };
}


let cleanup;
const f = await setup({ after: fn => { cleanup = fn; } }, { approvalMode: 'enforce',
  publication: { reviews: true, checks: true, repairs: false, approvals: false } });
try {
  f.ledger().prs[1].mode = 'observe';
  const first = await publishReview(f.env);
  const req = JSON.parse(readFileSync('ship-data/request.json', 'utf8'));
  req.generation = 1;
  await writeJson('ship-data/request.json', req);
  f.ledger().prs[1].mode = 'enforce';
  f.ledger().prs[1].generation = 1;
  const count = f.writes.length;
  const second = await publishReview(f.env);
  assert.equal(first.mode, 'observe');
  assert.equal(second.mode, 'enforce');
  assert.equal(f.writes.length, count);
  assert.equal(f.writes.some(w => w.body.name === 'ghaw-ship/policy'), false);
  console.log(JSON.stringify({ probe: 'observation-deduplicates-enforcement', firstMode: first.mode,
    secondMode: second.mode, secondPublicationWrites: f.writes.length - count,
    policyCheckPublished: false, unsafeBehaviorReproduced: true }, null, 2));
} finally { await cleanup(); }
