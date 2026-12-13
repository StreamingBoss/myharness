import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { IDBFactory } from 'fake-indexeddb';
import { BrowserStorage } from '../src/browser/storage.js';
import { BrowserHarness } from '../src/browser/harness.js';
import { NodeHarness } from '../src/node/harness.js';
import { Catalog } from '../src/node/catalog.js';
import { WorkspaceAdapter } from '../src/node/workspace.js';
import { SessionStore } from '../src/node/sessions.js';
import { createHarnessServer } from '../src/node/http.js';
import type { RuntimePort } from '../src/runtime.js';
import { collect } from './browser-fixture.js';

// A user adds system prompts and agents of their own to the harness's lists. The backend checks and keeps them:
// in browser storage (browser runtime) or in a folder of .md files (Node runtime).

const library = { prompts: { burglar: 'You are a burglar.' }, agents: { pirate: 'Talk like a pirate.' }, skills: {} };
const turn = { message: 'hello', useMemory: true, tools: ['read_file'], askApproval: false, agent: '', prompt: '' };
const ROBOT = 'tools: read_file, fly\n---\nTalk like a robot.';
const names = (entries: Record<string, unknown>[], source: string) => entries.filter(entry => entry.source === source).map(entry => entry.name);

test('the browser backend adds, lists, sends, keeps and deletes the user\'s own system prompts and agents', async t => {
  const factory = new IDBFactory(), storage = await BrowserStorage.open('own', factory); t.after(() => storage.close());
  const options = { model: 'scripted-demo', storage, library, seed: { 'README.md': 'Hello\n' } };
  const backend = await BrowserHarness.open(options);
  const start = await backend.bootstrap() as { own_library: boolean; prompts: Record<string, unknown>[]; agents: Record<string, unknown>[] };
  assert.equal(start.own_library, true); assert.deepEqual(names(start.prompts, 'harness'), ['burglar']); assert.deepEqual(names(start.prompts, 'user'), []);

  // The name is trimmed; the lists come back with the new entry marked as the user's.
  const added = await backend.addOwn({ kind: 'prompt', name: ' Mine 2 ', text: 'Be brief.' });
  assert.deepEqual(added.prompts.map(prompt => [prompt.name, prompt.source, prompt.tokens, prompt.fits]), [['burglar', 'harness', 4, true], ['Mine 2', 'user', 2, true]]);
  // An agent has the format of agents/<name>.md: its tools are read, unknown ones are dropped.
  const withAgent = await backend.addOwn({ kind: 'agent', name: 'robot', text: ROBOT });
  assert.deepEqual(withAgent.agents, [{ name: 'pirate', source: 'harness', tools: [] }, { name: 'robot', source: 'user', tools: ['read_file'] }]);
  assert.deepEqual(await storage.get('settings', 'own-library'), { prompts: { 'Mine 2': 'Be brief.' }, agents: { robot: ROBOT } });

  const events = await collect(backend.submit({ ...turn, prompt: 'Mine 2', agent: 'robot' }));
  // The agent's text is sent after the system prompt, without its `tools:` header.
  const sent = JSON.stringify(events.find(event => event.type === 'request'));
  assert.match(sent, /Be brief\./); assert.match(sent, /Talk like a robot\./); assert.doesNotMatch(sent, /tools: read_file, fly/);

  // What the backend refuses, and why.
  await assert.rejects(backend.addOwn({ kind: 'skill', name: 'x', text: 'x' }), /kind must be "prompt" or "agent"/);
  for (const name of [7, '', '   ', '-dash', 'a/b', '../x', 'x'.repeat(61)]) await assert.rejects(backend.addOwn({ kind: 'prompt', name, text: 'x' }), /Give it a name of 1 to 60/);
  for (const text of [5, '', ' \n']) await assert.rejects(backend.addOwn({ kind: 'prompt', name: 'empty', text }), /The system prompt has no text/);
  await assert.rejects(backend.addOwn({ kind: 'agent', name: 'empty', text: '' }), /The agent has no text/);
  await assert.rejects(backend.addOwn({ kind: 'prompt', name: 'huge', text: 'a'.repeat(1_000_001) }), /longer than 1,000,000 characters/);
  await assert.rejects(backend.addOwn({ kind: 'prompt', name: 'mine 2', text: 'x' }), { message: "The name 'mine 2' is already used by another system prompt.", status: 409 });
  await assert.rejects(backend.addOwn({ kind: 'prompt', name: 'Burglar', text: 'x' }), /already used by another system prompt/);
  await assert.rejects(backend.addOwn({ kind: 'agent', name: 'pirate', text: 'x' }), /already used by another agent/);
  // The two lists have separate names.
  await backend.addOwn({ kind: 'agent', name: 'burglar', text: 'Steal politely.' });

  // Only the user's own entries can be deleted.
  await assert.rejects(backend.deleteOwn({ kind: 'prompt', name: 'burglar' }), { message: "You have not added any system prompt named 'burglar'.", status: 404 });
  await assert.rejects(backend.deleteOwn({ kind: 'agent', name: 'pirate' }), /You have not added any agent named 'pirate'/);
  await assert.rejects(backend.deleteOwn({ kind: 'prompt', name: 7 }), /You have not added any system prompt named '7'/);
  await assert.rejects(backend.deleteOwn({ kind: 'file', name: 'x' }), /kind must be/);

  // A later visit finds them again.
  const reopened = await BrowserHarness.open({ ...options, storage: await BrowserStorage.open('own', factory) });
  const again = await reopened.bootstrap() as { prompts: Record<string, unknown>[]; agents: Record<string, unknown>[] };
  assert.deepEqual(names(again.prompts, 'user'), ['Mine 2']); assert.deepEqual(names(again.agents, 'user'), ['robot', 'burglar']);

  // Deleting removes them from the lists and from storage; the session that was sent with them keeps their text.
  assert.deepEqual(names((await backend.deleteOwn({ kind: 'prompt', name: 'Mine 2' })).prompts, 'user'), []);
  assert.deepEqual(names((await backend.deleteOwn({ kind: 'agent', name: 'robot' })).agents, 'user'), ['burglar']);
  assert.deepEqual(await storage.get('settings', 'own-library'), { prompts: {}, agents: { burglar: 'Steal politely.' } });
  const later = await collect(backend.submit({ ...turn, prompt: 'Mine 2', agent: 'robot' }));
  const kept = JSON.stringify(later.find(event => event.type === 'request'));
  assert.match(kept, /Be brief\./); assert.match(kept, /Talk like a robot\./);

  // A runtime that cannot keep them says so, and the state tells the interface not to offer it.
  const fixed = await BrowserHarness.open({ ...options, storage: await BrowserStorage.open('fixed', factory), runtime: { saveOwn: undefined } as unknown as Partial<RuntimePort> });
  assert.equal((await fixed.bootstrap()).own_library, false);
  await assert.rejects(fixed.addOwn({ kind: 'prompt', name: 'x', text: 'x' }), /does not keep your own system prompts and agents/);
  await assert.rejects(fixed.deleteOwn({ kind: 'prompt', name: 'x' }), /does not keep/);
});

