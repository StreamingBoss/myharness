import assert from 'node:assert/strict';
import test from 'node:test';
import { BrowserHarness } from '../src/browser/harness.js';
import { MemoryStorage } from '../src/browser/storage.js';

const library = { agents: {}, skills: {}, prompts: {} };
const open = (storage = new MemoryStorage()) => BrowserHarness.open({ storage, library, seed: { 'README.md': 'browser file' } });

test('the backend reports a connected model only after a real model is chosen, and never stores its key', async t => {
  t.mock.method(globalThis, 'fetch', async (url: string) => String(url).endsWith('/api/show')
    ? Response.json({ model_info: { 'general.architecture': 'q', 'q.context_length': 4096 } }) : Response.json({}));
  const storage = new MemoryStorage(), harness = await open(storage);
  let state = await harness.bootstrap();
  assert.equal(state.model_connected, false); assert.equal(state.provider, 'ollama'); assert.equal(state.ready, true);
  // A failed attempt leaves the page on its connect card.
  await assert.rejects(harness.configureModel({ provider: 'ollama', model: 'bad model' }));
  assert.equal((await harness.bootstrap()).model_connected, false);
  await harness.configureModel({ provider: 'ollama', model: 'small:4b', url: 'http://localhost:11434' });
  state = await harness.bootstrap(); assert.equal(state.model_connected, true); assert.equal(state.model, 'small:4b');
  // A smaller working context is applied; one above the model's maximum is refused and changes nothing.
  await harness.configureModel({ provider: 'ollama', model: 'small:4b', contextLength: 2048 }); assert.equal((await harness.bootstrap()).context_length, 2048);
  await assert.rejects(harness.configureModel({ provider: 'ollama', model: 'small:4b', contextLength: 8192 }), /larger than this model's maximum \(4096 tokens\)/);
  assert.equal((await harness.bootstrap()).context_length, 2048);
  await harness.configureModel({ provider: 'openai', model: 'gpt-test', apiKey: 'PRIVATE_KEY' });
  assert.equal((await harness.bootstrap()).model_connected, true);
  assert.doesNotMatch(JSON.stringify([await storage.all('settings'), await storage.all('sessions'), await harness.bootstrap()]), /PRIVATE_KEY/);
  // Forgetting the key, or reloading the page, leaves a cloud session that cannot be called: the card returns.
  await harness.forgetApiKey(); state = await harness.bootstrap(); assert.equal(state.model_connected, false); assert.equal(state.ready, false);
  await harness.close();
  const reloaded = await open(storage); state = await reloaded.bootstrap();
  assert.equal(state.provider, 'openai'); assert.equal(state.model_connected, false);
  // A saved Ollama choice needs no credential, so it is still connected after a reload.
  await reloaded.configureModel({ provider: 'ollama', model: 'small:4b' }); await reloaded.close();
  const again = await open(storage); assert.equal((await again.bootstrap()).model_connected, true); await again.close();
  storage.close(); assert.deepEqual(await storage.all('settings'), []);
});

/** Two hosted providers and Ollama, answering from fixed listings. `keys` records the key each request carried. */
function providers(t: { mock: { method: typeof import('node:test').mock.method } }, state = { online: true, keys: [] as string[] }) {
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit = {}) => {
    if (!state.online) throw new Error('offline');
    const headers = new Headers(init.headers); state.keys.push(headers.get('x-api-key') ?? headers.get('authorization') ?? '');
    const address = String(url);
    if (address.endsWith('/api/show')) return Response.json({ model_info: { 'general.architecture': 'q', 'q.context_length': 8192 } });
    if (address.endsWith('/api/tags')) return Response.json({ models: [{ name: 'small:4b' }] });
    if (address.startsWith('https://api.anthropic.com/v1/models')) return Response.json({ data: [{ id: 'claude-fable-5-2', display_name: 'Claude Fable 5.2' }, { id: 'claude-haiku-5-5', display_name: 'Claude Haiku 5.5' }] });
    if (address.startsWith('https://openrouter.ai/api/v1/models?')) return Response.json({ data: [{ id: 'anthropic/claude-fable-5-2', name: 'Anthropic: Claude Fable 5.2' }, { id: 'openai/gpt-x', name: 'OpenAI: GPT X' }] });
    if (address.startsWith('http://localhost:1234/v1/models')) return Response.json({ data: [{ id: 'local' }] });
    return Response.json({});
  });
  return state;
}

