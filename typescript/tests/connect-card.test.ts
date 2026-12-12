import assert from 'node:assert/strict';
import test from 'node:test';
import { CONNECT_CARD_HTML, mountConnectCard } from '../ui/connect-card.js';
import { BackendError } from '../src/harness.js';
import { failureDetails } from '../src/failure.js';

class Element {
  value = ''; textContent = ''; title = ''; hidden = false; disabled = false; checked = false; label = ''; children: (Element | string)[] = [];
  readonly attributes = new Map<string, string>();
  private readonly listeners = new Map<string, (event?: unknown) => unknown>();
  constructor(readonly tag = '') {}
  addEventListener(type: string, listener: (event?: unknown) => unknown) { this.listeners.set(type, listener); }
  setAttribute(name: string, value: string) { this.attributes.set(name, value); }
  replaceChildren(...children: Element[]) { this.children = children; }
  append(...children: (Element | string)[]) { this.children.push(...children); }
  emit(type: string, event?: unknown) { return this.listeners.get(type)!(event); }
}
const settle = () => new Promise<void>(resolve => setImmediate(resolve));
const anthropic = { provider: 'anthropic', key: 'sk-…0001', models: [{ id: 'claude-fable-5-2', label: 'Claude Fable 5.2' }, { id: 'claude-haiku-5-5', label: 'Claude Haiku 5.5' }] };
const openrouter = { provider: 'openrouter', key: 'sk-…0002', models: [{ id: 'anthropic/claude-fable-5-2', label: 'Fable' }, { id: 'openai/gpt-5.5', label: 'GPT 5.5' }] };
const custom = { provider: 'custom', key: '…', url: 'http://localhost:1234/v1', models: [] };

function fixture(budgets?: () => { contextLength: number; maxOutputTokens: number }) {
  const elements = new Map<string, Element>();
  const get = (id: string) => { let element = elements.get(id); if (!element) elements.set(id, element = new Element()); return element; };
  get('connect-ollama-url').value = 'http://localhost:11434'; get('connect-provider').value = 'anthropic';
  const calls: { action: string; payload: Record<string, unknown> | undefined }[] = [], rendered: Record<string, unknown>[] = [], shown: boolean[] = [];
  const replies: Record<string, (payload: Record<string, unknown> | undefined) => unknown> = { bootstrap: () => ({ model_connected: true }), configureModel: () => ({ ok: true }) };
  const client = { async call(action: string, payload?: Record<string, unknown>) { calls.push({ action, payload }); return replies[action]!(payload); } };
  let card!: ReturnType<typeof mountConnectCard>;
  // The page hands every rendered state back to the menu, as browser.ts does.
  card = mountConnectCard({ getElementById: get, createElement: (tag: string) => new Element(tag) } as unknown as Document, { client, origin: 'https://site.test', render: state => { rendered.push(state); card.update(state); }, shown: open => shown.push(open), ...(budgets ? { budgets } : {}) });
  const click = async (id: string) => { get(id).emit('click'); await settle(); };
  /** The key rows as text, and their buttons. */
  const rows = () => get('connect-keys').children.map(row => (row as Element).children as Element[]);
  const groups = () => (get('connect-model').children as Element[]).map(group => [group.label, ...(group.children as Element[]).map(option => option.value)]);
  return { get, calls, rendered, shown, replies, card, click, rows, groups };
}

test('the menu markup has every control the controller wires, and says where keys are kept', () => {
  for (const id of ['connect-card', 'connect-dismiss', 'connect-provider', 'connect-custom-url', 'connect-ollama-url', 'connect-api-key', 'connect-add-key', 'connect-ollama-help', 'connect-ollama-shown',
    'connect-ollama-command', 'connect-ollama-command-windows', 'connect-saved', 'connect-keys', 'connect-forget-all', 'connect-remember', 'connect-models', 'connect-filter', 'connect-refresh',
    'connect-shown-providers', 'connect-model', 'connect-go', 'connect-status']) assert.ok(CONNECT_CARD_HTML.includes(`id="${id}"`), id);
  assert.doesNotMatch(CONNECT_CARD_HTML, /demo|pairing|vault|passphrase/i);
  assert.match(CONNECT_CARD_HTML, /^<section id="connect-card" class="popover" role="dialog" aria-labelledby="connect-title" hidden>/);
  assert.match(CONNECT_CARD_HTML, /kept in this browser only while Remember keys is on/); assert.match(CONNECT_CARD_HTML, /stored unencrypted in this browser/);
  for (const provider of ['anthropic', 'openai', 'gemini', 'openrouter', 'mistral', 'groq', 'cerebras', 'custom', 'ollama']) assert.match(CONNECT_CARD_HTML, new RegExp(`<option value="${provider}"[ >]`));
});

