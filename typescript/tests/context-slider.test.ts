import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import test from 'node:test';
import { BrowserHarness } from '../src/browser/harness.js';
import { MemoryStorage } from '../src/browser/storage.js';
import { CloudAdapter } from '../src/cloud.js';
import { ChatCompletionsAdapter } from '../src/chat-completions.js';
import { contextWindow } from '../src/model.js';
import { NodeHarness } from '../src/node/harness.js';
import { SessionStore } from '../src/node/sessions.js';
import { createHarnessServer } from '../src/node/http.js';

const library = { agents: {}, skills: {}, prompts: {} };

test('a model context window is the first positive whole number a provider publishes', () => {
  assert.equal(contextWindow(undefined, 0, -5, 1.5, '200000', 200000, 100), 200000);
  assert.equal(contextWindow(), undefined); assert.equal(contextWindow(null, Number.NaN), undefined);
});

test('cloud providers report the context window they publish with a model; OpenAI publishes none', async () => {
  const describe = (provider: 'gemini' | 'anthropic' | 'openai', data: unknown) => new CloudAdapter(provider, async () => Response.json(data), 'key').describe('m');
  assert.equal((await describe('gemini', { name: 'models/m', inputTokenLimit: 1048576 })).context_window, 1048576);
  assert.equal((await describe('anthropic', { id: 'm', max_input_tokens: 1000000, max_tokens: 128000 })).context_window, 1000000);
  assert.equal('context_window' in await describe('openai', { id: 'm' }), false);
});

test('OpenRouter reports the largest context among its endpoints; Groq and Mistral read their listing; Cerebras lists none', async () => {
  const openrouter = (data: unknown) => new ChatCompletionsAdapter('openrouter', async url => Response.json(url.endsWith('/endpoints') ? data : {}), 'key').describe('vendor/m');
  assert.equal((await openrouter({ data: { endpoints: [{ context_length: 131072 }, { context_length: 200000 }, {}] } })).context_window, 200000);
  assert.equal('context_window' in await openrouter({ data: { endpoints: [] } }), false);
  assert.equal('context_window' in await openrouter({}), false);
  const listed = (provider: 'groq' | 'mistral' | 'cerebras', item: Record<string, unknown>) => new ChatCompletionsAdapter(provider, async () => Response.json({ data: [{ id: 'm', ...item }] }), 'key').describe('m');
  assert.equal((await listed('groq', { context_window: 131072 })).context_window, 131072);
  assert.equal((await listed('mistral', { max_context_length: 32768, capabilities: { function_calling: true } })).context_window, 32768);
  assert.equal('context_window' in await listed('cerebras', {}), false);
});

test('the context slider sets the working context within the model maximum, and the maximum follows the connected model', async t => {
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    const address = String(url);
    if (address.startsWith('https://api.anthropic.com/v1/models/')) return Response.json({ id: 'claude-a', max_input_tokens: 200000 });
    if (address.startsWith('https://api.anthropic.com/v1/models')) return Response.json({ data: [{ id: 'claude-a' }] });
    if (address.startsWith('https://generativelanguage.googleapis.com/')) return Response.json({ name: 'models/gemini-a', inputTokenLimit: 1048576 });
    return Response.json({});
  });
  const storage = new MemoryStorage(), harness = await BrowserHarness.open({ storage, library, seed: {} });
  // Nothing connected yet: no maximum, and nothing in the keychain to follow the value.
  assert.equal((await harness.bootstrap()).context_maximum, null);
  await harness.setContextLength(16384); assert.equal(harness.state.contextLength, 16384);
  // A working context carried over from a larger setting is lowered to the model's published window.
  await harness.setRememberKeys(true); await harness.addKey({ provider: 'anthropic', apiKey: 'sk-ant-PRIVATE' });
  await harness.configureModel({ provider: 'anthropic', model: 'claude-a', contextLength: 500000 });
  let state = await harness.bootstrap(); assert.deepEqual([state.context_length, state.context_maximum], [200000, 200000]);
  await harness.setContextLength(100000);
  state = await harness.bootstrap(); assert.equal(state.context_length, 100000); assert.equal(harness.activeSessionRecord().context_length, 100000);
  await assert.rejects(harness.setContextLength(300000), /larger than this model's maximum \(200000 tokens\)/);
  for (const value of [0, -1, 1.5, '4096', undefined]) await assert.rejects(harness.setContextLength(value), /positive whole number/);
  harness.state.maxOutputTokens = 5000; await assert.rejects(harness.setContextLength(4000), /smaller than the working context/); delete harness.state.maxOutputTokens;
  assert.equal(harness.state.contextLength, 100000);
  // A new session keeps the model and its maximum; a session recorded with another model does not keep it.
  const first = harness.activeSessionRecord().id;
  await harness.newSession(); assert.equal((await harness.bootstrap()).context_maximum, 200000);
  await harness.configureModel({ provider: 'gemini', model: 'gemini-a', apiKey: 'key' }); assert.equal((await harness.bootstrap()).context_maximum, 1048576);
  // The scripted demo leaves the keychain's last connection alone, so a change there is not copied to it.
  await harness.configureModel({ provider: 'demo' }); assert.equal((await harness.bootstrap()).context_maximum, null); await harness.setContextLength(2048);
  await harness.configureModel({ provider: 'gemini', model: 'gemini-a', apiKey: 'key' });
  await harness.activateSession(first); assert.equal((await harness.bootstrap()).context_maximum, null);
  await harness.configureModel({ provider: 'anthropic', model: 'claude-a', contextLength: 100000 }); await harness.setContextLength(65536);
  await harness.close();
  // The reconnection after a reload keeps the value chosen with the slider.
  const reopened = await BrowserHarness.open({ storage, library, seed: {} });
  assert.deepEqual([(await reopened.bootstrap()).model, reopened.state.contextLength], ['claude-a', 65536]);
  await reopened.close();
});

test('Node HTTP sets the working context with POST /context and reports a refused value', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'context-slider-')); t.after(() => rm(root, { recursive: true, force: true }));
  const harness = new NodeHarness({ workspace: root, model: 'x', contextLength: 8192, contextMaximum: 16384, ollama: { async *streamChat() {} }, sessions: new SessionStore(path.join(root, 'sessions')) });
  await harness.initialize();
  assert.equal((await harness.bootstrap()).context_maximum, 16384);
  const server = createHarnessServer(harness); await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve)); t.after(() => server.close());
  const address = server.address(); assert.ok(address && typeof address !== 'string');
  const post = (contextLength: unknown) => fetch(`http://127.0.0.1:${address.port}/context`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ contextLength }) });
  const accepted = await post(4096); assert.equal(accepted.status, 200); assert.deepEqual(await accepted.json(), { ok: true }); assert.equal(harness.state.contextLength, 4096);
  const refused = await post(32768); assert.equal(refused.status, 400); assert.match(String((await refused.json() as { error: string }).error), /maximum \(16384 tokens\)/);
});
