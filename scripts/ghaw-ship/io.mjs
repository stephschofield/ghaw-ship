import { readFile, writeFile, mkdir, lstat } from 'node:fs/promises';
import { resolve, dirname } from 'node:path';
import { pathToFileURL } from 'node:url';
import { requireThat } from './core.mjs';

export async function readJson(path, limit = 1200000) {
  const stat = await lstat(path);
  requireThat(stat.isFile() && !stat.isSymbolicLink() && stat.size <= limit, 'Input must be a bounded regular JSON file');
  return JSON.parse(await readFile(path, 'utf8'));
}
export async function writeJson(path, value) {
  await mkdir(dirname(resolve(path)), { recursive: true });
  await writeFile(path, `${JSON.stringify(value, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
}
export async function output(name, value) {
  requireThat(/^[a-z_]+$/.test(name) && !/[\r\n]/.test(String(value)), 'Invalid Actions output');
  if (process.env.GITHUB_OUTPUT) await writeFile(process.env.GITHUB_OUTPUT, `${name}=${value}\n`, { flag: 'a' });
}
export async function summary(message) {
  if (process.env.GITHUB_STEP_SUMMARY) await writeFile(process.env.GITHUB_STEP_SUMMARY, `${message}\n`, { flag: 'a' });
}
export function isMain(url) {
  return process.argv[1] && url === pathToFileURL(resolve(process.argv[1])).href;
}
export function fail(error) {
  // Avoid printing request bodies, tokens, external log text, or stack-local data.
  console.error(`ghaw-ship stopped: ${String(error.message).slice(0, 300)}`);
  process.exitCode = 1;
}
