import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, readdir, writeFile, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createServer } from 'node:http';
import test from 'node:test';
import { chromium, type Page } from 'playwright';
import { closePanels, openSessions, openSettings, openTools, openConnect } from './ui-panels.js';
import { DemoModel } from '../src/browser/demo.js';
import type { ModelRequest } from '../src/core.js';
import { FixtureServer } from './mcp-fixture.js';
import { helperFixture } from './helper-fixture.js';
import { real, repository } from './git-helpers.js';

async function staticServer(t: { after(callback: () => unknown): void }) {
  const child = spawn(process.execPath, ['scripts/serve-browser.mjs'], { env: { ...process.env, MYHARNESS_PORT: '0' }, stdio: ['ignore', 'pipe', 'pipe'] });
  t.after(() => { child.kill('SIGTERM'); });
  const base = await new Promise<string>((resolve, reject) => {
    let output = ''; const timer = setTimeout(() => reject(new Error('Static server did not start: ' + output)), 10000);
    child.stdout.on('data', chunk => { output += String(chunk); const match = output.match(/http:\/\/localhost:(\d+)/); if (match) { clearTimeout(timer); resolve('http://127.0.0.1:' + match[1]); } });
    child.once('error', reject); child.once('exit', code => { clearTimeout(timer); reject(new Error('Static server exited: ' + code)); });
  });
  return { base, child };
}
async function send(page: Page, message: string) {
  await page.waitForFunction(() => !(document.querySelector('#send') as HTMLButtonElement).disabled && (document.querySelector('#stop') as HTMLButtonElement).hidden);
  await page.locator('#input').fill(message); await page.locator('#send').click();
}
/** Adds a provider in the connection menu (opened from the badge) and waits until its models are listed. */
async function addProvider(page: Page, provider: string, value: { key?: string; url?: string } = {}) {
  await openConnect(page); await page.locator('#connect-provider').selectOption(provider);
  if (value.url) await page.locator(provider === 'ollama' ? '#connect-ollama-url' : '#connect-custom-url').fill(value.url);
  if (value.key) await page.locator('#connect-api-key').fill(value.key);
  await page.locator('#connect-add-key').click();
  await page.waitForFunction(name => document.querySelector(`#connect-model option[value^="${name} "]`), provider);
}
/** Connects a listed model ("provider id") from the menu. */
async function connectModel(page: Page, value: string) {
  await openConnect(page); await page.locator('#connect-model').selectOption(value); await page.locator('#connect-go').click();
  await page.locator('#connect-card').waitFor({ state: 'hidden' });
}
/** Connects an Ollama server at this address through the connection menu. */
async function connectOllama(page: Page, url: string) {
  await addProvider(page, 'ollama', { url });
  await connectModel(page, await page.locator('#connect-model option[value^="ollama "]').first().getAttribute('value') as string);
}
/** The settings entries of this page's database, as JSON. */
async function settingsDump(page: Page, database: string) {
  return page.evaluate(async name => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => { const request = indexedDB.open(name); request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error); });
    const dump = await new Promise(resolve => { const request = db.transaction('settings').objectStore('settings').getAll(); request.onsuccess = () => resolve(request.result); });
    db.close(); return JSON.stringify(dump);
  }, database);
}
async function ready(page: Page) { await page.waitForFunction(() => document.querySelectorAll('.tool-checkbox').length === 12); }

test('browser MCP edits and imports print their storage location and saved content in the static server terminal', async t => {
  const { base, child } = await staticServer(t);
  let output = '';
  child.stdout.on('data', chunk => { output += String(chunk); });
  const browser = await chromium.launch({ headless: true }); t.after(() => browser.close());
  const page = await browser.newPage();
  await page.goto(base + '/?database=mcp-terminal-debug');
  await ready(page);
  await page.locator('#explore-view').selectOption('mcp');
  await page.waitForFunction(() => (document.querySelector('#mcp-config-text') as HTMLTextAreaElement).value.includes('mcpServers'));
  const config = { mcpServers: { github: { disabled: true, url: 'https://example.test/mcp', headers: { Authorization: 'Bearer terminal-debug' } } } };
  await page.locator('#mcp-config-text').fill(JSON.stringify(config));
  await page.locator('#mcp-config-save').click();
  await page.waitForFunction(() => !(document.querySelector('#mcp-config-save') as HTMLButtonElement).disabled);
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('No saved MCP config was printed: ' + output)), 5000);
    const check = () => { if (output.includes('Bearer terminal-debug')) { clearTimeout(timer); resolve(); } };
    child.stdout.on('data', check); check();
  });
  assert.match(output, /IndexedDB mcp-terminal-debug \/ settings \/ mcp-config/);
  assert.match(output, /MCP configuration content:/);
  const imported = { mcpServers: { github: { disabled: true, headers: { Authorization: 'Bearer imported-debug' } } } };
  assert.equal(await page.locator('#mcp-config-editor #browser-mcp-config-picker').isVisible(), true);
  await page.locator('#browser-mcp-config').setInputFiles({ name: 'mcp.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(imported)) });
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('No imported MCP config was printed: ' + output)), 5000);
    const check = () => { if (output.includes('Bearer imported-debug')) { clearTimeout(timer); resolve(); } };
    child.stdout.on('data', check); check();
  });
  assert.match(await page.locator('#mcp-config-source').innerText(), /browser storage/);
});

