import { createHash } from 'node:crypto';

export function requireThat(condition, message) {
  if (!condition) throw new Error(message);
}
export const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
export const isSha = value => typeof value === 'string' && /^[a-f0-9]{40}$/.test(value);
const roles = new Set(['read', 'triage', 'write', 'maintain', 'admin']);
const boundedString = (v, max) => typeof v === 'string' && v.length > 0 && v.length <= max && !v.includes('\0');
const integer = (v, min = 1, max = 1000000) => Number.isSafeInteger(v) && v >= min && v <= max;
export const matchesPrefix = (path, prefix) => prefix.endsWith('/') ? path.startsWith(prefix) : path === prefix;
export function isControlPath(path) {
  const parts = path.toLowerCase().split('/');
  return parts.some(p => ['.github', '.codex', '.agents', '.claude', '.git'].includes(p)) ||
    path.toLowerCase().startsWith('scripts/ghaw-ship/') ||
    ['agents.md', 'claude.md', 'codeowners', 'security.md', 'skill.md', 'copilot-instructions.md'].includes(parts.at(-1)) ||
    parts.at(-1).endsWith('.instructions.md');
}
export function requireDetection(env) {
  requireThat(env.GH_AW_DETECTION_CONCLUSION === 'success', 'An affirmative threat detection verdict is required');
}

export function safePath(path) {
  requireThat(boundedString(path, 500) && !path.includes('\\') && !path.startsWith('/') &&
    !/[\x00-\x1f\x7f:]/.test(path) && path.split('/').every(p => p && p !== '.' && p !== '..' && p.toLowerCase() !== '.git'),
  'Unsafe repository path');
  return path;
}

export function validateConfig(c) {
  requireThat(c?.version === 1 && typeof c.enabled === 'boolean', 'Invalid activation configuration');
  requireThat(['observe', 'enforce'].includes(c.approvalMode), 'Invalid approval mode');
  for (const key of ['reviews', 'checks', 'repairs', 'approvals'])
    requireThat(typeof c.publication?.[key] === 'boolean', `Missing publication gate: ${key}`);
  for (const key of ['enrollmentLabel', 'repairLabel', 'stateBranch']) requireThat(boundedString(c[key], 100), `Invalid ${key}`);
  requireThat(/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(c.stateBranch), 'Invalid state branch');
  for (const key of ['reviewRoles', 'controlRoles'])
    requireThat(Array.isArray(c[key]) && c[key].length > 0 && c[key].every(r => roles.has(r)), `Invalid ${key}`);
  for (const key of ['baseBranches', 'trustedBots', 'ciWorkflows', 'repairPrefixes', 'protectedPrefixes'])
    requireThat(Array.isArray(c[key]) && c[key].every(v => boundedString(v, 200)), `Invalid ${key}`);
  requireThat(c.baseBranches.length > 0 && c.protectedPrefixes.includes('.github/'), 'Missing base or protected policy boundary');
  for (const key of ['agentInvocationsPerDay', 'repairAttemptsPerPr', 'repairAttemptsPerHead', 'repairFiles', 'repairLines', 'files', 'contextBytes', 'findings', 'apiPages'])
    requireThat(integer(c.limits?.[key]), `Invalid limit: ${key}`);
  for (const depth of ['quick', 'standard', 'deep']) {
    const p = c.profiles?.[depth];
    requireThat(p && integer(p.minutes, 1, 60) && integer(p.turns, 1, 100) &&
      integer(p.credits, 1, 1000) && integer(p.passes, 1, 2), `Invalid profile: ${depth}`);
  }
  requireThat(Object.hasOwn(c.profiles, c.defaultDepth), 'Invalid default depth');
  requireThat(Array.isArray(c.test?.command) && c.test.command.length > 0 &&
    c.test.command.every(v => boundedString(v, 500)) && integer(c.test.seconds, 1, 900), 'Invalid test configuration');
  requireThat(c.test.image === '' || /^[a-z0-9./:_-]+@sha256:[a-f0-9]{64}$/.test(c.test.image), 'Test image must be digest-pinned');
  requireThat(typeof c.approverLogin === 'string' && typeof c.repairLogin === 'string', 'Invalid identities');
  return c;
}

