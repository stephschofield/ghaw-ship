import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { resolve, join, relative } from 'node:path';
import { readFileSync } from 'node:fs';
import { makeCandidate, command } from '../scripts/ghaw-ship/repair.mjs';
import { binding } from '../scripts/ghaw-ship/core.mjs';

const config = () => JSON.parse(readFileSync(new URL('../.github/ghaw-ship/config.json', import.meta.url)));
const root = resolve('tests/.tmp');
async function fixture(t) {
  await mkdir(root, { recursive: true });
  const dir = await mkdtemp(join(root, 'repair-'));
  t.after(async () => {
    const rel = relative(root, dir);
    assert.ok(rel && !rel.startsWith('..') && !rel.includes(':'));
    await rm(dir, { recursive: true, force: true });
  });
  const repo = join(dir, 'repo');
  await mkdir(join(repo, 'docs'), { recursive: true });
  const git = (...args) => command('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', ...args], { cwd: repo }).stdout.trim();
  git('init', '-q', '-b', 'main');
  await writeFile(join(repo, 'docs/file.md'), 'before\n');
  git('add', 'docs/file.md'); git('commit', '-qm', 'Fixture baseline');
  const base = git('rev-parse', 'HEAD');
  git('switch', '-qc', 'change');
  await writeFile(join(repo, 'docs/file.md'), 'broken\n');
  git('add', 'docs/file.md'); git('commit', '-qm', 'Fixture change');
  const head = git('rev-parse', 'HEAD');
  const blob = git('rev-parse', 'HEAD:docs/file.md');
  const context = { repository: 'owner/repo', pr: 1, head, base, policySha: 'c'.repeat(40),
    configSha: 'd'.repeat(40), requiresSignatures: false, requiresLinearHistory: false,
    files: [{ path: 'docs/file.md', blob, additions: 1, deletions: 1 }] };
  const proposal = { version: 1, binding: binding(context), kind: 'repair', explanation: 'Fix the demonstrated failure.',
    undo: 'Revert the resulting commit.', changes: [{ path: 'docs/file.md', expectedBlob: blob, content: 'fixed\n' }] };
  return { dir, repo, git, context, proposal };
}
test('actual Git plumbing creates the tested tree without changing the source branch', async t => {
  const f = await fixture(t);
  const candidate = await makeCandidate({ repository: f.repo, context: f.context, proposal: f.proposal,
    config: config(), directory: join(f.dir, 'candidate'), fetchRepository: false });
  assert.equal(await readFile(join(f.dir, 'candidate/workspace/docs/file.md'), 'utf8'), 'fixed\n');
  assert.equal(f.git('rev-parse', 'HEAD'), f.context.head);
  assert.deepEqual(candidate.parents, [f.context.head]);
  assert.equal(candidate.linesChanged, 2);
  assert.ok(candidate.tree.match(/^[a-f0-9]{40}$/));
});
test('actual conflicting branches produce an append-only two-parent repair tree', async t => {
  const f = await fixture(t);
  f.git('switch', '-q', 'main');
  await writeFile(join(f.repo, 'docs/file.md'), 'base change\n');
  f.git('add', 'docs/file.md'); f.git('commit', '-qm', 'Base change');
  f.context.base = f.git('rev-parse', 'HEAD');
  f.proposal.binding = binding(f.context);
  f.proposal.kind = 'conflict';
  f.proposal.changes[0].content = 'base change and branch fix\n';
  const candidate = await makeCandidate({ repository: f.repo, context: f.context, proposal: f.proposal,
    config: config(), directory: join(f.dir, 'candidate'), fetchRepository: false });
  assert.deepEqual(candidate.parents, [f.context.head, f.context.base]);
  assert.equal(await readFile(join(f.dir, 'candidate/workspace/docs/file.md'), 'utf8'), 'base change and branch fix\n');
});
test('repair line limits and signing restrictions cause escalation instead of unsafe fallback', async t => {
  const f = await fixture(t);
  f.proposal.changes[0].content = Array.from({ length: 210 }, (_, i) => `${i}\n`).join('');
  await assert.rejects(makeCandidate({ repository: f.repo, context: f.context, proposal: f.proposal,
    config: config(), directory: join(f.dir, 'large'), fetchRepository: false }), /line limits/);
  f.context.requiresSignatures = true; f.proposal.kind = 'conflict';
  await assert.rejects(makeCandidate({ repository: f.repo, context: f.context, proposal: f.proposal,
    config: config(), directory: join(f.dir, 'signed'), fetchRepository: false }), /human handling/);
});