test('first visit: the connect card reaches Ollama or explains how to allow this page, accepts an API key, and never saves the key', async t => {
  const { base } = await staticServer(t);
  const browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] }); t.after(() => browser.close());
  const context = await browser.newContext(), page = await context.newPage(), errors: string[] = [], local: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await context.route('http://localhost:11434/**', route => { local.push(route.request().url()); return route.abort(); });
  await page.goto(base + '/?database=connect-ollama'); await ready(page);
  const card = page.locator('#connect-card');
  // Nothing opens by itself: the red badge is the way in, and the menu opens under it with nothing listed yet.
  assert.equal(await card.isVisible(), false); assert.equal(await page.locator('#model-chip.disconnected').count(), 1); assert.equal(await page.locator('#model-chip').getAttribute('aria-expanded'), 'false');
  await openConnect(page); assert.equal(await page.locator('#model-chip').getAttribute('aria-expanded'), 'true');
  assert.equal(await card.isVisible(), true); assert.equal(await page.locator('#connect-models').isVisible(), false); assert.equal(await page.locator('#connect-saved').isVisible(), false);
  assert.deepEqual(local, []);
  // Ollama is not reachable: the menu explains the one step it cannot do for the user, with this page's origin filled in.
  await page.locator('#connect-provider').selectOption('ollama'); assert.equal(await page.locator('#connect-api-key').isVisible(), false);
  await page.locator('#connect-add-key').click(); await page.locator('#connect-ollama-help').waitFor();
  assert.equal(await page.locator('#connect-ollama-command').innerText(), `OLLAMA_ORIGINS=${base} ollama serve`);
  assert.equal(await page.locator('#connect-ollama-command-windows').innerText(), `$env:OLLAMA_ORIGINS="${base}"; ollama serve`);
  assert.equal(await page.locator('#model-name').innerText(), 'no model connected');
  assert.equal(await page.locator('#connect-models').isVisible(), false); assert.deepEqual(local, ['http://localhost:11434/api/tags']);
  await context.unroute('http://localhost:11434/**');
  await context.route('http://localhost:11434/api/tags', route => route.fulfill({ json: { models: [{ name: 'qwen3:8b' }] } }));
  await context.route('http://localhost:11434/api/show', route => route.fulfill({ json: { template: 'Test', model_info: { 'general.architecture': 'qwen3', 'qwen3.context_length': 4096 } } }));
  await page.locator('#connect-add-key').click(); await page.locator('#connect-models').waitFor();
  assert.equal(await page.locator('#connect-ollama-help').isVisible(), false); assert.equal(await page.locator('#connect-model').inputValue(), 'ollama qwen3:8b');
  await page.locator('#connect-go').click();
  await card.waitFor({ state: 'hidden' });
  assert.equal(await page.locator('#model-name').innerText(), 'Ollama · qwen3:8b'); assert.equal(await page.locator('#model-chip.disconnected').count(), 0);
  // The choice is remembered: a returning visitor goes straight to the harness, and Ollama, which has no key, stays listed.
  await page.reload(); await ready(page); assert.equal(await card.isVisible(), false);
  await openConnect(page); assert.deepEqual(await page.locator('#connect-keys li .connect-name').allInnerTexts(), ['Ollama']);

  // Two hosted providers. Remember keys is off: the keys stay in this page only, never in sessions, settings or the address.
  const keyed = await context.newPage(); keyed.on('pageerror', error => errors.push(error.message));
  await context.route('https://api.anthropic.com/v1/models*', route => route.fulfill({ json: { data: [{ id: 'claude-fable-5-2', display_name: 'Claude Fable 5.2' }, { id: 'claude-haiku-5-5', display_name: 'Claude Haiku 5.5' }] } }));
  await context.route('https://api.anthropic.com/v1/models/*', route => route.fulfill({ json: { id: 'claude-fable-5-2' } }));
  await context.route('https://openrouter.ai/api/v1/models?*', route => route.fulfill({ json: { data: [{ id: 'anthropic/claude-fable-5-2', name: 'Anthropic: Claude Fable 5.2' }, { id: 'openai/gpt-5.5', name: 'OpenAI: GPT 5.5' }] } }));
  await context.route('https://openrouter.ai/api/v1/key', route => route.fulfill({ json: {} }));
  await context.route('https://openrouter.ai/api/v1/models/*/*/endpoints', route => route.fulfill({ json: {} }));
  await keyed.goto(base + '/?database=connect-key'); await ready(keyed);
  await openConnect(keyed); await keyed.locator('#connect-provider').selectOption('anthropic');
  await keyed.locator('#connect-add-key').click(); assert.equal(await keyed.locator('#connect-status').innerText(), 'Paste your API key first.');
  await addProvider(keyed, 'anthropic', { key: 'sk-ant-PRIVATE-TEST-0001' }); await addProvider(keyed, 'openrouter', { key: 'sk-or-PRIVATE-TEST-0002' });
  assert.equal(await keyed.locator('#connect-api-key').inputValue(), '');
  assert.deepEqual(await keyed.locator('#connect-keys .connect-name').allInnerTexts(), ['Anthropic', 'OpenRouter']);
  assert.deepEqual(await keyed.locator('#connect-keys code').allInnerTexts(), ['sk-…0001', 'sk-…0002']);
  // The list is grouped by provider and filtered by name; a hidden provider stays hidden after a reload.
  const values = () => keyed.locator('#connect-model option').evaluateAll(options => options.map(option => (option as HTMLOptionElement).value));
  assert.deepEqual(await keyed.locator('#connect-model optgroup').evaluateAll(groups => groups.map(group => (group as HTMLOptGroupElement).label)), ['Anthropic', 'OpenRouter']);
  await keyed.locator('#connect-filter').fill('5.5'); assert.deepEqual(await values(), ['anthropic claude-haiku-5-5', 'openrouter openai/gpt-5.5']);
  await keyed.locator('#connect-filter').fill('');
  await keyed.locator('#connect-shown-providers label', { hasText: 'Anthropic' }).locator('input').uncheck();
  await keyed.waitForFunction(() => !document.querySelector('#connect-model option[value^="anthropic "]'));
  await connectModel(keyed, 'openrouter openai/gpt-5.5'); assert.equal(await keyed.locator('#model-name').innerText(), 'OpenRouter · openai/gpt-5.5');
  assert.doesNotMatch(await settingsDump(keyed, 'connect-key') + JSON.stringify(await keyed.evaluate(() => ({ ...localStorage }))) + keyed.url(), /PRIVATE/);
  // /model in the chat: the first provider in the order that lists the name, unless a provider is named after a colon.
  await send(keyed, '/model fable'); await keyed.getByText('— Model: Anthropic · claude-fable-5-2 —', { exact: true }).waitFor();
  assert.equal(await keyed.locator('#model-name').innerText(), 'Anthropic · claude-fable-5-2');
  await send(keyed, '/model fable:openrouter'); await keyed.getByText('— Model: OpenRouter · anthropic/claude-fable-5-2 —', { exact: true }).waitFor();
  await send(keyed, '/model 5.5'); await keyed.getByText(/Several models match “5\.5”: claude-haiku-5-5:anthropic, openai\/gpt-5\.5:openrouter/).waitFor();
  await send(keyed, '/model nothing'); await keyed.getByText(/No added provider lists a model named “nothing”/).waitFor();
  await send(keyed, '/model'); await keyed.getByText(/— Model: OpenRouter · anthropic\/claude-fable-5-2\. Write \/model name/).waitFor();
  assert.equal(await keyed.locator('.msg.user').count(), 0);
  // Reordering: OpenRouter first, so /model fable now picks it.
  await openConnect(keyed); await keyed.getByRole('button', { name: 'Move OpenRouter up' }).click();
  await keyed.waitForFunction(() => document.querySelector('#connect-keys li .connect-name')?.textContent === 'OpenRouter');
  await keyed.keyboard.press('Escape');
  await send(keyed, '/model claude-fable-5-2'); await keyed.getByText('— Model: OpenRouter · anthropic/claude-fable-5-2 —', { exact: true }).last().waitFor();
  // After a reload without Remember keys, the keys are gone: the badge turns red, and the menu says why.
  await keyed.reload(); await ready(keyed);
  assert.equal(await keyed.locator('#connect-card').isVisible(), false); assert.equal(await keyed.locator('#model-chip.disconnected').count(), 1);
  await openConnect(keyed); assert.equal(await keyed.locator('#connect-provider').inputValue(), 'openrouter');
  assert.match(await keyed.locator('#connect-status').innerText(), /used an API key/); assert.equal(await keyed.locator('#connect-saved').isVisible(), false);
  // Close, Escape and a click outside all close the menu.
  await keyed.locator('#connect-dismiss').click(); assert.equal(await keyed.locator('#connect-card').isVisible(), false);
  await openConnect(keyed); await keyed.keyboard.press('Escape'); assert.equal(await keyed.locator('#connect-card').isVisible(), false);
  await openConnect(keyed); await keyed.locator('#messages').click({ position: { x: 5, y: 5 } }); assert.equal(await keyed.locator('#connect-card').isVisible(), false);
  await openConnect(keyed); await keyed.locator('#model-chip').click(); assert.equal(await keyed.locator('#connect-card').isVisible(), false);
  // Remember keys: the keys are kept in this browser and the last model reconnects on the next visit.
  await openConnect(keyed); await keyed.locator('#connect-remember').check();
  await addProvider(keyed, 'anthropic', { key: 'sk-ant-PRIVATE-TEST-0001' }); await addProvider(keyed, 'openrouter', { key: 'sk-or-PRIVATE-TEST-0002' });
  await connectModel(keyed, 'anthropic claude-haiku-5-5');
  await keyed.reload(); await ready(keyed);
  assert.equal(await keyed.locator('#model-name').innerText(), 'Anthropic · claude-haiku-5-5'); assert.equal(await keyed.locator('#model-chip.disconnected').count(), 0);
  await openConnect(keyed); assert.equal(await keyed.locator('#connect-remember').isChecked(), true);
  assert.deepEqual(await keyed.locator('#connect-keys code').allInnerTexts(), ['sk-…0001', 'sk-…0002']);
  // One key forgotten, then all of them; switching Remember keys off deletes what is stored.
  await keyed.getByRole('button', { name: 'Forget the OpenRouter key' }).click(); await keyed.waitForFunction(() => document.querySelectorAll('#connect-keys li').length === 1);
  assert.doesNotMatch(await settingsDump(keyed, 'connect-key'), /sk-or-PRIVATE/); assert.match(await settingsDump(keyed, 'connect-key'), /sk-ant-PRIVATE/);
  await keyed.locator('#connect-remember').uncheck(); await keyed.waitForFunction(() => !(document.querySelector('#connect-remember') as HTMLInputElement).checked);
  await keyed.waitForTimeout(100); assert.doesNotMatch(await settingsDump(keyed, 'connect-key'), /PRIVATE/);
  await keyed.locator('#connect-forget-all').click(); await keyed.locator('#connect-saved').waitFor({ state: 'hidden' }); await keyed.locator('#model-chip.disconnected').waitFor();
  assert.deepEqual(errors, []);
});

