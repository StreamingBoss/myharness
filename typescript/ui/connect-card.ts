import { failureText } from '../src/failure.js';
import { pageTranslator } from '../src/text.js';
import type { ModelOption } from '../src/model.js';
import type { ModelClient } from '../src/browser/model-controls.js';

/** The connection menu: the only place to connect a model. The page opens it under the model badge and translates it; the controller below only wires it. */
export const CONNECT_CARD_HTML = `<section id="connect-card" class="popover" role="dialog" aria-labelledby="connect-title" hidden>
<div class="connect-head"><h2 id="connect-title" title="The harness runs in this page. The model is a separate service: the harness sends it requests and shows you each one. Add the providers you use, then choose a model.">Connect a model</h2>
<button id="connect-dismiss" type="button" title="Close this without changing the model.">Close</button></div>
<div id="connect-add" class="connect-step">
<select id="connect-provider" aria-label="Provider" title="The service that runs the model."><option value="anthropic" translate="no">Anthropic</option><option value="openai" translate="no">OpenAI</option><option value="gemini" translate="no">Gemini</option><option value="openrouter" translate="no">OpenRouter</option><option value="mistral" translate="no">Mistral</option><option value="groq" translate="no">Groq</option><option value="cerebras" translate="no">Cerebras</option><option value="custom">Custom server</option><option value="ollama">Ollama on this computer</option></select>
<input id="connect-custom-url" aria-label="Server address" placeholder="https://host/v1" spellcheck="false" title="The address of a server that speaks OpenAI-style Chat Completions, such as LM Studio, llama.cpp, vLLM or a company gateway. It must allow this website (CORS). Plain http works only for this computer or your local network." hidden>
<input id="connect-ollama-url" aria-label="Ollama address" value="http://localhost:11434" spellcheck="false" title="Base URL of the Ollama server. It must allow this page origin. Your browser may ask to allow local-network access." hidden>
<input id="connect-api-key" type="password" autocomplete="off" aria-label="API key" placeholder="Paste your API key" title="Sent from this page directly to the provider. Never saved in sessions or exports; kept in this browser only while Remember keys is on.">
<button id="connect-add-key" type="button" title="Check the key by listing the models it can use, and add them below. No model request is sent.">Add</button>
</div>
<div id="connect-ollama-help" hidden>
<p data-i18n-html>This page could not reach Ollama at <code id="connect-ollama-shown"></code>. Ollama only answers websites it was told to allow. Quit Ollama if it is running, start it with this page allowed, then try again:</p>
<p class="connect-os">macOS or Linux</p><pre id="connect-ollama-command"></pre>
<p class="connect-os">Windows (PowerShell)</p><pre id="connect-ollama-command-windows"></pre>
</div>
<div id="connect-saved" class="connect-step" hidden>
<ul id="connect-keys" aria-label="Saved keys" title="The providers added in this browser, in the order /model searches them."></ul>
<button id="connect-forget-all" type="button" title="Remove every key and server address from memory and from this browser. Saved conversations remain.">Forget all keys</button>
</div>
<div class="connect-step">
<label class="toggle" title="Keep the keys you add in this browser, and reconnect the last model when the page opens. Keys are stored unencrypted in this browser; they never go into sessions or exports. Switch off to delete them; they then stay in memory until the page closes."><input id="connect-remember" type="checkbox"> Remember keys in this browser</label>
</div>
<div id="connect-models" class="connect-step" hidden>
<input id="connect-filter" type="search" aria-label="Filter models" placeholder="Filter, e.g. haiku or 5.5" spellcheck="false" title="Show only the models whose name contains this text.">
<button id="connect-refresh" type="button" title="Ask every provider again which models it offers. No model request is sent.">Refresh</button>
<div id="connect-shown-providers" role="group" aria-label="Providers shown" title="Providers whose models are listed. Hiding one keeps its key."></div>
<select id="connect-model" size="8" aria-label="Model" title="The model this session sends requests to. In the chat, /model name or /model name:provider does the same."></select>
<button id="connect-go" class="primary" type="button" title="Use this model. The backend checks that it answers, then the chat is ready.">Connect</button>
</div>
<p id="connect-status" role="status" aria-live="polite"></p>
</section>`;

