import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, writeFile, readFile, lstat, readdir, chmod } from 'node:fs/promises';
import { resolve, dirname, join } from 'node:path';
import { requireThat, requireDetection, validateProposal, safePath, binding, sameBinding, digest, safeText } from './core.mjs';
import { GitHub, redact } from './github.mjs';
import { publicationContext, withWrite } from './publisher.mjs';
import { readJson, writeJson, output, summary, isMain, fail } from './io.mjs';

function cleanEnv(extra = {}) {
  const allowed = ['PATH', 'Path', 'SystemRoot', 'WINDIR', 'TEMP', 'TMP', 'HOME'];
  return { ...Object.fromEntries(allowed.filter(k => process.env[k]).map(k => [k, process.env[k]])),
    GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null',
    GIT_TERMINAL_PROMPT: '0', GIT_NO_LAZY_FETCH: '1', ...extra };
}
export function command(binary, args, { cwd, input, env = {}, timeout = 30000, allowed = [0], binaryOutput = false } = {}) {
  const result = spawnSync(binary, args, { cwd, input, env: cleanEnv(env), timeout,
    maxBuffer: 52000000, windowsHide: true, shell: false, encoding: binaryOutput ? undefined : 'utf8' });
  requireThat(!result.error && allowed.includes(result.status), `${binary} operation failed or exceeded its limit`);
  return result;
}
const git = (cwd, args, options = {}) => command('git', ['-c', 'core.hooksPath=/dev/null', ...args], { cwd, ...options });