test('token viewer: one click connects the tokenizer helper, token pieces appear, and later visits reconnect without a click', async t => {
  const { base } = await staticServer(t);
  const model = new DemoModel();
  const ollama = createServer(async (request, response) => {
    response.setHeader('access-control-allow-origin', base); response.setHeader('access-control-allow-headers', 'content-type');
    if (request.method === 'OPTIONS') { response.end(); return; }
    if (request.url === '/api/tags') { response.setHeader('content-type', 'application/json'); response.end(JSON.stringify({ models: [{ name: 'small:4b' }] })); return; }
    let body = ''; for await (const chunk of request) body += String(chunk);
    if (request.url === '/api/show') { response.setHeader('content-type', 'application/json'); response.end(JSON.stringify({ template: 'Test model', model_info: { 'general.architecture': 'qwen3', 'qwen3.context_length': 4096 } })); return; }
    const chat = JSON.parse(body) as ModelRequest & { _debug_render_only?: boolean };
    // Token inspection asks Ollama to render the saved request without generating.
    if (chat._debug_render_only) { response.setHeader('content-type', 'application/json'); response.end(JSON.stringify({ _debug_info: { rendered_template: '<|im_start|>user\nRemember 42<|im_end|>' } })); return; }
    response.setHeader('content-type', 'application/x-ndjson');
    for await (const chunk of model.streamChat(chat)) response.write(chunk + '\n');
    response.end();
  });
  await new Promise<void>(resolve => ollama.listen(0, '127.0.0.1', resolve)); t.after(() => ollama.close());
  const modelURL = `http://127.0.0.1:${(ollama.address() as { port: number }).port}`;
  // The helper's protocol over real loopback HTTP with the page's origin allowed. The page renders the prompt with
  // Ollama itself (the scripted server above does not render, so a route below does); the helper only splits it.
  const text = (value: string) => [...new TextEncoder().encode(value)];
  const helper = await helperFixture({ origins: [base], ollamaUrl: modelURL, tokens: (model, content) => model !== 'small:4b' || !content.includes('Remember 42') ? undefined : { identity: 'fixture vocabulary',
    tokens: [{ id: 151644, bytes: text('<|im_start|>') }, { id: 872, bytes: text('user') }, { id: 198, bytes: text('\n') }, { id: 28590, bytes: text('Remember') }, { id: 220, bytes: text(' ') }, { id: 2983, bytes: text('42') }, { id: 151645, bytes: text('<|im_end|>') }] } });
  t.after(() => helper.close());
  const helperURL = helper.base;
  const browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] }); t.after(() => browser.close());
  const context = await browser.newContext(), page = await context.newPage(), errors: string[] = []; let helperRequests = 0;
  page.on('pageerror', error => errors.push(error.message));
  await context.route('http://localhost:11434/**', route => route.abort());
  // The page uses the helper's fixed default address; the test helper listens on a free port instead.
  await context.route('http://127.0.0.1:5002/**', route => { helperRequests++; return route.continue({ url: route.request().url().replace('http://127.0.0.1:5002', helperURL) }); });
  await page.goto(base + '/?database=token-helper'); await ready(page);
  // Ollama at another address is connected from the card.
  await connectOllama(page, modelURL);
  await send(page, 'Remember 42'); await page.getByText('Received: 42.', { exact: false }).first().waitFor();
  const idle = () => page.waitForFunction(() => !(document.querySelector('#send') as HTMLButtonElement).disabled && (document.querySelector('#stop') as HTMLButtonElement).hidden);
  const inspect = async () => { await page.waitForFunction(() => !(document.querySelector('#token-inspect') as HTMLButtonElement).disabled); await page.locator('#token-inspect').click(); await idle(); };
  await idle(); await page.locator('#explore-view').selectOption('tokens');
  // Without the helper there are no token pieces, and the optional panel offers them without a pairing code.
  await inspect(); await page.getByText('No token pieces to show for this request.', { exact: true }).waitFor();
  assert.equal(await page.locator('.token-chip').count(), 0); assert.equal(helperRequests, 0);
  assert.equal(await page.locator('#token-helper').isVisible(), true); assert.equal(await page.locator('#token-helper-connect').isVisible(), false);
  await page.locator('#token-helper-setup > summary').click();
  assert.equal(await page.locator('#token-helper-command').innerText(), `./token-helper --origin ${base}`);
  assert.equal(await page.locator('#token-helper input').count(), 0);
  await page.locator('#token-helper-connect').click();
  await page.getByText('Tokenizer helper connected.', { exact: false }).waitFor();
  assert.equal(await page.locator('#token-helper-setup').isVisible(), false); assert.equal(await page.locator('#token-helper-forget').isVisible(), true);
  await inspect(); await page.locator('.token-chip').first().waitFor();
  assert.deepEqual(await page.locator('.token-chip').allInnerTexts(), ['<|im_start|>', 'user', '↵', 'Remember', '·', '42', '<|im_end|>']);
  assert.match(await page.locator('#token-about').innerText(), /fixture vocabulary/);
  // A later visit: nothing is contacted until the token view opens, then the helper reconnects by itself.
  await page.reload(); await ready(page); helperRequests = 0;
  assert.equal(await page.locator('#connect-card').isVisible(), false);
  await page.locator('#explore-view').selectOption('memory'); assert.equal(helperRequests, 0);
  await page.locator('#explore-view').selectOption('tokens');
  await page.getByText('Tokenizer helper connected.', { exact: false }).waitFor(); assert.ok(helperRequests > 0);
  assert.equal(await page.locator('.token-chip').count(), 7);
  // Forget: the page stops reconnecting.
  await page.locator('#token-helper-forget').click(); await page.locator('#token-helper-setup').waitFor();
  assert.equal(await page.locator('#token-helper-forget').isVisible(), false);
  await page.reload(); await ready(page); helperRequests = 0;
  await page.locator('#explore-view').selectOption('tokens'); await page.locator('#token-helper-setup').waitFor();
  await page.locator('#token-request').waitFor(); assert.equal(helperRequests, 0);
  assert.deepEqual(errors, []);
});

