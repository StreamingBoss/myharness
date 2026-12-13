import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import type { ModelRequest } from '../src/core.js';
import { explainError } from '../src/error-messages.js';
import { LegacyModelAdapter } from '../src/model.js';
import { NodeHarness } from '../src/node/harness.js';
import { OllamaAdapter } from '../src/ollama.js';
import { ProviderRouter } from '../src/providers.js';

const request: ModelRequest = { model: 'gemma', provider: 'ollama', messages: [{ role: 'user', content: 'hi' }], stream: true, options: { num_ctx: 4096, num_predict: 500 } };
const action = { useMemory: true, tools: [] as string[], agent: '', prompt: '' };
async function* reply(): AsyncGenerator<string> { yield JSON.stringify({ message: { content: 'ok' }, done: true }); }

test('Ollama builds the final prompt with the model template, without generating', async () => {
  const bodies: Record<string, unknown>[] = [];
  const adapter = new OllamaAdapter(async (url, init) => { bodies.push({ url, ...JSON.parse(String(init!.body)) }); return Response.json({ _debug_info: { rendered_template: '<bos><start_of_turn>user\nhi<end_of_turn>\n' } }); }, 'http://ollama.test');
  assert.equal(await adapter.renderPrompt(request), '<bos><start_of_turn>user\nhi<end_of_turn>\n');
  // Render only; a server too old to know the flag writes at most one token. The harness's provider label is not sent.
  assert.deepEqual(bodies, [{ url: 'http://ollama.test/api/chat', model: 'gemma', messages: request.messages, stream: false, _debug_render_only: true, options: { num_ctx: 4096, num_predict: 1 } }]);
});

test('Ollama says why it has no final prompt', async () => {
  await assert.rejects(new OllamaAdapter(async () => new Response('', { status: 500 }), 'http://ollama.test').renderPrompt(request), /^Error: Ollama final prompt rendering failed: Ollama request failed with HTTP 500$/);
  await assert.rejects(new OllamaAdapter(async () => { throw new TypeError('fetch failed'); }, 'http://ollama.test').renderPrompt(request), /^Error: Ollama final prompt rendering failed: Could not connect to Ollama\./);
  // An older server ignores the flag and answers as a chat.
  await assert.rejects(new OllamaAdapter(async () => Response.json({ message: { content: 'x' } }), 'http://ollama.test').renderPrompt(request), /did not return a final prompt.*_debug_render_only/);
});

test('the explorer asks the model service for the final prompt only when the view needs it', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'myharness-final-'));
  const payloads: ModelRequest[] = [];
  const port = { streamChat: reply, async renderPrompt(payload: ModelRequest) { payloads.push(payload); return 'RENDERED'; } };
  const harness = new NodeHarness({ workspace: root, model: 'gemma', contextLength: 4096, ollama: port });
  assert.equal((await harness.explore(action, false)).final, ''); assert.equal(payloads.length, 0);
  const shown = await harness.explore({ ...action, goals: false }, false, true);
  assert.equal(shown.final, 'RENDERED'); assert.equal(shown.final_reason, undefined);
  // The same request the turn loop would send next, with a placeholder for the message. No tools field without tools (goal tools switched off too).
  assert.equal(payloads[0]!.model, 'gemma'); assert.equal(payloads[0]!.stream, false); assert.deepEqual(payloads[0]!.options, { num_ctx: 4096 });
  assert.deepEqual(payloads[0]!.messages.at(-1), { role: 'user', content: '(your next message)' });
  assert.equal('tools' in payloads[0]!, false); assert.equal('provider' in payloads[0]!, false);

  const limited = new NodeHarness({ workspace: root, model: 'gemma', contextLength: 4096, provider: 'ollama', maxOutputTokens: 300, ollama: port });
  await limited.explore({ ...action, tools: ['read_file'] }, false, true);
  assert.equal(payloads[1]!.provider, 'ollama'); assert.deepEqual(payloads[1]!.options, { num_ctx: 4096, num_predict: 300 });
  assert.equal(payloads[1]!.tools!.some(tool => tool.function.name === 'read_file'), true);
});

test('the explorer gives the reason when there is no final prompt', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'myharness-final-'));
  // A model service that cannot build the text: every cloud provider, and the scripted demo.
  const silent = await new NodeHarness({ workspace: root, model: 'scripted', contextLength: 4096, ollama: { streamChat: reply } }).explore(action, false, true);
  assert.deepEqual([silent.final, silent.final_reason], ['', 'The final prompt is not published by this model service (ollama).']);
  const cloud = new NodeHarness({ workspace: root, model: 'claude', contextLength: 4096, provider: 'anthropic', modelAdapter: new ProviderRouter(async () => Response.json({}), {}, 'anthropic', { anthropic: 'key' }) });
  assert.equal((await cloud.explore(action, false, true)).final_reason, 'The final prompt is not published by this model service (anthropic).');
  // Ollama's own reason is passed on.
  const failing = new NodeHarness({ workspace: root, model: 'gemma', contextLength: 4096, ollama: { streamChat: reply, async renderPrompt(): Promise<string> { throw new Error('Ollama final prompt rendering failed: Ollama request failed with HTTP 500'); } } });
  assert.deepEqual(await failing.explore(action, false, true).then(data => [data.final, data.final_reason]), ['', 'Ollama final prompt rendering failed: Ollama request failed with HTTP 500']);
});

test('only an Ollama port renders through the provider router and the legacy adapter', async () => {
  const router = new ProviderRouter(async () => Response.json({}), { ollama: { streamChat: reply, async renderPrompt() { return 'TEXT'; } } }, 'ollama', { openai: 'key' });
  assert.equal(await router.renderPrompt(request), 'TEXT');
  assert.equal(router.renderPrompt({ ...request, provider: 'openai' }), undefined);
  assert.equal(new LegacyModelAdapter({ streamChat: reply }).renderPrompt(request), undefined);
});

test('final prompt reasons are explained in plain language', () => {
  assert.deepEqual(explainError('The final prompt is not published by this model service (anthropic).'), { message: 'This model service does not show the final prompt.', next: 'Only a local Ollama model can show the exact text it reads: other services build that text on their own servers. The Request tab shows what the harness sends.' });
  for (const reason of ['Ollama final prompt rendering failed: Could not connect to Ollama. Check its address, browser access and network connection.', 'Ollama did not return a final prompt. This Ollama version may not support _debug_render_only.'])
    assert.equal(explainError(reason)!.message, 'Ollama could not build the final prompt.');
});
