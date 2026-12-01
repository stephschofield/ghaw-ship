import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { admit, resolveEvent, syncCommands } from '../scripts/ghaw-ship/controller.mjs';
import { withWrite } from '../scripts/ghaw-ship/publisher.mjs';
import { newState, binding, transition } from '../scripts/ghaw-ship/core.mjs';

const config = () => ({ ...JSON.parse(readFileSync(new URL('../.github/ghaw-ship/config.json', import.meta.url))), enabled: true });
const ctx = n => ({ repository: 'owner/repo', pr: n, head: 'a'.repeat(40), base: 'b'.repeat(40),
  policySha: 'c'.repeat(40), configSha: 'd'.repeat(40), state: 'open', draft: false, fork: false,
  baseBranch: 'main', labels: ['ghaw-ship'], checks: [], failures: [], feedback: [], mergeable: true });
const admittedState = context => ({ ...newState(), currentRequest: 'request',
  reservations: [{ key: 'request', binding: binding(context), invocations: 2 }] });
function memoryStore() {
  let ledger = { version: 1, prs: {}, admissions: [] };
  return {
    load: async () => ({ value: structuredClone(ledger) }),
    change: async fn => { ledger = fn(structuredClone(ledger)); return structuredClone(ledger); },
    pr: async (pr, fn) => { ledger.prs[pr] = fn(ledger.prs[pr] ?? newState()); return structuredClone(ledger); }
  };
}
test('repository budget is shared across PRs and duplicate events reserve nothing twice', async () => {
  const c = config(); const store = memoryStore();
  for (let pr = 1; pr <= 5; pr++) {
    const request = { manual: true, key: `request-${pr}`, command: { action: 'review' } };
    const args = { trusted: { config: c }, request, context: ctx(pr), store, env: { GHAW_SHIP_ENABLED: 'true' }, now: 1000 };
    assert.equal((await admit(args)).duplicate, false);
    assert.equal((await admit(args)).duplicate, true);
  }
  await assert.rejects(admit({ trusted: { config: c }, request: { manual: true, key: 'six', command: { action: 'review' } },
    context: ctx(6), store, env: { GHAW_SHIP_ENABLED: 'true' }, now: 1001 }), /Repository invocation limit/);
});
test('automatic forks, disabled activation, and unenrolled repairs never invoke a model', async () => {
  for (const change of [{ fork: true }, { labels: [] }, { draft: true }]) {
    await assert.rejects(admit({ trusted: { config: config() }, request: { manual: false, command: { action: 'reconcile' } },
      context: { ...ctx(1), ...change }, store: memoryStore(), env: { GHAW_SHIP_ENABLED: 'true' } }));
  }
  await assert.rejects(admit({ trusted: { config: config() }, request: { manual: true, command: { action: 'repair' } },
    context: ctx(1), store: memoryStore(), env: { GHAW_SHIP_ENABLED: 'true' } }), /Repair is not authorized/);
});
test('a follow-up head is reviewed instead of repeatedly repairing already-consumed feedback', async () => {
  const c = config(); const store = memoryStore();
  const context = { ...ctx(1), labels: ['ghaw-ship', 'ghaw-ship:repair'],
    feedback: [{ id: 100, body: 'Fix the demonstrated issue.', actor: 'owner' }] };
  const args = { trusted: { config: c }, request: { manual: false, command: { action: 'reconcile' } },
    context, store, env: { GHAW_SHIP_ENABLED: 'true' }, now: 1000 };
  assert.equal((await admit(args)).repair, true);
  assert.equal((await admit({ ...args, context: { ...context, head: 'f'.repeat(40) }, now: 2000 })).repair, false);
});
test('edited and unauthorized comments cannot act as commands', async () => {
  const api = { get: async () => ({ user: { id: 2 }, body: '/ghaw-ship stop', created_at: 'a', updated_at: 'b' }) };
  await assert.rejects(resolveEvent(api, { action: 'created', issue: { pull_request: {}, number: 1 },
    comment: { id: 10, user: { id: 2 }, body: '/ghaw-ship stop' } }, 'issue_comment', { config: config() }, {}), /Edited/);
  const store = memoryStore();
  api.actor = async login => ({ login, type: 'User', role: 'read' });
  const state = await syncCommands(api, store, ctx(1), [{ id: 10, user: { login: 'outsider', type: 'User' },
    body: '/ghaw-ship stop', created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-01T00:00:00Z' }], config());
  assert.equal(state.stopped, false);
});
test('publication sees a stop arriving after claim and sends no mutation', async () => {
  const store = memoryStore(); const context = ctx(1);
  await store.pr(1, () => admittedState(context));
  const api = { fresh: async () => ({ trusted: { config: config() } }),
    list: async () => [{ id: 10, user: { login: 'owner', type: 'User' }, body: '/ghaw-ship stop',
      created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-01T00:00:00Z' }],
    actor: async () => ({ login: 'owner', type: 'User', role: 'admin' }) };
  let writes = 0;
  await assert.rejects(withWrite({ api, store, context, request: { key: 'request', generation: 0 }, key: 'write-1', env: { GITHUB_RUN_ID: '1' } },
    async write => write(async () => { writes++; return {}; })), /lost authority/);
  assert.equal(writes, 0);
  const state = (await store.load()).value.prs[1];
  assert.equal(state.stopped, true);
  assert.equal(state.stopAcknowledged, true);
});
test('network ambiguity keeps publication locked rather than retrying the mutation', async () => {
  const store = memoryStore(); const context = ctx(1);
  await store.pr(1, () => admittedState(context));
  const api = { fresh: async () => ({ trusted: { config: config() } }), list: async () => [] };
  await assert.rejects(withWrite({ api, store, context, request: { key: 'request', generation: 0 }, key: 'write-1', env: { GITHUB_RUN_ID: '1' } },
    async write => write(async () => { throw new Error('connection lost after submission'); })), /connection lost/);
  assert.equal((await store.load()).value.prs[1].activeWrite.uncertain, true);
});
test('mode observe arriving after claim revokes a pending enforced write', async () => {
  const store = memoryStore(); const context = ctx(1);
  await store.pr(1, () => ({ ...admittedState(context), mode: 'enforce' }));
  const api = { fresh: async () => ({ trusted: { config: { ...config(), approvalMode: 'enforce' } } }),
    list: async () => [{ id: 20, user: { login: 'owner', type: 'User' }, body: '/ghaw-ship mode observe',
      created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-01T00:00:00Z' }],
    actor: async () => ({ login: 'owner', type: 'User', role: 'admin' }) };
  let writes = 0;
  await assert.rejects(withWrite({ api, store, context, request: { key: 'request', generation: 0 }, key: 'approval-1',
    env: { GITHUB_RUN_ID: '1', GHAW_SHIP_ENFORCEMENT: 'true' } },
  async write => write(async () => { writes++; return {}; })), /lost authority/);
  assert.equal(writes, 0);
});
test('revocation before the CAS claim cannot be adopted by an old request', async () => {
  const store = memoryStore(); const context = ctx(1);
  await store.pr(1, () => ({ ...admittedState(context), mode: 'observe', generation: 1 }));
  const api = { fresh: async () => ({ trusted: { config: config() } }), list: async () => [] };
  let writes = 0;
  await assert.rejects(withWrite({ api, store, context, request: { key: 'request', generation: 0 },
    key: 'approval-old', env: { GITHUB_RUN_ID: '1' } },
  async write => write(async () => { writes++; return {}; })), /generation|admission/);
  assert.equal(writes, 0);
});
test('out-of-order CI and recursive workflow events are rejected using live run data', async () => {
  const api = { repository: 'owner/repo', get: async () => ({
    name: 'Ship control', path: '.github/workflows/ship-control.yml', repository: { full_name: 'owner/repo' }
  }) };
  await assert.rejects(resolveEvent(api, { action: 'completed', workflow_run: { id: 1 } }, 'workflow_run',
    { config: config() }, {}), /not enrolled/);
});
