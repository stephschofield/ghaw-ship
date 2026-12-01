import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { handoffArguments } from '../scripts/ghaw-ship/ship.mjs';
const read = path => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

function job(lock, name) {
  const start = lock.indexOf(`\n  ${name}:\n`);
  assert.notEqual(start, -1, `Missing generated job ${name}`);
  const tail = lock.slice(start + 1);
  const next = tail.slice(1).search(/\n  [a-zA-Z_][\w-]*:\n/);
  return next < 0 ? tail : tail.slice(0, next + 1);
}
test('all generated agent jobs remain read-only and do not receive mutation credentials', () => {
  for (const id of ['ship-discover', 'ship-validate', 'ship-steward']) {
    const lock = read(`.github/workflows/${id}.lock.yml`);
    const agent = job(lock, 'agent');
    const permissions = agent.match(/^    permissions:\r?\n((?:^      [^\r\n]*\r?\n)+)/m)?.[1];
    assert.ok(permissions, 'Agent permissions must be explicit');
    assert.doesNotMatch(permissions, /: write/);
    assert.doesNotMatch(agent, /secrets\.SHIP_(?:APPROVER|REPAIR)_APP_PRIVATE_KEY/);
    assert.match(lock, /GH_AW_SAFE_OUTPUTS_STAGED: "true"/);
    assert.match(lock, /GH_AW_DETECTION_CONTINUE_ON_ERROR: "false"/);
    assert.doesNotMatch(lock, /GH_AW_DETECTION_CONTINUE_ON_ERROR: "true"/);
    assert.doesNotMatch(lock, /\n  pull_request_target:/);
    assert.match(agent, /--bare|--no-custom-instructions/);
    assert.doesNotMatch(lock, /GH_AW_(?:MISSING_TOOL|REPORT_INCOMPLETE)_CREATE_ISSUE: "true"/);
    const conclusionPermissions = job(lock, 'conclusion')
      .match(/^    permissions:\r?\n((?:^      [^\r\n]*\r?\n)+)/m)?.[1];
    assert.ok(conclusionPermissions);
    assert.doesNotMatch(conclusionPermissions, /: write/);
  }
});
test('repair verification is separate and publication depends on it', () => {
  const lock = read('.github/workflows/ship-steward.lock.yml');
  const tests = job(lock, 'test_repair');
  const publisher = job(lock, 'publish_repair');
  assert.match(tests, /- propose_repair/);
  assert.match(publisher, /- test_repair/);
  assert.doesNotMatch(tests, /secrets\.|: write/);
  assert.doesNotMatch(lock, /event: APPROVE|merge-pull-request/);
});
test('reusable workflow callers grant every generated job permission without granting the agent writes', () => {
  const control = read('.github/workflows/ship-control.yml');
  const rank = { none: 0, read: 1, write: 2 };
  for (const [caller, workflow] of [['discover', 'ship-discover'], ['specialist', 'ship-discover'],
    ['validate', 'ship-validate'], ['steward', 'ship-steward']]) {
    const callerPermissions = Object.fromEntries([...job(control, caller)
      .matchAll(/^      ([a-z-]+): (read|write|none)\s*$/gm)].map(m => [m[1], rank[m[2]]]));
    const generated = read(`.github/workflows/${workflow}.lock.yml`);
    const blocks = generated.slice(generated.indexOf('\njobs:\n')).split(/\n  (?=[a-zA-Z_][\w-]*:\n)/).slice(1);
    for (const block of blocks) {
      const permissions = block.match(/^    permissions:\r?\n((?:^      [^\r\n]*\r?\n)+)/m)?.[1] ?? '';
      for (const permission of permissions.matchAll(/^      ([a-z-]+): (read|write|none)\b/gm)) {
        assert.ok((callerPermissions[permission[1]] ?? 0) >= rank[permission[2]],
          `${caller} cannot supply ${permission[1]}:${permission[2]} to ${block.split(':')[0]}`);
      }
    }
  }
});
test('event bridge executes no head code, uses no secrets, and carries no trusted artifacts', () => {
  const bridge = read('.github/workflows/ship-events.yml');
  assert.match(bridge, /permissions: \{\}/);
  assert.doesNotMatch(bridge, /checkout@|secrets\.|upload-artifact|pull_request_target/);
});
test('developer entrypoint is preview-only unless dispatch is explicitly requested', () => {
  assert.equal(handoffArguments(['--pr', '12']).execute, false);
  assert.equal(handoffArguments(['--pr', '12', '--execute']).execute, true);
  assert.throws(() => handoffArguments(['--pr', '1; rm -rf /']));
  assert.throws(() => handoffArguments(['--pr', '12', '--action', 'merge']));
  assert.throws(() => handoffArguments(['--pr', '12', '--action', 'resume']));
});
