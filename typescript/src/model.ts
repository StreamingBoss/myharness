import type { ChatMessage, ModelChunk, ModelRequest, ToolCall, ToolDefinition } from './core.js';
import type { ModelPort } from './harness.js';
import { unavailable, type TokenInspection, type InspectionPort, type InspectionProgress } from './tokenization.js';
import type { ModelTiming } from './timing.js';

export type Provider = 'demo' | 'ollama' | 'gemini' | 'openai' | 'anthropic' | 'openrouter' | 'groq' | 'mistral' | 'cerebras' | 'custom' | 'vertex';
export const PROVIDERS: readonly Provider[] = ['demo', 'ollama', 'gemini', 'openai', 'anthropic', 'openrouter', 'groq', 'mistral', 'cerebras', 'custom', 'vertex'];
export interface ModelOption { id: string; label: string }
/** context_window: the model's maximum context in tokens, when the provider publishes it. */
export interface ModelDescription { provider: string; ready: boolean; template: string; parameters: string; model_info?: Record<string, unknown>; context_window?: number }
/** The first positive integer among the fields a provider may use for a model's context window, if any. */
export function contextWindow(...values: unknown[]): number | undefined {
  return values.find((value): value is number => Number.isSafeInteger(value) && (value as number) > 0);
}
export interface ModelUsage { input?: number; output?: number; cached?: number; reasoning?: number }
export interface ModelResult {
  message: ChatMessage; thinking: string; usage: ModelUsage;
  status: 'completed' | 'length' | 'blocked' | 'failed'; raw: Record<string, unknown>;
  /** Durations the provider measured itself; absent when it reports none. */
  timing?: ModelTiming;
}
export type ModelEvent = { type: 'delta'; content: string; thinking: string; terminal: boolean } | { type: 'completed'; result: ModelResult };
/** Transport-free boundary. Prepared bodies contain no authentication material. */
export interface ModelAdapter extends InspectionPort {
  prepare(input: ModelRequest): Record<string, unknown>;
  describe(model: string, signal?: AbortSignal): Promise<ModelDescription>;
  /** The model's tokenizer fields, when the provider publishes them. */
  vocabularyInfo?(model: string, signal?: AbortSignal): Promise<Record<string, unknown>>;
  ready(provider: string): boolean;
  stream(input: ModelRequest, signal?: AbortSignal): AsyncIterable<ModelEvent>;
  complete(input: ModelRequest, signal?: AbortSignal): Promise<ModelResult>;
}

export function validateCalls(calls: ToolCall[]): void {
  const ids = new Set<string>();
  for (const call of calls) {
    const args = call.function.arguments;
    if (!call.function.name || (args !== undefined && (!args || typeof args !== 'object' || Array.isArray(args)))) throw new Error('The model returned invalid tool arguments; no tools were executed.');
    if (call.id) {
      if (ids.has(call.id)) throw new Error('The model returned duplicate tool-call IDs; no tools were executed.');
      ids.add(call.id);
    }
  }
}

/**
 * Check every call of a tool batch against the tool schemas that were sent, before any effect runs.
 * Returns one entry per call: the problem, or undefined when that call is valid.
 */
export function toolCallProblems(calls: ToolCall[], tools: ToolDefinition[]): (string | undefined)[] {
  return calls.map(call => {
    const definition = tools.find(tool => tool.function.name === call.function.name);
    if (!definition) return `unknown tool '${call.function.name}': it is not one of the tools in this request`;
    const schema = definition.function.parameters as { required?: string[]; properties?: Record<string, { type: string }> };
    const args = call.function.arguments ?? {};
    const missing = (schema.required ?? []).find(name => args[name] === undefined);
    if (missing !== undefined) return `missing required argument '${missing}' for tool '${call.function.name}'`;
    for (const [name, value] of Object.entries(args)) {
      const type = schema.properties?.[name]?.type;
      if ((type === 'string' && typeof value !== 'string') || (type === 'integer' && !Number.isInteger(value))) return `invalid argument '${name}' for tool '${call.function.name}': expected ${type}`;
    }
    return undefined;
  });
}

