import { binding, requireThat, isSha, validateConfig, validatePolicy, validateState, newState, sameBinding, isControlPath } from './core.mjs';

export class GitHub {
  constructor({ repository, token, fetcher = fetch, pages = 10 }) {
    requireThat(/^[\w.-]+\/[\w.-]+$/.test(repository), 'Invalid repository');
    requireThat(typeof token === 'string' && token.length > 0, 'Missing GitHub credential');
    this.repository = repository;
    this.token = token;
    this.fetcher = fetcher;
    this.pages = pages;
  }
  async request(method, path, body) {
    requireThat(path.startsWith('/') && !path.includes('://'), 'Only GitHub API paths are allowed');
    const response = await this.fetcher(`https://api.github.com${path}`, {
      method, redirect: 'error', signal: AbortSignal.timeout(20000),
      headers: { authorization: `Bearer ${this.token}`, accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28', 'content-type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) })
    });
    if (!response.ok) {
      const error = new Error(`GitHub ${method} failed with HTTP ${response.status}`);
      error.status = response.status;
      throw error;
    }
    if (response.status === 204) return null;
    const text = await response.text();
    requireThat(Buffer.byteLength(text) <= 12000000, 'GitHub response exceeds the evidence limit');
    return JSON.parse(text);
  }
  path(path) { return `/repos/${this.repository}${path}`; }
  get(path) { return this.request('GET', this.path(path)); }
  post(path, body) { return this.request('POST', this.path(path), body); }
  async graphql(query, variables) {
    const result = await this.request('POST', '/graphql', { query, variables });
    if (result.errors || !result.data) {
      const error = new Error('GitHub GraphQL evidence or mutation failed');
      error.conflict = !result.data?.createCommitOnBranch?.commit &&
        Array.isArray(result.errors) && result.errors.length > 0 &&
        result.errors.every(e => e.type === 'STALE_DATA' || e.extensions?.code === 'STALE_DATA');
      throw error;
    }
    return result.data;
  }
  async list(path, key) {
    const result = [];
    for (let page = 1; page <= this.pages; page++) {
      const data = await this.get(`${path}${path.includes('?') ? '&' : '?'}per_page=100&page=${page}`);
      const items = key ? data[key] : data;
      requireThat(Array.isArray(items), 'Unexpected GitHub collection');
      result.push(...items);
      if (items.length < 100) return result;
    }
    throw new Error('GitHub evidence pagination limit reached; completeness is unknown');
  }
  async file(path, ref) {
    requireThat(isSha(ref) || /^[\w/-]+$/.test(ref), 'Invalid file revision');
    const data = await this.get(`/contents/${path.split('/').map(encodeURIComponent).join('/')}?ref=${encodeURIComponent(ref)}`);
    requireThat(data.type === 'file' && data.encoding === 'base64' && data.size <= 1000000, 'Missing, oversized, or non-regular file');
    return { text: Buffer.from(data.content, 'base64').toString('utf8'), sha: data.sha };
  }
  async trusted(expectedSha) {
    const repo = await this.get('');
    const ref = await this.get(`/git/ref/heads/${encodeURIComponent(repo.default_branch)}`);
    const sha = ref.object.sha;
    requireThat(!expectedSha || sha === expectedSha, 'Default branch changed; restart from its trusted revision');
    const [config, policy] = await Promise.all([
      this.file('.github/ghaw-ship/config.json', sha), this.file('.github/ghaw-ship/policy.json', sha)
    ]);
    return { sha, defaultBranch: repo.default_branch,
      config: validateConfig(JSON.parse(config.text)), policy: validatePolicy(JSON.parse(policy.text)),
      configSha: config.sha, policySha: policy.sha };
  }
  async actor(login, type = 'User') {
    try {
      const response = await this.get(`/collaborators/${encodeURIComponent(login)}/permission`);
      return { login, type, role: response.user?.role_name || response.permission };
    } catch (error) {
      if ([403, 404].includes(error.status)) return { login, type, role: 'none' };
      throw error;
    }
  }
  async rules(pr, checks, reviews = []) {
    let rulesKnown = false;
    let humanRequirementsSatisfied = false;
    let requiresSignatures = true;
    try {
      const branchRules = await this.get(`/rules/branches/${encodeURIComponent(pr.base.ref)}`);
      const [owner, name] = this.repository.split('/');
      const data = await this.graphql(`query($owner:String!,$name:String!,$number:Int!){
        repository(owner:$owner,name:$name){pullRequest(number:$number){reviewDecision
          baseRef{branchProtectionRule{requiresApprovingReviews requiredApprovingReviewCount
            requiresCodeOwnerReviews requiresCommitSignatures dismissesStaleReviews
            requiredStatusCheckContexts requiredStatusChecks{context app{databaseId}}}}}}}`,
      { owner, name, number: pr.number });
      const node = data.repository.pullRequest;
      const protection = node.baseRef?.branchProtectionRule;
      requireThat(Array.isArray(branchRules) && node, 'Missing branch rule evidence');
      const pullRules = branchRules.filter(r => r.type === 'pull_request');
      const requiresCodeOwners = Boolean(protection?.requiresCodeOwnerReviews ||
        pullRules.some(r => r.parameters?.require_code_owner_review));
      const requiresHuman = protection?.requiresApprovingReviews || requiresCodeOwners ||
        pullRules.some(r => r.parameters?.required_approving_review_count > 0 ||
          r.parameters?.require_code_owner_review || r.parameters?.require_last_push_approval);
      const latest = new Map();
      for (const review of reviews) {
        if (!['APPROVED', 'CHANGES_REQUESTED', 'DISMISSED'].includes(review.state) ||
            review.user?.type !== 'User' || review.user.login === pr.user?.login) continue;
        if ((latest.get(review.user.login)?.id ?? 0) < review.id) latest.set(review.user.login, review);
      }
      requireThat(latest.size <= 100, 'Human review evidence exceeds the bound');
      const humanApprovers = [];
      for (const review of latest.values()) {
        if (review.state !== 'APPROVED' || review.commit_id !== pr.head.sha) continue;
        const actor = await this.actor(review.user.login, 'User');
        if (['admin', 'maintain', 'write'].includes(actor.role)) humanApprovers.push(actor.login);
      }
      const count = Math.max(protection?.requiredApprovingReviewCount ?? 0,
        ...pullRules.map(r => r.parameters?.required_approving_review_count ?? 0), requiresHuman ? 1 : 0);
      humanRequirementsSatisfied = !requiresHuman ||
        node.reviewDecision === 'APPROVED' && humanApprovers.length >= count;
      requiresSignatures = Boolean(protection?.requiresCommitSignatures || branchRules.some(r => r.type === 'required_signatures'));
      const staleApprovalsDismissed = Boolean(protection?.dismissesStaleReviews ||
        pullRules.some(r => r.parameters?.dismiss_stale_reviews_on_push));
      const required = [
        ...(protection?.requiredStatusChecks ?? []).map(c => ({ name: c.context, appId: c.app?.databaseId })),
        ...(protection?.requiredStatusCheckContexts ?? []).filter(name =>
          !(protection?.requiredStatusChecks ?? []).some(c => c.context === name)).map(name => ({ name })),
        ...branchRules.filter(r => r.type === 'required_status_checks').flatMap(r =>
          (r.parameters?.required_status_checks ?? []).map(c => ({ name: c.context, appId: c.integration_id })))
      ];
      // Unknown rule types can add requirements we cannot safely interpret.
      const known = new Set(['pull_request', 'required_status_checks', 'required_signatures', 'non_fast_forward',
        'deletion', 'creation', 'update', 'required_linear_history', 'required_deployments', 'required_code_scanning']);
      requireThat(branchRules.every(r => known.has(r.type)), 'Uninterpreted repository rule');
      const extraGate = branchRules.some(r => ['required_deployments', 'required_code_scanning'].includes(r.type));
      const policyCheckRequired = required.some(r => r.name === 'ghaw-ship/policy' && r.appId === 15368);
      // The evaluator cannot require its own not-yet-produced result.
      const requiredChecksSatisfied = required.filter(r => r.name !== 'ghaw-ship/policy').every(r => checks.some(c =>
        c.name === r.name && (!r.appId || c.appId === r.appId) && c.sha === pr.head.sha &&
        c.status === 'completed' && c.conclusion === 'success'));
      humanRequirementsSatisfied &&= requiredChecksSatisfied && !extraGate;
      rulesKnown = true;
      return { rulesKnown, humanRequirementsSatisfied, humanApprovers, requiresCodeOwners,
        staleApprovalsDismissed, policyCheckRequired, requiresSignatures,
        requiresLinearHistory: branchRules.some(r => r.type === 'required_linear_history') };
    } catch {
      return { rulesKnown, humanRequirementsSatisfied: false, requiresSignatures: true, requiresLinearHistory: true };
    }
  }
  async snapshot(number, trusted) {
    requireThat(Number.isSafeInteger(number) && number > 0, 'Invalid PR number');
    const pr = await this.get(`/pulls/${number}`);
    const rawFiles = await this.list(`/pulls/${number}/files`);
    requireThat(rawFiles.length === pr.changed_files && rawFiles.length <= trusted.config.limits.files, 'PR files are incomplete or exceed the review limit');
    const files = rawFiles.map(f => ({ path: f.filename, previousPath: f.previous_filename,
      status: f.status, additions: f.additions, deletions: f.deletions, blob: f.sha, patch: f.patch ? redact(f.patch) : null }));
    let checks = []; let checksComplete = false;
    try {
      checks = (await this.list(`/commits/${pr.head.sha}/check-runs?filter=latest`, 'check_runs')).map(c =>
        ({ id: c.id, name: c.name, appId: c.app?.id, sha: c.head_sha, status: c.status, conclusion: c.conclusion }));
      checksComplete = true;
    } catch { /* Missing evidence is represented, not a clean check. */ }
    const comments = await this.list(`/issues/${number}/comments`);
    const reviews = await this.list(`/pulls/${number}/reviews`);
    const inline = await this.list(`/pulls/${number}/comments`);
    const ruleEvidence = await this.rules(pr, checks, reviews);
    const feedback = [];
    for (const item of [...comments, ...reviews, ...inline].slice(-100)) {
      if (!item.body || item.body.trim().startsWith('/ghaw-ship ') ||
          item.body.includes('<!-- ghaw-ship:') || item.commit_id && item.commit_id !== pr.head.sha) continue;
      const actor = await this.actor(item.user.login, item.user.type);
      if (trusted.config.reviewRoles.includes(actor.role) && actor.type === 'User' ||
          actor.type === 'Bot' && trusted.config.trustedBots.includes(actor.login)) {
        feedback.push({ id: item.id, actor: actor.login, body: redact(item.body).slice(0, 6000),
          state: item.state, path: item.path, line: item.line, commit: item.commit_id });
      }
    }
    const failures = [];
    if (trusted.config.ciWorkflows.length) {
      const runs = await this.list(`/actions/runs?head_sha=${pr.head.sha}`, 'workflow_runs');
      for (const run of runs.filter(r => trusted.config.ciWorkflows.includes(r.name) &&
          ['failure', 'timed_out', 'action_required'].includes(r.conclusion)).slice(0, 3)) {
        const jobs = await this.list(`/actions/runs/${run.id}/jobs`, 'jobs');
        failures.push({ runId: run.id, workflow: run.name, conclusion: run.conclusion,
          jobs: jobs.filter(j => j.conclusion !== 'success').map(j => ({ id: j.id, name: j.name,
            conclusion: j.conclusion, steps: j.steps?.filter(s => s.conclusion === 'failure').map(s => ({ name: s.name, number: s.number })) })) });
      }
    }
    const result = { repository: this.repository, pr: number, head: pr.head.sha, base: pr.base.sha,
      policySha: trusted.policySha, configSha: trusted.configSha, trustedSha: trusted.sha,
      baseBranch: pr.base.ref, headBranch: pr.head.ref, headRepository: pr.head.repo?.full_name,
      state: pr.state, draft: pr.draft, author: pr.user.login, fork: pr.head.repo?.full_name !== this.repository,
      labels: pr.labels.map(l => l.name), title: redact(pr.title), body: redact(pr.body ?? '').slice(0, 6000),
      mergeable: pr.mergeable, files, filesComplete: true, checks, checksComplete,
      feedback, failures, ...ruleEvidence,
      controlsChanged: files.some(f => [f.path, f.previousPath].filter(Boolean).some(path =>
        isControlPath(path))) };
    requireThat(Buffer.byteLength(JSON.stringify(result)) <= trusted.config.limits.contextBytes, 'Context exceeds the configured bound');
    const fresh = await this.get(`/pulls/${number}`);
    requireThat(fresh.head.sha === result.head && fresh.base.sha === result.base, 'PR changed during evidence collection');
    return { context: result, comments };
  }
  async fresh(context) {
    const trusted = await this.trusted();
    const pr = await this.get(`/pulls/${context.pr}`);
    const current = { ...context, head: pr.head.sha, base: pr.base.sha,
      policySha: trusted.policySha, configSha: trusted.configSha };
    requireThat(pr.state === 'open' && (!context.trustedSha || trusted.sha === context.trustedSha) &&
      sameBinding(binding(context), binding(current)), 'Publication evidence is stale');
    return { context: current, trusted, pr };
  }
}

