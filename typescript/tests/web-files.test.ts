import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

type WebFiles = (root?: string, localPath?: string) => Promise<string[]>;
// The script is plain JavaScript run from the repository root.
const script = path.resolve('scripts/web-files.mjs');
const webFiles: WebFiles = (...args) => import(pathToFileURL(script).href).then(module => (module.webFiles as WebFiles)(...args));

test('the publish list leaves out source maps and README.txt, includes sub-folders and puts index.html last', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'myharness-web-')); t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(path.join(root, 'static'), { recursive: true }); await mkdir(path.join(root, 'recorded', 'en'), { recursive: true });
  for (const file of ['index.html', 'app.js', 'app.js.map', 'README.txt', 'static/app.css', 'static/app.css.map', 'recorded/en/1-memory.json']) await writeFile(path.join(root, file), 'content');
  assert.deepEqual(await webFiles(root, '/nowhere/local'), ['app.js', 'recorded/en/1-memory.json', 'static/app.css', 'index.html']);
});

test('the publish list stops when a published file names the local path, but not when only a source map does', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'myharness-web-')); t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(path.join(root, 'index.html'), 'page'); await writeFile(path.join(root, 'app.js.map'), '{"sources":["/home/me/repo/app.ts"]}');
  assert.deepEqual(await webFiles(root, '/home/me/repo'), ['index.html']);
  await writeFile(path.join(root, 'build-manifest.json'), '{"inputs":{"/home/me/repo/scripts/shim.mjs":{}}}');
  await assert.rejects(webFiles(root, '/home/me/repo'), /build-manifest\.json names the local path \/home\/me\/repo/);
});

test('the real build is publishable and the script prints its list', async () => {
  const { stdout } = await promisify(execFile)(process.execPath, [script]);
  const files = stdout.trim().split('\n');
  assert.equal(files.at(-1), 'index.html');
  assert.ok(files.includes('browser-ui.js') && files.includes('static/app.js'));
  assert.equal(files.some(file => file.endsWith('.map') || file === 'README.txt' || file === 'build-manifest.json'), false);
});
