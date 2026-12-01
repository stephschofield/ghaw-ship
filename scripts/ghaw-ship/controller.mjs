import { GitHub, StateStore } from './github.mjs';
import { authorize, parseCommand, transition, newState, reserve, digest, requireThat, binding } from './core.mjs';
import { readJson, writeJson, output, summary, isMain, fail } from './io.mjs';

export async function syncCommands(api, store, context, comments, config, enforcementAllowed = false) {
  const commands = [];
  for (const comment of comments) {
    if (comment.updated_at !== comment.created_at) continue;
    const command = parseCommand(comment.body);
    if (!command || !['stop', 'resume', 'steer', 'mode'].includes(command.action)) continue;
    const actor = await api.actor(comment.user.login, comment.user.type);
    if (!authorize(actor, command.action, config)) continue;
    if (command.action === 'mode' && command.mode === 'enforce' &&
        !(config.approvalMode === 'enforce' && enforcementAllowed)) continue;
    commands.push({ ...command, id: comment.id, actor: actor.login, createdAt: Date.parse(comment.created_at) });
  }
  commands.sort((a, b) => a.createdAt - b.createdAt || a.id - b.id);
  const result = await store.pr(context.pr, initial => {
    let state = initial;
    for (const command of commands) {
      try { state = transition(state, command, Date.now()); }
      catch {
        // A stale resume is not authority. Preserve the sticky stop, but do not
        // let that rejected command prevent later legitimate commands.
        if (command.action !== 'resume') throw new Error('Invalid authorized control command');
      }
    }
    return state;
  });
  return result.prs[context.pr];
}

export async function resolveEvent(api, event, eventName, trusted, env) {
  if (eventName === 'issue_comment') {
    requireThat(event.action === 'created' && event.issue?.pull_request, 'Not a new PR command');
    const comment = await api.get(`/issues/comments/${event.comment.id}`);
    requireThat(comment.user.id === event.comment.user.id && comment.body === event.comment.body &&
      comment.created_at === comment.updated_at, 'Edited or replaced command');
    const command = parseCommand(comment.body);
    requireThat(command, 'Not a supported repository command');
    const actor = await api.actor(comment.user.login, comment.user.type);
    requireThat(authorize(actor, command.action, trusted.config), 'Unauthorized command');
    return { pr: event.issue.number, command, actor: actor.login, id: comment.id,
      createdAt: Date.parse(comment.created_at), manual: true, key: `comment:${comment.id}` };
  }
  if (eventName === 'workflow_dispatch') {
    const pr = Number(event.inputs?.pr);
    const action = event.inputs?.action ?? 'review';
    requireThat(['review', 'repair', 'stop', 'resume'].includes(action) && Number.isSafeInteger(pr) && pr > 0, 'Invalid developer request');
    const actor = await api.actor(env.GITHUB_ACTOR, event.sender?.type ?? 'User');
    requireThat(authorize(actor, action, trusted.config), 'Unauthorized developer request');
    const run = await api.get(`/actions/runs/${env.GITHUB_RUN_ID}`);
    const createdAt = Date.parse(run.created_at);
    requireThat(Number.isFinite(createdAt), 'Manual command ordering evidence is unavailable');
    return { pr, command: { action, depth: event.inputs.depth || trusted.config.defaultDepth,
      generation: Number(event.inputs.generation ?? -1) }, actor: actor.login,
      id: Number(env.GITHUB_RUN_ID), createdAt, manual: true,
      key: `dispatch:${env.GITHUB_RUN_ID}` };
  }
  requireThat(eventName === 'workflow_run' && event.action === 'completed', 'Unsupported event');
  const run = await api.get(`/actions/runs/${event.workflow_run.id}`);
  const bridge = run.path === '.github/workflows/ship-events.yml' && run.name === 'Ship events';
  requireThat(bridge || trusted.config.ciWorkflows.includes(run.name), 'Workflow is not enrolled for CI stewardship');
  requireThat(!['Ship control', 'Ship discover', 'Ship validate', 'Ship steward'].includes(run.name), 'Recursive workflow event');
  requireThat(run.repository?.full_name === api.repository && run.head_repository?.full_name === api.repository, 'Untrusted workflow repository');
  const associations = run.pull_requests?.length ? run.pull_requests : await api.get(`/commits/${run.head_sha}/pulls`);
  requireThat(associations.length === 1, 'Workflow run cannot be uniquely associated with a PR');
  const pr = await api.get(`/pulls/${associations[0].number}`);
  const eventHead = associations[0].head?.sha ?? run.head_sha;
  requireThat(pr.head.sha === eventHead || pr.merge_commit_sha === run.head_sha, 'Superseded workflow event');
  return { pr: pr.number, command: { action: 'reconcile' }, manual: false, key: `run:${run.id}:${run.run_attempt}` };
}

