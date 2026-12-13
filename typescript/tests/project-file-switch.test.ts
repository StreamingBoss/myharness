import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { IDBFactory } from 'fake-indexeddb';
import { BrowserStorage } from '../src/browser/storage.js';
import { BrowserHarness } from '../src/browser/harness.js';
import { NodeHarness } from '../src/node/harness.js';
import { SessionStore } from '../src/node/sessions.js';
import { isTurnSetup, revertChange, setupChanges, type SetupChange, type TurnSetup } from '../src/setup-changes.js';
import { replayPlan, sessionAtStep } from '../src/replay.js';
import { turnAction } from '../src/transport.js';
import type { ModelRequest } from '../src/core.js';
import { collect } from './browser-fixture.js';

// The "Project file" switch: when it is off, the project instructions file (AGENTS.md) is left out of the system message.

const base: TurnSetup = { provider: 'ollama', model: 'qwen', context_length: 8192, prompt: 'burglar', agent: '', tools: ['read_file'] };

test('switching the project file is a setup change that can be undone', () => {
  const off: TurnSetup = { ...base, project_file: false };
  // A session saved before the switch existed has no value: the file was sent.
  assert.deepEqual(setupChanges(base, { ...base, project_file: true }, [], 0), []);
  assert.deepEqual(setupChanges(base, off, [], 0), [{ what: 'project_file', from: true, to: false }]);
  assert.deepEqual(setupChanges(off, base, [], 0), [{ what: 'project_file', from: false, to: true }]);
  // Like any change of the system message, it makes earlier thinking invalid.
  assert.deepEqual(setupChanges(base, off, [{ role: 'assistant', content: 'a', thinking: 't' }], 0).map(change => change.what), ['project_file', 'thinking']);
  assert.deepEqual(revertChange(off, { what: 'project_file', from: true, to: false }), base);
  assert.deepEqual(revertChange(base, { what: 'project_file', from: false, to: true }), off);
  assert.equal(isTurnSetup(off), true); assert.equal(isTurnSetup({ ...base, project_file: 'no' }), false);
});

test('a turn request carries the switch, on by default', () => {
  const turn = { use_memory: true, tools: [], agent: '', prompt: '', message: 'hi' };
  assert.equal(turnAction(turn, true).projectFile, true);
  assert.equal(turnAction({ ...turn, project_file: false }, true).projectFile, false);
  assert.equal(turnAction({ ...turn, projectFile: false }, true).projectFile, false);
  assert.throws(() => turnAction({ ...turn, project_file: 'no' }, true), /Invalid turn settings/);
});

const library = { prompts: { burglar: 'You are a burglar.' }, agents: {}, skills: {} };
const turn = { message: 'hello', useMemory: true, tools: ['read_file'], askApproval: false, agent: '', prompt: 'burglar' };
const RULE = 'Always answer in rhymes.';
const systemOf = (events: Record<string, unknown>[]) => JSON.stringify(events.find(event => event.type === 'request'));

test('with the switch off the project file leaves the system message, and the change is recorded before the message', async t => {
  const storage = await BrowserStorage.open('project-file', new IDBFactory()); t.after(() => storage.close());
  const backend = await BrowserHarness.open({ model: 'scripted-demo', storage, library, seed: { 'AGENTS.md': RULE } });
  const first = await collect(backend.submit(turn));
  assert.match(systemOf(first), /# Project instructions \(AGENTS\.md\)/); assert.match(systemOf(first), /Always answer in rhymes/);
  assert.deepEqual(backend.activeSessionRecord().setup, { prompt: 'burglar', agent: '' });
  assert.equal(backend.activeSessionRecord().settings.project_file, true);

  // Off: announced before sending, recorded with the message, and absent from the request and from its list of sections.
  const off = { ...turn, projectFile: false };
  const change: SetupChange = { what: 'project_file', from: true, to: false };
  assert.deepEqual(backend.previewTurn(off), [change]);
  const second = await collect(backend.submit(off));
  assert.deepEqual(second[0], { type: 'setup_changed', changes: [change] });
  assert.doesNotMatch(systemOf(second), /Project instructions|Always answer in rhymes/); assert.match(systemOf(second), /You are a burglar/);
  const sections = (second.find(event => event.type === 'request') as unknown as { system_sections: { name: string }[] }).system_sections;
  assert.deepEqual(sections.map(section => section.name), ['base prompt']);
  const session = backend.activeSessionRecord();
  assert.deepEqual(session.setup, { prompt: 'burglar', agent: '', project_file: false });
  assert.equal(session.last_turn!.project_file, false); assert.equal(session.settings.project_file, false);
  assert.deepEqual(backend.previewTurn(off), []);

  // The inspection of the next request says whether the file is sent; the file itself stays readable.
  const hidden = await backend.explore(off, false), shown = await backend.explore(turn, false);
  assert.equal(hidden.project_file, false); assert.equal(shown.project_file, true);
  assert.deepEqual(hidden.project_instructions, ['AGENTS.md', RULE]);

  // On again: recorded the same way, and the session no longer stores the switch.
  const third = await collect(backend.submit(turn));
  assert.deepEqual(third[0], { type: 'setup_changed', changes: [{ what: 'project_file', from: false, to: true }] });
  assert.match(systemOf(third), /Always answer in rhymes/);
  assert.deepEqual(backend.activeSessionRecord().setup, { prompt: 'burglar', agent: '' });

  // Continuing from an earlier step starts with the switch as that step had it.
  const record = backend.activeSessionRecord(), ends = replayPlan(record).flatMap((step, index) => step.memory === undefined ? [] : [index]);
  assert.equal(ends.length, 3);
  const before = sessionAtStep(record, ends[0]!), during = sessionAtStep(record, ends[1]!);
  assert.deepEqual(before.setup, { prompt: 'burglar', agent: '' }); assert.equal(before.settings.project_file, true); assert.equal('project_file' in before.last_turn!, false);
  assert.deepEqual(during.setup, { prompt: 'burglar', agent: '', project_file: false }); assert.equal(during.settings.project_file, false);

  // The switch is saved with the session's other switches, before any message.
  const patched = await backend.patchSession(record.id, { settings: { project_file: false } });
  assert.equal(patched.settings.project_file, false);
  assert.equal((await backend.patchSession(record.id, { settings: { project_file: 'no' } })).settings.project_file, false);
});

test('a child agent follows the switch of the session that starts it', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'project-file-')); t.after(() => rm(dir, { recursive: true, force: true }));
  await writeFile(path.join(dir, 'AGENTS.md'), RULE);
  const systems: string[] = [];
  const harness = new NodeHarness({ workspace: dir, projectRoot: dir, model: 'qwen3:8b', contextLength: 100_000, sessions: new SessionStore(path.join(dir, 'sessions')), allowSubagents: true, ollama: {
    async *streamChat(payload: ModelRequest) { systems.push(payload.messages[0]!.role === 'system' ? payload.messages[0]!.content : ''); yield JSON.stringify({ message: { content: 'done' }, done: true }); },
    async request() { return {}; },
  } });
  await harness.initialize(); t.after(() => harness.close());
  const nodeTurn = { ...turn, prompt: '', tools: [] };
  await collect(harness.submit(nodeTurn));
  const withFile = await harness.spawnAgent({ task: 'inspect' }); await harness.waitAgent(withFile.id);
  await collect(harness.submit({ ...nodeTurn, projectFile: false }));
  const without = await harness.spawnAgent({ task: 'inspect again' }); await harness.waitAgent(without.id);
  assert.deepEqual(systems.map(system => system.includes(RULE)), [true, true, false, false]);
});