export interface ConnectCardOptions {
  client: ModelClient;
  /** This page's origin, shown in the Ollama start command. */
  origin: string;
  /** Hands fresh backend state to the page after a change. */
  render(state: Record<string, unknown>): void;
  /** Tells the page the menu opened or closed, so the badge that opens it can show it. */
  shown(open: boolean): void;
  /** Token budgets the user set in Settings, sent with a hosted provider. */
  budgets?(): { contextLength: number };
}
/** A provider as the backend describes it: never a whole key. */
interface KeptProvider { provider: string; key?: string; url?: string; models: ModelOption[] }
const NAMES: Record<string, string> = { anthropic: 'Anthropic', openai: 'OpenAI', gemini: 'Gemini', openrouter: 'OpenRouter', mistral: 'Mistral', groq: 'Groq', cerebras: 'Cerebras', ollama: 'Ollama' };
const CLOUD = ['gemini', 'openai', 'anthropic', 'openrouter', 'mistral', 'groq', 'cerebras', 'custom'];

/** View controller only: it adds keys, lists and connects models through backend actions and renders the state they return. */
export function mountConnectCard(document_: Document, options: ConnectCardOptions): { open(): void; close(): void; update(state: Record<string, unknown>): void } {
  const node = (id: string) => document_.getElementById(id) as HTMLInputElement;
  const text = pageTranslator(), { t } = text;
  const name = (provider: string) => NAMES[provider] ?? t('Custom server');
  const status = (message: string) => { node('connect-status').textContent = message; };
  const failed = (error: unknown) => status(failureText(error, (error as Error).message, text));
  let providers: KeptProvider[] = [], hidden: string[] = [], prompted = false, adding = 0;
  // Closed until the model badge opens it.
  const display = (open: boolean) => { node('connect-card').hidden = !open; options.shown(open); };
  display(false);
  const refresh = async () => options.render(await options.client.call('bootstrap') as Record<string, unknown>);
  /** Runs a backend action, then renders the state it leaves. */
  const act = async (action: string, payload?: Record<string, unknown>) => {
    try { await options.client.call(action, payload); await refresh(); } catch (error) { failed(error); }
  };
  const fields = () => {
    const provider = node('connect-provider').value;
    node('connect-custom-url').hidden = provider !== 'custom'; node('connect-ollama-url').hidden = provider !== 'ollama';
    node('connect-api-key').hidden = provider === 'ollama';
  };
  const element = (tag: string, properties: Record<string, unknown> = {}) => Object.assign(document_.createElement(tag), properties) as unknown as HTMLInputElement;
  const button = (label: string, title: string, aria: string, click: () => unknown, disabled = false) => {
    const item = element('button', { type: 'button', textContent: label, title, disabled }); item.setAttribute('aria-label', aria); item.addEventListener('click', click); return item;
  };
  /** The saved keys: one row each, with its rank and a delete button. */
  const renderKeys = () => {
    node('connect-saved').hidden = !providers.length;
    const order = providers.map(entry => entry.provider);
    const move = (index: number, step: number) => { const next = [...order]; [next[index], next[index + step]] = [next[index + step]!, next[index]!]; void act('setProviderView', { order: next }); };
    node('connect-keys').replaceChildren(...providers.map((entry, index) => {
      const row = element('li');
      row.append(element('span', { textContent: name(entry.provider), className: 'connect-name' }), element('code', { textContent: entry.key ?? entry.url ?? '' }),
        button('↑', t('Search this provider earlier with /model.'), t('Move {name} up', { name: name(entry.provider) }), () => move(index, -1), index === 0),
        button('↓', t('Search this provider later with /model.'), t('Move {name} down', { name: name(entry.provider) }), () => move(index, 1), index === providers.length - 1),
        button('×', t('Forget this key, here and in this browser.'), t('Forget the {name} key', { name: name(entry.provider) }), () => act('forgetKey', { provider: entry.provider })));
      return row;
    }));
  };
  /** The model list: one group per shown provider, filtered by name. The selection survives a new rendering when its model is still listed. */
  const renderModels = () => {
    const list = node('connect-model'), selected = list.value, filter = node('connect-filter').value.trim().toLowerCase();
    node('connect-models').hidden = !providers.length;
    node('connect-shown-providers').replaceChildren(...providers.map(entry => {
      const box = element('input', { type: 'checkbox', checked: !hidden.includes(entry.provider) });
      box.addEventListener('change', () => void act('setProviderView', { hidden: box.checked ? hidden.filter(item => item !== entry.provider) : [...hidden, entry.provider] }));
      const label = element('label'); label.append(box, name(entry.provider)); return label;
    }));
    list.replaceChildren(...providers.filter(entry => !hidden.includes(entry.provider)).flatMap(entry => {
      const models = entry.models.filter(model => !filter || model.id.toLowerCase().includes(filter) || model.label.toLowerCase().includes(filter));
      if (!models.length) return [];
      const group = element('optgroup', { label: name(entry.provider) });
      group.append(...models.map(model => element('option', { value: entry.provider + ' ' + model.id, textContent: model.label })));
      return [group];
    }));
    list.value = selected;
  };
  const add = async () => {
    const provider = node('connect-provider').value, ollama = provider === 'ollama', apiKey = node('connect-api-key').value;
    const url = ollama ? node('connect-ollama-url').value : provider === 'custom' ? node('connect-custom-url').value.trim() : undefined;
    if (provider === 'custom' ? !url : !ollama && !apiKey) { status(provider === 'custom' ? t('Enter your server address first.') : t('Paste your API key first.')); return; }
    const current = ++adding;
    node('connect-ollama-help').hidden = true; status(ollama ? t('Looking for Ollama…') : t('Listing models…'));
    let models: ModelOption[];
    try { models = await options.client.call('addKey', { provider, ...(url !== undefined ? { url } : {}), ...(apiKey && !ollama ? { apiKey } : {}) }) as ModelOption[]; }
    catch (error) {
      if (current !== adding) return;
      if (ollama) {
        node('connect-ollama-shown').textContent = url!;
        node('connect-ollama-command').textContent = `OLLAMA_ORIGINS=${options.origin} ollama serve`;
        node('connect-ollama-command-windows').textContent = `$env:OLLAMA_ORIGINS="${options.origin}"; ollama serve`;
        node('connect-ollama-help').hidden = false; status('');
      } else failed(error);
      return;
    }
    if (current !== adding) return;
    node('connect-api-key').value = '';
    status(models.length ? '' : ollama ? t('Ollama is running but has no model installed. Install one, for example with “ollama pull qwen3:8b”, then try again.') : t('This key has no chat models available.'));
    await refresh();
    if (models.length) node('connect-model').value = provider + ' ' + models[0]!.id;
  };
  node('connect-provider').addEventListener('change', () => { node('connect-api-key').value = ''; node('connect-ollama-help').hidden = true; fields(); status(''); });
  node('connect-add-key').addEventListener('click', () => void add());
  node('connect-api-key').addEventListener('keydown', event => { if ((event as KeyboardEvent).key === 'Enter') void add(); });
  node('connect-dismiss').addEventListener('click', () => display(false));
  node('connect-forget-all').addEventListener('click', () => void act('forgetAllKeys'));
  node('connect-remember').addEventListener('change', () => void act('setRememberKeys', { enabled: node('connect-remember').checked }));
  node('connect-filter').addEventListener('input', renderModels);
  node('connect-refresh').addEventListener('click', async () => {
    status(t('Listing models…'));
    try {
      const result = await options.client.call('refreshModels') as { failed: { provider: string; error: string }[] };
      status(result.failed.map(item => name(item.provider) + ': ' + item.error).join('\n'));
      await refresh();
    } catch (error) { failed(error); }
  });
  node('connect-go').addEventListener('click', async () => {
    const [provider, model] = node('connect-model').value.split(' ') as [string, string | undefined];
    if (!model) { status(t('Choose a model first.')); return; }
    const go = node('connect-go'); go.disabled = true; status(t('Connecting…'));
    try {
      await options.client.call('configureModel', { provider, model, ...(provider === 'ollama' ? {} : options.budgets?.()) });
      status(''); display(false);
      await refresh();
    } catch (error) { failed(error); }
    finally { go.disabled = false; }
  });
  fields();
  return {
    open() { display(true); },
    close() { display(false); },
    update(state) {
      node('connect-remember').checked = state.remember_keys === true;
      providers = Array.isArray(state.providers) ? state.providers as KeptProvider[] : [];
      hidden = Array.isArray(state.hidden_providers) ? state.hidden_providers as string[] : [];
      if (typeof state.ollama_url === 'string' && node('connect-provider').value !== 'ollama') node('connect-ollama-url').value = state.ollama_url;
      renderKeys(); renderModels();
      if (state.model_connected === true && typeof state.provider === 'string') node('connect-model').value ||= state.provider + ' ' + String(state.model);
      // A saved cloud session after a reload, its key not kept: the menu, once opened, asks for the key again.
      if (!prompted && state.model_connected !== true && state.ready === false && CLOUD.includes(String(state.provider)) && !providers.some(entry => entry.provider === state.provider)) {
        prompted = true; node('connect-provider').value = String(state.provider); fields();
        status(state.provider === 'custom' ? t('This session used a custom server. Enter its address and key again to continue.') : t('This session used an API key. Enter it again to continue.'));
      }
    },
  };
}