export async function makeCandidate({ repository, context, proposal, config, directory, fetchRepository = true, token }) {
  validateProposal(proposal, context, config);
  requireThat(['repair', 'conflict'].includes(proposal.kind), 'No repair to build');
  await mkdir(directory, { recursive: true });
  const objects = await mkdtemp(join(resolve(directory), 'objects-'));
  git(objects, ['init', '--bare', '--quiet']);
  if (fetchRepository) {
    requireThat(repository === context.repository && /^[\w.-]+\/[\w.-]+$/.test(repository), 'Unexpected source repository');
    const auth = Buffer.from(`x-access-token:${token}`).toString('base64');
    const fetchEnv = { GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'http.https://github.com/.extraheader',
      GIT_CONFIG_VALUE_0: `AUTHORIZATION: basic ${auth}` };
    git(objects, ['fetch', '--no-tags', '--depth=100', `https://github.com/${repository}.git`, context.head, context.base],
      { env: fetchEnv, timeout: 120000 });
  } else {
    // Used by local synthetic tests only, with an explicit local repository.
    git(objects, ['fetch', '--no-tags', repository, context.head, context.base]);
  }
  const originalTree = git(objects, ['rev-parse', `${context.head}^{tree}`]).stdout.trim();
  let startingTree = originalTree;
  const parents = [context.head];
  if (proposal.kind === 'conflict') {
    requireThat(!context.requiresSignatures && !context.requiresLinearHistory, 'Conflict repair requires human handling under signing or linear-history rules');
    const merge = git(objects, ['merge-tree', '--write-tree', '--name-only', context.head, context.base], { allowed: [0, 1] });
    const lines = merge.stdout.split('\n');
    startingTree = lines[0].trim();
    requireThat(/^[a-f0-9]{40}$/.test(startingTree), 'Merge base or tree is unavailable');
    const end = lines.indexOf('', 1);
    const conflicts = merge.status === 1 ? lines.slice(1, end === -1 ? lines.length : end).filter(Boolean) : [];
    requireThat(conflicts.every(path => proposal.changes.some(c => c.path === path)), 'Unresolved or ambiguous merge conflicts');
    parents.push(context.base);
  }
  git(objects, ['read-tree', startingTree]);
  for (const change of proposal.changes) {
    const prior = git(objects, ['ls-tree', context.head, '--', change.path]).stdout;
    requireThat(prior.startsWith('100644 blob ') || prior.startsWith('100755 blob '), 'Repair target must be an existing regular file');
    requireThat(prior.split(/\s+/)[2] === change.expectedBlob, 'Repair target blob changed');
    const blob = git(objects, ['hash-object', '-w', '--stdin'], { input: change.content }).stdout.trim();
    git(objects, ['update-index', '--add', '--cacheinfo', prior.slice(0, 6), blob, change.path]);
  }
  const tree = git(objects, ['write-tree']).stdout.trim();
  const authored = git(objects, ['diff', '--numstat', startingTree, tree]).stdout.trim().split('\n').filter(Boolean);
  let linesChanged = 0;
  for (const entry of authored) {
    const [adds, deletes] = entry.split('\t');
    requireThat(/^\d+$/.test(adds) && /^\d+$/.test(deletes), 'Binary repair is not supported');
    linesChanged += Number(adds) + Number(deletes);
  }
  requireThat(authored.length <= config.limits.repairFiles && linesChanged <= config.limits.repairLines, 'Repair exceeds file or line limits');
  requireThat(tree !== originalTree, 'Repair produced no content change');
  const entries = git(objects, ['ls-tree', '-rz', '--full-tree', tree]).stdout.split('\0').filter(Boolean).map(entry => {
    const tab = entry.indexOf('\t');
    const [mode, type, sha] = entry.slice(0, tab).split(' ');
    const path = entry.slice(tab + 1);
    safePath(path);
    requireThat(type === 'blob' && ['100644', '100755'].includes(mode), 'Submodules and symlinks require human repair');
    return { mode, sha, path };
  });
  requireThat(entries.length <= 5000, 'Candidate source file limit exceeded');
  const workspace = join(resolve(directory), 'workspace');
  await mkdir(workspace, { recursive: true });
  let bytes = 0;
  const files = [];
  for (const entry of entries) {
    const content = git(objects, ['cat-file', 'blob', entry.sha], { binaryOutput: true }).stdout;
    bytes += content.length;
    requireThat(bytes <= 50000000 && content.length <= 5000000, 'Candidate source byte limit exceeded');
    const text = content.toString('utf8');
    requireThat(redact(text) === text, 'Source contains credential-shaped content; do not upload it');
    const file = join(workspace, entry.path);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, content, { mode: entry.mode === '100755' ? 0o755 : 0o644 });
    files.push({ ...entry, digest: digest(content.toString('base64')) });
  }
  const changedPaths = git(objects, ['diff', '--name-only', '-z', context.head, tree]).stdout.split('\0').filter(Boolean);
  requireThat(changedPaths.length <= config.limits.files, 'Merged change exceeds the bounded publication scope');
  const changes = [];
  for (const path of changedPaths) {
    safePath(path);
    const entry = entries.find(e => e.path === path);
    changes.push(entry ? { ...entry, content: (await readFile(join(workspace, path))).toString('base64') } :
      { path, sha: null, mode: '100644' });
  }
  const candidate = { version: 1, binding: binding(context), tree, parents, files, changes,
    proposalDigest: digest(proposal), linesChanged, explanation: proposal.explanation, undo: proposal.undo };
  await writeJson(join(directory, 'candidate.json'), candidate);
  // The object database is deliberately outside the uploaded workspace and manifest.
  return candidate;
}

export async function stage(env = process.env) {
  const request = await readJson('ship-data/request.json');
  const proposal = await readJson('ship-result/proposal.json');
  validateProposal(proposal, request.context, request.config);
  if (['noop', 'escalate'].includes(proposal.kind)) {
    await summary(`Repair ${proposal.kind}: ${safeText(proposal.explanation)}`);
    await output('status', 'skipped');
    return;
  }
  const current = await publicationContext(env, request);
  requireThat(current.context.fork === false, 'Fork repairs are prohibited');
  await makeCandidate({ repository: env.GITHUB_REPOSITORY, context: current.context,
    proposal, config: current.trusted.config, directory: 'ship-candidate', token: env.GH_TOKEN });
  await output('status', 'success');
}

