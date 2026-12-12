import assert from 'node:assert/strict';
import test from 'node:test';
import { IDBFactory } from 'fake-indexeddb';
import { BrowserStorage, MemoryStorage } from '../src/browser/storage.js';
import { BrowserSessions } from '../src/browser/sessions.js';
import { createSession } from '../src/sessions.js';
import { loadBrowserHarness } from '../src/browser/startup.js';
import { BrowserHarness } from '../src/browser/harness.js';
import * as sdk from '../src/browser/index.js';

function global(t: { after(callback: () => void): void }, name: string, value: unknown) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, name);
  Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
  t.after(() => { if (previous) Object.defineProperty(globalThis, name, previous); else Reflect.deleteProperty(globalThis, name); });
}

test('IndexedDB store persists independent snapshots and session saves recover after a rejected transaction', async t => {
  const factory = new IDBFactory(), storage = await BrowserStorage.open('test', factory); t.after(() => storage.close());
  const sessions = new BrowserSessions(storage), record = createSession({ workspace: '/workspace', model: 'scripted-demo', context_length: 4096 });
  t.mock.method(Date, 'now', () => 1_800_000_000_000);
  const original = storage.put.bind(storage); let failed = false;
  t.mock.method(storage, 'put', async (store: string, key: string, value: unknown) => { if (!failed) { failed = true; throw new Error('quota exceeded'); } await original(store, key, value); });
  await assert.rejects(sessions.save(record), /quota/); record.name = 'saved'; await sessions.save(record); record.name = 'mutated'; assert.equal((await sessions.load(record.id)).name, 'saved');
  await assert.rejects(sessions.load('missing'), /session/);
  const other = createSession({ workspace: '/workspace', model: 'scripted-demo', context_length: 4096 }); await sessions.save(other); assert.equal((await sessions.list()).length, 2);
  assert.equal((await sessions.list())[0]!.id, other.id);
  assert.ok(other.updated_at > (await sessions.load(record.id)).updated_at);
  // A deletion waits for the saves already queued, so the session does not come back.
  const late = sessions.save(other), removed = sessions.delete(other.id); await late; await removed;
  assert.deepEqual((await sessions.list()).map(saved => saved.id), [record.id]); await assert.rejects(sessions.load(other.id), /session/);
  const memory = new MemoryStorage(); await memory.delete('sessions', 'none'); await memory.put('sessions', 'a', 1); await memory.delete('sessions', 'a'); assert.deepEqual(await memory.all('sessions'), []);
  // A version upgrade invokes the open database's versionchange handler and closes it.
  await new Promise<void>((resolve, reject) => { const request = factory.open('test', 2); request.onsuccess = () => { request.result.close(); resolve(); }; request.onerror = () => reject(request.error); });
  await assert.rejects(storage.get('settings', 'x'), { name: 'InvalidStateError' });
});

test('IndexedDB open, read and transaction failures remain explicit, including blocked storage', async () => {
  type Request = { result?: unknown; error?: unknown; onupgradeneeded?: () => void; onsuccess?: () => void; onerror?: () => void; onblocked?: () => void };
  const open = (event: 'onerror' | 'onblocked') => ({ open() { const request: Request = { error: new Error('open error') }; queueMicrotask(() => request[event]!()); return request; } }) as unknown as IDBFactory;
  await assert.rejects(BrowserStorage.open('error', open('onerror')), /open error/); await assert.rejects(BrowserStorage.open('blocked', open('onblocked')), /blocked/);
  let abortedError: unknown = new Error('quota');
  const database = { close() {}, transaction() {
    const transaction = { error: abortedError, onabort: undefined as (() => void) | undefined, objectStore() { return {
      get() { const request: Request = { error: new Error('read error') }; queueMicrotask(() => request.onerror!()); return request; },
      getAll() { const request: Request = { result: [] }; queueMicrotask(() => request.onsuccess!()); return request; },
      put() { queueMicrotask(() => transaction.onabort!()); },
      delete() { queueMicrotask(() => transaction.onabort!()); },
    }; } }; return transaction;
  } };
  const factory = { open() { const request: Request = { result: database }; queueMicrotask(() => request.onsuccess!()); return request; } } as unknown as IDBFactory;
  const storage = await BrowserStorage.open('broken', factory); await assert.rejects(storage.get('settings', 'x'), /read error/); assert.deepEqual(await storage.all('sessions'), []);
  await assert.rejects(storage.put('settings', 'x', 1), /quota/); abortedError = null; await assert.rejects(storage.put('settings', 'x', 1), /transaction aborted/); await assert.rejects(storage.delete('settings', 'x'), /transaction aborted/); storage.close();
});