test('static browser distribution runs the backend in a Worker, saves sessions/files and works after the server stops', async t => {
  const { base, child } = await staticServer(t);
  assert.equal((await fetch(base + '/chat', { method: 'POST' })).status, 404);
  assert.equal((await fetch(base + '/missing')).status, 404);
  assert.equal((await fetch(base + '/%2e%2e%2fpackage.json')).status, 404);
  assert.match(await (await fetch(base + '/README.txt')).text(), /static files only/);
  assert.equal((await fetch(base + '/backend-worker.js.map')).status, 200);
  assert.equal((await fetch(base + '/build-manifest.json')).status, 404);
  const manifest = JSON.parse(await readFile('dist/browser-build-manifest.json', 'utf8')) as { inputs: Record<string, unknown> };
  assert.equal(Object.keys(manifest.inputs).some(input => input.includes('/src/node/')), false);
  const browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] }); t.after(() => browser.close());
  const page = await browser.newPage(), errors: string[] = [], requests: string[] = [];
  await page.context().route('http://localhost:11434/api/tags', route => route.fulfill({ json: { models: [{ name: 'qwen3:8b' }] } }));
  page.on('pageerror', error => errors.push(error.message)); page.on('request', request => requests.push(request.url()));
  await page.goto(base + '/?database=distribution'); await ready(page);
  assert.equal((await fetch(base + '/guide.html')).status, 404);
  // Nothing contacts a model service until the user asks: no local-network probe on page load.
  assert.equal(await page.locator('#connect-card').isVisible(), false); assert.deepEqual(requests.filter(url => url.includes('11434')), []);
  // The badge is the only place to connect a model: Settings has no model controls.
  assert.equal(await page.locator('#model-name').innerText(), 'no model connected'); assert.equal(await page.locator('#model-chip.disconnected').count(), 1);
  await openSettings(page); assert.equal(await page.locator('#settings-drawer #connect-card, #browser-change-model, #browser-mode-label').count(), 0);
  assert.equal(await page.locator('#settings-drawer select#browser-model-mode, #settings-drawer #browser-api-key').count(), 0);
  assert.match(await page.locator('#browser-workspace-label').innerText(), /virtual workspace/);
  assert.equal(await page.locator('#browser-examples').count(), 0);
  assert.equal(await page.getByText('How this version works', { exact: true }).count(), 0);
  // Settings has no Advanced section: the edition is shown next to the version, MCP import is in the MCP tab, the working
  // context is the slider in the context line, and there is no output budget (no limit is sent unless the provider requires one).
  await openSettings(page); assert.equal(await page.locator('#settings-drawer #browser-mcp-config-picker').count(), 0);
  assert.equal(await page.locator('#settings-advanced').count(), 0);
  assert.equal(await page.locator('#app-header #setup-picks #prompt, #app-header #setup-picks #agent').count(), 2); assert.equal(await page.locator('#settings-drawer #prompt, #settings-drawer #agent, #settings-conversation').count(), 0);
  assert.equal(await page.locator('#harness-edition').innerText(), 'Web edition'); assert.match(await page.locator('#harness-edition').getAttribute('title') || '', /runs in this browser tab/);
  // Without a published maximum the slider ends at 1M; the 8,192-token default sits on its 8k stop.
  assert.equal(await page.locator('#context-limit').isVisible(), true); assert.equal(await page.locator('#context-limit').getAttribute('aria-valuetext'), '8k');
  assert.deepEqual(await page.locator('#context-ticks span').allInnerTexts(), ['2k', '4k', '8k', '16k', '32k', '64k', '128k', '256k', '512k', '1M']);
  // The badge opens the connection menu; the scripted demo is not offered.
  await openConnect(page);
  assert.equal(await page.locator('#connect-card').isVisible(), true);
  assert.equal(await page.locator('#connect-dismiss').innerText(), 'Close'); assert.equal(await page.locator('#connect-provider option[value=demo]').count(), 0);
  await page.context().route('https://api.openai.com/v1/models', route => route.fulfill({ json: { data: [{ id: 'gpt-test' }, { id: 'text-embedding' }] } }));
  await addProvider(page, 'openai', { key: 'test-key' });
  assert.deepEqual(await page.locator('#connect-model option').evaluateAll(options => options.map(option => (option as HTMLOptionElement).value)), ['openai gpt-test']);
  await page.locator('#connect-dismiss').click(); assert.equal(await page.locator('#connect-card').isVisible(), false);
  // A test-only scripted server exercises the real Ollama adapter without live inference.
  const model = new DemoModel();
  const ollama = createServer(async (request, response) => {
    response.setHeader('access-control-allow-origin', base);
    response.setHeader('access-control-allow-headers', 'content-type');
    if (request.method === 'OPTIONS') { response.end(); return; }
    if (request.url === '/api/tags') { response.setHeader('content-type', 'application/json'); response.end(JSON.stringify({ models: [{ name: 'qwen3:8b' }, { name: 'small:4b' }] })); return; }
    let body = ''; for await (const chunk of request) body += String(chunk);
    const payload = JSON.parse(body);
    if (request.url === '/api/show') {
      response.setHeader('content-type', 'application/json');
      response.end(JSON.stringify({ template: 'Test model', model_info: { 'general.architecture': 'qwen3', 'qwen3.context_length': 4096 } })); return;
    }
    if (request.url === '/api/chat') {
      response.setHeader('content-type', 'application/x-ndjson');
      for await (const chunk of model.streamChat(payload as ModelRequest)) response.write(chunk + '\n');
      response.end(); return;
    }
    response.writeHead(404); response.end();
  });
  await new Promise<void>(resolve => ollama.listen(0, '127.0.0.1', resolve)); t.after(() => ollama.close());
  const address = ollama.address(); assert.ok(address && typeof address !== 'string');
  const modelURL = `http://127.0.0.1:${address.port}`;
  await addProvider(page, 'ollama', { url: modelURL }); await connectModel(page, 'ollama small:4b');
  assert.match(await page.locator('#model-name').innerText(), /Ollama · small:4b/);
  await openSessions(page); assert.equal(await page.getByRole('button', { name: 'New Session', exact: true }).count(), 1);
  await openSessions(page); assert.equal(await page.locator('#session-bar #new-session').isVisible(), true);
  await openSettings(page); assert.equal(await page.locator('#settings-drawer #new-session').count(), 0);
  // New Session applies a smaller working context to the connected Ollama model (num_ctx).
  // The slider sets a smaller working context for the connected Ollama model (num_ctx): its stops end at the model's
  // 4,096-token maximum. A new session keeps it.
  assert.deepEqual(await page.locator('#context-ticks span').allInnerTexts(), ['2k', '4k']); assert.equal(await page.locator('#context-limit').getAttribute('aria-valuetext'), '4k');
  await page.locator('#context-limit').focus(); await page.keyboard.press('ArrowLeft');
  await page.waitForFunction(() => document.getElementById('context-limit')!.getAttribute('aria-valuetext') === '2k' && document.getElementById('context-meter')!.textContent!.includes('2,048'));
  await openSessions(page); await page.locator('#new-session').click();
  await page.waitForFunction(() => document.getElementById('browser-runtime-status')!.textContent === '');
  await page.waitForFunction(() => document.getElementById('context-meter')!.textContent!.includes('2,048'));
  await openSessions(page); const configuredSession = await page.locator('#session-select').inputValue();
  await openSessions(page); const sessionCount = await page.locator('#session-select option').count();
  await openSessions(page); await page.getByRole('button', { name: 'New Session', exact: true }).click();
  await page.waitForFunction(id => (document.getElementById('session-select') as HTMLSelectElement).value !== id, configuredSession);
  await openSessions(page); assert.equal(await page.locator('#session-select option').count(), sessionCount + 1);
  await openSessions(page); assert.equal(await page.locator('#session-select option').evaluateAll((options, id) => options.some(option => (option as HTMLOptionElement).value === id), configuredSession), true);
  await page.reload(); await ready(page);
  await openSettings(page); assert.equal(page.workers().length, 1); assert.match(await page.locator('#model-name').innerText(), /Ollama · small:4b/);
  assert.equal(await page.locator('#connect-card').isVisible(), false);
  await openTools(page); const offered = await page.locator('.tool-checkbox').evaluateAll(boxes => boxes.map(box => (box as HTMLInputElement).value));
  assert.equal(offered.length, 12); for (const hidden of ['run_command', 'web_search', 'git_status', 'git_commit']) assert.equal(offered.includes(hidden), false); assert.ok(offered.includes('delete_file'));
  // MCP from the Worker: a CORS-enabled Streamable HTTP server; stdio is reported unsupported.
  const fixture = new FixtureServer({ instructions: 'Browser MCP hints.' });
  const mcp = createServer(async (request, response) => {
    response.setHeader('access-control-allow-origin', base);
    response.setHeader('access-control-allow-headers', 'content-type, mcp-protocol-version, mcp-method, mcp-name, authorization');
    if (request.method === 'OPTIONS') { response.end(); return; }
    let body = ''; for await (const chunk of request) body += String(chunk);
    const reply = await fixture.handle(JSON.parse(body));
    if (!reply) { response.writeHead(202); response.end(); return; }
    response.setHeader('content-type', 'application/json'); response.end(JSON.stringify(reply));
  });
  await new Promise<void>(resolve => mcp.listen(0, '127.0.0.1', resolve)); t.after(() => mcp.close());
  const mcpAddress = mcp.address(); assert.ok(mcpAddress && typeof mcpAddress !== 'string');
  await closePanels(page); await page.locator('#explore-view').selectOption('mcp'); await page.locator('#browser-mcp-config').setInputFiles({ name: 'mcp.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({ mcpServers: { web: { url: `http://127.0.0.1:${mcpAddress.port}/mcp`, headers: { authorization: 'Bearer browser' } }, local: { command: 'node' } } })) });
  await page.getByText('MCP: 1 of 2 servers connected.', { exact: false }).waitFor();
  // The import refreshes the editor beside it: it shows the imported servers, with their headers removed.
  await page.waitForFunction(() => (document.querySelector('#mcp-config-text') as HTMLTextAreaElement).value.includes('"web"'));
  await page.waitForFunction(() => document.querySelector('.tool-checkbox[value="mcp__web__echo"]'));
  await openTools(page); assert.equal(await page.locator('.mcp-group').innerText(), 'MCP web:');
  await page.locator('#explore-view').selectOption('mcp');
  await page.locator('#mcp-server-details').evaluate(node => (node as HTMLDetailsElement).open = true);
  await page.getByText('== local — unsupported', { exact: false }).waitFor();
  assert.match(await page.locator('#mcp-server-status').innerText(), /== web — connected \(http\)[\s\S]*Browser MCP hints\./);
  await page.locator('#explore-view').selectOption('memory');
  // The imported configuration persists (without header values); clear it so later steps see the ten harness tools.
  await page.evaluate(() => (window as unknown as { harness: { call(action: string, payload: unknown): Promise<unknown> } }).harness.call('configureMcp', { mcpServers: {} }));
  await send(page, 'Remember 42'); await page.getByText('Received: 42.', { exact: false }).first().waitFor();
  await page.waitForFunction(() => !(document.querySelector('#send') as HTMLButtonElement).disabled && (document.querySelector('#stop') as HTMLButtonElement).hidden);
  await closePanels(page); await page.locator('#explore-view').selectOption('tokens'); await page.waitForFunction(() => !(document.querySelector('#token-inspect') as HTMLButtonElement).disabled);
  await closePanels(page); await page.locator('#token-inspect').click(); await page.getByText('Token sequence unavailable', { exact: true }).waitFor();
  await closePanels(page); assert.match(await page.locator('#token-summary').innerText(), /No token pieces to show for this request/);
  await closePanels(page); assert.equal(await page.locator('.token-chip').count(), 0);
  await page.reload(); await ready(page); await send(page, 'What do you remember?'); await page.locator('#messages').getByText('Remember 42', { exact: true }).last().waitFor();
  await page.waitForFunction(() => !(document.querySelector('#send') as HTMLButtonElement).disabled && (document.querySelector('#stop') as HTMLButtonElement).hidden);
  await send(page, 'Write browser.txt: persisted'); await page.getByRole('button', { name: 'Approve', exact: true }).click();
  await page.waitForFunction(() => !(document.querySelector('#send') as HTMLButtonElement).disabled && (document.querySelector('#stop') as HTMLButtonElement).hidden);
  await page.reload(); await ready(page);
  assert.equal(await page.evaluate(async () => {
    const client = (window as unknown as { harness: { call(action: string): Promise<{ files: Record<string, string> }> } }).harness;
    return (await client.call('exportProject')).files['browser.txt'];
  }), 'persisted\n');
  await openSettings(page); assert.equal(await page.locator('#browser-export-project').count(), 0);
  await openSettings(page); assert.equal(await page.locator('#browser-project-json-picker, #browser-project-json').count(), 0);
  await openSessions(page); const download = page.waitForEvent('download'); await page.getByRole('button', { name: 'Export session', exact: true }).click();
  const sessionJSON = await readFile((await (await download).path())!, 'utf8');
  assert.match(sessionJSON, /Remember 42/);
  assert.equal(JSON.parse(sessionJSON).workspace, '/workspace');
  const originalEvents = JSON.parse(sessionJSON).events;
  const restoredPage = await browser.newPage(); await restoredPage.goto(base + '/?database=restored-session'); await ready(restoredPage);
  await openSessions(restoredPage); const chooser = restoredPage.waitForEvent('filechooser');
  await openSessions(restoredPage); await restoredPage.getByRole('button', { name: 'Import Session', exact: true }).click();
  await (await chooser).setFiles({ name: 'session.json', mimeType: 'application/json', buffer: Buffer.from(sessionJSON) });
  await restoredPage.waitForFunction(() => document.getElementById('session-status')!.textContent === 'imported');
  const importedId = await restoredPage.evaluate(async name => {
    const client = (window as unknown as { harness: { call(action: string): Promise<{ sessions: { id: string; name: string }[] }> } }).harness;
    return (await client.call('sessions')).sessions.find(session => session.name === `${name} (imported)`)!.id;
  }, JSON.parse(sessionJSON).name);
  await openSessions(restoredPage); await restoredPage.locator('#session-select').selectOption(importedId);
  await openSessions(restoredPage); await restoredPage.locator('#load-mode').getByText('Continue').click(); await restoredPage.locator('#load-session').click();
  await restoredPage.waitForEvent('load'); await ready(restoredPage);
  await restoredPage.locator('#messages').getByText('Remember 42', { exact: true }).last().waitFor();
  assert.deepEqual(await restoredPage.evaluate(async () => {
    const client = (window as unknown as { harness: { call(action: string): Promise<{ session: { events: unknown[] } }> } }).harness;
    return (await client.call('bootstrap')).session.events;
  }), originalEvents);
  await restoredPage.close();
  assert.equal(requests.some(url => url.startsWith(base + '/') && /\/(chat|bootstrap|sessions|approve)(\?|$|\/)/.test(url)), false);
  const headless = await browser.newPage(); await headless.goto(base + '/headless.html?database=headless');
  await headless.waitForFunction(() => Boolean((window as unknown as { harness: unknown }).harness));
  assert.equal(await headless.locator('#input').count(), 0);
  await headless.evaluate(url => (window as unknown as { harness: { call(action: string, payload: unknown): Promise<unknown> } }).harness.call('configureModel', { provider: 'ollama', url }), modelURL);
  const headlessEvents = await headless.evaluate(async () => {
    const client = (window as unknown as { harness: { stream(action: string, payload: unknown): AsyncIterable<{ type: string }> } }).harness, events: string[] = [];
    for await (const event of client.stream('chat', { message: 'List files', tools: ['list_files'], use_memory: true, ask_approval: true, agent: '', prompt: '' })) events.push(event.type);
    return events;
  }); assert.ok(headlessEvents.includes('tool'));
  child.kill('SIGTERM'); await new Promise<void>(resolve => child.once('exit', () => resolve()));
  await send(page, 'Read browser.txt'); await page.locator('#messages').getByText('persisted', { exact: false }).last().waitFor();
  await page.waitForFunction(() => !(document.querySelector('#send') as HTMLButtonElement).disabled && (document.querySelector('#stop') as HTMLButtonElement).hidden);
  assert.deepEqual(errors, []);
});