async function checkWorkspace(root, candidate) {
  const expected = new Map(candidate.files.map(f => [f.path, f]));
  const found = [];
  async function visit(directory, prefix = '') {
    for (const name of await readdir(directory)) {
      const path = prefix + name;
      safePath(path);
      const full = join(directory, name);
      const info = await lstat(full);
      requireThat(!info.isSymbolicLink(), 'Candidate contains a symlink');
      if (info.isDirectory()) await visit(full, `${path}/`);
      else {
        requireThat(info.isFile() && expected.has(path), 'Unexpected candidate file');
        requireThat(digest((await readFile(full)).toString('base64')) === expected.get(path).digest, 'Candidate file integrity failed');
        const mode = expected.get(path).mode;
        requireThat(['100644', '100755'].includes(mode), 'Invalid candidate file mode');
        // GitHub artifact transport resets permissions. Restore the trusted Git mode.
        await chmod(full, mode === '100755' ? 0o755 : 0o644);
        if (process.platform !== 'win32') requireThat(((await lstat(full)).mode & 0o777) ===
          (mode === '100755' ? 0o755 : 0o644), 'Candidate mode restoration failed');
        found.push(path);
      }
    }
  }
  await visit(root);
  requireThat(found.length === expected.size, 'Candidate files are missing');
}

export async function testCandidate(env = process.env) {
  requireDetection(env);
  const request = await readJson('ship-data/request.json');
  const candidate = await readJson('ship-candidate/candidate.json', 52000000);
  requireThat(sameBinding(candidate.binding, binding(request.context)), 'Candidate revision is stale');
  const root = resolve('ship-candidate/workspace');
  await checkWorkspace(root, candidate);
  const config = request.config;
  requireThat(/@sha256:[a-f0-9]{64}$/.test(config.test.image), 'No approved digest-pinned test image is configured');
  // No host token, Docker socket, parent manifest, or writable source is mounted.
  const result = command('docker', ['run', '--rm', '--network=none', '--cpus=1', '--memory=512m',
    '--pids-limit=128', '--cap-drop=ALL', '--security-opt=no-new-privileges', '--read-only',
    '--user=65534:65534', '--tmpfs=/tmp:rw,noexec,nosuid,size=64m',
    '--mount', `type=bind,source=${root},target=/work,readonly`, '--workdir=/work',
    config.test.image, ...config.test.command], { timeout: config.test.seconds * 1000, allowed: [0, 1, 2, 125, 126, 127] });
  // Do not upload raw test output: untrusted tests can deliberately print secrets or source.
  const receipt = { version: 1, binding: candidate.binding, candidateDigest: digest(candidate),
    tree: candidate.tree, commandDigest: digest(config.test), passed: result.status === 0, exitCode: result.status };
  await writeJson('ship-test/receipt.json', receipt);
  requireThat(receipt.passed, 'Candidate tests failed; repair publication is blocked');
  await output('status', 'success');
}

