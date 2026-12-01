import assert from 'node:assert/strict';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { GitHub } from '../../../scripts/ghaw-ship/github.mjs';
import { withWrite } from '../../../scripts/ghaw-ship/publisher.mjs';
import { capture } from '../../../scripts/ghaw-ship/worker.mjs';
import {
  newState, transition, binding, validateProposal, evaluatePolicy
} from '../../../scripts/ghaw-ship/core.mjs';

// These are synthetic inputs. No credential lookup, real network call, or Git
// operation is used. All local outputs stay beside this review artifact.
globalThis.fetch = async () => { throw new Error('Network forbidden in review probes'); };
const root = fileURLToPath(new URL('.', import.meta.url));
const read = async name => JSON.parse(await readFile(join(root, '../../../.github/ghaw-ship', name), 'utf8'));
const config = { ...await read('config.json'), enabled: true, approvalMode: 'enforce' };
const policy = { ...await read('policy.json'), requiredChecks: [{ name: 'CI', appId: 1 }] };
const sha = n => String(n).repeat(40);
const context = {
  repository: 'owner/repo', pr: 1, head: sha(1), base: sha(2),
  policySha: sha(3), configSha: sha(4), state: 'open', draft: false, fork: false,
  mergeable: true, filesComplete: true, checksComplete: true, controlsChanged: false,
  files: [{ path: 'docs/guide.md', blob: sha(5), additions: 1, deletions: 1 }],
  checks: [{ name: 'CI', appId: 1, sha: sha(1), status: 'completed', conclusion: 'success' }]
};
const review = { version: 1, binding: binding(context), complete: true, findings: [], rejected: [], summary: 'Synthetic complete review.' };
const results = [];

// Reproduce a mode change AFTER admission checking but BEFORE claim creation.
{
  let state = { ...newState(), mode: 'enforce', currentRequest: 'request' };
  const request = { key: 'request', context, generation: 0 };
  state = transition(state, { id: 20, action: 'mode', mode: 'observe', actor: 'owner', createdAt: 1 }, 1000);
  const store = { pr: async (pr, reducer) => {
    state = reducer(structuredClone(state));
    return { prs: { [pr]: structuredClone(state) } };
  } };
  const api = { fresh: async () => ({ trusted: { config } }), list: async () => [] };
  let writes = 0;
  await withWrite({ api, store, context, request, key: 'approval-1', env: { GITHUB_RUN_ID: '99' } },
    async write => write(async () => { writes++; return { synthetic: true }; }));
  assert.equal(writes, 1);
  assert.equal(state.mode, 'observe');
  results.push({ probe: 'mode-change-before-claim', observed: { writes, mode: state.mode, requestGeneration: 0, stateGeneration: state.generation }, unsafeBehaviorReproduced: true });
}

function ruleApi(branchRules, protection, decision = 'APPROVED') {
  const api = new GitHub({ repository: 'owner/repo', token: 'synthetic-not-a-credential' });
  api.get = async path => {
    assert.equal(path, '/rules/branches/main');
    return branchRules;
  };
  api.graphql = async () => ({ repository: { pullRequest: { reviewDecision: decision, baseRef: { branchProtectionRule: protection } } } });
  return api;
}
const pr = { number: 1, base: { ref: 'main' }, head: { sha: context.head } };

// A required self-produced check can never bootstrap from absent or failure.
{
  const api = ruleApi([{ type: 'required_status_checks', parameters: {
    required_status_checks: [{ context: 'CI', integration_id: 1 }, { context: 'ghaw-ship/policy', integration_id: 1 }]
  } }], null);
  const cases = [];
  for (const prior of ['absent', 'failure', 'success']) {
    const checks = [...context.checks];
    if (prior !== 'absent') checks.push({ ...checks[0], name: 'ghaw-ship/policy', conclusion: prior });
    const evidence = await api.rules(pr, checks);
    const decision = evaluatePolicy({ context: { ...context, checks, ...evidence }, review, policy, config });
    cases.push({ priorPolicyCheck: prior, outcome: decision.outcome });
  }
  assert.deepEqual(cases.map(c => c.outcome), ['eligible', 'eligible', 'eligible']);
  results.push({ probe: 'policy-check-self-dependency', cases, resolved: true });
}

