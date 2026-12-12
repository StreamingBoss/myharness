import { PROVIDERS, type ModelOption, type Provider } from './model.js';

/** The models one provider offers, in the order the user ranked the providers. */
export interface ProviderModels { provider: Provider; models: ModelOption[] }
export interface ModelChoice { provider: Provider; model: string }
/** What `/model` asked for: nothing (show the current model), or a model name with an optional provider. */
export type ModelCommand = { show: true } | { show: false; name: string; provider?: Provider };
export type ModelMatch = { found: ModelChoice } | { candidates: ModelChoice[] };

/**
 * Reads `/model`, `/model <name>` or `/model <name>:<provider>`; any other text is not a model command.
 * The provider suffix is read only when it names a provider, so Ollama tags such as `qwen3:8b` and OpenRouter IDs such as
 * `deepseek/deepseek-chat:free` stay whole model names.
 */
export function parseModelCommand(text: string): ModelCommand | undefined {
  const match = /^\/model(?:\s+(.*))?$/s.exec(text.trim());
  if (!match) return undefined;
  const argument = (match[1] ?? '').trim();
  if (!argument) return { show: true };
  const colon = argument.lastIndexOf(':'), suffix = argument.slice(colon + 1).trim().toLowerCase();
  if (colon > 0 && PROVIDERS.includes(suffix as Provider)) return { show: false, name: argument.slice(0, colon).trim(), provider: suffix as Provider };
  return { show: false, name: argument };
}

/** A model ID without the vendor that routers such as OpenRouter put first: `anthropic/claude-x` and `claude-x` are one model. */
const base = (id: string) => id.slice(id.lastIndexOf('/') + 1).toLowerCase();

/**
 * Finds a model by its exact ID first, then by a part of its ID or label, ignoring case. Providers are searched in the given
 * order, so the first one that has the model wins. A part that matches more than one model returns the candidates instead.
 */
export function findModel(lists: ProviderModels[], name: string, provider?: Provider): ModelMatch {
  const searched = lists.filter(list => provider === undefined || list.provider === provider);
  const wanted = name.toLowerCase();
  for (const list of searched) {
    const exact = list.models.find(model => model.id.toLowerCase() === wanted || base(model.id) === wanted);
    if (exact) return { found: { provider: list.provider, model: exact.id } };
  }
  const partial = searched.flatMap(list => list.models.filter(model => model.id.toLowerCase().includes(wanted) || model.label.toLowerCase().includes(wanted)).map(model => ({ provider: list.provider, model: model.id })));
  // The same model offered by two providers is one model: the first provider has it.
  if (new Set(partial.map(choice => base(choice.model))).size === 1) return { found: partial[0]! };
  return { candidates: partial };
}