test('the keychain keeps several providers in memory, stores them only with Remember keys on, and never shows a whole key', async t => {
  const network = providers(t), storage = new MemoryStorage(), harness = await open(storage);
  const stored = async () => JSON.stringify(await storage.get('settings', 'keychain') ?? null);
  let state = await harness.bootstrap();
  assert.deepEqual([state.remember_keys, state.providers, state.hidden_providers], [false, [], []]);
  assert.deepEqual(await harness.addKey({ provider: 'anthropic', apiKey: 'sk-ant-PRIVATE-0001' }), [{ id: 'claude-fable-5-2', label: 'Claude Fable 5.2' }, { id: 'claude-haiku-5-5', label: 'Claude Haiku 5.5' }]);
  await harness.addKey({ provider: 'openrouter', apiKey: 'sk-or-PRIVATE-0002' });
  state = await harness.bootstrap();
  assert.deepEqual((state.providers as { provider: string; key: string }[]).map(entry => [entry.provider, entry.key]), [['anthropic', 'sk-…0001'], ['openrouter', 'sk-…0002']]);
  // Remember keys is off: the keys stay in memory only, and the next connection to a provider needs no key.
  assert.doesNotMatch(await stored() + JSON.stringify(state), /PRIVATE/);
  network.keys = []; await harness.configureModel({ provider: 'anthropic', model: 'claude-haiku-5-5' });
  assert.ok(network.keys.includes('sk-ant-PRIVATE-0001')); assert.equal((await harness.bootstrap()).model_connected, true);
  // On: the keys and the last connection are stored; a reload restores both and reconnects. A short key is never shown at all.
  await harness.setRememberKeys(true); assert.match(await stored(), /sk-ant-PRIVATE-0001/); assert.match(await stored(), /claude-haiku-5-5/);
  await harness.addKey({ provider: 'custom', url: 'http://localhost:1234/v1', apiKey: 'short' });
  assert.deepEqual((await harness.bootstrap()).providers, [
    { provider: 'anthropic', key: 'sk-…0001', models: [{ id: 'claude-fable-5-2', label: 'Claude Fable 5.2' }, { id: 'claude-haiku-5-5', label: 'Claude Haiku 5.5' }] },
    { provider: 'openrouter', key: 'sk-…0002', models: [{ id: 'anthropic/claude-fable-5-2', label: 'Anthropic: Claude Fable 5.2' }, { id: 'openai/gpt-x', label: 'OpenAI: GPT X' }] },
    { provider: 'custom', key: '…', url: 'http://localhost:1234/v1', models: [{ id: 'local', label: 'local' }] }]);
  assert.doesNotMatch(JSON.stringify([await storage.all('sessions'), await harness.bootstrap()]), /PRIVATE|short/);
  await harness.close();
  const reopened = await open(storage); state = await reopened.bootstrap();
  assert.deepEqual([state.model_connected, state.provider, state.model, state.remember_keys, (state.providers as unknown[]).length], [true, 'anthropic', 'claude-haiku-5-5', true, 3]);
  network.keys = []; await reopened.configureModel({ provider: 'custom', model: 'local' }); assert.ok(network.keys.includes('Bearer short'));
  // Refresh lists every provider again; one that fails keeps its list and is reported.
  network.online = false; assert.deepEqual((await reopened.refreshModels()).failed.map(item => item.provider), ['anthropic', 'openrouter', 'custom']);
  network.online = true; assert.deepEqual(await reopened.refreshModels(), { failed: [] }); assert.equal(((await reopened.bootstrap()).providers as unknown[]).length, 3);
  // Order and hidden providers: unknown names are ignored, missing ones keep their place after the named ones.
  await reopened.setProviderView({ order: ['openrouter', 'nobody', 'openrouter'], hidden: ['custom', 'nobody'] });
  state = await reopened.bootstrap();
  assert.deepEqual([(state.providers as { provider: string }[]).map(entry => entry.provider), state.hidden_providers], [['openrouter', 'anthropic', 'custom'], ['custom']]);
  await reopened.setProviderView({}); await reopened.setProviderView({ order: 'x', hidden: 4 }); assert.deepEqual((await reopened.bootstrap()).hidden_providers, ['custom']);
  // Forgetting one provider removes its key, rank and visibility; the connected one becomes unusable.
  await reopened.forgetKey('custom'); state = await reopened.bootstrap();
  assert.deepEqual([(state.providers as { provider: string }[]).map(entry => entry.provider), state.hidden_providers, state.model_connected], [['openrouter', 'anthropic'], [], false]);
  assert.doesNotMatch(await stored(), /short|1234/); await assert.rejects(reopened.forgetKey('nobody'), /provider/);
  // Off: stored keys are deleted, but they stay usable until the page closes.
  await reopened.setRememberKeys(false); assert.doesNotMatch(await stored(), /PRIVATE|last/);
  await reopened.configureModel({ provider: 'anthropic', model: 'claude-fable-5-2' }); assert.equal((await reopened.bootstrap()).model_connected, true);
  await reopened.close();
  const forgotten = await open(storage); state = await forgotten.bootstrap(); assert.deepEqual([state.model_connected, state.providers], [false, []]);
  await forgotten.close();
});

