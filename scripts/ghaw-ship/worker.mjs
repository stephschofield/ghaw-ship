import { mkdir } from 'node:fs/promises';
import { GitHub, StateStore, redact } from './github.mjs';
import { requireThat, requireDetection, sameBinding, binding, validateReview, validateProposal, digest, parseCommand, authorize } from './core.mjs';
import { readJson, writeJson, output, isMain, fail } from './io.mjs';

export async function workerInputs(env = process.env) {
  const request = await readJson('ship-data/request.json');
  const api = new GitHub({ repository: env.GITHUB_REPOSITORY, token: env.GH_TOKEN });
  const { trusted } = await api.fresh(request.context);
  requireThat(trusted.config.enabled && env.GHAW_SHIP_ENABLED === 'true', 'Activation is disabled');
  requireThat(env.GITHUB_WORKFLOW_REF === `${api.repository}/.github/workflows/ship-control.yml@refs/heads/${trusted.defaultBranch}`,
    'Only the trusted controller may invoke a worker');
  const store = new StateStore(api, trusted.config.stateBranch);
  const comments = await api.list(`/issues/${request.context.pr}/comments`);
  const state = (await store.load()).value.prs[request.context.pr];
  requireThat(state, 'Missing PR admission state');
  for (const comment of comments) {
    const command = parseCommand(comment.body);
    if (command?.action !== 'stop' || comment.created_at !== comment.updated_at ||
        Date.parse(comment.created_at) < state.lastCommandTime ||
        Date.parse(comment.created_at) === state.lastCommandTime && comment.id <= state.lastCommand) continue;
    const actor = await api.actor(comment.user.login, comment.user.type);
    requireThat(!authorize(actor, 'stop', trusted.config), 'A stop command is pending; do not start a model');
  }
  requireThat(!state.stopped && !state.activeWrite && state.generation === request.generation && state.currentRequest === request.key &&
    state.reservations.some(r => r.key === request.key && sameBinding(r.binding, binding(request.context))), 'Worker admission is no longer valid');
  requireThat(request.depth in trusted.config.profiles &&
    digest(request.profile) === digest(trusted.config.profiles[request.depth]), 'Worker limits do not match trusted configuration');
  await mkdir('/tmp/gh-aw/agent', { recursive: true });
  await writeJson('/tmp/gh-aw/agent/context.json', { ...request.context, reviewDepth: request.depth });
  await writeJson('/tmp/gh-aw/agent/binding.json', binding(request.context));
  if (env.SHIP_PHASE === 'validate') {
    const candidates = [];
    for (const pass of request.profile.passes === 2 ? ['primary', 'specialist'] : ['primary']) {
      const discovery = await readJson(`ship-data/discovery-${pass}.json`);
      validateReview(discovery, request.context, trusted.config, true);
      requireThat(discovery.complete, 'Discovery is incomplete; it cannot support a clean review');
      candidates.push(...discovery.findings.map(f => ({ ...f, id: `${pass}:${f.id}` })));
    }
    requireThat(candidates.length <= trusted.config.limits.findings * 2, 'Candidate limit exceeded');
    await writeJson('/tmp/gh-aw/agent/candidates.json', candidates);
    await writeJson('ship-data/candidates.json', candidates);
  }
  await output('ready', 'true');
}

export async function capture(kind, env = process.env) {
  requireDetection(env);
  const request = await readJson('ship-data/request.json');
  const result = await readJson(env.GH_AW_AGENT_OUTPUT);
  const type = { discovery: 'record_discovery', review: 'publish_review', proposal: 'propose_repair' }[kind];
  requireThat(type, 'Unknown result type');
  const items = result.items?.filter(item => item.type === type);
  requireThat(items?.length === 1 && !result.items.some(item =>
    ['report_incomplete', 'report_missing_data', 'report_missing_tool'].includes(item.type)), 'Expected one complete result, not a missing or incomplete evaluation');
  requireThat(typeof items[0].result === 'string', 'Result must be structured JSON');
  const value = JSON.parse(redact(items[0].result));
  if (kind === 'proposal') validateProposal(value, request.context, request.config);
  else validateReview(value, request.context, request.config, kind === 'discovery');
  if (kind === 'review') {
    const candidates = await readJson('ship-data/candidates.json');
    const disposition = [...value.findings.map(f => f.id), ...value.rejected.map(r => r.id)];
    requireThat(new Set(disposition).size === disposition.length &&
      candidates.length === disposition.length &&
      candidates.every(c => disposition.includes(c.id)), 'Every candidate needs exactly one adversarial disposition');
  }
  const name = kind === 'discovery' ? `discovery-${env.SHIP_PASS}` : kind;
  requireThat(['discovery-primary', 'discovery-specialist', 'review', 'proposal'].includes(name), 'Invalid result artifact name');
  await writeJson(`ship-result/${name}.json`, value);
  return value;
}

if (isMain(import.meta.url)) {
  const action = process.argv[2];
  (action === 'inputs' ? workerInputs() : capture(action)).catch(fail);
}
