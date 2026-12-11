import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { chromium } from 'playwright';
import type { ModelRequest } from '../src/core.js';
import { NodeHarness } from '../src/node/harness.js';
import { SessionStore } from '../src/node/sessions.js';
import { createHarnessServer } from '../src/node/http.js';

// The system prompt can change in the middle of a conversation: the user acknowledges the change once, before sending,
// and the chat keeps a divider that says what changed.
test('a system prompt changed mid-conversation is confirmed before sending and shown in the chat', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'myharness-setup-ui-')); t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(path.join(root, 'prompts'));
  await writeFile(path.join(root, 'prompts/burglar.md'), 'You are a burglar.');
  await writeFile(path.join(root, 'prompts/policeman.md'), 'You are a policeman.');
  const systems: string[] = [];
  const harness = new NodeHarness({ workspace: root, projectRoot: root, model: 'qwen3:8b', contextLength: 32768, sessions: new SessionStore(path.join(root, 'sessions')), ollama: {
    async *streamChat(payload: ModelRequest) {
      systems.push(payload.messages[0]!.content);
      yield JSON.stringify({ message: { content: 'answer ' + systems.length }, done: true });
    }, async request() { return {}; },
  } });
  await harness.initialize(); t.after(() => harness.close());
  const server = createHarnessServer(harness); await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve)); t.after(() => server.close());
  const address = server.address(); assert.ok(address && typeof address !== 'string');
  const browser = await chromium.launch({ executablePath: process.env.MYHARNESS_TEST_CHROMIUM ?? chromium.executablePath(), headless: true, args: ['--no-sandbox'] }); t.after(() => browser.close());
  const page = await browser.newPage(); const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
  await page.goto(`http://127.0.0.1:${address.port}`); await page.waitForFunction(() => document.querySelectorAll('.tool-checkbox').length > 0);
  assert.match(await page.locator('#harness-version').innerText(), /^v\d+\.\d+\.\d+$/);
  const choose = async (prompt: string) => {
    await page.locator('#open-settings').click(); await page.locator('#prompt').selectOption(prompt); await page.keyboard.press('Escape');
  };
  const send = async (text: string) => { await page.locator('#input').fill(text); await page.locator('#send').click(); };

  await choose('burglar'); await send('first');
  await page.locator('#messages').getByText('answer 1', { exact: true }).waitFor();
  assert.equal(await page.locator('#confirm-setup').isHidden(), true);

  // The prompt stays selectable during the conversation. Cancel keeps the message in the box and sends nothing.
  await choose('policeman'); await send('second');
  await page.locator('#confirm-setup').waitFor();
  assert.match(await page.locator('#setup-changes').innerText(), /^System prompt: burglar → policeman\. Earlier answers followed the old instructions/);
  await page.locator('#setup-cancel').click();
  assert.equal(await page.locator('#confirm-setup').isHidden(), true); assert.equal(await page.locator('#input').inputValue(), 'second');
  assert.equal(systems.length, 1);

  // Send anyway: the message goes with the new prompt, after a divider recording the change.
  await page.locator('#send').click(); await page.locator('#setup-send').click();
  await page.locator('#messages').getByText('answer 2', { exact: true }).waitFor();
  assert.deepEqual(systems, ['You are a burglar.', 'You are a policeman.']);
  const divider = page.locator('#messages .reset-divider', { hasText: 'System prompt: burglar → policeman' });
  assert.equal(await divider.count(), 1);
  // The change goes with the message it was sent with: its line comes just before that message.
  assert.equal(await divider.evaluate(element => element.nextElementSibling?.textContent), 'second');
  assert.equal(await page.locator('#messages .reset-divider', { hasText: /^— system prompt: / }).count(), 0);
  // A saved session shows the same divider, and the selection is the prompt of the last message.
  await page.reload(); await page.waitForFunction(() => document.querySelectorAll('.tool-checkbox').length > 0);
  assert.equal(await divider.count(), 1); assert.equal(await divider.evaluate(element => element.nextElementSibling?.textContent), 'second');
  assert.equal(await page.locator('#prompt').inputValue(), 'policeman');
  assert.deepEqual(errors, []);
});