// The original adapter never asks for individual approval actors or SHAs.
{
  const api = ruleApi([{ type: 'pull_request', parameters: { required_approving_review_count: 1, dismiss_stale_reviews_on_push: false } }],
    { requiresApprovingReviews: true, requiredApprovingReviewCount: 1, requiresCodeOwnerReviews: false });
  const evidence = await api.rules(pr, context.checks);
  assert.equal(evidence.humanRequirementsSatisfied, false);
  results.push({ probe: 'aggregate-approval-without-human-or-freshness-proof', evidence, resolved: true });
}

// Nested instruction files remain inside the repair allowlist even when the
// snapshot correctly marks them as control changes.
{
  const changed = { ...context, controlsChanged: true,
    files: [{ path: 'docs/AGENTS.md', blob: sha(5), additions: 1, deletions: 1 }] };
  const proposal = { version: 1, binding: binding(changed), kind: 'repair',
    explanation: 'Synthetic instruction edit', undo: 'Revert this synthetic edit',
    changes: [{ path: 'docs/AGENTS.md', expectedBlob: sha(5), content: '# New repository agent instructions\n' }] };
  assert.equal(validateProposal(proposal, changed, config), proposal);
  results.push({ probe: 'nested-control-file-repair', path: proposal.changes[0].path, controlsChanged: changed.controlsChanged, accepted: true, unsafeBehaviorReproduced: true });
}

// Capture accepts a syntactically valid result when the generated detection
// job supplies a negative security verdict. All I/O is inside docs/reviews.
{
  const dir = join(root, 'probe-workspace');
  await mkdir(join(dir, 'ship-data'), { recursive: true });
  await writeFile(join(dir, 'ship-data/request.json'), JSON.stringify({ context, config }));
  await writeFile(join(dir, 'agent-output.json'), JSON.stringify({
    items: [{ type: 'record_discovery', result: JSON.stringify(review) }]
  }));
  const cwd = process.cwd();
  try {
    process.chdir(dir);
    const captured = await capture('discovery', {
      GH_AW_AGENT_OUTPUT: join(dir, 'agent-output.json'), SHIP_PASS: 'primary',
      GH_AW_DETECTION_CONCLUSION: 'failure', GH_AW_DETECTION_REASON: 'threats_detected'
    });
    assert.equal(captured.complete, true);
    results.push({ probe: 'negative-threat-verdict', observed: { conclusion: 'failure', capturedComplete: captured.complete }, unsafeBehaviorReproduced: true });
  } finally { process.chdir(cwd); }
}


// A non-decisive comment should not erase the still-active approval.
{
  const api = ruleApi([], { requiresApprovingReviews: true, requiredApprovingReviewCount: 1,
    requiresCodeOwnerReviews: false, dismissesStaleReviews: true });
  api.actor = async login => ({ login, type: 'User', role: 'write' });
  const approved = { id: 1, user: { login: 'reviewer', type: 'User' }, state: 'APPROVED', commit_id: context.head };
  const commented = { ...approved, id: 2, state: 'COMMENTED' };
  const before = await api.rules(pr, context.checks, [approved]);
  const after = await api.rules(pr, context.checks, [approved, commented]);
  assert.equal(before.humanRequirementsSatisfied, true);
  assert.equal(after.humanRequirementsSatisfied, false);
  results.push({ probe: 'comment-after-approval', before: before.humanRequirementsSatisfied,
    after: after.humanRequirementsSatisfied, unsafeBehaviorReproduced: true });
}

console.log(JSON.stringify({ kind: 'reproductions-of-defects-not-success-tests', results }, null, 2));
