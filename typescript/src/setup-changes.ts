import type { ChatMessage } from './core.js';
import type { Agent } from './catalog.js';

/**
 * What one request was sent with. The session keeps the last one, so the next message can tell what changed in between:
 * a learner may switch the model, the system prompt, the agent, the tools or the budget in the middle of a conversation.
 */
export interface TurnSetup {
  provider: string;
  model: string;
  context_length: number;
  max_output_tokens?: number;
  prompt: string;
  agent: string;
  tools: string[];
  /** `false`: the project instructions file is left out of the system message. Absent in sessions saved before the switch existed: sent. */
  project_file?: boolean;
}

export interface ModelSetup { provider: string; model: string }

/**
 * One change between two requests. The backend records them as a `setup_changed` event before the message they apply to,
 * and returns them before sending so the interface can ask the user to acknowledge them. Each change carries its previous
 * value, so a session can be rebuilt as it stood at an earlier step.
 */
export type SetupChange =
  /** The whole conversation goes to another model. `converted`: messages re-sent without the parts only the previous provider understands. */
  | { what: 'model'; from: ModelSetup; to: ModelSetup; converted: number }
  /** The working context or the output budget changed. `effect` predicts what the next request does to memory, from `tokens`, the size of the last request. */
  | { what: 'context'; from: number; to: number; from_output?: number; to_output?: number; tokens: number; effect: 'trim' | 'compact' | null }
  | { what: 'prompt'; from: string; to: string; from_text?: string; to_text?: string }
  | { what: 'agent'; from: string; to: string; from_value?: Agent | null; to_value?: Agent | null }
  /** The project instructions file (AGENTS.md) joins or leaves the system message. */
  | { what: 'project_file'; from: boolean; to: boolean }
  | { what: 'tools'; off: string[]; on: string[] }
  /** Skills are offered through the use_skill tool: switching it off removes the skill list from every request. */
  | { what: 'skills'; from: boolean; to: boolean }
  /** Earlier answers whose thinking is no longer sent, because the model, system prompt or tools it was produced with changed. */
  | { what: 'thinking'; replies: number };

const SKILL_TOOL = 'use_skill';
/** The thresholds of the context check in the core: old tool output is trimmed at 75%, compaction is attempted at 90%. */
const TRIM = 0.75, COMPACT = 0.9;

/** Messages that carry parts only `previous` understands, which the adapters drop when they send memory to `next`. */
export function convertedMessages(memory: ChatMessage[], previous: string, next: string): number {
  if (previous === next) return 0;
  // Vertex Gemini parts are reused only by Vertex; native items only by the provider that returned them.
  return memory.filter(message => (message.continuation && message.continuation.provider !== next) || (message.provider_parts && next !== 'vertex')).length;
}

/** Items and fields that hold a model's thinking, as each provider returns it: Anthropic, OpenAI Responses, Gemini, Chat Completions. */
const THINKING_ITEMS = new Set(['thinking', 'redacted_thinking', 'reasoning', 'thought']);
const THINKING_FIELDS = ['signature', 'reasoning', 'reasoning_content', 'reasoning_details'];

/**
 * An answer without its thinking, or the same message when it has none. Providers tie thinking to the model, the system
 * prompt and the tools it was produced with (Anthropic rejects a thinking block whose setup changed), so after such a
 * change earlier thinking is left out. Everything else in the answer is still sent as the provider returned it.
 */
export function withoutThinking(message: ChatMessage): ChatMessage {
  if (message.role !== 'assistant') return message;
  let changed = false;
  const result: ChatMessage = { ...message };
  if (result.thinking !== undefined) { delete result.thinking; changed = true; }
  if (message.continuation) {
    const items = message.continuation.items.flatMap(item => {
      if (THINKING_ITEMS.has(String(item.type))) { changed = true; return []; }
      const kept = { ...item };
      for (const field of THINKING_FIELDS) if (field in kept) { delete kept[field]; changed = true; }
      return [kept];
    });
    if (items.length) result.continuation = { ...message.continuation, items }; else delete result.continuation;
  }
  if (message.provider_parts) {
    const parts = message.provider_parts.flatMap(part => {
      if (part.thought === true) { changed = true; return []; }
      if (!('thoughtSignature' in part)) return [part];
      const { thoughtSignature: _signature, ...kept } = part; changed = true; return [kept];
    });
    if (parts.length) result.provider_parts = parts; else delete result.provider_parts;
  }
  return changed ? result : message;
}

