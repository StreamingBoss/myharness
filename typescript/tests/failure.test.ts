import { SessionStore } from '../src/node/sessions.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Script } from 'node:vm';
import { DiagnosticError, failureDetails, failureText, presentFailure, streamError } from '../src/failure.js';
import { english } from '../src/text.js';
import { BackendError } from '../src/harness.js';
import { NodeHarness } from '../src/node/harness.js';
import { HelperError } from '../src/helper-protocol.js';
import { WorkerClient, type WorkerPort } from '../src/browser/client.js';
import { browserFetch } from '../src/browser/fetch.js';
import type { RpcMessage, RpcRequest } from '../src/browser/worker-host.js';

const action = { message: 'hello', useMemory: true, tools: [], askApproval: true, agent: '', prompt: '' };
test('diagnostics identify model and tokenizer helper failures and retain safe details in saved history', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'harness-failure-')); t.after(() => rm(root, { recursive: true, force: true }));
  const detail = failureDetails(new Error('HTTP 503'), 'model', 'Ollama / q', 'Start Ollama and retry.');
  assert.deepEqual(failureDetails(new DiagnosticError(detail)), detail);
  assert.equal(failureDetails(new BackendError('busy')).source, 'harness');
  assert.equal(failureDetails('offline').reason, 'offline');
  assert.equal(failureText('offline', 'fallback'), 'fallback');
  assert.equal(failureText(new Error('offline'), 'fallback'), 'fallback');
  assert.equal(failureText(new BackendError('offline'), 'fallback'), 'fallback');
  assert.match(failureText(new DiagnosticError(detail), 'fallback'), /Where: Model service.*Ollama/);
  for (const error of [new Error('HTTP 503'), 'offline', new HelperError('Tokenizer helper connection is unavailable', 401)]) {
    const harness = new NodeHarness({ workspace: root, model: 'q', contextLength: 1000, ollama: { async *streamChat() { throw error; } } });
    const events = []; for await (const event of harness.submit(action)) events.push(event);
    const stopped = events.at(-1)!;
    const failure = stopped.failure as typeof detail;
    assert.equal(failure.source, error instanceof HelperError ? 'helper' : 'model');
    assert.match(failure.component, error instanceof HelperError ? /Tokenizer helper/ : /q/);
    assert.ok(failure.reason); assert.ok(failure.recovery);
    assert.deepEqual(harness.activeSessionRecord().events.at(-1)!.failure, failure);
    await harness.close();
  }
});

test('Worker and fetch preserve diagnostic source, reason and recovery', async () => {
  const failure = failureDetails('Workspace is missing.');
  let receive!: (event: { data?: RpcMessage }) => void;
  const worker: WorkerPort = {
    addEventListener(type, callback) { if (type === 'message') receive = callback; }, removeEventListener() {}, terminate() {},
    postMessage(request: RpcRequest) { receive({ data: { id: request.id, type: 'error', message: failure.reason, status: 409, failure } }); },
  };
  const client = new WorkerClient(worker);
  await assert.rejects(client.call('bootstrap'), (error: BackendError) => { assert.deepEqual(error.failure, failure); return true; });
  const response = await browserFetch(client)('/bootstrap');
  assert.equal(response.status, 409); assert.deepEqual((await response.json()).failure, failure);
  client.close();
});

test('chat diagnostics render the same details in live errors and replay without labeling user stops as errors', async () => {
  const html = await readFile('web/static/app.js', 'utf8');
  const helper = html.slice(html.indexOf('function formatFailure('), html.indexOf('async function sendMessage('));
  const output: string[] = [];
  const context = { formatFailure: undefined as unknown as (failure: unknown, fallback: string) => string, responseError: undefined as unknown as (data: unknown) => Error, displayError: undefined as unknown as (error: Error) => string,
    replaySessionEvent: undefined as unknown as (event: unknown) => void,
    printBlock: (_title: string, text: string) => output.push(text), addDivider: (text: string) => output.push(text), t: english.t };
  new Script(helper).runInNewContext(context);
  const failure = failureDetails('HTTP 503', 'model', 'Ollama / q', 'Start Ollama and retry.');
  const displayed = context.displayError(context.responseError({ error: failure.reason, failure }));
  assert.match(displayed, /Source: model/); assert.match(displayed, /Ollama \/ q/); assert.match(displayed, /Reason: HTTP 503/); assert.match(displayed, /Next: Start Ollama/);
  assert.match(context.displayError(context.responseError({ error: 'offline' })), /request could not be completed/);
  assert.match(context.displayError(context.responseError({})), /Request failed/);
  new Script(html.slice(html.indexOf('function replaySessionEvent('), html.indexOf('// A loop-hygiene guard'))).runInNewContext(context);
  context.replaySessionEvent({ type: 'stopped', reason: 'Turn failed', failure });
  assert.deepEqual(output, [displayed, displayed]);
  output.length = 0; context.replaySessionEvent({ type: 'stopped', reason: 'stopped by the user' });
  assert.deepEqual(output, ['stopped by the user', 'stopped by the user']);
  assert.match(html, /printBlock\(t\("STOPPED"\), formatFailure\(event.failure, event.reason\)\)/);
});