test('the menu is closed until the badge opens it: backend state never opens it, and Close hides it', async () => {
  const f = fixture();
  assert.equal(f.get('connect-card').hidden, true); assert.deepEqual(f.shown, [false]);
  f.card.update({ model_connected: false, ready: true, provider: 'ollama' }); assert.equal(f.get('connect-card').hidden, true);
  assert.equal(f.get('connect-status').textContent, '');
  f.card.open(); assert.equal(f.get('connect-card').hidden, false);
  f.card.update({ model_connected: true }); assert.equal(f.get('connect-card').hidden, false);
  await f.click('connect-dismiss'); assert.equal(f.get('connect-card').hidden, true);
  f.card.open(); f.card.close(); assert.equal(f.get('connect-card').hidden, true);
  assert.deepEqual(f.shown, [false, true, false, true, false]); assert.deepEqual(f.calls, []);
});

test('the provider decides which fields are shown; changing it clears a typed key', () => {
  const f = fixture();
  assert.deepEqual([f.get('connect-api-key').hidden, f.get('connect-custom-url').hidden, f.get('connect-ollama-url').hidden], [false, true, true]);
  f.get('connect-api-key').value = 'typed'; f.get('connect-status').textContent = 'old';
  f.get('connect-provider').value = 'custom'; f.get('connect-provider').emit('change');
  assert.deepEqual([f.get('connect-api-key').hidden, f.get('connect-custom-url').hidden, f.get('connect-ollama-url').hidden, f.get('connect-api-key').value, f.get('connect-status').textContent], [false, false, true, '', '']);
  f.get('connect-provider').value = 'ollama'; f.get('connect-provider').emit('change');
  assert.deepEqual([f.get('connect-api-key').hidden, f.get('connect-custom-url').hidden, f.get('connect-ollama-url').hidden], [true, true, false]);
});

test('Add checks a key by listing its models, clears the key, selects the first model and reports failures', async () => {
  const f = fixture();
  await f.click('connect-add-key'); assert.equal(f.get('connect-status').textContent, 'Paste your API key first.'); assert.deepEqual(f.calls, []);
  f.get('connect-api-key').value = 'PRIVATE';
  f.replies.addKey = () => { throw new BackendError('HTTP 401', 400, failureDetails('HTTP 401', 'model', 'anthropic', 'Retry.')); };
  await f.click('connect-add-key'); assert.match(f.get('connect-status').textContent, /valid access key/);
  assert.deepEqual(f.calls, [{ action: 'addKey', payload: { provider: 'anthropic', apiKey: 'PRIVATE' } }]); assert.equal(f.get('connect-api-key').value, 'PRIVATE');
  f.replies.addKey = () => []; await f.click('connect-add-key'); assert.match(f.get('connect-status').textContent, /no chat models/);
  f.replies.addKey = () => anthropic.models; f.replies.bootstrap = () => ({ model_connected: false, providers: [anthropic] });
  f.get('connect-api-key').value = 'PRIVATE'; f.get('connect-api-key').emit('keydown', { key: 'a' }); await settle(); assert.equal(f.calls.length, 3);
  f.get('connect-api-key').emit('keydown', { key: 'Enter' }); await settle();
  assert.equal(f.get('connect-api-key').value, ''); assert.equal(f.get('connect-status').textContent, '');
  assert.equal(f.get('connect-model').value, 'anthropic claude-fable-5-2'); assert.equal(f.get('connect-models').hidden, false);
  // A custom server needs its address; its key is optional.
  f.get('connect-provider').value = 'custom'; f.get('connect-provider').emit('change');
  await f.click('connect-add-key'); assert.equal(f.get('connect-status').textContent, 'Enter your server address first.');
  f.get('connect-custom-url').value = ' http://localhost:1234/v1 '; f.replies.addKey = () => [{ id: 'local', label: 'local' }];
  await f.click('connect-add-key'); assert.deepEqual(f.calls.at(-2), { action: 'addKey', payload: { provider: 'custom', url: 'http://localhost:1234/v1' } });
});

