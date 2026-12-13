import assert from 'node:assert/strict';
import test from 'node:test';
import { IDBFactory } from 'fake-indexeddb';
import { BrowserStorage } from '../src/browser/storage.js';
import { BrowserHarness } from '../src/browser/harness.js';
import { SessionStore } from '../src/node/sessions.js';
import { convertedMessages, isTurnSetup, revertChange, setupChanges, withoutThinking, type SetupChange, type TurnSetup } from '../src/setup-changes.js';
import { replayPlan, sessionAtStep } from '../src/replay.js';
import type { ChatMessage } from '../src/core.js';
import { collect } from './browser-fixture.js';
import { OllamaAdapter } from '../src/ollama.js';

const base: TurnSetup = { provider: 'ollama', model: 'qwen', context_length: 8192, prompt: 'burglar', agent: '', tools: ['read_file', 'use_skill'] };

test('changes between two requests: model, budgets, prompt, agent, tools and skills', () => {
  assert.deepEqual(setupChanges(base, base, [], 0), []);
  const next: TurnSetup = { provider: 'anthropic', model: 'claude', context_length: 4096, max_output_tokens: 1000, prompt: 'policeman', agent: 'pirate', tools: ['write_file'] };
  const memory: ChatMessage[] = [{ role: 'assistant', content: 'a', continuation: { provider: 'openai', items: [] } }, { role: 'assistant', content: 'b', provider_parts: [] }, { role: 'assistant', content: 'c', continuation: { provider: 'anthropic', items: [] } }];
  assert.deepEqual(setupChanges(base, next, memory, 3500), [
    { what: 'model', from: { provider: 'ollama', model: 'qwen' }, to: { provider: 'anthropic', model: 'claude' }, converted: 2 },
    { what: 'context', from: 8192, to: 4096, to_output: 1000, tokens: 3500, effect: 'trim' },
    { what: 'prompt', from: 'burglar', to: 'policeman' },
    { what: 'agent', from: '', to: 'pirate' },
    { what: 'tools', off: ['read_file'], on: ['write_file'] },
    { what: 'skills', from: true, to: false },
  ]);
  // Only a smaller working context can make the next request trim or compact memory.
  const effect = (from: TurnSetup, to: number, tokens: number) => (setupChanges(from, { ...from, context_length: to }, [], tokens)[0] as { effect: unknown }).effect;
  assert.equal(effect(base, 4096, 3700), 'compact'); assert.equal(effect(base, 4096, 1000), null); assert.equal(effect(base, 16384, 8000), null);
  assert.deepEqual(setupChanges({ ...base, max_output_tokens: 500 }, base, [], 0), [{ what: 'context', from: 8192, to: 8192, from_output: 500, tokens: 0, effect: null }]);
  assert.deepEqual(setupChanges({ ...base, tools: [] }, base, [], 0), [{ what: 'tools', off: [], on: ['read_file'] }, { what: 'skills', from: false, to: true }]);
  assert.deepEqual(setupChanges(base, { ...base, model: 'other' }, memory, 0), [{ what: 'model', from: { provider: 'ollama', model: 'qwen' }, to: { provider: 'ollama', model: 'other' }, converted: 0 }]);
  // Vertex Gemini reuses its own parts; another provider's native items are dropped.
  assert.equal(convertedMessages(memory, 'gemini', 'vertex'), 2); assert.equal(convertedMessages(memory, 'openai', 'openai'), 0);
});

