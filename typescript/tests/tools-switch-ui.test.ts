import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { chromium } from 'playwright';
import { NodeHarness } from '../src/node/harness.js';
import { SessionStore } from '../src/node/sessions.js';
import { createHarnessServer } from '../src/node/http.js';

// A model or context change redraws the page from the backend's state, and New conversation carries the choices over:
// a Tools switch that was off must stay off.
test('the Tools switch stays off after a model change and in a new conversation', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'myharness-tools-ui-')); t.after(() => rm(root, { recursive: true, force: true }));
  const harness = new NodeHarness({ workspace: root, projectRoot: root, model: 'qwen3:8b', contextLength: 32768, sessions: new SessionStore(path.join(root, 'sessions')), ollama: {
    async *streamChat() { yield JSON.stringify({ message: { content: 'ok' }, done: true }); }, async request() { return {}; },
  } });
  await harness.initialize(); t.after(() => harness.close());
  const server = createHarnessServer(harness); await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve)); t.after(() => server.close());
  const address = server.address(); assert.ok(address && typeof address !== 'string');
  const browser = await chromium.launch({ executablePath: process.env.MYHARNESS_TEST_CHROMIUM ?? chromium.executablePath(), headless: true, args: ['--no-sandbox'] }); t.after(() => browser.close());
  const page = await browser.newPage(); const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
  const ready = () => page.waitForFunction(() => document.querySelectorAll('.tool-checkbox').length > 0);
  await page.goto(`http://127.0.0.1:${address.port}`); await ready();
  const state = () => page.evaluate(() => ({
    on: (document.getElementById('use-tools') as HTMLInputElement).checked,
    enabled: [...document.querySelectorAll<HTMLInputElement>('.tool-checkbox')].filter(box => !box.disabled).length,
  }));

  await page.locator('#use-tools').uncheck();
  // What a model change does: the page is drawn again from the backend's state.
  await page.evaluate(async () => window.dispatchEvent(new CustomEvent('myharness:state', { detail: await (await fetch('/bootstrap')).json() })));
  assert.deepEqual(await state(), { on: false, enabled: 0 });

  const before = harness.activeSessionRecord().id;
  await page.locator('#input').fill('hello'); await page.locator('#send').click();
  await page.locator('#messages').getByText('ok', { exact: true }).waitFor();
  await page.locator('#clear').click(); await page.locator('#clear-yes').click();
  await page.waitForFunction(() => !document.querySelector('#messages')!.textContent!.includes('hello'));
  await ready();
  assert.notEqual(harness.activeSessionRecord().id, before);
  assert.deepEqual(await state(), { on: false, enabled: 0 });
  assert.deepEqual(errors, []);
});
