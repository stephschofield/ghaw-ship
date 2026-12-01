import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { resolve, join, relative } from 'node:path';
import { capture } from '../scripts/ghaw-ship/worker.mjs';
import { binding } from '../scripts/ghaw-ship/core.mjs';
import { writeJson } from '../scripts/ghaw-ship/io.mjs';

test('custom output capture requires an affirmative threat verdict', async t => {
  const config = JSON.parse(readFileSync(new URL('../.github/ghaw-ship/config.json', import.meta.url)));
  const root = resolve('tests/.tmp');
  await mkdir(root, { recursive: true });
  const dir = await mkdtemp(join(root, 'verdict-'));
  const old = process.cwd();
  t.after(async () => {
    process.chdir(old);
    assert.ok(relative(root, dir) && !relative(root, dir).startsWith('..'));
    await rm(dir, { recursive: true, force: true });
  });
  const context = { repository: 'owner/repo', pr: 1, head: 'a'.repeat(40), base: 'b'.repeat(40),
    configSha: 'c'.repeat(40), policySha: 'd'.repeat(40), files: [] };
  await writeJson(join(dir, 'ship-data/request.json'), { context, config });
  await writeJson(join(dir, 'agent-output.json'), { items: [{ type: 'record_discovery', result: JSON.stringify({
    version: 1, binding: binding(context), complete: true, summary: 'Complete inspection.', findings: []
  }) }] });
  process.chdir(dir);
  for (const verdict of [undefined, '', 'failure', 'warning', 'skipped', 'unknown']) {
    await assert.rejects(capture('discovery', { GH_AW_AGENT_OUTPUT: join(dir, 'agent-output.json'),
      SHIP_PASS: 'primary', GH_AW_DETECTION_CONCLUSION: verdict }), /threat|detection/);
  }
  await capture('discovery', { GH_AW_AGENT_OUTPUT: join(dir, 'agent-output.json'),
    SHIP_PASS: 'primary', GH_AW_DETECTION_CONCLUSION: 'success' });
});