test('thinking is removed from an answer, and only thinking', () => {
  const anthropic: ChatMessage = { role: 'assistant', content: 'a', continuation: { provider: 'anthropic', items: [{ type: 'thinking', thinking: 't', signature: 's' }, { type: 'redacted_thinking', data: 'x' }, { type: 'text', text: 'a' }, { type: 'tool_use', id: 'c', name: 'pwd', input: {} }] } };
  assert.deepEqual(withoutThinking(anthropic).continuation!.items, [{ type: 'text', text: 'a' }, { type: 'tool_use', id: 'c', name: 'pwd', input: {} }]);
  const openai: ChatMessage = { role: 'assistant', content: '', continuation: { provider: 'openai', items: [{ type: 'reasoning', encrypted_content: 'e' }] } };
  assert.equal(withoutThinking(openai).continuation, undefined);
  const gemini: ChatMessage = { role: 'assistant', content: 'a', continuation: { provider: 'gemini', items: [{ type: 'thought', signature: 's' }, { type: 'function_call', name: 'pwd', signature: 's' }] } };
  assert.deepEqual(withoutThinking(gemini).continuation!.items, [{ type: 'function_call', name: 'pwd' }]);
  const chat: ChatMessage = { role: 'assistant', content: 'a', continuation: { provider: 'openrouter', items: [{ role: 'assistant', content: 'a', reasoning_details: [{ text: 't' }] }] } };
  assert.deepEqual(withoutThinking(chat).continuation!.items, [{ role: 'assistant', content: 'a' }]);
  const vertex: ChatMessage = { role: 'assistant', content: 'a', thinking: 't', provider_parts: [{ text: 't', thought: true }, { functionCall: { name: 'pwd' }, thoughtSignature: 's' }, { text: 'a' }] };
  const stripped = withoutThinking(vertex);
  assert.deepEqual(stripped.provider_parts, [{ functionCall: { name: 'pwd' } }, { text: 'a' }]); assert.equal(stripped.thinking, undefined);
  assert.equal(withoutThinking({ role: 'assistant', content: 'b', provider_parts: [{ text: 't', thought: true }] }).provider_parts, undefined);
  // Answers without thinking, and other roles, are returned unchanged.
  const plain: ChatMessage = { role: 'assistant', content: 'a', continuation: { provider: 'anthropic', items: [{ type: 'text', text: 'a' }] }, provider_parts: [{ text: 'a' }] };
  assert.equal(withoutThinking(plain), plain);
  const user: ChatMessage = { role: 'user', content: 'q' };
  assert.equal(withoutThinking(user), user);
  // Any change but a budget change drops earlier thinking.
  const memory = [user, anthropic, plain, vertex];
  assert.deepEqual(setupChanges(base, { ...base, tools: ['use_skill'] }, memory, 0).at(-1), { what: 'thinking', replies: 2 });
  assert.deepEqual(setupChanges(base, { ...base, model: 'other' }, memory, 0).at(-1), { what: 'thinking', replies: 2 });
  assert.deepEqual(setupChanges(base, { ...base, context_length: 100 }, memory, 0).map(change => change.what), ['context']);
  assert.deepEqual(revertChange(base, { what: 'thinking', replies: 2 }), base);
});

test('a change can be undone, so a session can be rebuilt as it stood before it', () => {
  const next: TurnSetup = { provider: 'anthropic', model: 'claude', context_length: 4096, max_output_tokens: 1000, prompt: 'policeman', agent: 'pirate', tools: ['write_file'] };
  let setup = next;
  for (const change of setupChanges(base, next, [], 0).reverse()) setup = revertChange(setup, change);
  assert.deepEqual({ ...setup, tools: [...setup.tools].sort() }, { ...base, tools: ['read_file', 'use_skill'] });
  const withOutput = revertChange(base, { what: 'context', from: 2048, to: 8192, from_output: 300, tokens: 0, effect: null });
  assert.equal(withOutput.max_output_tokens, 300); assert.equal(withOutput.context_length, 2048);
  assert.deepEqual(revertChange({ ...base, tools: [] }, { what: 'skills', from: true, to: false }).tools, ['use_skill']);
  assert.deepEqual(revertChange(base, { what: 'skills', from: true, to: false }).tools, base.tools);
  assert.deepEqual(revertChange(base, { what: 'skills', from: false, to: true }).tools, ['read_file']);
});

test('a saved last request setup is checked before it is trusted', () => {
  assert.equal(isTurnSetup(base), true); assert.equal(isTurnSetup({ ...base, max_output_tokens: 10 }), true);
  for (const value of [null, 'x', { ...base, provider: 1 }, { ...base, model: 1 }, { ...base, context_length: 1.5 }, { ...base, max_output_tokens: 'x' }, { ...base, prompt: 1 }, { ...base, agent: 1 }, { ...base, tools: 'x' }, { ...base, tools: [1] }]) assert.equal(isTurnSetup(value), false);
  const store = new SessionStore('/unused'), record = store.create({ model: 'm', context_length: 100, workspace: '/w' }, 'n');
  assert.deepEqual(store.validate({ ...record, last_turn: base }).last_turn, base);
  assert.throws(() => store.validate({ ...record, last_turn: { ...base, tools: 'x' } }), /last request setup/);
});

