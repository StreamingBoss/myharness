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

test('reconnect automatically keeps the connection and its key in browser settings, restores it on opening, and deletes it when switched off', async t => {
  let online = true;
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    if (!online) throw new Error('offline');
    return Response.json(String(url).endsWith('/api/show') ? { model_info: { 'general.architecture': 'q', 'q.context_length': 8192 } } : { data: [{ id: 'local' }] });
  });
  const storage = new MemoryStorage(), harness = await open(storage);
  const saved = async () => JSON.stringify(await storage.get('settings', 'auto-reconnect'));
  assert.equal((await harness.bootstrap()).auto_reconnect, false);
  // Switched on with no model connected: only the choice is kept, and the next connection is saved with its key.
  await harness.setAutoReconnect(true); assert.equal((await harness.bootstrap()).auto_reconnect, true); assert.equal(await saved(), '{}');
  await harness.configureModel({ provider: 'openai', model: 'gpt-test', apiKey: 'PRIVATE_KEY', contextLength: 9000, maxOutputTokens: 500 });
  assert.deepEqual(JSON.parse(await saved()), { connection: { provider: 'openai', model: 'gpt-test', apiKey: 'PRIVATE_KEY', contextLength: 9000, maxOutputTokens: 500 } });
  // The key is in that one settings entry only: never in a session.
  assert.doesNotMatch(JSON.stringify([await storage.all('sessions'), await harness.bootstrap()]), /PRIVATE_KEY/);
  // New budgets for the same model are sent without the key; the saved connection keeps it.
  await harness.configureModel({ provider: 'openai', model: 'gpt-test', contextLength: 7000 });
  assert.deepEqual(JSON.parse(await saved()).connection, { provider: 'openai', model: 'gpt-test', apiKey: 'PRIVATE_KEY', contextLength: 7000, maxOutputTokens: 2048 });
  await harness.close();
  // Opening the page again connects by itself.
  const reopened = await open(storage); let state = await reopened.bootstrap();
  assert.deepEqual([state.model_connected, state.provider, state.model, state.context_length, state.auto_reconnect], [true, 'openai', 'gpt-test', 7000, true]);
  // Forgetting the key removes it from the saved connection too; the switch stays on.
  await reopened.forgetApiKey(); assert.equal(await saved(), '{}'); assert.equal((await reopened.bootstrap()).model_connected, false); await reopened.close();
  assert.equal((await (await open(storage)).bootstrap()).model_connected, false);
  // A custom server keeps its address with its key. When it cannot be reached on opening, no model is connected and the connection stays saved.
  const custom = await open(storage); await custom.configureModel({ provider: 'custom', model: 'local', url: 'http://localhost:1234/v1', apiKey: 'CUSTOM_KEY' });
  assert.deepEqual(JSON.parse(await saved()).connection, { provider: 'custom', model: 'local', apiKey: 'CUSTOM_KEY', url: 'http://localhost:1234/v1', contextLength: 8192, maxOutputTokens: 2048 });
  await custom.close(); online = false;
  const offline = await open(storage); assert.equal((await offline.bootstrap()).model_connected, false); assert.match(await saved(), /CUSTOM_KEY/); await offline.close(); online = true;
  // Ollama has no key and no output budget.
  const local = await open(storage); await local.configureModel({ provider: 'ollama', model: 'small:4b' });
  assert.deepEqual(JSON.parse(await saved()).connection, { provider: 'ollama', model: 'small:4b', contextLength: 8192 });
  // Switched on while a model is connected: that connection is saved at once. Switched off: nothing is left. Forgetting with it off stores nothing.
  await local.setAutoReconnect(false); assert.equal(await storage.get('settings', 'auto-reconnect'), undefined); assert.equal((await local.bootstrap()).auto_reconnect, false);
  await local.forgetApiKey(); assert.equal(await storage.get('settings', 'auto-reconnect'), undefined);
  await local.setAutoReconnect(true); assert.match(await saved(), /small:4b/);
  // The scripted demo is not a connected model: it is never saved.
  await local.configureModel({ provider: 'demo' }); assert.doesNotMatch(await saved(), /demo/);
  await local.close();
});