test('Ollama is looked for at its address; when it cannot be reached the start commands for this page are shown', async () => {
  const f = fixture();
  f.card.update({ ollama_url: 'http://saved:11434' }); assert.equal(f.get('connect-ollama-url').value, 'http://saved:11434');
  f.get('connect-provider').value = 'ollama'; f.get('connect-provider').emit('change');
  // A remembered address never replaces one being typed.
  f.get('connect-ollama-url').value = 'http://typed:11434'; f.card.update({ ollama_url: 'http://saved:11434' }); assert.equal(f.get('connect-ollama-url').value, 'http://typed:11434');
  f.replies.addKey = () => { throw new Error('unreachable'); };
  await f.click('connect-add-key');
  assert.deepEqual(f.calls, [{ action: 'addKey', payload: { provider: 'ollama', url: 'http://typed:11434' } }]);
  assert.equal(f.get('connect-ollama-help').hidden, false); assert.equal(f.get('connect-ollama-shown').textContent, 'http://typed:11434');
  assert.equal(f.get('connect-ollama-command').textContent, 'OLLAMA_ORIGINS=https://site.test ollama serve');
  assert.equal(f.get('connect-ollama-command-windows').textContent, '$env:OLLAMA_ORIGINS="https://site.test"; ollama serve');
  f.replies.addKey = () => []; await f.click('connect-add-key');
  assert.equal(f.get('connect-ollama-help').hidden, true); assert.match(f.get('connect-status').textContent, /no model installed/);
});

test('an older Add that answers after a newer one is ignored', async () => {
  const f = fixture(); f.get('connect-api-key').value = 'K';
  let answer!: (value: unknown) => void, fail!: (error: unknown) => void;
  f.replies.addKey = () => new Promise(resolve => { answer = resolve; });
  void f.click('connect-add-key'); const first = answer;
  f.replies.addKey = () => new Promise((_, reject) => { fail = reject; });
  void f.click('connect-add-key'); const second = fail;
  f.replies.addKey = () => []; await f.click('connect-add-key'); const status = f.get('connect-status').textContent;
  first([{ id: 'late', label: 'late' }]); second(new Error('late failure')); await settle();
  assert.equal(f.get('connect-status').textContent, status); assert.equal(f.calls.filter(call => call.action === 'bootstrap').length, 1);
});

test('saved keys are listed masked in rank order; rows reorder and forget them, and Forget all clears everything', async () => {
  const f = fixture();
  f.card.update({ providers: [] }); assert.equal(f.get('connect-saved').hidden, true); assert.equal(f.get('connect-models').hidden, true);
  // Ollama found at its default address has neither key nor address to show.
  f.card.update({ providers: [{ provider: 'ollama', models: [] }] }); assert.deepEqual(f.rows().map(([name, key]) => [name!.textContent, key!.textContent]), [['Ollama', '']]);
  f.card.update({ providers: [anthropic, openrouter, custom] });
  assert.equal(f.get('connect-saved').hidden, false);
  assert.deepEqual(f.rows().map(([name, key]) => [name!.textContent, key!.textContent]), [['Anthropic', 'sk-…0001'], ['OpenRouter', 'sk-…0002'], ['Custom server', '…']]);
  assert.deepEqual(f.rows().map(row => [row[2]!.disabled, row[3]!.disabled]), [[true, false], [false, false], [false, true]]);
  assert.equal(f.rows()[1]![4]!.attributes.get('aria-label'), 'Forget the OpenRouter key');
  f.replies.setProviderView = () => ({ ok: true }); f.replies.forgetKey = () => ({ ok: true }); f.replies.forgetAllKeys = () => ({ ok: true });
  f.replies.bootstrap = () => ({ providers: [anthropic, openrouter, custom] });
  f.rows()[1]![2]!.emit('click'); await settle(); assert.deepEqual(f.calls.at(-2), { action: 'setProviderView', payload: { order: ['openrouter', 'anthropic', 'custom'] } });
  f.rows()[1]![3]!.emit('click'); await settle(); assert.deepEqual(f.calls.at(-2), { action: 'setProviderView', payload: { order: ['anthropic', 'custom', 'openrouter'] } });
  f.rows()[0]![4]!.emit('click'); await settle(); assert.deepEqual(f.calls.at(-2), { action: 'forgetKey', payload: { provider: 'anthropic' } });
  await f.click('connect-forget-all'); assert.deepEqual(f.calls.at(-2), { action: 'forgetAllKeys', payload: undefined });
  f.replies.forgetAllKeys = () => { throw new Error('storage is full'); };
  await f.click('connect-forget-all'); assert.equal(f.get('connect-status').textContent, 'storage is full');
});