const library = { prompts: { burglar: 'You are a burglar.', policeman: 'You are a policeman.' }, agents: { pirate: 'Talk like a pirate.' }, skills: { basic: '---\nname: basic\ndescription: examples\n---\nRead first.' } };
const turn = { message: 'hello', useMemory: true, tools: ['read_file', 'use_skill'], askApproval: false, agent: '', prompt: 'burglar' };
async function backendFixture(t: { after(callback: () => unknown): void }) {
  const storage = await BrowserStorage.open('setup', new IDBFactory()); t.after(() => storage.close());
  return BrowserHarness.open({ model: 'scripted-demo', storage, library, seed: { 'README.md': 'Hello\n' } });
}

test('mid-conversation changes are previewed, recorded before the message, and sent from then on', async t => {
  const backend = await backendFixture(t);
  // The first message of a conversation changes nothing.
  assert.deepEqual(backend.previewTurn({ ...turn, prompt: 'policeman' }), []);
  assert.equal((await collect(backend.submit(turn))).some(event => event.type === 'setup_changed'), false);
  assert.deepEqual(backend.activeSessionRecord().last_turn, { provider: 'demo', model: 'scripted-demo', context_length: 8192, prompt: 'burglar', agent: '', tools: ['read_file', 'use_skill'] });
  assert.deepEqual(backend.previewTurn(turn), []);
  assert.deepEqual(backend.previewTurn({ ...turn, useMemory: false, prompt: 'policeman' }), []);
  assert.throws(() => backend.previewTurn({ ...turn, sessionId: 'other' }), /no longer on the active session/);
  const next = { ...turn, prompt: 'policeman', agent: 'pirate', tools: ['write_file'] };
  const preview = backend.previewTurn(next);
  assert.deepEqual(preview.map(change => change.what), ['prompt', 'agent', 'tools', 'skills']);
  assert.deepEqual(preview[0], { what: 'prompt', from: 'burglar', to: 'policeman', from_text: 'You are a burglar.', to_text: 'You are a policeman.' } satisfies SetupChange);
  assert.equal((preview[1] as { to_value: { prompt: string } }).to_value.prompt, 'Talk like a pirate.');
  const events = await collect(backend.submit(next));
  assert.deepEqual(events[0], { type: 'setup_changed', changes: preview });
  const session = backend.activeSessionRecord();
  assert.equal(session.events.findIndex(event => event.type === 'setup_changed') + 1, session.events.map(event => event.type).lastIndexOf('chat_user'));
  assert.deepEqual(session.setup, { prompt: 'policeman', agent: 'pirate' });
  assert.deepEqual(session.snapshots.prompt, { name: 'policeman', text: 'You are a policeman.' });
  assert.equal(session.snapshots.agent!.name, 'pirate');
  const request = events.find(event => event.type === 'request')!;
  assert.match(JSON.stringify(request), /You are a policeman/); assert.doesNotMatch(JSON.stringify(request), /You are a burglar/);
  // The working context changes in the same session; the next message records it.
  await backend.configureModel({ mode: 'demo', contextLength: 2048 });
  assert.equal(backend.activeSessionRecord().id, session.id); assert.equal(backend.activeSessionRecord().context_length, 2048);
  assert.deepEqual(backend.previewTurn(next).map(change => change.what), ['context']);
  await backend.configureModel({ mode: 'demo', contextLength: 2048 });
  await backend.configureModel({ mode: 'demo', contextLength: 4096, maxOutputTokens: 1000 }, true);
  assert.notEqual(backend.activeSessionRecord().id, session.id);
  // Reset forgets the last request: the next message starts a new conversation.
  await backend.activateSession(session.id); await backend.reset();
  assert.equal(backend.activeSessionRecord().last_turn, undefined);
});