export function setupChanges(previous: TurnSetup, next: TurnSetup, memory: ChatMessage[], lastPromptTokens: number): SetupChange[] {
  const changes: SetupChange[] = [];
  if (previous.provider !== next.provider || previous.model !== next.model) {
    changes.push({ what: 'model', from: { provider: previous.provider, model: previous.model }, to: { provider: next.provider, model: next.model }, converted: convertedMessages(memory, previous.provider, next.provider) });
  }
  if (previous.context_length !== next.context_length || previous.max_output_tokens !== next.max_output_tokens) {
    const limit = next.context_length, smaller = next.context_length < previous.context_length;
    const effect = !smaller ? null : lastPromptTokens >= limit * COMPACT ? 'compact' : lastPromptTokens >= limit * TRIM ? 'trim' : null;
    changes.push({ what: 'context', from: previous.context_length, to: next.context_length,
      ...(previous.max_output_tokens !== undefined ? { from_output: previous.max_output_tokens } : {}), ...(next.max_output_tokens !== undefined ? { to_output: next.max_output_tokens } : {}),
      tokens: lastPromptTokens, effect });
  }
  if (previous.prompt !== next.prompt) changes.push({ what: 'prompt', from: previous.prompt, to: next.prompt });
  if (previous.agent !== next.agent) changes.push({ what: 'agent', from: previous.agent, to: next.agent });
  if ((previous.project_file !== false) !== (next.project_file !== false)) changes.push({ what: 'project_file', from: previous.project_file !== false, to: next.project_file !== false });
  const before = new Set(previous.tools), after = new Set(next.tools);
  const off = previous.tools.filter(name => !after.has(name) && name !== SKILL_TOOL), on = next.tools.filter(name => !before.has(name) && name !== SKILL_TOOL);
  if (off.length || on.length) changes.push({ what: 'tools', off, on });
  if (before.has(SKILL_TOOL) !== after.has(SKILL_TOOL)) changes.push({ what: 'skills', from: before.has(SKILL_TOOL), to: after.has(SKILL_TOOL) });
  // A budget change leaves the request's setup as it was; any other change makes earlier thinking invalid.
  if (changes.some(change => change.what !== 'context')) {
    const replies = memory.filter(message => withoutThinking(message) !== message).length;
    if (replies) changes.push({ what: 'thinking', replies });
  }
  return changes;
}

/** The setup before `change`: used to rebuild a session as it stood before later changes. */
export function revertChange(setup: TurnSetup, change: SetupChange): TurnSetup {
  const result = { ...setup, tools: [...setup.tools] };
  if (change.what === 'model') { result.provider = change.from.provider; result.model = change.from.model; }
  else if (change.what === 'context') {
    result.context_length = change.from;
    if (change.from_output !== undefined) result.max_output_tokens = change.from_output; else delete result.max_output_tokens;
  } else if (change.what === 'prompt') result.prompt = change.from;
  else if (change.what === 'agent') result.agent = change.from;
  else if (change.what === 'project_file') { if (change.from) delete result.project_file; else result.project_file = false; }
  else if (change.what === 'thinking') { /* Memory, not setup: dropped thinking stays dropped. */ }
  else if (change.what === 'tools') result.tools = [...result.tools.filter(name => !change.on.includes(name)), ...change.off];
  else if (change.from) { if (!result.tools.includes(SKILL_TOOL)) result.tools.push(SKILL_TOOL); }
  else result.tools = result.tools.filter(name => name !== SKILL_TOOL);
  return result;
}

/** A saved `last_turn` value, checked: imported sessions are untrusted. */
export function isTurnSetup(value: unknown): value is TurnSetup {
  if (!value || typeof value !== 'object') return false;
  const setup = value as Record<string, unknown>;
  return typeof setup.provider === 'string' && typeof setup.model === 'string' && Number.isSafeInteger(setup.context_length)
    && (setup.max_output_tokens === undefined || Number.isSafeInteger(setup.max_output_tokens))
    && typeof setup.prompt === 'string' && typeof setup.agent === 'string' && (setup.project_file === undefined || typeof setup.project_file === 'boolean') && Array.isArray(setup.tools) && setup.tools.every(name => typeof name === 'string');
}