test('browser Worker connects to Ollama and reads/edits native filesystem handles with approval and reload persistence', async t => {
  const { base } = await staticServer(t), requests: { messages?: { role: string; content: string }[] }[] = [];
  const ollama = createServer(async (request, response) => {
    response.setHeader('access-control-allow-origin', base); response.setHeader('access-control-allow-headers', 'content-type');
    if (request.method === 'OPTIONS') { response.writeHead(204); response.end(); return; }
    if (request.url === '/api/tags') { response.setHeader('content-type', 'application/json'); response.end(JSON.stringify({ models: [{ name: 'qwen3:8b' }] })); return; }
    let text = ''; for await (const chunk of request) text += String(chunk);
    const data = JSON.parse(text); response.setHeader('content-type', 'application/json');
    if (request.url === '/api/show') { response.end(JSON.stringify({ model_info: { 'general.architecture': 'qwen3', 'qwen3.context_length': 4096 } })); return; }
    requests.push(data);
    const message = data.messages.at(-1)?.role === 'tool' ? { content: 'Local code updated through the browser harness' } : { tool_calls: [{ function: { name: 'edit_file', arguments: { path: 'main.py', old_text: 'hello', new_text: 'updated' } } }] };
    response.end(JSON.stringify({ message, done: true, prompt_eval_count: 100, eval_count: 10 }) + '\n');
  });
  await new Promise<void>(resolve => ollama.listen(0, '127.0.0.1', resolve)); t.after(() => ollama.close());
  const address = ollama.address(); assert.ok(address && typeof address !== 'string');
  const browser = await chromium.launch({ channel: 'chromium', headless: true, args: ['--no-sandbox'], ...(process.env.MYHARNESS_CHROMIUM_EXECUTABLE ? { executablePath: process.env.MYHARNESS_CHROMIUM_EXECUTABLE } : {}) }); t.after(() => browser.close());
  const context = await browser.newContext({ permissions: ['local-network-access'] });
  await context.route('http://localhost:11434/api/tags', route => route.fulfill({ json: { models: [{ name: 'qwen3:8b' }] } }));
  const page = await context.newPage(), errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  // Native OPFS handles exercise Worker structured cloning and IndexedDB handle storage.
  // The operating-system picker itself requires a user's gesture and manual selection.
  await page.addInitScript(() => { (window as unknown as { showDirectoryPicker: () => Promise<FileSystemDirectoryHandle> }).showDirectoryPicker = async () => {
    const root = await navigator.storage.getDirectory(), folder = await root.getDirectoryHandle('local-code', { create: true });
    const file = await folder.getFileHandle('main.py', { create: true }), current = await file.getFile();
    if (!current.size) { const stream = await file.createWritable(); await stream.write('print("hello")\n'); await stream.close(); }
    return folder;
  }; });
  await page.goto(base + '/?database=local'); await ready(page);
  await openSettings(page); await Promise.all([page.waitForEvent('load'), page.locator('#browser-local-folder').click()]); await ready(page);
  await openSettings(page); assert.match(await page.locator('#browser-workspace-label').innerText(), /direct disk access/);
  await connectOllama(page, 'http://127.0.0.1:' + address.port); await ready(page);
  await openSettings(page); assert.match(await page.locator('#model-name').innerText(), /Ollama · .*/);
  await send(page, 'Edit my local code'); await page.getByRole('button', { name: 'Approve', exact: true }).waitFor();
  const disk = () => page.evaluate(async () => { const folder = await (await navigator.storage.getDirectory()).getDirectoryHandle('local-code'); return (await (await folder.getFileHandle('main.py')).getFile()).text(); });
  assert.equal(await disk(), 'print("hello")\n'); await page.getByRole('button', { name: 'Approve', exact: true }).click();
  await page.getByText('Local code updated through the browser harness', { exact: true }).first().waitFor(); assert.equal(await disk(), 'print("updated")\n');
  assert.ok(requests.some(request => request.messages?.some(message => message.role === 'tool' && message.content.includes('main.py'))));
  await page.waitForFunction(() => !(document.querySelector('#send') as HTMLButtonElement).disabled && (document.querySelector('#stop') as HTMLButtonElement).hidden); await page.reload(); await ready(page);
  await openSettings(page); assert.match(await page.locator('#model-name').innerText(), /Ollama · .*/); assert.match(await page.locator('#browser-workspace-label').innerText(), /direct disk access/); assert.equal(await disk(), 'print("updated")\n');
  assert.equal(await page.locator('#connect-ollama-url').inputValue(), 'http://127.0.0.1:' + address.port);
  assert.deepEqual(errors, []);
});