test('after a change, earlier thinking leaves memory and the next request', async t => {
  const backend = await backendFixture(t);
  await collect(backend.submit(turn));
  const memory = (backend as unknown as { state: { memory: ChatMessage[] } }).state.memory;
  const index = memory.findIndex(message => message.role === 'assistant');
  const before = { ...memory[index]!, continuation: { provider: 'anthropic', items: [{ type: 'thinking', thinking: 'secret plan', signature: 's' }, { type: 'text', text: 'hi' }] } };
  memory[index] = before;
  // The same setup keeps the thinking.
  assert.deepEqual(backend.previewTurn(turn), []);
  const events = await collect(backend.submit({ ...turn, tools: ['read_file'] }));
  assert.deepEqual((events[0] as unknown as { changes: SetupChange[] }).changes.at(-1), { what: 'thinking', replies: 1 });
  assert.deepEqual(memory[index]!.continuation!.items, [{ type: 'text', text: 'hi' }]);
  assert.equal(before.continuation.items.length, 2);
  assert.doesNotMatch(JSON.stringify(backend.activeSessionRecord().memory), /secret plan/);
});

test('a session saved before changes were recorded compares with its saved setup', async t => {
  const backend = await backendFixture(t);
  await collect(backend.submit(turn));
  delete (backend as unknown as { session: { last_turn?: unknown } }).session.last_turn;
  assert.deepEqual(backend.previewTurn(turn), []);
  assert.deepEqual(backend.previewTurn({ ...turn, prompt: 'policeman' }).map(change => change.what), ['prompt']);
});

test('continuing from a step before a change starts with the setup that step had', async t => {
  const backend = await backendFixture(t);
  await collect(backend.submit(turn));
  await collect(backend.submit({ ...turn, prompt: 'policeman', agent: 'pirate', tools: ['write_file'] }));
  await backend.configureModel({ mode: 'demo', contextLength: 2048, maxOutputTokens: 1000 });
  await collect(backend.submit({ ...turn, prompt: 'policeman', agent: 'pirate', tools: ['write_file'] }));
  await collect(backend.submit({ ...turn, prompt: 'burglar', agent: 'pirate', tools: ['write_file'] }));
  const session = backend.activeSessionRecord(), steps = replayPlan(session);
  const ends = steps.flatMap((step, index) => step.memory === undefined ? [] : [index]);
  assert.equal(ends.length, 4);
  const first = sessionAtStep(session, ends[0]!);
  assert.deepEqual({ ...first.last_turn, tools: [...first.last_turn!.tools].sort() }, { provider: 'demo', model: 'scripted-demo', context_length: 8192, prompt: 'burglar', agent: '', tools: ['read_file', 'use_skill'] });
  assert.deepEqual(first.setup, { prompt: 'burglar', agent: '' }); assert.deepEqual([...first.settings.tools].sort(), ['read_file', 'use_skill']);
  assert.deepEqual(first.snapshots.prompt, { name: 'burglar', text: 'You are a burglar.' }); assert.deepEqual(first.snapshots.agent, { name: '', value: null });
  assert.equal(first.context_length, 8192); assert.equal('max_output_tokens' in first, false);
  const second = sessionAtStep(session, ends[1]!);
  assert.equal(second.context_length, 8192); assert.deepEqual(second.setup, { prompt: 'policeman', agent: 'pirate' });
  const last = sessionAtStep(session, ends[2]!);
  assert.equal(last.context_length, 2048); assert.equal(last.max_output_tokens, 1000);
  // An imported session is untrusted: a change that cannot be undone refuses the continuation.
  const broken = structuredClone(session); broken.events.find(event => event.type === 'setup_changed')!.changes = [{ what: 'model' }];
  assert.throws(() => sessionAtStep(broken, ends[0]!), /cannot be continued/);
  // A recorded change without the replaced text restores an empty prompt.
  const textless = structuredClone(session); delete ([...textless.events].reverse().find(event => event.type === 'setup_changed')!.changes as { from_text?: string }[])[0]!.from_text;
  assert.deepEqual(sessionAtStep(textless, ends[2]!).snapshots.prompt, { name: 'policeman', text: '' });
  const noLast = structuredClone(session); delete noLast.last_turn;
  assert.equal(sessionAtStep(noLast, ends[0]!).setup.prompt, 'burglar');
});