export function validatePolicy(p) {
  requireThat(p?.version === 1 && integer(p.maxFiles) && integer(p.maxLines), 'Missing or invalid policy');
  requireThat(Array.isArray(p.routinePrefixes) && p.routinePrefixes.every(v => boundedString(v, 200)), 'Invalid routine paths');
  requireThat(Array.isArray(p.requiredChecks) && p.requiredChecks.every(c =>
    boundedString(c.name, 200) && integer(c.appId)), 'Required checks must include name and provider app ID');
  requireThat(!p.requiredChecks.some(c => ['ghaw-ship/policy', 'ghaw-ship/observe'].includes(c.name)),
    'Policy cannot depend on its own result; require the policy check in GitHub rules instead');
  requireThat(Array.isArray(p.owners) && p.owners.every(o => boundedString(o.prefix, 200) &&
    Array.isArray(o.logins) && o.logins.length > 0 && o.logins.every(l => boundedString(l, 100))), 'Invalid ownership policy');
  requireThat(Array.isArray(p.sensitivePatterns) && p.sensitivePatterns.every(v => boundedString(v, 200)), 'Invalid risk signals');
  requireThat(p.requireKnownRules === true, 'Rules evidence cannot be disabled');
  return p;
}

export function parseCommand(body) {
  if (typeof body !== 'string' || body.length > 2000 || /[\r\n]/.test(body.trim())) return null;
  const m = body.trim().match(/^\/ghaw-ship (review(?: (quick|standard|deep))?|repair|stop|resume (\d+)|steer (.{1,1500})|mode (observe|enforce))$/);
  if (!m) return null;
  const action = m[1].split(' ')[0];
  return { action, ...(m[2] ? { depth: m[2] } : {}),
    ...(m[3] ? { generation: Number(m[3]) } : {}),
    ...(m[4] ? { text: m[4] } : {}), ...(m[5] ? { mode: m[5] } : {}) };
}
export function authorize(actor, action, config) {
  if (!actor || actor.type !== 'User' || !boundedString(actor.login, 100)) return false;
  return (['stop', 'resume', 'mode'].includes(action) ? config.controlRoles : config.reviewRoles).includes(actor.role);
}

export function binding(context) {
  const { repository, pr, head, base, policySha, configSha } = context;
  requireThat(/^[\w.-]+\/[\w.-]+$/.test(repository) && integer(pr) &&
    [head, base, policySha, configSha].every(isSha), 'Invalid evidence binding');
  return { repository, pr, head, base, policySha, configSha };
}
export function sameBinding(a, b) {
  return ['repository', 'pr', 'head', 'base', 'policySha', 'configSha'].every(k => a?.[k] === b?.[k]);
}
export function validateReview(value, context, config, discovery = false) {
  requireThat(value?.version === 1 && sameBinding(value.binding, binding(context)), 'Stale or invalid review binding');
  requireThat(typeof value.complete === 'boolean' && boundedString(value.summary, 3000), 'Missing review completion evidence');
  requireThat(Array.isArray(value.findings) && value.findings.length <= config.limits.findings, 'Invalid finding count');
  const ids = new Set();
  for (const f of value.findings) {
    safePath(f.path);
    requireThat(boundedString(f.id, 100) && !ids.has(f.id), 'Duplicate or missing finding ID');
    ids.add(f.id);
    requireThat(['critical', 'high', 'medium', 'low'].includes(f.severity) && integer(f.line) &&
      boundedString(f.title, 150) && boundedString(f.explanation, 2000) && boundedString(f.evidence, 3000), 'Finding lacks actionable evidence');
    requireThat(context.files.some(file => file.path === f.path || file.previousPath === f.path), 'Finding is outside the changed files');
  }
  if (!discovery) requireThat(Array.isArray(value.rejected) && value.rejected.every(r =>
    boundedString(r.id, 100) && boundedString(r.reason, 2000)), 'Missing adversarial dispositions');
  return value;
}