test('browser startup loads the packaged library, reports fetch failures and closes storage on initialization failure', async t => {
  global(t, 'indexedDB', new IDBFactory());
  const library = { agents: {}, prompts: {}, skills: {}, workspace: { 'README.md': 'seed' } };
  t.mock.method(globalThis, 'fetch', async () => Response.json(library));
  const started = await loadBrowserHarness('startup', 'http://static/library.json');
  assert.equal(started.state.workspace, '/workspace');
  // No model is connected at startup: the default is Ollama and the page is told to show its connect card.
  assert.equal(started.state.model, 'qwen3:8b');
  const first = await started.bootstrap(); assert.equal(first.provider, 'ollama'); assert.equal(first.model_connected, false);
  await started.configureModel({ provider: 'demo' });
  // The retired scripted demo stays loadable for saved sessions and tests, but never counts as a connected model.
  assert.equal((await started.bootstrap()).model_connected, false);
  const demoSession = started.activeSessionRecord().id;
  const migrated = await loadBrowserHarness('startup', 'http://static/library.json');
  assert.equal(migrated.state.model, 'scripted-demo');
  assert.equal(migrated.state.provider, 'demo');
  assert.equal((await migrated.getSession(demoSession)).model, 'scripted-demo');
  assert.equal(migrated.activeSessionRecord().id, demoSession);
  // A session saved by a build that predates the keep-demo mark is migrated: the page opens on a fresh, unconnected session.
  const storage = await BrowserStorage.open('startup'); await storage.put('settings', 'keep-demo', false); storage.close();
  const stale = await loadBrowserHarness('startup', 'http://static/library.json');
  assert.notEqual(stale.activeSessionRecord().id, demoSession);
  assert.equal(stale.state.model, 'qwen3:8b'); assert.equal(stale.state.provider, 'ollama'); assert.equal((await stale.bootstrap()).model_connected, false);
  assert.equal((await stale.getSession(demoSession)).model, 'scripted-demo');
  const reopened = await loadBrowserHarness('startup', 'http://static/library.json');
  assert.equal((await loadBrowserHarness('startup', 'http://static/library.json', true)).activeSessionRecord().id, reopened.activeSessionRecord().id);
  assert.equal(reopened.activeSessionRecord().id, stale.activeSessionRecord().id); assert.equal(reopened.state.provider, 'ollama');
  assert.ok(sdk.BrowserHarness); assert.ok(sdk.WorkerClient); assert.ok(sdk.DemoModel); assert.ok(sdk.OllamaAdapter);
  t.mock.method(globalThis, 'fetch', async () => new Response('', { status: 404 })); await assert.rejects(loadBrowserHarness('failed', 'http://static/library.json'), /instruction library/);
  t.mock.method(globalThis, 'fetch', async () => Response.json({ ...library, workspace: { '.': '' } }));
  await assert.rejects(loadBrowserHarness('bad', 'http://static/library.json'), /name/);
});

test('a fresh visit opens on an empty session with the latest model; a reload reopens the latest session', async t => {
  const storage = await BrowserStorage.open('fresh', new IDBFactory()); t.after(() => storage.close());
  const options = { model: 'scripted-demo', storage, library: { agents: {}, prompts: {}, skills: {} }, seed: { 'README.md': 'Hello\n' } };
  const turn = { message: 'hello', useMemory: true, tools: [], askApproval: true, agent: '', prompt: '' };
  // Nothing saved yet: the first visit keeps the one empty session.
  const first = await BrowserHarness.open({ ...options, fresh: true }), used = first.activeSessionRecord().id;
  assert.equal((await first.listSessions()).length, 1);
  for await (const _event of first.submit(turn)) { /* one saved turn */ }
  // A reload reopens it; a fresh visit opens a new empty session and keeps the used one in the list.
  assert.equal((await BrowserHarness.open(options)).activeSessionRecord().id, used);
  const visit = await BrowserHarness.open({ ...options, fresh: true }), empty = visit.activeSessionRecord();
  assert.notEqual(empty.id, used); assert.deepEqual([empty.events, empty.memory, empty.model], [[], [], 'scripted-demo']);
  assert.deepEqual((await visit.listSessions()).map(record => record.id).sort(), [empty.id, used].sort());
  // The next fresh visit reuses the session that is still empty: empty sessions do not pile up.
  const again = await BrowserHarness.open({ ...options, fresh: true });
  assert.equal(again.activeSessionRecord().id, empty.id); assert.equal((await again.listSessions()).length, 2);
  // Memory alone (a session whose transcript was not kept) also counts as used.
  const record = await again.getSession(empty.id); record.memory.push({ role: 'user', content: 'kept' }); await new BrowserSessions(storage).save(record);
  assert.notEqual((await BrowserHarness.open({ ...options, fresh: true })).activeSessionRecord().id, empty.id);
});

test('Worker entrypoint loads its own backend and dispatches messages without a DOM', async t => {
  global(t, 'indexedDB', new IDBFactory());
  t.mock.method(globalThis, 'fetch', async () => Response.json({ agents: {}, prompts: {}, skills: {}, workspace: {} }));
  let callback: (event: { data: unknown }) => void = () => {}; let resolve: (message: unknown) => void = () => {};
  const response = new Promise<unknown>(done => { resolve = done; });
  global(t, 'self', { location: { href: 'http://static/backend-worker.js?database=entry-test' }, addEventListener(_type: string, listener: typeof callback) { callback = listener; }, postMessage(message: unknown) { resolve(message); } });
  await import('../src/browser/worker-entry.js'); callback({ data: { id: 'entry', action: 'bootstrap', payload: {} } });
  assert.equal((await response as { type: string }).type, 'result');
  const defaultResponse = new Promise<unknown>(done => { resolve = done; });
  global(t, 'self', { location: { href: 'http://static/backend-worker.js' }, addEventListener(_type: string, listener: typeof callback) { callback = listener; }, postMessage(message: unknown) { resolve(message); } });
  const entry = '../src/browser/worker-entry.js'; await import(entry + '?defaults'); callback({ data: { id: 'default-entry', action: 'bootstrap', payload: {} } });
  assert.equal((await defaultResponse as { type: string }).type, 'result');
});
