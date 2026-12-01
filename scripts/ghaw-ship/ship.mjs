#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { requireThat } from './core.mjs';
import { isMain, fail } from './io.mjs';

export function handoffArguments(args) {
  const options = {};
  for (let i = 0; i < args.length; i++) {
    const key = args[i];
    requireThat(['--pr', '--action', '--depth', '--generation', '--execute'].includes(key) && !Object.hasOwn(options, key), 'Unknown or duplicate argument');
    options[key] = key === '--execute' ? true : args[++i];
  }
  const pr = options['--pr'];
  const action = options['--action'] ?? 'review';
  const depth = options['--depth'] ?? 'standard';
  requireThat(/^[1-9]\d*$/.test(pr) && ['review', 'repair', 'stop', 'resume'].includes(action) &&
    ['quick', 'standard', 'deep'].includes(depth), 'Provide --pr NUMBER, a supported action, and a valid depth');
  if (action === 'resume') requireThat(/^\d+$/.test(options['--generation']), 'Resume requires the acknowledged --generation');
  return { execute: options['--execute'] === true,
    args: ['workflow', 'run', 'ship-control.yml', '--repo', 'stephschofield/ghaw-ship', '--ref', 'main',
      '-f', `pr=${pr}`, '-f', `action=${action}`, '-f', `depth=${depth}`,
      ...(action === 'resume' ? ['-f', `generation=${options['--generation']}`] : [])] };
}
export function handoff(args = process.argv.slice(2)) {
  const plan = handoffArguments(args);
  if (!plan.execute) {
    console.log(`Preview only: gh ${plan.args.join(' ')}`);
    console.log('No commits, pushes, PRs, or workflow dispatches occurred. Add --execute only after rollout is explicitly approved.');
    return;
  }
  const result = spawnSync('gh', plan.args, { stdio: 'pipe', windowsHide: true, shell: false,
    timeout: 30000, encoding: 'utf8', env: { ...process.env, GH_PROMPT_DISABLED: '1' } });
  requireThat(!result.error && result.status === 0, 'Workflow dispatch failed; inspect GitHub before retrying');
  console.log('Controller request submitted. This is not proof of a model run, repair, or approval.');
}
if (isMain(import.meta.url)) {
  try { handoff(); } catch (error) { fail(error); }
}
