import type { ChatMessage } from './core.js';

export interface PortableCall { id: string; name: string; arguments: Record<string, unknown> }

/**
 * Memory written by another model, sent to this one. A provider replays its own assistant turns exactly as it returned them;
 * a turn from another provider (or from Ollama, which keeps no native items) is sent as plain text and tool calls instead.
 * Its call IDs are replaced with fresh ones every provider accepts (Mistral requires nine letters or digits), and the tool
 * results that follow are matched to them: by the original ID, else by tool name, else in order.
 */
export class ForeignCalls {
  private count = 0;
  private pending: { original?: string; name: string; id: string }[] = [];

  /** The calls of an assistant message from another provider, with their new IDs. */
  assistant(message: ChatMessage): PortableCall[] {
    this.pending = message.tool_calls!.map(call => ({ ...(call.id ? { original: call.id } : {}), name: call.function.name, id: `call${String(++this.count).padStart(5, '0')}` }));
    return message.tool_calls!.map((call, index) => ({ id: this.pending[index]!.id, name: call.function.name, arguments: call.function.arguments ?? {} }));
  }
  /** A native assistant turn: its results keep the IDs the provider gave. */
  native(): void { this.pending = []; }
  /** The call ID to send with a tool result. */
  resultId(message: ChatMessage): string {
    if (this.pending.length) {
      let index = this.pending.findIndex(call => call.original !== undefined && call.original === message.tool_call_id);
      if (index < 0) index = this.pending.findIndex(call => call.name === message.tool_name);
      return this.pending.splice(Math.max(index, 0), 1)[0]!.id;
    }
    if (!message.tool_call_id) throw new Error('Tool result is missing its call ID. Start a new session.');
    return message.tool_call_id;
  }
}