export async function publishRepair(env = process.env) {
  const request = await readJson('ship-data/request.json');
  const proposal = await readJson('ship-result/proposal.json');
  const candidate = await readJson('ship-candidate/candidate.json', 52000000);
  const receipt = await readJson('ship-test/receipt.json');
  const current = await publicationContext(env, request);
  const c = current.trusted.config;
  validateProposal(proposal, current.context, c);
  requireThat(receipt.passed === true && receipt.candidateDigest === digest(candidate) &&
    receipt.commandDigest === digest(c.test) && sameBinding(candidate.binding, binding(current.context)) &&
    candidate.proposalDigest === digest(proposal) && receipt.tree === candidate.tree, 'Missing or mismatched isolated test receipt');
  await summary(`Repair proposal tested at ${current.context.head}. ${safeText(proposal.explanation)}\nUndo: ${safeText(proposal.undo)}`);
  if (env.GH_AW_SAFE_OUTPUTS_STAGED === 'true' || env.GHAW_SHIP_PUBLICATION !== 'true' ||
      env.GHAW_SHIP_REPAIRS !== 'true' || !c.publication.repairs) {
    await output('status', 'skipped'); return;
  }
  requireThat(!current.context.fork && current.context.labels.includes(c.repairLabel) &&
    c.repairLogin && c.repairLogin !== c.approverLogin && env.SHIP_REPAIR_LOGIN === c.repairLogin, 'Repair identity or PR authorization is missing');
  requireThat(current.context.rulesKnown && c.ciWorkflows.length > 0, 'Repository rules or intended follow-up CI are not configured');
  requireThat(candidate.parents[0] === current.context.head &&
    (candidate.parents.length === 1 || candidate.parents.length === 2 && candidate.parents[1] === current.context.base &&
      !current.context.requiresSignatures && !current.context.requiresLinearHistory), 'Unsafe merge or signing requirements');
  const writer = new GitHub({ repository: env.GITHUB_REPOSITORY, token: env.SHIP_REPAIR_TOKEN });
  const key = `repair:${digest({ binding: candidate.binding, tree: candidate.tree })}`;
  if (current.state.published[key]) return;
  await withWrite({ ...current, request, key, env }, async write => {
    let commit;
    const headline = `ghaw-ship: bounded repair for #${current.context.pr}`;
    if (candidate.parents.length === 1) {
      const data = await write(() => writer.graphql(`mutation($input:CreateCommitOnBranchInput!){
        createCommitOnBranch(input:$input){commit{oid url tree{oid}}}}`, { input: {
        branch: { repositoryNameWithOwner: env.GITHUB_REPOSITORY, branchName: current.context.headBranch },
        expectedHeadOid: current.context.head, message: { headline, body: `${safeText(proposal.explanation)}\n\nTests: isolated configured checks passed.\nUndo: revert this commit; do not reset or force-push.\nRun: ${env.GITHUB_RUN_ID}` },
        fileChanges: { additions: candidate.changes.filter(f => f.sha).map(f => ({ path: f.path, contents: f.content })),
          deletions: candidate.changes.filter(f => !f.sha).map(f => ({ path: f.path })) }
      } }));
      commit = data.createCommitOnBranch.commit;
      requireThat(commit.tree.oid === candidate.tree, 'Published tree differs from tested tree');
    } else {
      const tree = [];
      for (const file of candidate.changes) {
        if (file.sha) {
          const blob = await write(() => writer.post('/git/blobs', { content: file.content, encoding: 'base64' }));
          requireThat(blob.sha === file.sha, 'Published blob differs from tested content');
        }
        tree.push({ path: file.path, mode: file.mode, type: 'blob', sha: file.sha });
      }
      const original = await writer.get(`/git/commits/${current.context.head}`);
      const remoteTree = await write(() => writer.post('/git/trees', { base_tree: original.tree.sha, tree }));
      requireThat(remoteTree.sha === candidate.tree, 'Merge tree differs from tested content');
      const created = await write(() => writer.post('/git/commits', { tree: remoteTree.sha, parents: candidate.parents,
        message: `${headline}\n\n${safeText(proposal.explanation)}\n\nTests: isolated configured checks passed.\nUndo: revert this merge with parent 1; do not reset or force-push.\nRun: ${env.GITHUB_RUN_ID}` }));
      await write(() => writer.request('PATCH', writer.path(`/git/refs/heads/${encodeURIComponent(current.context.headBranch)}`),
        { sha: created.sha, force: false }));
      commit = { oid: created.sha, url: created.html_url };
    }
    await summary(`Published repair ${commit.oid}. The commit message records the change, tests, and undo instructions.`);
    return { sha: commit.oid, url: commit.url };
  });
  await output('status', 'success');
}

if (isMain(import.meta.url)) ({ stage, test: testCandidate, publish: publishRepair }[process.argv[2]] ?? (() => { throw new Error('Unknown repair action'); }))().catch(fail);