export function redact(text) {
  return String(text).replace(/\b(?:gh[pousr]_[A-Za-z0-9_]{20,}|github_pat_[A-Za-z0-9_]{20,}|sk-[A-Za-z0-9_-]{20,})\b/g, '[REDACTED]')
    .replace(/(authorization\s*[:=]\s*|bearer\s+)[^\s"'<>]+/gi, '$1[REDACTED]')
    .replace(/((?:api[_-]?key|password|secret|token)\s*[:=]\s*)["']?[^\s"']{8,}/gi, '$1[REDACTED]');
}

const STATE_PATH = '.github/ghaw-ship/state.json';
export class StateStore {
  constructor(github, branch) { this.github = github; this.branch = branch; }
  async load() {
    const ref = await this.github.get(`/git/ref/heads/${encodeURIComponent(this.branch)}`);
    const file = await this.github.file(STATE_PATH, ref.object.sha);
    const value = JSON.parse(file.text);
    requireThat(value?.version === 1 && value.prs && Array.isArray(value.admissions), 'State ledger is corrupt');
    for (const state of Object.values(value.prs)) validateState(state);
    return { sha: ref.object.sha, value };
  }
  async change(reducer) {
    for (let attempt = 0; attempt < 3; attempt++) {
      const { sha, value } = await this.load();
      const next = reducer(structuredClone(value));
      if (JSON.stringify(value) === JSON.stringify(next)) return next;
      try {
        const data = await this.github.graphql(`mutation($input:CreateCommitOnBranchInput!){
          createCommitOnBranch(input:$input){commit{oid}}}`, {
          input: { branch: { repositoryNameWithOwner: this.github.repository, branchName: this.branch },
            expectedHeadOid: sha, message: { headline: 'Record ghaw-ship control state [skip ci]' },
            fileChanges: { additions: [{ path: STATE_PATH, contents: Buffer.from(JSON.stringify(next)).toString('base64') }] } }
        });
        requireThat(isSha(data.createCommitOnBranch?.commit?.oid), 'Missing durable state receipt');
        return next;
      } catch (error) {
        // A moved ref alone cannot prove that a request with a lost response failed.
        if (error.conflict !== true) throw error;
        const current = await this.github.get(`/git/ref/heads/${encodeURIComponent(this.branch)}`);
        if (current.object.sha === sha || attempt === 2) throw error;
      }
    }
    throw new Error('State contention limit reached');
  }
  async pr(number, reducer) {
    return this.change(ledger => {
      ledger.prs[number] = reducer(ledger.prs[number] ?? newState());
      return ledger;
    });
  }
}
