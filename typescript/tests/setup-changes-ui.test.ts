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
    await page.locator('#prompt').selectOption(prompt);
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

// "none" is a choice like any other: a redraw of the page (after a model or context change) or a reload keeps it, and
// keeps Memory off, instead of bringing back the default system prompt and agent.
test('a system prompt and agent set to none stay none after a redraw and a reload, with Memory off', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'myharness-setup-none-')); t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(path.join(root, 'prompts')); await mkdir(path.join(root, 'agents'));
  await writeFile(path.join(root, 'prompts/anthropic-claude-opus-4.6-no-tools.md'), 'Default prompt.');
  await writeFile(path.join(root, 'agents/pirate.md'), await (await import('node:fs/promises')).readFile('agents/pirate.md', 'utf8'));
  const systems: string[] = [];
  const harness = new NodeHarness({ workspace: root, projectRoot: root, model: 'qwen3:8b', contextLength: 32768, sessions: new SessionStore(path.join(root, 'sessions')), ollama: {
    async *streamChat(payload: ModelRequest) {
      systems.push(payload.messages[0]?.role === 'system' ? payload.messages[0].content : '');
      yield JSON.stringify({ message: { content: 'answer ' + systems.length }, done: true });
    }, async request() { return {}; },
  } });
  await harness.initialize(); t.after(() => harness.close());
  const server = createHarnessServer(harness); await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve)); t.after(() => server.close());
  const address = server.address(); assert.ok(address && typeof address !== 'string');
  const browser = await chromium.launch({ executablePath: process.env.MYHARNESS_TEST_CHROMIUM ?? chromium.executablePath(), headless: true, args: ['--no-sandbox'] }); t.after(() => browser.close());
  const page = await browser.newPage(); const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
  const ready = () => page.waitForFunction(() => document.querySelectorAll('.tool-checkbox').length > 0);
  const choices = () => page.evaluate(() => [(document.getElementById('prompt') as HTMLSelectElement).value, (document.getElementById('agent') as HTMLSelectElement).value, (document.getElementById('use-memory') as HTMLInputElement).checked]);
  await page.goto(`http://127.0.0.1:${address.port}`); await ready();
  assert.deepEqual(await choices(), ['anthropic-claude-opus-4.6-no-tools', 'pirate', true]);
  await page.locator('#prompt').selectOption(''); await page.locator('#agent').selectOption(''); await page.locator('#use-memory').click();
  // A context change redraws the page from the backend, as a model change does.
  const redrawn = page.waitForResponse(response => response.url().endsWith('/bootstrap'));
  await page.locator('#context-limit').evaluate((slider: HTMLInputElement) => { slider.value = String(Number(slider.value) - 1); slider.dispatchEvent(new Event('change')); });
  await redrawn; await page.waitForTimeout(100);
  assert.deepEqual(await choices(), ['', '', false]);
  await page.locator('#input').fill('first'); await page.locator('#send').click();
  await page.locator('#messages').getByText('answer 1', { exact: true }).waitFor();
  assert.deepEqual(systems, ['']);
  await page.reload(); await ready();
  assert.deepEqual(await choices(), ['', '', false]);
  assert.deepEqual(errors, []);
});

// /clear starts over in the same session: memory and panels are emptied, the saved session keeps what came before and a
// reload shows the conversation from /clear on. New conversation opens another session with the same choices.
test('/clear empties the conversation but keeps its history saved, and New conversation keeps the choices', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'myharness-clear-')); t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(path.join(root, 'agents'));
  await writeFile(path.join(root, 'agents/pirate.md'), 'You are a pirate.');
  const sent: number[] = [];
  const harness = new NodeHarness({ workspace: root, projectRoot: root, model: 'qwen3:8b', contextLength: 32768, sessions: new SessionStore(path.join(root, 'sessions')), ollama: {
    async *streamChat(payload: ModelRequest) {
      sent.push(payload.messages.filter(message => message.role === 'user').length);
      yield JSON.stringify({ message: { content: 'answer ' + sent.length }, done: true });
    }, async request() { return {}; },
  } });
  await harness.initialize(); t.after(() => harness.close());
  const server = createHarnessServer(harness); await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve)); t.after(() => server.close());
  const address = server.address(); assert.ok(address && typeof address !== 'string');
  const browser = await chromium.launch({ executablePath: process.env.MYHARNESS_TEST_CHROMIUM ?? chromium.executablePath(), headless: true, args: ['--no-sandbox'] }); t.after(() => browser.close());
  const page = await browser.newPage(); const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
  const ready = () => page.waitForFunction(() => document.querySelectorAll('.tool-checkbox').length > 0);
  const send = async (text: string) => { await page.locator('#input').fill(text); await page.locator('#send').click(); };
  await page.goto(`http://127.0.0.1:${address.port}`); await ready();
  await page.locator('#agent').selectOption('');
  await send('first'); await page.locator('#messages').getByText('answer 1', { exact: true }).waitFor();
  const id = harness.activeSessionRecord().id;

  await send('/clear'); await page.locator('#messages .reset-divider', { hasText: '— conversation cleared —' }).waitFor();
  assert.equal(await page.locator('#messages').innerText(), '— conversation cleared —');
  assert.equal(harness.activeSessionRecord().id, id); assert.equal(harness.memoryText(), '[]');
  // The next message starts from an empty memory; the saved session still holds the first one.
  await send('second'); await page.locator('#messages').getByText('answer 2', { exact: true }).waitFor();
  assert.deepEqual(sent, [1, 1]);
  const events = harness.activeSessionRecord().events;
  assert.deepEqual(events.filter(event => event.type === 'chat_user').map(event => event.content), ['first', 'second']);
  assert.ok(events.some(event => event.type === 'reset' && event.reason === 'conversation cleared'));
  await page.reload(); await ready();
  assert.match(await page.locator('#messages').innerText(), /^— conversation cleared —\nsecond\n/);

  // New conversation: a new session, the agent still none; the previous one stays in the list.
  assert.equal(await page.locator('#clear').innerText(), 'New conversation');
  await page.locator('#clear').click(); await page.locator('#clear-yes').click();
  await page.waitForFunction(previous => (document.getElementById('session-select') as HTMLSelectElement).value !== previous, id);
  await ready();
  assert.equal(await page.locator('#agent').inputValue(), ''); assert.equal(await page.locator('#messages').innerText(), '');
  assert.equal(await page.locator('#session-select option').count(), 2);
  assert.deepEqual(errors, []);
});