/** Compatibility for existing Ollama, Vertex, scripted and injected model ports. */
export class LegacyModelAdapter implements ModelAdapter {
  constructor(readonly port: ModelPort) {}
  ready(): boolean { return true; }
  requestMetadata(input: ModelRequest): Record<string, unknown> { return this.port.requestMetadata?.(input) ?? {}; }
  inspectTokens(input: ModelRequest, signal?: AbortSignal, progress?: InspectionProgress): Promise<TokenInspection> { return this.port.inspectTokens?.(input, signal, progress) ?? Promise.resolve(unavailable(input.model, this.port.provider ?? 'ollama', 'This model adapter does not support token inspection.')); }
  renderPrompt(input: ModelRequest, signal?: AbortSignal): Promise<string> | undefined { return this.port.renderPrompt?.(input, signal); }
  prepare(input: ModelRequest): Record<string, unknown> { return this.port.requestMetadata?.(input).wire_request as Record<string, unknown> ?? input as unknown as Record<string, unknown>; }
  async describe(model: string, signal?: AbortSignal): Promise<ModelDescription> {
    if (!this.port.request) throw new Error('Model adapter does not support inspection or compaction');
    const data = await this.port.request('show', { model }, signal);
    const info = data.model_info;
    return { provider: this.port.provider ?? 'ollama', ready: true, template: String(data.template ?? ''), parameters: String(data.parameters ?? ''), ...(info && typeof info === 'object' ? { model_info: info as Record<string, unknown> } : {}) };
  }
  async vocabularyInfo(model: string, signal?: AbortSignal): Promise<Record<string, unknown>> {
    if (!this.port.request) throw new Error('Model adapter does not support inspection');
    const data = await this.port.request('show', { model, verbose: true }, signal);
    return data.model_info && typeof data.model_info === 'object' ? data.model_info as Record<string, unknown> : {};
  }
  async *stream(input: ModelRequest, signal?: AbortSignal): AsyncGenerator<ModelEvent> {
    yield* legacyEvents(this.port.streamChat(input, signal), () => Boolean(signal?.aborted));
  }
  async complete(input: ModelRequest, signal?: AbortSignal): Promise<ModelResult> {
    if (!this.port.request) throw new Error('Model adapter does not support inspection or compaction');
    const raw = await this.port.request('chat', input, signal);
    const message = raw.message as ChatMessage;
    if (!message || typeof message.content !== 'string') throw new Error('the model returned invalid summary text');
    return { message, thinking: '', usage: {}, status: raw.done_reason === 'length' ? 'length' : 'completed', raw };
  }
}

export async function* legacyEvents(stream: AsyncIterable<string>, stopped: () => boolean = () => false): AsyncGenerator<ModelEvent> {
  let final: ModelChunk = { message: {} };
  const text: string[] = [], thinking: string[] = [], calls: ToolCall[] = [], parts: Record<string, unknown>[] = [];
  for await (const raw of stream) {
    const chunk = JSON.parse(raw) as ModelChunk; final = chunk;
    const content = chunk.message.content ?? '', thought = chunk.message.thinking ?? '';
    text.push(content); thinking.push(thought);
    calls.push(...chunk.message.tool_calls ?? []); parts.push(...chunk.message.provider_parts ?? []);
    yield { type: 'delta', content, thinking: thought, terminal: Boolean(chunk.done) };
  }
  if (stopped()) return;
  if (!final.done) throw new Error('Model stream ended before completion or returned an empty reply; no tools were executed.');
  validateCalls(calls);
  yield { type: 'completed', result: { message: { role: 'assistant', content: text.join(''), ...(calls.length ? { tool_calls: calls } : {}), ...(parts.length ? { provider_parts: parts } : {}) }, thinking: thinking.join(''),
    usage: { input: final.prompt_eval_count ?? 0, output: final.eval_count ?? 0, ...((final.cached_count ?? final.prompt_eval_cached_count) !== undefined ? { cached: (final.cached_count ?? final.prompt_eval_cached_count)! } : {}), ...(final.reasoning_count !== undefined ? { reasoning: final.reasoning_count } : {}) },
    status: (final as ModelChunk & { done_reason?: string }).done_reason === 'length' ? 'length' : 'completed', raw: final as unknown as Record<string, unknown>, ...ollamaTiming(final) } };
}

/** Ollama reports its own load, prefill and decode durations in nanoseconds. */
function ollamaTiming(chunk: ModelChunk): { timing?: ModelTiming } {
  const timing: ModelTiming = {};
  for (const [key, field] of [['load_ms', 'load_duration'], ['prefill_ms', 'prompt_eval_duration'], ['decode_ms', 'eval_duration'], ['total_ms', 'total_duration']] as const) {
    const value = chunk[field];
    if (typeof value === 'number' && value >= 0) timing[key] = value / 1e6;
  }
  return Object.keys(timing).length ? { timing } : {};
}