test('the remember switch follows the backend and asks it to keep or delete the stored keys', async () => {
  const f = fixture();
  f.card.update({ remember_keys: true }); assert.equal(f.get('connect-remember').checked, true);
  f.card.update({ remember_keys: false }); assert.equal(f.get('connect-remember').checked, false);
  f.replies.setRememberKeys = () => ({ ok: true }); f.replies.bootstrap = () => ({ remember_keys: true });
  f.get('connect-remember').checked = true; f.get('connect-remember').emit('change'); await settle();
  assert.deepEqual(f.calls, [{ action: 'setRememberKeys', payload: { enabled: true } }, { action: 'bootstrap', payload: undefined }]);
  assert.deepEqual(f.rendered, [{ remember_keys: true }]);
});

test('models are grouped by provider and filtered by name and by shown providers; the selection survives a new rendering', async () => {
  const f = fixture();
  f.card.update({ providers: [anthropic, openrouter, custom], hidden_providers: [], model_connected: true, provider: 'openrouter', model: 'openai/gpt-5.5' });
  assert.deepEqual(f.groups(), [['Anthropic', 'anthropic claude-fable-5-2', 'anthropic claude-haiku-5-5'], ['OpenRouter', 'openrouter anthropic/claude-fable-5-2', 'openrouter openai/gpt-5.5']]);
  assert.equal(f.get('connect-model').value, 'openrouter openai/gpt-5.5');
  f.get('connect-filter').value = ' 5.5 '; f.get('connect-filter').emit('input');
  assert.deepEqual(f.groups(), [['Anthropic', 'anthropic claude-haiku-5-5'], ['OpenRouter', 'openrouter openai/gpt-5.5']]);
  f.get('connect-filter').value = 'FABLE'; f.get('connect-filter').emit('input');
  assert.deepEqual(f.groups(), [['Anthropic', 'anthropic claude-fable-5-2'], ['OpenRouter', 'openrouter anthropic/claude-fable-5-2']]);
  // Provider checkboxes: hiding one asks the backend to remember it; the checkbox of a hidden provider is unchecked.
  const boxes = () => (f.get('connect-shown-providers').children as Element[]).map(label => label.children[0] as Element);
  assert.deepEqual(boxes().map(box => box.checked), [true, true, true]);
  f.replies.setProviderView = () => ({ ok: true }); f.replies.bootstrap = () => ({ providers: [anthropic, openrouter, custom], hidden_providers: ['anthropic'] });
  boxes()[0]!.checked = false; boxes()[0]!.emit('change'); await settle();
  assert.deepEqual(f.calls.at(-2), { action: 'setProviderView', payload: { hidden: ['anthropic'] } });
  assert.deepEqual(f.groups(), [['OpenRouter', 'openrouter anthropic/claude-fable-5-2']]); assert.deepEqual(boxes().map(box => box.checked), [false, true, true]);
  f.replies.bootstrap = () => ({ providers: [anthropic, openrouter, custom], hidden_providers: [] });
  boxes()[0]!.checked = true; boxes()[0]!.emit('change'); await settle();
  assert.deepEqual(f.calls.at(-2), { action: 'setProviderView', payload: { hidden: [] } });
  // Odd state from the backend shows nothing rather than failing.
  f.card.update({ providers: 'x', hidden_providers: 4 }); assert.deepEqual(f.groups(), []);
});

