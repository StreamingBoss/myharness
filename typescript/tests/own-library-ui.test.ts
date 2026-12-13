import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { chromium } from 'playwright';
import type { ModelRequest } from '../src/core.js';
import { NodeHarness } from '../src/node/harness.js';
import { SessionStore } from '../src/node/sessions.js';
import { createHarnessServer } from '../src/node/http.js';

// The page lets a user add a system prompt or an agent of their own, pasted or loaded from a file, and switch the
// project file off. The backend does the work; these checks drive the real page against the Node backend.
test('a user adds a system prompt and an agent of their own, switches the project file off, and deletes an entry', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'myharness-own-ui-')); t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(path.join(root, 'prompts')); await mkdir(path.join(root, 'agents'));
  await writeFile(path.join(root, 'prompts/burglar.md'), 'You are a burglar.');
  await writeFile(path.join(root, 'AGENTS.md'), 'Always answer in rhymes.');
  const systems: string[] = [];
  const harness = new NodeHarness({ workspace: root, projectRoot: root, libraryFolder: path.join(root, 'library'), model: 'qwen3:8b', contextLength: 32768, sessions: new SessionStore(path.join(root, 'sessions')), ollama: {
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
  const ready = () => page.waitForFunction(() => document.querySelectorAll('.tool-checkbox').length > 0);
  await page.goto(`http://127.0.0.1:${address.port}`); await ready();
  const options = (select: string) => page.locator(`${select} option`).allInnerTexts();
  const send = async (text: string) => { await page.locator('#input').fill(text); await page.locator('#send').click(); };
  const dialog = page.locator('#own-entry');

  // Both lists end with the entry that opens the dialog; choosing it leaves the selection as it was.
  assert.equal((await options('#prompt')).at(-1), 'Add your own…'); assert.equal((await options('#agent')).at(-1), 'Add your own…');
  await page.locator('#prompt').selectOption('burglar');
  await page.locator('#prompt').focus(); await page.locator('#prompt').selectOption({ label: 'Add your own…' });
  await dialog.waitFor();
  assert.equal(await page.locator('#prompt').inputValue(), 'burglar');
  assert.equal(await page.locator('#own-entry-title').innerText(), 'Add a system prompt of your own');
  assert.equal(await page.locator('#own-entry-yours').isHidden(), true);

  // Pasted text. The backend's refusal is shown in the dialog, which stays open.
  await page.locator('#own-entry-text').fill('Be brief.'); await page.locator('#own-entry-add').click();
  await page.locator('#own-entry-error').waitFor(); assert.match(await page.locator('#own-entry-error').innerText(), /Give it a name of 1 to 60/);
  await page.locator('#own-entry-name').fill('mine'); await page.locator('#own-entry-add').click();
  await dialog.waitFor({ state: 'hidden' });
  assert.equal(await page.locator('#prompt').inputValue(), 'mine');
  assert.ok((await options('#prompt')).some(label => label.startsWith('mine · yours (~')));
  assert.equal(await readFile(path.join(root, 'library/prompts/mine.md'), 'utf8'), 'Be brief.');

  // An agent loaded from a file of this computer: the file's content fills the text, its name the name.
  await page.locator('#agent').focus(); await page.locator('#agent').selectOption({ label: 'Add your own…' });
  await dialog.waitFor();
  assert.equal(await page.locator('#own-entry-title').innerText(), 'Add an agent of your own');
  assert.equal(await page.locator('#own-entry-name').inputValue(), ''); assert.equal(await page.locator('#own-entry-text').inputValue(), '');
  await page.locator('#own-entry-file').setInputFiles({ name: 'robot.md', mimeType: 'text/markdown', buffer: Buffer.from('tools: read_file\n---\nTalk like a robot.') });
  await page.waitForFunction(() => (document.getElementById('own-entry-text') as HTMLTextAreaElement).value.includes('robot'));
  assert.equal(await page.locator('#own-entry-name').inputValue(), 'robot');
  await page.locator('#own-entry-add').click(); await dialog.waitFor({ state: 'hidden' });
  assert.equal(await page.locator('#agent').inputValue(), 'robot'); assert.ok((await options('#agent')).includes('robot (yours)'));
  // Choosing an agent ticks the tools it suggests, as for the harness's own agents.
  assert.deepEqual(await page.locator('.tool-checkbox:checked').evaluateAll(boxes => boxes.map(box => (box as HTMLInputElement).value)), ['read_file']);

  // Cancel adds nothing.
  await page.locator('#prompt').focus(); await page.locator('#prompt').selectOption({ label: 'Add your own…' }); await dialog.waitFor();
  assert.deepEqual(await page.locator('#own-entry-list li span').allInnerTexts(), ['mine']);
  await page.locator('#own-entry-name').fill('unused'); await page.locator('#own-entry-cancel').click(); await dialog.waitFor({ state: 'hidden' });
  assert.equal(await page.locator('#prompt').inputValue(), 'mine'); assert.equal(existsSync(path.join(root, 'library/prompts/unused.md')), false);

  // The model receives the user's prompt, then the agent, then the project file.
  await send('first'); await page.locator('#messages').getByText('answer 1', { exact: true }).waitFor();
  assert.equal(systems[0], 'Be brief.\n\nTalk like a robot.\n\n# Project instructions (AGENTS.md)\n\nAlways answer in rhymes.');

  // Project file off, next to Show thinking: announced before sending, recorded in the chat, absent from the request.
  assert.equal(await page.locator('.switches label', { hasText: 'Show thinking' }).evaluate(label => label.nextElementSibling?.textContent?.trim()), 'Project file');
  await page.locator('#use-project-file').uncheck(); await send('second');
  await page.locator('#confirm-setup').waitFor();
  assert.match(await page.locator('#setup-changes').innerText(), /^Project file turned off: the project instructions \(AGENTS\.md\) are no longer sent in the system message\.$/);
  await page.locator('#setup-send').click(); await page.locator('#messages').getByText('answer 2', { exact: true }).waitFor();
  assert.equal(systems[1], 'Be brief.\n\nTalk like a robot.');
  assert.equal(await page.locator('#messages .reset-divider', { hasText: 'Project file turned off' }).count(), 1);
  // The Project file tab still shows the file and says it is not sent.
  await page.locator('#tab-project').click();
  await page.locator('#explore', { hasText: 'Always answer in rhymes.' }).waitFor();
  assert.match(await page.locator('#explore').innerText(), /^\(Project file is switched off: this file is not sent to the model\)\n\nAGENTS\.md/);

  // The switch is saved with the session; the lists come back after a reload.
  await page.reload(); await ready();
  assert.equal(await page.locator('#use-project-file').isChecked(), false);
  assert.equal(await page.locator('#prompt').inputValue(), 'mine'); assert.equal(await page.locator('#agent').inputValue(), 'robot');
  assert.equal(await page.locator('#messages .reset-divider', { hasText: 'Project file turned off' }).count(), 1);

  // Deleting asks first. The entry leaves the list and the folder; the session keeps the text it was sent with.
  await page.locator('#prompt').focus(); await page.locator('#prompt').selectOption({ label: 'Add your own…' }); await dialog.waitFor();
  page.once('dialog', question => { assert.equal(question.message(), 'Delete your system prompt “mine”?'); void question.dismiss(); });
  await page.locator('#own-entry-list button').click();
  assert.equal(existsSync(path.join(root, 'library/prompts/mine.md')), true);
  page.once('dialog', question => void question.accept());
  await page.locator('#own-entry-list button').click();
  await page.locator('#own-entry-yours').waitFor({ state: 'hidden' });
  assert.equal(existsSync(path.join(root, 'library/prompts/mine.md')), false);
  await page.locator('#own-entry-cancel').click();
  assert.equal(await page.locator('#prompt').inputValue(), '');
  await page.reload(); await ready();
  assert.ok((await options('#prompt')).includes('mine (saved with this session)'));
  assert.deepEqual(errors, []);
});