test('an invalid tool call rejects its whole batch, answers every call and lets the model correct itself', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'harness-invalid-proposal-')); t.after(() => rm(root, { recursive: true, force: true }));
  for (const provider of ['openai', undefined] as const) {
    const requests: { messages: { role: string; content: string; tool_name?: string }[] }[] = [];
    const harness = new NodeHarness({ workspace: root, ...(provider ? { provider } : {}), model: 'fixture', contextLength: 1000, ollama: {
      async *streamChat(payload: { messages: { role: string; content: string; tool_name?: string }[] }) {
        requests.push(structuredClone(payload));
        yield JSON.stringify(requests.length === 1
          ? { message: { tool_calls: [{ function: { name: 'pwd', arguments: {} } }, { function: { name: 'read_file', arguments: {} } }] }, done: true }
          : { message: { content: 'Fixed.' }, done: true });
      }
    } });
    const runTool = t.mock.method(harness, 'runTool');
    const events = []; for await (const event of harness.submit({ ...action, tools: ['pwd', 'read_file'] })) events.push(event);
    assert.equal(runTool.mock.callCount(), 0);
    const tools = events.filter(event => event.type === 'tool');
    assert.deepEqual(tools.map(event => event.name), ['pwd', 'read_file']);
    assert.match(String(tools[0]!.result), /^not run: another call in this batch was invalid/); assert.equal(tools[0]!.failure, undefined);
    assert.match(String(tools[1]!.result), /^error: missing required argument 'path' for tool 'read_file'\. No tool in this batch was run/);
    const failure = tools[1]!.failure as ReturnType<typeof failureDetails>;
    assert.equal(failure.source, 'model'); assert.equal(failure.component, provider ? `${provider} / fixture` : 'fixture'); assert.match(failure.recovery, /next round/);
    assert.equal(requests.length, 2);
    assert.deepEqual(requests[1]!.messages.slice(-3).map(message => [message.role, message.tool_name]), [['assistant', undefined], ['tool', 'pwd'], ['tool', 'read_file']]);
    const answer = events.filter(event => event.type === 'response').at(-1)!; assert.equal(answer.content, 'Fixed.'); assert.equal(events.at(-1)!.type, 'turn_timing');
    await harness.close();
  }
});

test('harness execution faults are attributed to the harness, including non-Error exceptions', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'harness-execution-failure-')); t.after(() => rm(root, { recursive: true, force: true }));
  for (const error of [new Error('Runtime adapter failed'), 'Runtime adapter unavailable']) {
    const harness = new NodeHarness({ workspace: root, model: 'fixture', contextLength: 1000, ollama: {
      async *streamChat() { yield JSON.stringify({ message: { tool_calls: [{ function: { name: 'pwd', arguments: {} } }] }, done: true }); }
    } });
    t.mock.method(harness, 'runTool', async () => { throw error; });
    const events = []; for await (const event of harness.submit({ ...action, tools: ['pwd'] })) events.push(event);
    const failure = events.at(-1)!.failure as ReturnType<typeof failureDetails>;
    assert.equal(failure.source, 'harness'); assert.match(failure.reason, /Runtime adapter/);
    await harness.close();
  }
});

test('a non-Error persistence rejection records a harness failure and settles the turn', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'harness-storage-failure-')); t.after(() => rm(root, { recursive: true, force: true }));
  const sessions = new SessionStore(root);
  const harness = new NodeHarness({ workspace: root, model: 'q', contextLength: 1000, sessions, ollama: { async *streamChat() { throw new Error('must not request a model'); } } });
  await harness.initialize();
  const save = sessions.save.bind(sessions); let first = true;
  t.mock.method(sessions, 'save', async (...args: Parameters<typeof save>) => { if (first) { first = false; throw 'storage unavailable'; } return save(...args); });
  const events = []; for await (const event of harness.submit(action)) events.push(event);
  const stopped = events.find(event => event.type === 'stopped')!;
  assert.equal(stopped.reason, 'Turn failed: storage unavailable'); assert.equal((stopped.failure as { source: string }).source, 'harness');
  await harness.newSession(); await harness.close();
});

test('a stream error keeps the service explanation without the API key', () => {
  const key = 'AIzaSecretKey123';
  const failed = streamError('gemini', { event_type: 'error', error: { message: `Bad\nthought ${key} signature` } }, key);
  assert.equal(failed.message, 'gemini generation failed; no tools were executed.');
  assert.equal(failed.response.status, 200);
  assert.equal(failed.response.says, 'Bad thought [API key] signature');
  assert.ok(!failed.response.body?.includes(key));
  const shown = presentFailure(failureDetails(failed), 'x');
  assert.match(shown, /reported an error while writing its answer/);
  assert.match(shown, /The service says: Bad thought \[API key\] signature/);
  assert.doesNotMatch(shown, /length limit/);
  assert.equal(streamError('p', { error: 'plain text' }).response.says, 'plain text');
  assert.equal(streamError('p', { message: 'top' }, 'short').response.says, 'top');
  assert.equal(streamError('p', { response: { error: { message: 'from response' } } }).response.says, 'from response');
  assert.equal(streamError('p', { interaction: { error: { message: 'from interaction' } } }).response.says, 'from interaction');
  assert.equal(streamError('p', { error: { message: 'x'.repeat(500) } }).response.says?.length, 400);
  assert.equal('says' in streamError('p', { error: { code: 3 }, response: null }).response, false);
  assert.equal('says' in streamError('p', { error: '   ' }).response, false);
});