test('Connect sends the chosen provider and model with the token budgets, except for Ollama, and closes the menu', async () => {
  const f = fixture(() => ({ contextLength: 4096, maxOutputTokens: 512 }));
  f.card.update({ providers: [anthropic, { provider: 'ollama', url: 'http://localhost:11434', models: [{ id: 'qwen3:8b', label: 'qwen3:8b' }] }] });
  await f.click('connect-go'); assert.equal(f.get('connect-status').textContent, 'Choose a model first.'); assert.deepEqual(f.calls, []);
  f.card.open(); f.get('connect-model').value = 'anthropic claude-haiku-5-5';
  await f.click('connect-go');
  assert.deepEqual(f.calls, [{ action: 'configureModel', payload: { provider: 'anthropic', model: 'claude-haiku-5-5', contextLength: 4096, maxOutputTokens: 512 } }, { action: 'bootstrap', payload: undefined }]);
  assert.equal(f.get('connect-card').hidden, true); assert.equal(f.get('connect-go').disabled, false);
  f.get('connect-model').value = 'ollama qwen3:8b'; await f.click('connect-go'); assert.deepEqual(f.calls.at(-2), { action: 'configureModel', payload: { provider: 'ollama', model: 'qwen3:8b' } });
  f.replies.configureModel = () => { throw new Error('model refused'); }; f.card.open();
  await f.click('connect-go'); assert.equal(f.get('connect-status').textContent, 'model refused'); assert.equal(f.get('connect-card').hidden, false); assert.equal(f.get('connect-go').disabled, false);
  // Without page budgets, only the provider and model are sent.
  const plain = fixture(); plain.get('connect-model').value = 'gemini g'; await plain.click('connect-go');
  assert.deepEqual(plain.calls[0], { action: 'configureModel', payload: { provider: 'gemini', model: 'g' } });
});

test('Refresh lists every provider again and reports the ones that failed', async () => {
  const f = fixture();
  f.replies.refreshModels = () => ({ failed: [{ provider: 'openrouter', error: 'HTTP 401' }, { provider: 'custom', error: 'offline' }] });
  await f.click('connect-refresh'); assert.equal(f.get('connect-status').textContent, 'OpenRouter: HTTP 401\nCustom server: offline');
  assert.deepEqual(f.calls.map(call => call.action), ['refreshModels', 'bootstrap']);
  f.replies.refreshModels = () => ({ failed: [] }); await f.click('connect-refresh'); assert.equal(f.get('connect-status').textContent, '');
  f.replies.refreshModels = () => { throw new Error('offline'); }; await f.click('connect-refresh'); assert.equal(f.get('connect-status').textContent, 'offline');
});

test('a saved cloud session whose provider is not kept asks for its key again, once', () => {
  const f = fixture();
  f.card.update({ model_connected: false, ready: false, provider: 'openai' });
  assert.equal(f.get('connect-provider').value, 'openai'); assert.equal(f.get('connect-status').textContent, 'This session used an API key. Enter it again to continue.');
  assert.equal(f.get('connect-card').hidden, true);
  f.get('connect-status').textContent = 'kept'; f.card.update({ model_connected: false, ready: false, provider: 'openai' }); assert.equal(f.get('connect-status').textContent, 'kept');
  const server = fixture(); server.card.update({ model_connected: false, ready: false, provider: 'custom' });
  assert.equal(server.get('connect-custom-url').hidden, false); assert.match(server.get('connect-status').textContent, /Enter its address and key again/);
  // A provider still in the keychain, or Ollama, asks for nothing.
  const kept = fixture(); kept.card.update({ model_connected: false, ready: false, provider: 'anthropic', providers: [anthropic] }); assert.equal(kept.get('connect-status').textContent, '');
  const local = fixture(); local.card.update({ model_connected: false, ready: false, provider: 'ollama' }); assert.equal(local.get('connect-status').textContent, '');
});
