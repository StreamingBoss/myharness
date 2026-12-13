import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { chromium } from 'playwright';
import { NodeHarness } from '../src/node/harness.js';
import { SessionStore } from '../src/node/sessions.js';
import { createHarnessServer } from '../src/node/http.js';

// The arrow keys bring back earlier messages and commands, and give the draft back after the newest one.
test('Up and Down browse what was typed before, commands included, across a reload', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'myharness-history-ui-')); t.after(() => rm(root, { recursive: true, force: true }));
  const harness = new NodeHarness({ workspace: root, projectRoot: root, model: 'qwen3:8b', contextLength: 32768, sessions: new SessionStore(path.join(root, 'sessions')), ollama: {
    async *streamChat() { yield JSON.stringify({ message: { content: 'ok' }, done: true }); }, async request() { return {}; },
  } });
  await harness.initialize(); t.after(() => harness.close());
  const server = createHarnessServer(harness); await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve)); t.after(() => server.close());
  const address = server.address(); assert.ok(address && typeof address !== 'string');
  const browser = await chromium.launch({ executablePath: process.env.MYHARNESS_TEST_CHROMIUM ?? chromium.executablePath(), headless: true, args: ['--no-sandbox'] }); t.after(() => browser.close());
  const page = await browser.newPage(); const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
  await page.goto(`http://127.0.0.1:${address.port}`); await page.waitForFunction(() => document.querySelectorAll('.tool-checkbox').length > 0);
  const input = page.locator('#input');
  const value = () => input.inputValue();
  const send = async (text: string) => { await input.fill(text); await input.press('Enter'); await page.waitForFunction(() => (document.querySelector('#stop') as HTMLButtonElement).hidden); };
  await input.press('ArrowUp'); assert.equal(await value(), '');
  await send('first'); await send('/model qwen'); await send('two\nlines'); await send('two\nlines');

  await input.fill('draft'); await input.press('Home');
  await input.press('ArrowUp'); assert.equal(await value(), 'two\nlines');
  await input.press('ArrowUp'); assert.equal(await value(), '/model qwen');
  await input.press('ArrowUp'); assert.equal(await value(), 'first');
  await input.press('ArrowUp'); assert.equal(await value(), 'first');
  await input.press('ArrowDown'); assert.equal(await value(), '/model qwen');
  await input.press('ArrowDown'); await input.press('ArrowDown'); assert.equal(await value(), 'draft');

  // Inside a text, and in an edited entry, the arrows keep moving the cursor.
  await input.fill('a\nb'); await input.press('ArrowUp'); assert.equal(await value(), 'a\nb');
  await input.fill(''); await input.press('ArrowUp'); await input.press('End'); await input.pressSequentially('!');
  await input.press('ArrowUp'); await input.press('ArrowDown'); assert.equal(await value(), 'two\nlines!');

  await page.reload(); await page.waitForFunction(() => document.querySelectorAll('.tool-checkbox').length > 0);
  await input.press('ArrowUp'); assert.equal(await value(), 'two\nlines');
  assert.deepEqual(errors, []);
});
