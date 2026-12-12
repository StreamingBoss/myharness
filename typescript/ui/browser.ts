import { failureText } from '../src/failure.js';
import { pageTranslator } from '../src/text.js';
import { CONNECT_CARD_HTML, mountConnectCard } from './connect-card.js';
import { TOKEN_HELPER_HTML, mountTokenHelperPanel } from './token-helper-panel.js';
import { ModelControls } from '../src/browser/model-controls.js';
import { WorkerClient, type WorkerPort } from '../src/browser/client.js';
import { browserFetch, reportBrowserMcpConfig } from '../src/browser/fetch.js';
import { VERSION } from '../src/version.js';

interface BrowserWindow extends Window {
  MyHarnessI18n?: { apply(root: Element | null): void };
  MYHARNESS_FETCH?: ReturnType<typeof browserFetch>;
  MYHARNESS_NEW_SESSION?: () => Promise<void>;
  MYHARNESS_EXPORT_SESSION?: (id: string) => Promise<void>;
  harness?: WorkerClient;
  showDirectoryPicker?: (options: { mode: 'readwrite' }) => Promise<unknown>;
}

function download(name: string, value: unknown): void {
  const url = URL.createObjectURL(new Blob([JSON.stringify(value, null, 2) + '\n'], { type: 'application/json' }));
  const anchor = document.createElement('a'); anchor.href = url; anchor.download = name; anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export async function mountBrowser(): Promise<void> {
  const window_ = window as BrowserWindow;
  const text = pageTranslator(), { t } = text;
  // Markup added by this module is translated like the page (static/i18n.js); English when no catalog is loaded.
  const translate = (root: Element | null) => window_.MyHarnessI18n?.apply(root);
  // The version in the address makes a browser fetch the new Worker after an update instead of a cached copy.
  const url = new URL('backend-worker.js', import.meta.url); url.searchParams.set('v', VERSION);
  const namespace = new URLSearchParams(location.search).get('database'); if (namespace) url.searchParams.set('database', namespace);
  // The first load in a tab is a fresh visit: the backend opens on an empty session. A reload in the same tab keeps the open session.
  const visited = 'myharness-open' + (namespace ? ':' + namespace : '');
  if (!sessionStorage.getItem(visited)) { url.searchParams.set('fresh', '1'); sessionStorage.setItem(visited, '1'); }
  const client = new WorkerClient(new Worker(url, { type: 'module' }) as unknown as WorkerPort);
  window_.harness = client; window_.MYHARNESS_FETCH = browserFetch(client);
  window_.MYHARNESS_EXPORT_SESSION = async id => { const session = await client.call('getSession', { id }) as { name: string }; download(session.name + '.json', session); };
  // Settings drawer, browser edition: folder sources in the project group and an Advanced group. The model is connected from its badge only.
  const modelSection = document.getElementById('settings-model')!;
  modelSection.innerHTML = '<span id="browser-runtime-status" role="status"></span>';
  translate(modelSection);
  const sources = document.createElement('div'); sources.id = 'browser-folder-sources';
  sources.innerHTML = '<p id="browser-workspace-label" class="note"></p><div class="settings-actions"><button id="browser-local-folder" type="button" title="Open a folder on your computer with direct read/write access. Approved edits are saved to the original files.">Open local folder…</button><button id="browser-folder-copy-picker" title="Copy the selected folder into browser storage. Only UTF-8 text files are imported; edits affect the copy and leave the original files unchanged." type="button">Import folder copy</button></div><input id="browser-folder-copy" type="file" aria-label="Import folder copy" webkitdirectory multiple hidden><span id="browser-folder-status" role="status"></span>';
  document.getElementById('project-error')!.after(sources); translate(sources);
  const advanced = document.createElement('details'); advanced.id = 'settings-advanced';
  advanced.innerHTML = '<summary>Advanced</summary><div id="browser-token-budgets"><strong>Harness token budgets</strong><p id="browser-budgets-hosted">These are your configured budgets in tokens, not the model’s advertised limits. They stay the same when you switch providers. A change applies from your next message.</p><p id="browser-budgets-ollama">With Ollama, connecting a model sets the working context to that model’s maximum. A smaller value makes Ollama reserve less memory on your computer, and compaction starts sooner. A change applies from your next message.</p><label title="Memory is trimmed at 75% of this budget; compaction is attempted at 90%.">Working context <input id="browser-context-limit" type="number" value="8192" min="1" title="Harness working-context budget in tokens. Old tool output is trimmed at 75%; compaction is attempted at 90%. This is separate from the model limit and applies from your next message."></label><label id="browser-output-budget" title="Maximum tokens requested per cloud response, including any reasoning tokens counted by the provider.">Maximum output <input id="browser-output-limit" type="number" value="2048" min="1" title="Maximum tokens requested per cloud response, including reasoning tokens counted by the provider. Applies from your next message; it does not change the working-context budget."></label></div><p class="note">Harness backend: browser Worker</p>';
  document.getElementById('settings-drawer')!.append(advanced); translate(advanced);
  // MCP import sits in the MCP tab, next to the configuration editor it replaces.
  const mcpImport = document.createElement('div'); mcpImport.id = 'browser-mcp-import';
  mcpImport.innerHTML = '<button id="browser-mcp-config-picker" type="button" title="Load an MCP configuration JSON file ({&quot;mcpServers&quot;: {...}}). The backend connects to its HTTP servers; stdio servers need the Node runtime. Servers must allow this page origin (CORS). Header values such as tokens stay in Worker memory and are not saved: import the file again after a reload.">Import MCP config</button><input id="browser-mcp-config" type="file" aria-label="Import MCP config" accept="application/json,.json" hidden> <span id="browser-mcp-status" role="status"></span>';
  document.getElementById('mcp-config-save')!.after(mcpImport); translate(mcpImport);
  const status = document.getElementById('browser-runtime-status')!, folderStatus = document.getElementById('browser-folder-status')!, mcpStatus = document.getElementById('browser-mcp-status')!;
  const failure = (target: HTMLElement) => (error: unknown) => { target.textContent = failureText(error, error instanceof Error ? error.message : String(error), text); };
  const input = (id: string) => document.getElementById(id) as HTMLInputElement;
  const local = document.getElementById('browser-local-folder') as HTMLButtonElement;
  const connect = document.getElementById('new-session') as HTMLButtonElement;
  connect.title = t('Start an empty conversation with the current model and token budgets. Other saved sessions remain available.');
  let latest: Record<string, unknown> = {};
  const hosted = () => !['ollama', 'demo'].includes(String(latest.provider));
  const budgets = () => ({ contextLength: Number(input('browser-context-limit').value), maxOutputTokens: Number(input('browser-output-limit').value) });
  const renderConnection = (state: Record<string, unknown>) => {
    latest = state;
    local.disabled = !window_.showDirectoryPicker;
    local.title = window_.showDirectoryPicker ? t('Open a folder with direct browser file access. Approved edits are saved to the original files. A web page cannot run shell commands.') : t('Direct folder access needs a supporting browser. Import a folder copy instead.');
    input('browser-context-limit').value = String(state.context_length);
    input('browser-output-limit').value = String(state.max_output_tokens ?? 2048);
    document.getElementById('browser-workspace-label')!.textContent = String(state.workspace_kind);
    document.getElementById('browser-forget-key')!.hidden = !hosted() || state.model_connected !== true;
    // Ollama takes a working context (num_ctx) but no output budget; the backend refuses one above the model's maximum.
    const ollama = state.provider === 'ollama';
    document.getElementById('browser-token-budgets')!.hidden = !hosted() && !ollama;
    document.getElementById('browser-budgets-hosted')!.hidden = document.getElementById('browser-output-budget')!.hidden = ollama;
    document.getElementById('browser-budgets-ollama')!.hidden = !ollama;
  };
  window_.addEventListener('myharness:state', event => renderConnection((event as CustomEvent<Record<string, unknown>>).detail));
  const render = (state: Record<string, unknown>) => window_.dispatchEvent(new CustomEvent('myharness:state', { detail: state }));
  // New Session keeps the connected model. Keys and a custom server address stay in Worker memory, so none is sent again.
  const settings = () => ({ provider: String(latest.provider), model: String(latest.model),
      ...(latest.provider === 'ollama' ? { url: String(latest.ollama_url) } : {}),
      ...(latest.provider === 'custom' ? { url: input('connect-custom-url').value } : {}),
      ...(hosted() ? budgets() : latest.provider === 'ollama' ? { contextLength: budgets().contextLength } : {}) });
  const controls = new ModelControls(client, {
    settings,
    // Progress messages ('Creating session…') are translated here; error text is shown as given.
    status: message => { status.textContent = message === 'Creating session…' ? t('Creating session…') : message; }, render,
  });
  // The model badge is the one place to connect a model: a button that opens the connection menu under it. The menu
  // renders backend state and forwards actions; nothing opens by itself when the page loads.
  const chip = document.createElement('button'), span = document.getElementById('model-chip')!;
  chip.type = 'button'; chip.id = span.id; chip.className = span.className; chip.append(...span.childNodes); span.replaceWith(chip);
  chip.title = t('The model this session sends requests to. Click to connect a model or change it.');
  chip.setAttribute('aria-haspopup', 'dialog'); chip.setAttribute('aria-controls', 'connect-card'); chip.setAttribute('aria-expanded', 'false');
  document.body.insertAdjacentHTML('beforeend', CONNECT_CARD_HTML);
  const menu = document.getElementById('connect-card')!; translate(menu);
  const place = () => {
    const box = chip.getBoundingClientRect(), width = document.documentElement.clientWidth;
    menu.style.top = Math.round(box.bottom + 6) + 'px'; menu.style.right = 'auto';
    menu.style.left = Math.max(8, Math.min(Math.round(box.left), width - menu.offsetWidth - 8)) + 'px';
  };
  const card = mountConnectCard(document, { client, origin: location.origin, budgets: () => budgets(), render, shown: open => { chip.setAttribute('aria-expanded', String(open)); if (open) place(); } });
  window_.addEventListener('myharness:state', event => card.update((event as CustomEvent<Record<string, unknown>>).detail));
  chip.addEventListener('click', () => { if (menu.hidden) { card.open(); document.getElementById(latest.provider === 'ollama' ? 'connect-choose-ollama' : 'connect-choose-key')!.focus(); } else card.close(); });
  document.addEventListener('keydown', event => { if (event.key === 'Escape' && !menu.hidden) { card.close(); chip.focus(); } });
  document.addEventListener('pointerdown', event => { if (!menu.hidden && !menu.contains(event.target as Node) && !chip.contains(event.target as Node)) card.close(); });
  window_.addEventListener('resize', () => { if (!menu.hidden) place(); });
  const initial = await client.call('bootstrap') as Record<string, unknown>;
  // Optional tokenizer helper controls, inside the token viewer. They render backend state and forward actions.
  const summary = document.getElementById('token-summary');
  if (summary) summary.insertAdjacentHTML('afterend', TOKEN_HELPER_HTML); else document.getElementById('tokenization')!.insertAdjacentHTML('afterbegin', TOKEN_HELPER_HTML);
  translate(document.getElementById('token-helper'));
  const helperPanel = mountTokenHelperPanel(document, { client, origin: location.origin });
  window_.addEventListener('myharness:state', event => helperPanel.update((event as CustomEvent<Record<string, unknown>>).detail));
  const exploreView = document.getElementById('explore-view') as HTMLSelectElement;
  exploreView.addEventListener('change', () => { if (exploreView.value === 'tokens') void helperPanel.shown().catch(failure(status)); });
  render(initial);
  window_.MYHARNESS_NEW_SESSION = () => latest.model_connected === true && latest.provider !== 'demo' ? controls.newSession() : controls.emptySession();
  document.getElementById('browser-forget-key')!.addEventListener('click', () => controls.forget());
  // A budget changed in the middle of a conversation applies to the next message, which records the change.
  for (const id of ['browser-context-limit', 'browser-output-limit']) input(id).addEventListener('change', () => controls.apply());
  local.addEventListener('click', async () => { try { const handle = await window_.showDirectoryPicker!({ mode: 'readwrite' }); await client.call('attachLocalFolder', { handle }); location.reload(); } catch (error) { failure(folderStatus)(error); } });
  document.getElementById('browser-folder-copy-picker')!.addEventListener('click', () => input('browser-folder-copy').click());
  document.getElementById('browser-folder-copy')!.addEventListener('change', async event => {
    try {
      const selected = [...(event.target as HTMLInputElement).files!], files = Object.create(null) as Record<string, string>; let skipped = 0;
      const folder = selected[0]!.webkitRelativePath.split('/')[0]!;
      for (const file of selected) { try { const text = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer()); if (text.includes('\0')) { skipped++; continue; } files[file.webkitRelativePath.slice(folder.length + 1)] = text; } catch { skipped++; } }
      if (skipped) folderStatus.textContent = text.tn('Skipped {count} binary/non-UTF8 file.', 'Skipped {count} binary/non-UTF8 files.', skipped);
      await client.call('importProject', { format: 'myharness-project', version: 1, root: '/' + folder, files }); location.reload();
    } catch (error) { failure(folderStatus)(error); }
  });
  document.getElementById('browser-mcp-config-picker')!.addEventListener('click', () => input('browser-mcp-config').click());
  document.getElementById('browser-mcp-config')!.addEventListener('change', async event => {
    try {
      const file = (event.target as HTMLInputElement).files![0]!;
      const result = await client.call('configureMcp', JSON.parse(await file.text())) as { servers: { status: string }[] };
      await reportBrowserMcpConfig(client);
      mcpStatus.textContent = text.tn('MCP: {connected} of {count} server connected. See the MCP tab.', 'MCP: {connected} of {count} servers connected. See the MCP tab.', result.servers.length, { connected: result.servers.filter(server => server.status === 'connected').length });
      render(await client.call('bootstrap') as Record<string, unknown>);
      exploreView.dispatchEvent(new Event('change')); // reload the editor and server status with the imported configuration
    } catch (error) { failure(mcpStatus)(error); }
  });
}