export function evaluatePolicy({ context: c, review, policy: p, config, stopped = false }) {
  const result = (outcome, reasons) => ({ version: 1, binding: binding(c), outcome, reasons, mode: config.approvalMode, approve: false });
  if (stopped) return result('stopped', ['Automation is stopped.']);
  if (!sameBinding(review?.binding, binding(c))) return result('stale', ['Evidence does not match the current revision.']);
  try { validatePolicy(p); validateReview(review, c, config); } catch { return result('incomplete', ['Invalid policy or review evidence.']); }
  if (!review.complete || !c.filesComplete || !c.checksComplete || !c.rulesKnown)
    return result('incomplete', ['Review, file, check, or repository-rule evidence is incomplete.']);
  if (!p.requiredChecks.length) return result('incomplete', ['Required checks have not been explicitly configured.']);
  const failures = [];
  for (const expected of p.requiredChecks) {
    const checks = c.checks.filter(check => check.name === expected.name && check.appId === expected.appId && check.sha === c.head);
    const latest = checks.sort((a, b) => (b.id ?? 0) - (a.id ?? 0))[0];
    if (!latest || latest.status !== 'completed' || !latest.conclusion)
      return result('incomplete', [`Required check unavailable or indeterminate: ${expected.name}`]);
    if (latest.conclusion !== 'success') failures.push(`Required check did not succeed: ${expected.name}`);
  }
  if (c.state !== 'open' || c.draft || c.fork) failures.push('PR is not an eligible open, ready, same-repository change.');
  if (c.controlsChanged) failures.push('This change modifies automation instructions, policy, or configuration.');
  if (!c.humanRequirementsSatisfied) failures.push('Required human or CODEOWNERS review is not satisfied.');
  if (c.mergeable !== true) failures.push('Mergeability is not confirmed.');
  if (review.findings.length) failures.push('Validated actionable findings remain.');
  if (!c.files.length || c.files.length > p.maxFiles ||
      c.files.reduce((n, f) => n + f.additions + f.deletions, 0) > p.maxLines) failures.push('Change exceeds routine size limits.');
  for (const file of c.files) {
    const paths = [file.path, file.previousPath].filter(Boolean);
    for (const path of paths) {
      if (!p.routinePrefixes.some(prefix => matchesPrefix(path, prefix)) ||
          config.protectedPrefixes.some(prefix => matchesPrefix(path, prefix)) ||
          p.sensitivePatterns.some(pattern => path.toLowerCase().includes(pattern.toLowerCase())))
        failures.push(`Human review required for ${path}.`);
      if (!p.owners.some(owner => matchesPrefix(path, owner.prefix))) failures.push(`Ownership is not configured for ${path}.`);
      if (c.requiresCodeOwners && !p.owners.some(owner => matchesPrefix(path, owner.prefix) &&
          owner.logins.some(login => c.humanApprovers?.includes(login))))
        failures.push(`A configured human owner has not approved ${path} at this head.`);
    }
  }
  return result(failures.length ? 'human_review_required' : 'eligible', [...new Set(failures)]);
}