test('forget all keys and the old saved connection: everything goes, and a 0.1.2 connection moves into the keychain', async t => {
  const network = providers(t);
  const storage = new MemoryStorage();
  await storage.put('settings', 'auto-reconnect', { connection: { provider: 'anthropic', model: 'claude-haiku-5-5', apiKey: 'sk-ant-PRIVATE-0001', contextLength: 7000, maxOutputTokens: 500 } });
  const harness = await open(storage); let state = await harness.bootstrap();
  assert.deepEqual([state.model_connected, state.model, state.context_length, state.remember_keys], [true, 'claude-haiku-5-5', 7000, true]);
  assert.equal(await storage.get('settings', 'auto-reconnect'), undefined); assert.match(JSON.stringify(await storage.get('settings', 'keychain')), /sk-ant-PRIVATE-0001/);
  // The Ollama entry has an address and no key, so it is kept even with Remember keys off; Forget all removes it too.
  await harness.addKey({ provider: 'ollama', url: 'http://localhost:11434' }); await harness.addKey({ provider: 'openrouter', apiKey: 'sk-or-PRIVATE-0002' });
  await harness.forgetAllKeys(); state = await harness.bootstrap();
  assert.deepEqual([state.providers, state.remember_keys, state.model_connected], [[], true, false]);
  assert.deepEqual(await storage.get('settings', 'keychain'), { remember: true, providers: {}, order: [], hidden: [] });
  // The badge's old "Forget API key" forgets the connected provider.
  await harness.addKey({ provider: 'openrouter', apiKey: 'sk-or-PRIVATE-0002' }); await harness.configureModel({ provider: 'openrouter', model: 'openai/gpt-x' });
  await harness.forgetApiKey(); assert.deepEqual((await harness.bootstrap()).providers, []);
  await harness.addKey({ provider: 'ollama' }); await harness.setRememberKeys(false); await harness.close();
  assert.deepEqual(await storage.get('settings', 'keychain'), { remember: false, providers: { ollama: { models: [{ id: 'small:4b', label: 'small:4b' }] } }, order: ['ollama'], hidden: [] });
  // An old custom-server connection keeps its address; when the server cannot be reached on opening, the page is not connected.
  const server = new MemoryStorage(); await server.put('settings', 'auto-reconnect', { connection: { provider: 'custom', model: 'local', url: 'http://localhost:1234/v1', contextLength: 8192 } });
  const reached = await open(server); assert.deepEqual([(await reached.bootstrap()).model_connected, ((await reached.bootstrap()).providers as { url: string }[])[0]!.url], [true, 'http://localhost:1234/v1']);
  await reached.close(); network.online = false;
  const unreached = await open(server); assert.equal((await unreached.bootstrap()).model_connected, false); await unreached.close(); network.online = true;
  // An old entry without a connection only turns Remember keys on. The scripted demo is never kept.
  const old = new MemoryStorage(); await old.put('settings', 'auto-reconnect', {});
  const empty = await open(old); assert.deepEqual([(await empty.bootstrap()).remember_keys, (await empty.bootstrap()).providers], [true, []]);
  await empty.configureModel({ provider: 'demo' }); assert.deepEqual((await empty.bootstrap()).providers, []);
  // The older `mode` field names a provider too.
  assert.equal((await empty.addKey({ mode: 'openrouter', apiKey: 'sk-or-PRIVATE-0002' })).length, 2); await empty.forgetKey('openrouter');
  await assert.rejects(empty.addKey({ provider: 'demo' }), /real model/);
  // Locking the credentials empties the keys in memory; the keychain still lists the providers.
  await empty.addKey({ provider: 'openrouter', apiKey: 'sk-or-PRIVATE-0002' }); await empty.lockCredentials();
  assert.deepEqual(((await empty.bootstrap()).providers as { key?: string }[]).map(entry => entry.key), [undefined]);
  await empty.close();
});

