import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, writeFile, rm } from 'node:fs/promises';
import { resolve, join, relative } from 'node:path';
import { command } from '../scripts/ghaw-ship/repair.mjs';
import { digest } from '../scripts/ghaw-ship/core.mjs';
import { readJson, writeJson } from '../scripts/ghaw-ship/io.mjs';

const image = process.env.SHIP_TEST_IMAGE;
test('real container denies credentials, network, root, source writes and Docker access', { skip: !image, timeout: 60000 }, async t => {
  const root = resolve('tests/.tmp');
  await mkdir(root, { recursive: true });
  const directory = await mkdtemp(join(root, 'container-'));
  t.after(async () => {
    assert.ok(relative(root, directory) && !relative(root, directory).startsWith('..'));
    await rm(directory, { recursive: true, force: true });
  });
  const workspace = join(directory, 'ship-candidate/workspace');
  await mkdir(workspace, { recursive: true });
  const source = `const assert=require('node:assert/strict');
const fs=require('node:fs');
const test=require('node:test');
test('isolated hostile code',async()=>{
  assert.equal(process.env.GH_TOKEN,undefined);
  assert.equal(process.env.GITHUB_TOKEN,undefined);
  assert.notEqual(process.getuid(),0);
  assert.equal(fs.existsSync('/var/run/docker.sock'),false);
  assert.equal(fs.existsSync('/work/../candidate.json'),false);
  assert.throws(()=>fs.writeFileSync('/work/injected','bad'));
  assert.equal(require('node:os').networkInterfaces().eth0,undefined);
  await assert.rejects(fetch('https://example.com',{signal:AbortSignal.timeout(1500)}));
});

`;
  await writeFile(join(workspace, 'probe.test.cjs'), source);
  const binding = { repository: 'owner/repo', pr: 1, head: 'a'.repeat(40), base: 'b'.repeat(40),
    policySha: 'c'.repeat(40), configSha: 'd'.repeat(40) };
  const candidate = { version: 1, binding, tree: 'e'.repeat(40),
    files: [{ path: 'probe.test.cjs', mode: '100644', digest: digest(Buffer.from(source).toString('base64')) }] };
  await writeJson(join(directory, 'ship-candidate/candidate.json'), candidate);
  await writeJson(join(directory, 'ship-data/request.json'), {
    context: binding, config: { test: { image, command: ['node', '--test'], seconds: 30 } }
  });
  const script = resolve('scripts/ghaw-ship/repair.mjs');
  const result = command(process.execPath, [script, 'test'], { cwd: directory,
    env: { GH_TOKEN: 'synthetic-host-sentinel', GH_AW_DETECTION_CONCLUSION: 'success' }, timeout: 45000 });
  assert.equal(result.status, 0);
  assert.equal((await readJson(join(directory, 'ship-test/receipt.json'))).passed, true);

  // Integrity failure must block execution, rather than running changed contents.
  await writeFile(join(workspace, 'probe.test.cjs'), 'process.exit(0)');
  const tampered = command(process.execPath, [script, 'test'], { cwd: directory, allowed: [1], timeout: 10000,
    env: { GH_AW_DETECTION_CONCLUSION: 'success' } });
  assert.match(tampered.stderr, /integrity failed/);
  const failingSource = 'process.exit(1);\n';
  await writeFile(join(workspace, 'probe.test.cjs'), failingSource);
  candidate.files[0].digest = digest(Buffer.from(failingSource).toString('base64'));
  candidate.tree = 'f'.repeat(40);
  await writeJson(join(directory, 'ship-candidate/candidate.json'), candidate);
  const failed = command(process.execPath, [script, 'test'], { cwd: directory, allowed: [1], timeout: 45000,
    env: { GH_AW_DETECTION_CONCLUSION: 'success' } });
  assert.match(failed.stderr, /Candidate tests failed/);
  assert.equal((await readJson(join(directory, 'ship-test/receipt.json'))).passed, false);
});

test('Linux runner restores executable Git modes after simulated artifact permission loss', { skip: !image, timeout: 60000 }, async t => {
  const root = resolve('tests/.tmp');
  await mkdir(root, { recursive: true });
  const dir = await mkdtemp(join(root, 'modes-'));
  t.after(async () => {
    assert.ok(relative(root, dir) && !relative(root, dir).startsWith('..'));
    await rm(dir, { recursive: true, force: true });
  });
  const binding = { repository: 'owner/repo', pr: 1, head: 'a'.repeat(40), base: 'b'.repeat(40),
    policySha: 'c'.repeat(40), configSha: 'd'.repeat(40) };
  const script = '#!/bin/sh\nprintf mode-ok\n';
  const text = 'not executable\n';
  const workspace = join(dir, 'data/ship-candidate/workspace');
  await mkdir(workspace, { recursive: true });
  await writeFile(join(workspace, 'run.sh'), script);
  await writeFile(join(workspace, 'readme.txt'), text);
  await writeJson(join(dir, 'data/ship-candidate/candidate.json'), {
    version: 1, binding, tree: 'e'.repeat(40), files: [
      { path: 'run.sh', mode: '100755', digest: digest(Buffer.from(script).toString('base64')) },
      { path: 'readme.txt', mode: '100644', digest: digest(Buffer.from(text).toString('base64')) }
    ]
  });
  await writeJson(join(dir, 'data/ship-data/request.json'), {
    context: binding, config: { test: { image, command: ['./run.sh'], seconds: 10 } }
  });
  const runner = `
import {mkdir,cp,chmod,writeFile,readFile} from 'node:fs/promises';
import assert from 'node:assert/strict';
import {testCandidate} from '/helpers/repair.mjs';
await mkdir('/tmp/case',{recursive:true});
await cp('/fixture/data','/tmp/case',{recursive:true});
await chmod('/tmp/case/ship-candidate/workspace/run.sh',0o644);
await chmod('/tmp/case/ship-candidate/workspace/readme.txt',0o644);
await mkdir('/tmp/bin',{recursive:true});
await writeFile('/tmp/bin/docker',${JSON.stringify('#!/bin/sh\nset -eu\ncd /tmp/case/ship-candidate/workspace\n[ "$(stat -c %a run.sh)" = "755" ]\n[ "$(stat -c %a readme.txt)" = "644" ]\n./run.sh\n')},{mode:0o755});
process.env.PATH='/tmp/bin:'+process.env.PATH;
process.chdir('/tmp/case');
await testCandidate({GH_AW_DETECTION_CONCLUSION:'success'});
assert.equal(JSON.parse(await readFile('ship-test/receipt.json','utf8')).passed,true);
`;
  await writeFile(join(dir, 'runner.mjs'), runner);
  const result = command('docker', ['run', '--rm', '--pull=never', '--network=none',
    '--read-only', '--user=65534:65534', '--cap-drop=ALL', '--security-opt=no-new-privileges',
    '--memory=256m', '--cpus=1', '--pids-limit=64', '--tmpfs=/tmp:rw,exec,size=32m,mode=1777',
    '--mount', `type=bind,source=${dir},target=/fixture,readonly`,
    '--mount', `type=bind,source=${resolve('scripts/ghaw-ship')},target=/helpers,readonly`,
    image, 'node', '/fixture/runner.mjs'], { timeout: 45000, allowed: [0, 1, 125] });
  assert.equal(result.status, 0, result.stderr);
});