export async function admit({ api, trusted, request, context, store, env, now = Date.now() }) {
  const c = trusted.config;
  requireThat(c.enabled && env.GHAW_SHIP_ENABLED === 'true', 'Activation is disabled');
  requireThat(context.state === 'open' && !context.draft && c.baseBranches.includes(context.baseBranch), 'PR is not active and ready on an allowed base');
  requireThat(context.labels.includes(c.enrollmentLabel), 'PR has not been enrolled');
  requireThat(!context.fork || request.manual && request.command.action === 'review', 'Forks are restricted to explicit review');
  const depth = request.command.depth || c.defaultDepth;
  requireThat(Object.hasOwn(c.profiles, depth), 'Invalid review depth');
  const prior = (await store.load()).value.prs[context.pr] ?? newState();
  const pendingFeedback = context.feedback.filter(f =>
    !prior.handledFeedback.some(handled => handled.fingerprint === digest(f) && handled.head !== context.head));
  const repair = request.command.action === 'repair' || request.command.action === 'reconcile' &&
    (context.failures.length > 0 || pendingFeedback.length > 0 || context.mergeable === false);
  if (repair) {
    requireThat(!context.fork && context.labels.includes(c.repairLabel), 'Repair is not authorized for this PR');
    requireThat(context.failures.length > 0 || context.feedback.length > 0 || context.mergeable === false, 'No actionable repair evidence');
  }
  const key = request.manual ? request.key : digest({ binding: binding(context), depth, repair,
    checks: context.checks, feedback: context.feedback, failures: context.failures });
  const invocations = repair ? 1 : c.profiles[depth].passes + 1;
  let duplicate = false;
  let state;
  await store.change(ledger => {
    state = ledger.prs[context.pr] ?? newState();
    if (state.reservations.some(r => r.key === key)) { duplicate = true; return ledger; }
    const active = ledger.admissions.filter(r => r.at > now - 86400000);
    requireThat(active.reduce((sum, r) => sum + r.invocations, 0) + invocations <= c.limits.agentInvocationsPerDay, 'Repository invocation limit exhausted');
    state = reserve(state, { key, context, invocations, repair }, c, now);
    if (repair) {
      state.handledFeedback.push(...pendingFeedback.map(f => ({ fingerprint: digest(f), head: context.head })));
    }
    state.currentRequest = key;
    ledger.prs[context.pr] = state;
    ledger.admissions = [...active, { key, pr: context.pr, invocations, at: now }];
    return ledger;
  });
  return { duplicate, key, context: { ...context, steering: state.steering },
    config: c, policy: trusted.policy, depth, repair, generation: state.generation,
    profile: c.profiles[depth], mode: state.mode === 'observe' ? 'observe' : c.approvalMode };
}

export async function prepare(env = process.env) {
  await output('run', 'false');
  const api = new GitHub({ repository: env.GITHUB_REPOSITORY, token: env.GH_TOKEN });
  const trusted = await api.trusted(env.GITHUB_SHA);
  requireThat(env.GITHUB_WORKFLOW_REF === `${api.repository}/.github/workflows/ship-control.yml@refs/heads/${trusted.defaultBranch}`,
    'Controller must run from the default-branch workflow');
  if (!trusted.config.enabled || env.GHAW_SHIP_ENABLED !== 'true') {
    await summary('ghaw-ship is disabled. No model invocation or publication was authorized.');
    return;
  }
  const event = await readJson(env.GITHUB_EVENT_PATH);
  const request = await resolveEvent(api, event, env.GITHUB_EVENT_NAME, trusted, env);
  const { context, comments } = await api.snapshot(request.pr, trusted);
  const store = new StateStore(api, trusted.config.stateBranch);
  let state = await syncCommands(api, store, context, comments, trusted.config, env.GHAW_SHIP_ENFORCEMENT === 'true');
  if (env.GITHUB_EVENT_NAME === 'workflow_dispatch' && ['stop', 'resume'].includes(request.command.action)) {
    const ledger = await store.pr(context.pr, current => transition(current,
      { ...request.command, id: request.id, actor: request.actor, createdAt: request.createdAt }, Date.now()));
    state = ledger.prs[context.pr];
  }
  if (['stop', 'resume', 'steer', 'mode'].includes(request.command.action)) {
    await summary(`Control state: ${state.stopped ? 'stopped' : 'running'}; generation ${state.generation}; stop acknowledged: ${state.stopAcknowledged}.`);
    return;
  }
  const admitted = await admit({ api, trusted, request, context, store, env });
  if (admitted.duplicate) { await summary('Duplicate evaluation: no model invocation or publication.'); return; }
  await writeJson('ship-data/request.json', admitted);
  for (const [name, value] of Object.entries({ run: 'true', pr: request.pr, repair: String(admitted.repair),
    depth: admitted.depth, minutes: admitted.profile.minutes, turns: admitted.profile.turns,
    credits: admitted.profile.credits, deep: String(admitted.profile.passes === 2) })) await output(name, value);
  await summary(`Admitted ${admitted.repair ? 'repair proposal' : admitted.depth + ' review'} for PR #${request.pr} at ${context.head}. Approval mode: ${admitted.mode}.`);
}

if (isMain(import.meta.url)) prepare().catch(fail);