test('Ollama receives memory from another provider without that provider\'s native items', async () => {
  const posted: string[] = [];
  const adapter = new OllamaAdapter(async (_url, init) => { posted.push(init.body!); return new Response(JSON.stringify({ message: { content: 'ok' }, done: true }) + '\n'); }, 'http://ollama');
  const messages: ChatMessage[] = [{ role: 'user', content: 'q' }, { role: 'assistant', content: 'a', continuation: { provider: 'openai', items: [{ secret: 1 }] } }, { role: 'assistant', content: 'b', provider_parts: [{ secret: 2 }] }];
  for await (const _ of adapter.streamChat({ provider: 'ollama', model: 'qwen', messages, stream: true, options: { num_ctx: 100 } } as never)) { /* drain */ }
  assert.deepEqual(JSON.parse(posted[0]!).messages, [{ role: 'user', content: 'q' }, { role: 'assistant', content: 'a' }, { role: 'assistant', content: 'b' }]);
});

test('a service error keeps the answer for a post-mortem: status, request ID and body, never the body of a key error', async () => {
  const { serviceError, failureDetails, presentFailure, ServiceError } = await import('../src/failure.js');
  const refused = await serviceError('anthropic', new Response(JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message: 'messages.3: bad\nblock' } }), { status: 400, headers: { 'request-id': 'req_1' } }), 'Check provider availability.');
  assert.ok(refused instanceof ServiceError);
  assert.equal(refused.message, 'anthropic refused the request (HTTP 400). The service says: messages.3: bad block');
  assert.deepEqual(refused.response, { status: 400, request_id: 'req_1', body: '{"type":"error","error":{"type":"invalid_request_error","message":"messages.3: bad\\nblock"}}', says: 'messages.3: bad block' });
  const failure = failureDetails(refused, 'model', 'anthropic / claude', 'Retry.');
  assert.deepEqual(failure.response, refused.response);
  const shown = presentFailure(failure, '');
  assert.match(shown, /The model service refused this request\./); assert.match(shown, /HTTP 400 · request-id req_1\n\{"type":"error"/);
  // Other shapes of a refusal: a top-level message, a detail, a string error, a body that is not JSON.
  assert.match((await serviceError('mistral', Response.json({ message: 'top' }, { status: 422 }), '')).message, /says: top$/);
  assert.match((await serviceError('groq', Response.json({ detail: 'deep' }, { status: 400 }), '')).message, /says: deep$/);
  assert.match((await serviceError('openrouter', Response.json({ error: 'plain' }, { status: 400 }), '')).message, /says: plain$/);
  assert.equal((await serviceError('openai', new Response('not json', { status: 400 }), '')).message, 'openai refused the request (HTTP 400).');
  assert.equal((await serviceError('openai', Response.json({ error: { code: 1 } }, { status: 400 }), '')).message, 'openai refused the request (HTTP 400).');
  // A key error keeps no body: some services repeat part of the key.
  const key = await serviceError('openai', new Response('Incorrect API key provided: sk-PRIVATE', { status: 401, headers: { 'x-request-id': 'r2' } }), 'Check your API key.');
  assert.deepEqual(key.response, { status: 401, request_id: 'r2' }); assert.equal(key.message, 'openai request failed (HTTP 401). Check your API key.');
  assert.deepEqual((await serviceError('gemini', { status: 403 }, '')).response, { status: 403 });
  assert.deepEqual((await serviceError('gemini', { status: 500, async text() { throw new Error('broken'); } }, 'Retry.')).response, { status: 500 });
  assert.doesNotMatch(presentFailure((await serviceError('gemini', { status: 503 }, 'Retry.')) && failureDetails(await serviceError('gemini', { status: 503 }, 'Retry.')), ''), /request-id/);
});

test('the harness version is one number: package.json, the backend state and the browser file addresses agree', async t => {
  const { readFile } = await import('node:fs/promises');
  const { VERSION } = await import('../src/version.js');
  assert.equal(JSON.parse(await readFile('package.json', 'utf8')).version, VERSION);
  assert.equal((await (await backendFixture(t)).bootstrap()).version, VERSION);
  const html = await readFile('dist/browser/index.html', 'utf8');
  assert.ok(html.includes(`./static/app.js?v=${VERSION}`) && html.includes(`./browser-ui.js?v=${VERSION}`));
  assert.doesNotMatch(html, /(src|href)="\.\/[^"?]+\.(js|css)"/);
});