test('/model shows the current model, connects the first provider that lists a name, and takes a provider after a colon', async t => {
  providers(t);
  const harness = await open();
  await harness.addKey({ provider: 'anthropic', apiKey: 'sk-ant-PRIVATE-0001' }); await harness.addKey({ provider: 'openrouter', apiKey: 'sk-or-PRIVATE-0002' });
  await harness.addKey({ provider: 'ollama' });
  assert.deepEqual(await harness.modelCommand('/model'), { current: { provider: 'ollama', model: 'qwen3:8b' } });
  // The same model at two providers: the first in the order wins, unless a provider is named.
  assert.deepEqual(await harness.modelCommand('/model fable'), { connected: { provider: 'anthropic', model: 'claude-fable-5-2' } });
  assert.deepEqual((await harness.bootstrap()).provider, 'anthropic');
  assert.deepEqual(await harness.modelCommand('/model claude-fable-5-2:openrouter'), { connected: { provider: 'openrouter', model: 'anthropic/claude-fable-5-2' } });
  assert.equal(harness.state.contextLength, 8192); assert.equal(harness.state.maxOutputTokens, undefined);
  // An output limit set elsewhere (for example in a restored connection) follows the model switch.
  harness.state.maxOutputTokens = 1000; await harness.modelCommand('/model claude-fable-5-2:anthropic'); assert.equal(harness.state.maxOutputTokens, 1000);
  assert.deepEqual(await harness.modelCommand('/model claude'), { query: 'claude', candidates: [{ provider: 'anthropic', model: 'claude-fable-5-2' }, { provider: 'anthropic', model: 'claude-haiku-5-5' }, { provider: 'openrouter', model: 'anthropic/claude-fable-5-2' }] });
  assert.deepEqual(await harness.modelCommand('/model nothing'), { query: 'nothing', candidates: [] });
  // An Ollama tag keeps its colon, and Ollama reads its context length from the model.
  assert.deepEqual(await harness.modelCommand('/model small:4b'), { connected: { provider: 'ollama', model: 'small:4b' } });
  await assert.rejects(harness.modelCommand('hello'), /Write \/model/);
  await harness.close();
});