export function newState() {
  return { version: 1, stopped: false, stopAcknowledged: false, generation: 0, lastCommand: 0,
    lastCommandTime: 0, reservations: [], repairs: [], handledFeedback: [], published: {}, activeWrite: null, steering: [], mode: null };
}
export function validateState(state) {
  requireThat(state?.version === 1 && typeof state.stopped === 'boolean' &&
    integer(state.generation, 0) && Array.isArray(state.reservations) && Array.isArray(state.repairs) &&
    state.published && Array.isArray(state.steering) && Array.isArray(state.handledFeedback), 'Missing or corrupt durable state');
  return state;
}
export function transition(input, command, now) {
  validateState(input);
  const state = structuredClone(input);
  requireThat(integer(command.id, 1, Number.MAX_SAFE_INTEGER), 'Invalid command identity');
  const timestamp = command.createdAt ?? 0;
  if (timestamp < state.lastCommandTime || (timestamp === state.lastCommandTime && command.id <= state.lastCommand)) return state;
  if (command.action === 'stop') {
    state.stopped = true;
    state.generation++;
    state.stopAcknowledged = !state.activeWrite;
  } else if (command.action === 'resume') {
    requireThat(state.stopped && state.stopAcknowledged && command.generation === state.generation && !state.activeWrite, 'Resume needs the current acknowledged stop generation');
    state.stopped = false;
    state.stopAcknowledged = false;
  } else if (command.action === 'steer') {
    requireThat(boundedString(command.text, 1500), 'Invalid steering text');
    state.steering = [...state.steering.slice(-4), { text: command.text, actor: command.actor, id: command.id }];
  } else if (command.action === 'mode') {
    requireThat(['observe', 'enforce'].includes(command.mode), 'Invalid operating mode');
    state.mode = command.mode;
    state.generation++;
  } else throw new Error('Unsupported control command');
  state.lastCommand = command.id;
  state.lastCommandTime = timestamp;
  state.updatedAt = now;
  state.lastActor = command.actor;
  return state;
}
export function reserve(input, request, config, now) {
  validateState(input);
  const state = structuredClone(input);
  if (state.reservations.some(r => r.key === request.key)) return state;
  requireThat(!state.stopped && !state.activeWrite, 'Stopped or unresolved publication');
  requireThat(integer(request.invocations, 1, 10), 'Invalid invocation reservation');
  const daily = state.reservations.filter(r => r.at > now - 86400000).reduce((n, r) => n + r.invocations, 0);
  requireThat(daily + request.invocations <= config.limits.agentInvocationsPerDay, 'Daily invocation limit exhausted');
  if (request.repair) {
    requireThat(state.repairs.length < config.limits.repairAttemptsPerPr &&
      state.repairs.filter(r => r.head === request.context.head).length < config.limits.repairAttemptsPerHead, 'Repair attempts exhausted');
    state.repairs.push({ key: request.key, head: request.context.head, at: now });
  }
  state.reservations.push({ key: request.key, binding: binding(request.context), invocations: request.invocations, at: now });
  return state;
}
export function claimWrite(input, operation, now) {
  validateState(input);
  const state = structuredClone(input);
  requireThat(!state.stopped && !state.activeWrite && !state.published[operation.key], 'Write stopped, already published, or another publication is unresolved');
  requireThat(integer(operation.generation, 0) && operation.generation === state.generation &&
    boundedString(operation.requestKey, 200) && operation.requestKey === state.currentRequest &&
    state.reservations.some(r => r.key === operation.requestKey && sameBinding(r.binding, operation.binding)),
  'Publication generation or admission was revoked');
  state.activeWrite = { ...operation, at: now };
  return state;
}
export function guardWrite(state, key, context) {
  validateState(state);
  requireThat(!state.stopped && state.activeWrite?.key === key &&
    state.activeWrite.generation === state.generation && sameBinding(state.activeWrite.binding, binding(context)) &&
    state.activeWrite.requestKey === state.currentRequest, 'Publication lost authority or became stale');
}
export function finishWrite(input, key, receipt, now) {
  validateState(input);
  const state = structuredClone(input);
  requireThat(state.activeWrite?.key === key, 'Publication receipt does not match its claim');
  if (receipt.status === 'uncertain') {
    state.activeWrite.uncertain = true;
    return state;
  }
  requireThat(['success', 'failure', 'skipped'].includes(receipt.status), 'Invalid publication outcome');
  state.published[key] = { ...receipt, at: now };
  state.activeWrite = null;
  if (state.stopped) state.stopAcknowledged = true;
  return state;
}

export function validateProposal(p, context, config) {
  requireThat(p?.version === 1 && sameBinding(p.binding, binding(context)), 'Stale repair proposal');
  requireThat(['repair', 'conflict', 'escalate', 'noop'].includes(p.kind) &&
    boundedString(p.explanation, 3000) && boundedString(p.undo, 1000), 'Invalid repair explanation');
  requireThat(Array.isArray(p.changes) && p.changes.length <= config.limits.repairFiles, 'Repair file limit exceeded');
  requireThat(!['repair', 'conflict'].includes(p.kind) || p.changes.length > 0, 'Empty repair is not a successful fix');
  requireThat(!['escalate', 'noop'].includes(p.kind) || p.changes.length === 0, 'No-op cannot carry changes');
  const paths = new Set();
  for (const change of p.changes) {
    safePath(change.path);
    requireThat(!paths.has(change.path), 'Duplicate repair path');
    paths.add(change.path);
    requireThat(config.repairPrefixes.some(prefix => matchesPrefix(change.path, prefix)) &&
      !config.protectedPrefixes.some(prefix => matchesPrefix(change.path, prefix)) && !isControlPath(change.path),
    'Repair touches a protected, control, or unapproved path');
    const file = context.files.find(f => f.path === change.path);
    requireThat(file && file.blob === change.expectedBlob && isSha(change.expectedBlob), 'Repair blob does not match the reviewed head');
    requireThat(typeof change.content === 'string' && !change.content.includes('\0') && Buffer.byteLength(change.content) <= 100000, 'Repair content is not bounded text');
  }
  requireThat(Buffer.byteLength(JSON.stringify(p)) <= config.limits.contextBytes, 'Repair proposal is too large');
  return p;
}

export function safeText(value, max = 5000) {
  return String(value).slice(0, max).replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '')
    .replace(/@/g, '@\u200b').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
