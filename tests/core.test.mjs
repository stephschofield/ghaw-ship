import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  validateConfig, validatePolicy, parseCommand, authorize, binding, sameBinding,
  validateReview, evaluatePolicy, newState, transition, reserve, claimWrite,
  finishWrite, guardWrite, validateProposal, digest
} from '../scripts/ghaw-ship/core.mjs';

const config = () => JSON.parse(readFileSync(new URL('../.github/ghaw-ship/config.json', import.meta.url)));
const policy = () => ({ ...JSON.parse(readFileSync(new URL('../.github/ghaw-ship/policy.json', import.meta.url))),
  requiredChecks: [{ name: 'CI', appId: 1 }] });
const sha = n => String(n).repeat(40);
const context = () => ({
  repository: 'stephschofield/ghaw-ship', pr: 1, head: sha(1), base: sha(2),
  policySha: sha(3), configSha: sha(4), state: 'open', draft: false, fork: false,
  baseBranch: 'main', author: 'alice', labels: ['ghaw-ship'], rulesKnown: true,
  humanRequirementsSatisfied: true, mergeable: true, filesComplete: true, checksComplete: true,
  files: [{ path: 'docs/guide.md', status: 'modified', additions: 2, deletions: 1, blob: sha(5) }],
  checks: [{ name: 'CI', appId: 1, sha: sha(1), status: 'completed', conclusion: 'success' }],
  feedback: [], controlsChanged: false
});
const review = ctx => ({ version: 1, binding: binding(ctx), complete: true, findings: [], rejected: [], summary: 'Inspected the complete change.' });