test('the packaged browser Worker commits to a real repository in a native folder, and real git reads the result', async t => {
  const { base } = await staticServer(t), repo = await repository(t); real(repo, 'config', 'user.name', 'Packaged'); real(repo, 'config', 'user.email', 'p@example.org');
  await writeFile(path.join(repo, 'a.txt'), 'edited in the folder\n');
  const files: Record<string, string> = {};
  const walk = async (dir: string, prefix = ''): Promise<void> => { for (const entry of await readdir(dir, { withFileTypes: true })) { const name = prefix + entry.name; if (entry.isDirectory()) await walk(path.join(dir, entry.name), name + '/'); else files[name] = (await readFile(path.join(dir, entry.name))).toString('base64'); } };
  await walk(repo);
  const ollama = createServer(async (request, response) => {
    response.setHeader('access-control-allow-origin', base); response.setHeader('access-control-allow-headers', 'content-type');
    if (request.method === 'OPTIONS') { response.writeHead(204); response.end(); return; }
    if (request.url === '/api/tags') { response.setHeader('content-type', 'application/json'); response.end(JSON.stringify({ models: [{ name: 'qwen3:8b' }] })); return; }
    let text = ''; for await (const chunk of request) text += String(chunk);
    const data = JSON.parse(text); response.setHeader('content-type', 'application/json');
    if (request.url === '/api/show') { response.end(JSON.stringify({ model_info: { 'general.architecture': 'qwen3', 'qwen3.context_length': 32768 } })); return; }
    const names = (data.tools ?? []).map((tool: { function: { name: string } }) => tool.function.name);
    const message = data.messages.at(-1)?.role === 'tool' ? { content: `Committed. git tools offered: ${names.includes('git_commit')}, run_command offered: ${names.includes('run_command')}` } : { tool_calls: [{ function: { name: 'git_commit', arguments: { message: 'packaged commit' } } }] };
    response.end(JSON.stringify({ message, done: true, prompt_eval_count: 100, eval_count: 10 }) + '\n');
  });
  await new Promise<void>(resolve => ollama.listen(0, '127.0.0.1', resolve)); t.after(() => ollama.close());
  const address = ollama.address(); assert.ok(address && typeof address !== 'string');
  const browser = await chromium.launch({ channel: 'chromium', headless: true, args: ['--no-sandbox'], ...(process.env.MYHARNESS_CHROMIUM_EXECUTABLE ? { executablePath: process.env.MYHARNESS_CHROMIUM_EXECUTABLE } : {}) }); t.after(() => browser.close());
  const context = await browser.newContext({ permissions: ['local-network-access'] });
  await context.route('http://localhost:11434/api/tags', route => route.fulfill({ json: { models: [{ name: 'qwen3:8b' }] } }));
  const page = await context.newPage(), errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  // The repository made by real git is copied into browser storage, which the picker then hands to the page.
  await page.goto(base + '/?database=git'); await page.evaluate(async (copy: Record<string, string>) => {
    const root = await navigator.storage.getDirectory(), folder = await root.getDirectoryHandle('git-code', { create: true });
    for (const [name, data] of Object.entries(copy)) {
      let dir = folder; const parts = name.split('/');
      for (const part of parts.slice(0, -1)) dir = await dir.getDirectoryHandle(part, { create: true });
      const stream = await (await dir.getFileHandle(parts.at(-1)!, { create: true })).createWritable(); await stream.write(Uint8Array.from(atob(data), char => char.charCodeAt(0))); await stream.close();
    }
  }, files);
  await page.addInitScript(() => { (window as unknown as { showDirectoryPicker: () => Promise<FileSystemDirectoryHandle> }).showDirectoryPicker = async () => (await navigator.storage.getDirectory()).getDirectoryHandle('git-code'); });
  await page.reload(); await page.waitForFunction(() => document.querySelectorAll('.tool-checkbox').length > 0);
  await openSettings(page); await Promise.all([page.waitForEvent('load'), page.locator('#browser-local-folder').click()]);
  await page.waitForFunction(() => document.querySelectorAll('.tool-checkbox').length > 0);
  await openSettings(page); assert.match(await page.locator('#browser-workspace-label').innerText(), /direct disk access/);
  await openTools(page); const offered = await page.locator('.tool-checkbox').evaluateAll(boxes => boxes.map(box => (box as HTMLInputElement).value));
  assert.ok(offered.includes('git_commit') && offered.includes('delete_file')); assert.equal(offered.includes('run_command'), false); assert.equal(offered.includes('web_search'), false);
  await connectOllama(page, 'http://127.0.0.1:' + address.port);
  await page.waitForFunction(() => document.querySelectorAll('.tool-checkbox').length > 0);
  await send(page, 'Commit my work');
  await page.locator('.change-title', { hasText: /git_commit wants to commit on main/ }).waitFor();
  assert.match(await page.locator('.change').last().innerText(), /Message: packaged commit[\s\S]*\+edited in the folder/);
  await page.getByRole('button', { name: 'Approve', exact: true }).click();
  await page.getByText('Committed. git tools offered: true, run_command offered: false', { exact: true }).first().waitFor();
  // Copy the folder back out and let real git judge what the browser wrote.
  const copy = await page.evaluate(async () => {
    const out: Record<string, string> = {};
    const walkHandle = async (dir: FileSystemDirectoryHandle, prefix: string): Promise<void> => {
      for await (const [name, entry] of (dir as unknown as { entries(): AsyncIterable<[string, FileSystemHandle]> }).entries()) {
        if (entry.kind === 'directory') await walkHandle(entry as FileSystemDirectoryHandle, prefix + name + '/');
        else { const bytes = new Uint8Array(await (await (entry as FileSystemFileHandle).getFile()).arrayBuffer()); let text = ''; for (const byte of bytes) text += String.fromCharCode(byte); out[prefix + name] = btoa(text); }
      }
    };
    await walkHandle(await (await navigator.storage.getDirectory()).getDirectoryHandle('git-code'), ''); return out;
  });
  const result = await mkdtemp(path.join(tmpdir(), 'myharness-packaged-git-')); t.after(() => rm(result, { recursive: true, force: true }));
  for (const [name, data] of Object.entries(copy)) { await mkdir(path.dirname(path.join(result, name)), { recursive: true }); await writeFile(path.join(result, name), Buffer.from(data, 'base64')); }
  assert.equal(real(result, 'log', '-1', '--format=%an|%s').trim(), 'Packaged|packaged commit'); assert.equal(real(result, 'show', 'HEAD:a.txt'), 'edited in the folder\n');
  assert.equal(real(result, 'status', '--porcelain'), ''); assert.equal(real(result, 'fsck', '--strict').trim(), '');
  assert.deepEqual(errors, []);
});
