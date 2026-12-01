import test from 'node:test';
import assert from 'node:assert/strict';
import { GitHub, StateStore, redact } from '../scripts/ghaw-ship/github.mjs';
import { newState } from '../scripts/ghaw-ship/core.mjs';

test('HTTP errors never echo credentials or untrusted server content', async () => {
  const api = new GitHub({ repository: 'owner/repo', token: 'test-secret',
    fetcher: async () => new Response('test-secret attacker text', { status: 403 }) });
  await assert.rejects(api.get('/pulls/1'), /HTTP 403/);
  await assert.rejects(api.request('GET', 'https://other.invalid'), /Only GitHub API/);
});
test('pagination does not silently truncate evidence', async () => {
  const api = new GitHub({ repository: 'owner/repo', token: 'x', pages: 1,
    fetcher: async () => new Response(JSON.stringify(Array.from({ length: 100 }, (_, id) => ({ id })))) });
  await assert.rejects(api.list('/pulls/1/files'), /completeness is unknown/);
});
test('state writes use compare-and-swap and never initialize missing state implicitly', async () => {
  const calls = [];
  const api = {
    repository: 'owner/repo',
    get: async () => ({ object: { sha: 'a'.repeat(40) } }),
    file: async () => ({ text: JSON.stringify({ version: 1, prs: {}, admissions: [] }) }),
    graphql: async (query, variables) => { calls.push(variables); return { createCommitOnBranch: { commit: { oid: 'b'.repeat(40) } } }; }
  };
  const store = new StateStore(api, 'ghaw-ship-state');
  await store.pr(1, () => newState());
  assert.equal(calls[0].input.expectedHeadOid, 'a'.repeat(40));
  assert.equal(calls[0].input.fileChanges.additions[0].path, '.github/ghaw-ship/state.json');
  api.get = async () => { throw Object.assign(new Error('missing branch'), { status: 404 }); };
  await assert.rejects(store.load(), /missing branch/);
});
test('ambiguous state write is not blindly retried', async () => {
  let writes = 0;
  const api = { repository: 'owner/repo', get: async () => ({ object: { sha: 'a'.repeat(40) } }),
    file: async () => ({ text: '{"version":1,"prs":{},"admissions":[]}' }),
    graphql: async () => { writes++; throw new Error('connection lost'); } };
  await assert.rejects(new StateStore(api, 'ghaw-ship-state').pr(1, () => newState()), /connection lost/);
  assert.equal(writes, 1);
});
test('unrelated ref movement does not authorize retrying an ambiguous mutation', async () => {
  let writes = 0;
  let reads = 0;
  const api = { repository: 'owner/repo',
    get: async () => ({ object: { sha: (++reads === 1 ? 'a' : 'b').repeat(40) } }),
    file: async () => ({ text: '{"version":1,"prs":{},"admissions":[]}' }),
    graphql: async () => { writes++; throw new Error('response lost'); } };
  await assert.rejects(new StateStore(api, 'ghaw-ship-state').pr(1, () => newState()), /response lost/);
  assert.equal(writes, 1);
});
test('known credential shapes are removed from external feedback', () => {
  assert.ok(!redact('token=abcdefghijklmnopqrstuv').includes('abcdefghijklmnopqrstuv'));
  assert.ok(!redact('ghp_abcdefghijklmnopqrstuvwxyz12345').includes('abcdefghijklmnopqrstuvwxyz12345'));
});
test('GitHub APPROVED alone does not prove a required HUMAN review', async () => {
  const api = new GitHub({ repository: 'owner/repo', token: 'fixture' });
  api.get = async path => path.includes('/collaborators/') ? { permission: 'write' } : [];
  api.graphql = async () => ({ repository: { pullRequest: { reviewDecision: 'APPROVED',
    baseRef: { branchProtectionRule: { requiresApprovingReviews: true, requiredApprovingReviewCount: 1,
      requiresCodeOwnerReviews: false, requiresCommitSignatures: false, requiredStatusCheckContexts: [],
      dismissesStaleReviews: true } } } } });
  const pr = { number: 1, base: { ref: 'main' }, head: { sha: 'a'.repeat(40) }, user: { login: 'author' } };
  const bot = { id: 1, user: { login: 'review[bot]', type: 'Bot' }, state: 'APPROVED', commit_id: pr.head.sha };
  assert.equal((await api.rules(pr, [], [bot])).humanRequirementsSatisfied, false);
  const human = { ...bot, id: 2, user: { login: 'maintainer', type: 'User' } };
  assert.equal((await api.rules(pr, [], [bot, human])).humanRequirementsSatisfied, true);
  assert.equal((await api.rules(pr, [], [bot, human, { ...human, id: 3, state: 'COMMENTED' }])).humanRequirementsSatisfied, true);
  assert.equal((await api.rules(pr, [], [{ ...human, commit_id: 'b'.repeat(40) }])).humanRequirementsSatisfied, false);
});