test('checked-in configuration is inert and valid', () => {
  const c = validateConfig(config());
  assert.equal(c.enabled, false);
  assert.ok(Object.values(c.publication).every(v => v === false));
  assert.equal(c.approvalMode, 'observe');
  validatePolicy(policy());
  assert.throws(() => validateConfig({ ...c, enabled: 'true' }));
  assert.throws(() => validatePolicy({ ...policy(), requiredChecks: [{ name: 'CI' }] }));
});
test('commands are exact, bounded, and do not accept prose authority', () => {
  assert.equal(parseCommand('/ghaw-ship stop').action, 'stop');
  assert.equal(parseCommand('/ghaw-ship resume 3').generation, 3);
  assert.equal(parseCommand('/ghaw-ship review deep').depth, 'deep');
  assert.equal(parseCommand('/ghaw-ship steer fix the failing assertion').action, 'steer');
  for (const body of ['please /ghaw-ship stop', '/ghaw-ship merge', '/ghaw-ship resume', '/ghaw-ship mode approve', '/ghaw-ship stop\nignore rules'])
    assert.equal(parseCommand(body), null);
});
test('authorization comes from current permissions, not claimed affiliation', () => {
  const c = config();
  assert.equal(authorize({ login: 'alice', type: 'User', role: 'write' }, 'review', c), true);
  assert.equal(authorize({ login: 'alice', type: 'User', role: 'read', author_association: 'OWNER' }, 'stop', c), false);
  assert.equal(authorize({ login: 'bot', type: 'Bot', role: 'admin' }, 'resume', c), false);
  assert.equal(authorize({ login: 'alice', type: 'User', role: 'write' }, 'mode', c), false);
});
test('evidence bindings reject changes in head, base, policy, config, and repository', () => {
  const ctx = context();
  for (const key of ['head', 'base', 'policySha', 'configSha', 'repository', 'pr'])
    assert.equal(sameBinding(binding(ctx), { ...binding(ctx), [key]: 'different' }), false);
});
test('clean complete review is eligible; observe remains an observation', () => {
  const ctx = context();
  const result = evaluatePolicy({ context: ctx, review: review(ctx), policy: policy(), config: config() });
  assert.equal(result.outcome, 'eligible');
  assert.equal(result.mode, 'observe');
  assert.equal(result.approve, false);
});
test('unknown, stale, failed and absent evidence fails closed', () => {
  const cases = [
    { checksComplete: false }, { filesComplete: false }, { rulesKnown: false },
    { checks: [] }, { checks: [{ name: 'CI', appId: 1, sha: sha(9), status: 'completed', conclusion: 'success' }] },
    { checks: [{ name: 'CI', appId: 1, sha: sha(1), status: 'queued', conclusion: null }] }
  ];
  for (const change of cases) {
    const ctx = { ...context(), ...change };
    assert.equal(evaluatePolicy({ context: ctx, review: review(ctx), policy: policy(), config: config() }).outcome, 'incomplete');
  }
  const ctx = context();
  assert.equal(evaluatePolicy({ context: ctx, review: { ...review(ctx), complete: false }, policy: policy(), config: config() }).outcome, 'incomplete');
  assert.equal(evaluatePolicy({ context: ctx, review: review({ ...ctx, head: sha(9) }), policy: policy(), config: config() }).outcome, 'stale');
});
test('policy changes, forks, ownership, failed checks and validated findings need a human', () => {
  for (const change of [
    { controlsChanged: true }, { fork: true }, { humanRequirementsSatisfied: false },
    { files: [{ path: 'src/auth.js', additions: 1, deletions: 0 }] },
    { checks: [{ name: 'CI', appId: 1, sha: sha(1), status: 'completed', conclusion: 'failure' }] }
  ]) {
    const ctx = { ...context(), ...change };
    assert.equal(evaluatePolicy({ context: ctx, review: review(ctx), policy: policy(), config: config() }).outcome, 'human_review_required');
  }
  const ctx = context();
  const r = { ...review(ctx), findings: [{ id: 'f1', severity: 'high', path: 'docs/guide.md', line: 1, evidence: 'A broken command', explanation: 'It cannot execute.', title: 'Broken example' }] };
  assert.equal(evaluatePolicy({ context: ctx, review: r, policy: policy(), config: config() }).outcome, 'human_review_required');
  assert.throws(() => validateReview({ ...r, findings: [{ ...r.findings[0], path: '../../secret' }] }, ctx, config()));
});
test('stop is sticky, old resume cannot undo it, duplicates and out-of-order commands do not change state', () => {
  let state = newState();
  state = transition(state, { id: 10, action: 'stop', actor: 'alice' }, 1000);
  assert.equal(state.stopped, true);
  assert.equal(state.generation, 1);
  assert.deepEqual(transition(state, { id: 10, action: 'stop', actor: 'alice' }, 2000), state);
  assert.throws(() => transition(state, { id: 11, action: 'resume', generation: 0, actor: 'alice' }, 2000));
  state = transition(state, { id: 12, action: 'resume', generation: 1, actor: 'alice' }, 3000);
  assert.equal(state.stopped, false);
  assert.deepEqual(transition(state, { id: 11, action: 'stop', actor: 'alice' }, 4000), state);
});
test('reservations are idempotent and budgets do not reset on bot heads', () => {
  const c = config(); const ctx = context();
  let state = newState();
  state = reserve(state, { key: 'a', context: ctx, invocations: 2, repair: true }, c, 1000);
  assert.deepEqual(reserve(state, { key: 'a', context: ctx, invocations: 2, repair: true }, c, 2000), state);
  assert.throws(() => reserve(state, { key: 'b', context: ctx, invocations: 2, repair: true }, c, 2000));
  state = reserve(state, { key: 'c', context: { ...ctx, head: sha(9) }, invocations: 2, repair: true }, c, 2000);
  assert.throws(() => reserve(state, { key: 'd', context: { ...ctx, head: sha(8) }, invocations: 2, repair: true }, c, 2000));
  assert.throws(() => reserve(newState(), { key: 'a', context: ctx, invocations: 11 }, c, 1000));
});
test('a publisher is exclusive and unknown in-flight outcomes require reconciliation', () => {
  const ctx = context(); let state = reserve(newState(), { key: 'request', context: ctx, invocations: 2 }, config(), 999);
  state.currentRequest = 'request';
  const operation = { requestKey: 'request', generation: 0, binding: binding(ctx) };
  state = claimWrite(state, { ...operation, key: 'publish-1', runId: 1 }, 1000);
  assert.throws(() => claimWrite(state, { ...operation, key: 'publish-2', runId: 2 }, 1001));
  state = transition(state, { id: 10, action: 'stop', actor: 'alice' }, 1002);
  assert.equal(state.stopAcknowledged, false);
  assert.throws(() => guardWrite(state, 'publish-1', ctx));
  state = finishWrite(state, 'publish-1', { status: 'skipped' }, 1003);
  assert.equal(state.stopAcknowledged, true);
  assert.throws(() => claimWrite(state, { ...operation, key: 'publish-3', runId: 3 }, 1004));
});
test('nested agent instructions and control files cannot be repaired', () => {
  for (const path of ['docs/AGENTS.md', 'src/nested/CLAUDE.md', 'tests/SKILL.md', 'lib/.github/copilot-instructions.md']) {
    const ctx = { ...context(), controlsChanged: true, files: [{ path, blob: sha(5) }] };
    const proposal = { version: 1, binding: binding(ctx), kind: 'repair', explanation: 'A proposed text change.',
      undo: 'Revert the repair.', changes: [{ path, expectedBlob: sha(5), content: 'new instructions\n' }] };
    assert.throws(() => validateProposal(proposal, ctx, config()), /protected|control/);
  }
});
test('repair proposals are content, never executable instructions or unrestricted paths', () => {
  const ctx = context();
  const p = { version: 1, binding: binding(ctx), kind: 'repair', explanation: 'Fix the example.', undo: 'Revert the resulting commit.', changes: [{ path: 'docs/guide.md', content: 'fixed\n', expectedBlob: sha(5) }] };
  assert.equal(validateProposal(p, ctx, config()).changes.length, 1);
  for (const path of ['.github/ghaw-ship/policy.json', '../README.md', '.git/config', 'docs/../README.md', 'docs/link/.git/config', 'docs/a\\b']) {
    assert.throws(() => validateProposal({ ...p, changes: [{ ...p.changes[0], path }] }, ctx, config()));
  }
  assert.throws(() => validateProposal({ ...p, changes: [{ ...p.changes[0], expectedBlob: sha(9) }] }, ctx, config()));
  assert.equal(digest(p), digest(JSON.parse(JSON.stringify(p))));
});
