import assert from 'node:assert/strict';
import test from 'node:test';
import { ChatCompletionsAdapter } from '../src/chat-completions.js';
import { CloudAdapter } from '../src/cloud.js';
import { DiagnosticError } from '../src/failure.js';
import { OllamaAdapter, type FetchLike } from '../src/ollama.js';
import { SILENCE_LIMIT_MS } from '../src/silence.js';
import type { ModelRequest } from '../src/core.js';

// A streamed answer may last any time: only a service that sends nothing for the whole limit is given up on.

const input: ModelRequest = { model: 'qwen3.5', messages: [{ role: 'user', content: 'hi' }], stream: true, options: { num_ctx: 1000 } };
const flush = () => new Promise<void>(resolve => setImmediate(resolve));

/** A fetch whose stream sends what the test says, and fails as the real one does when its signal is aborted. */
function service() {
  let stream!: ReadableStreamDefaultController<Uint8Array>, answer!: () => void;
  const fetch_: FetchLike = (_url, init) => new Promise((resolve, reject) => {
    const signal = (init as { signal: AbortSignal }).signal;
    const body = new ReadableStream<Uint8Array>({ start(controller) { stream = controller; } });
    signal.addEventListener('abort', () => { reject(signal.reason); stream.error(signal.reason); });
    answer = () => resolve(new Response(body));
  });
  return { fetch_, answer: () => answer(), send: (text: string) => stream.enqueue(new TextEncoder().encode(text)), close: () => stream.close() };
}

async function drain(source: AsyncIterable<unknown>, into: unknown[]) { for await (const value of source) into.push(value); }

const adapters = [
  { name: 'Ollama', chunk: '{"message":{"thinking":"hm"}}\n', open: (fetch_: FetchLike, signal?: AbortSignal) => new OllamaAdapter(fetch_, 'http://ollama').streamChat(input, signal) },
  { name: 'anthropic', chunk: 'data: {"type":"ping"}\n\n', open: (fetch_: FetchLike, signal?: AbortSignal) => new CloudAdapter('anthropic', fetch_, 'test-key').stream(input, signal) },
  { name: 'openrouter', chunk: 'data: {"choices":[{"delta":{"reasoning":"hm"}}]}\n\n', open: (fetch_: FetchLike, signal?: AbortSignal) => new ChatCompletionsAdapter('openrouter', fetch_, 'test-key').stream(input, signal) },
];

for (const adapter of adapters) {
  test(`${adapter.name}: an answer that keeps arriving outlasts the limit, and silence ends it`, async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const model = service(), received: unknown[] = [];
    const done = drain(adapter.open(model.fetch_, new AbortController().signal), received);
    let failure: unknown; done.catch(error => { failure = error; });
    await flush(); model.answer(); await flush();
    // Five times the limit in total, never silent for a whole one.
    for (let step = 0; step < 6; step++) { t.mock.timers.tick(SILENCE_LIMIT_MS - 1); model.send(adapter.chunk); await flush(); }
    assert.equal(failure, undefined);
    t.mock.timers.tick(SILENCE_LIMIT_MS);
    await assert.rejects(done, (error: DiagnosticError) => {
      assert.equal(error.failure.reason, 'The model service timed out: it sent nothing for too long.');
      assert.equal(error.failure.timeoutMs, SILENCE_LIMIT_MS); assert.equal(error.failure.component, adapter.name);
      return true;
    });
  });

  test(`${adapter.name}: a service that never answers is given up on after the limit`, async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const done = drain(adapter.open(service().fetch_), []);
    const rejected = assert.rejects(done, /sent nothing for too long/);
    await flush(); t.mock.timers.tick(SILENCE_LIMIT_MS); await rejected;
  });
}