test('the Node backend keeps them as .md files in its library folder and serves them over HTTP', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'myharness-own-')); t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(path.join(root, 'prompts')); await mkdir(path.join(root, 'agents')); await mkdir(path.join(root, 'project/agents'), { recursive: true });
  await writeFile(path.join(root, 'prompts/burglar.md'), 'You are a burglar.');
  await writeFile(path.join(root, 'agents/pirate.md'), 'Talk like a pirate.');
  await writeFile(path.join(root, 'project/agents/local.md'), 'Know this project.');
  const libraryFolder = path.join(root, 'library');
  const harness = new NodeHarness({ workspace: path.join(root, 'project'), projectRoot: root, libraryFolder, model: 'scripted', contextLength: 4000, sessions: new SessionStore(path.join(root, 'sessions')), ollama: { async *streamChat() { yield JSON.stringify({ message: { content: 'ok' }, done: true }); }, async request() { return {}; } } });
  await harness.initialize(); t.after(() => harness.close());
  const server = createHarnessServer(harness); await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve)); t.after(() => server.close());
  const address = server.address(); assert.ok(address && typeof address !== 'string');
  const post = (route: string, body: unknown) => fetch(`http://127.0.0.1:${address.port}${route}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

  // Nothing is there before the first one is added: the folder does not exist yet.
  assert.equal((await harness.bootstrap()).own_library, true); assert.equal(existsSync(libraryFolder), false);
  const added = await post('/library', { kind: 'prompt', name: 'mine', text: 'Be brief.' });
  assert.equal(added.status, 200);
  assert.deepEqual(((await added.json()) as { prompts: Record<string, unknown>[] }).prompts.map(prompt => [prompt.name, prompt.source]), [['burglar', 'harness'], ['mine', 'user']]);
  assert.equal(await readFile(path.join(libraryFolder, 'prompts/mine.md'), 'utf8'), 'Be brief.');
  const agents = ((await (await post('/library', { kind: 'agent', name: 'robot', text: ROBOT })).json()) as { agents: Record<string, unknown>[] }).agents;
  // The harness's agents come first, then the user's, then the project folder's.
  assert.deepEqual(agents.map(agent => [agent.name, agent.source]), [['pirate', 'harness'], ['robot', 'user'], ['local', 'project']]);
  assert.equal(await readFile(path.join(libraryFolder, 'agents/robot.md'), 'utf8'), ROBOT);
  assert.equal((await post('/library', { kind: 'prompt', name: 'MINE', text: 'x' })).status, 409);
  assert.equal((await post('/library/delete', { kind: 'prompt', name: 'burglar' })).status, 404);

  // The catalog reads the folder again each time, so a file dropped there is listed too; only .md files count.
  await writeFile(path.join(libraryFolder, 'prompts/dropped.md'), 'Dropped in.'); await writeFile(path.join(libraryFolder, 'prompts/notes.txt'), 'ignored'); await writeFile(path.join(libraryFolder, 'agents/notes.txt'), 'ignored');
  const catalog = new Catalog(root, new WorkspaceAdapter(path.join(root, 'project')), libraryFolder);
  assert.deepEqual(catalog.ownPrompts(), ['dropped', 'mine']); assert.deepEqual(Object.keys(catalog.prompts()), ['burglar', 'dropped', 'mine']);
  assert.deepEqual(new Catalog(root, new WorkspaceAdapter(path.join(root, 'project'))).ownPrompts(), []);

  const removed = await post('/library/delete', { kind: 'prompt', name: 'mine' });
  assert.deepEqual(names(((await removed.json()) as { prompts: Record<string, unknown>[] }).prompts, 'user'), ['dropped']);
  assert.equal(existsSync(path.join(libraryFolder, 'prompts/mine.md')), false);
  assert.deepEqual(names((await harness.deleteOwn({ kind: 'agent', name: 'robot' })).agents, 'user'), []);

  // Without a library folder the Node backend keeps none.
  const plain = new NodeHarness({ workspace: root, projectRoot: root, model: 'scripted', contextLength: 4000, sessions: new SessionStore(path.join(root, 'plain-sessions')), ollama: { async *streamChat() {}, async request() { return {}; } } });
  await plain.initialize(); t.after(() => plain.close());
  assert.equal((await plain.bootstrap()).own_library, false);
  await assert.rejects(plain.addOwn({ kind: 'prompt', name: 'x', text: 'x' }), /does not keep/);
});
