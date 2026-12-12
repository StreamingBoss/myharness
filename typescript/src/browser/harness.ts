import type { ModelRequest } from '../core.js';
import { tokenPiece, unavailable, type TokenInspection, type InspectionProgress } from '../tokenization.js';
import type { PromptTokenizer } from '../llama-tokenizer.js';
import type { OrchestrationLimits } from '../orchestration-limits.js';
import { CloudAdapter } from '../cloud.js';
import { ChatCompletionsAdapter } from '../chat-completions.js';
import type { ModelOption } from '../model.js';
import { ProviderRouter, modelConfiguration, providerName, type ModelConfiguration } from '../providers.js';
import { DemoModel } from './demo.js';
import { Harness, BackendError, type ModelPort } from '../harness.js';
import { GIT_TOOLS, TOOL_NAMES } from '../tools.js';
import { BrowserGit } from './git.js';
import { TokenHelperClient } from './token-helper.js';
import { HELPER_DEFAULT_ENDPOINT, type HelperInfo } from '../helper-protocol.js';
import type { RuntimePort } from '../runtime.js';
import type { StoragePort } from './storage.js';
import { BrowserSessions } from './sessions.js';
import { BrowserWorkspace, absolutePath, projectFromFiles, type Project } from './workspace.js';
import { BrowserCatalog, type Library } from './catalog.js';
import { BrowserModel } from './model.js';
import { DEMO_MODEL } from './demo.js';
import { OllamaAdapter } from '../ollama.js';
import { LocalWorkspace, type LocalDirectory, type StoredProject } from './local.js';
import { parseConfig } from '../mcp/manager.js';
import { isObject } from '../mcp/protocol.js';

export interface BrowserOptions {
  storage: StoragePort; library: Library; seed: Record<string, string>;
  modelPort?: ModelPort; model?: string; contextLength?: number; approvalTimeoutMs?: number;
  mcpTimeouts?: { connectTimeoutMs?: number; probeTimeoutMs?: number };
  allowSubagents?: boolean;
  /** A new visit: open on an empty session instead of the latest saved one. */
  fresh?: boolean;
  orchestrationLimits?: Partial<OrchestrationLimits>;
  runtime?: Partial<RuntimePort>;
  childTools?: string[];
  childRoutes?: { provider: import('../model.js').Provider; model: string }[];
}
/** MCP configuration with header values; header values live only in Worker memory. */
interface McpConfigHolder { value?: unknown }
type ResolvedBrowserOptions = BrowserOptions & Required<Pick<BrowserOptions, 'allowSubagents' | 'childTools' | 'childRoutes'>>;

/** Complete browser backend. It runs directly or in a Worker, without a page. */
/** Settings entry of "reconnect automatically": present while it is on, with the connection to restore once one was made. */
const AUTO_RECONNECT = 'auto-reconnect';

export class BrowserHarness extends Harness {
  private runtime!: RuntimePort;
  /** Keys and server addresses given in this page load, by provider: what a saved connection is written from. */
  private readonly credentials = new Map<string, { apiKey?: string; url?: string }>();
  /** Optional tokenizer helper on this computer. `helperEndpoint` is the remembered choice; `helper` the live connection. */
  private helper: TokenHelperClient | undefined;
  private helperEndpoint: string | undefined;
  private constructor(private readonly browser: ResolvedBrowserOptions, private readonly projects: Map<string, StoredProject>, workspace: string, private readonly router: ProviderRouter, private readonly mcpConfig: McpConfigHolder = {}) {
    const runtime: RuntimePort = {
        name: 'browser', supportedTools: TOOL_NAMES.filter(name => name !== 'run_command' && name !== 'web_search'),
        unavailable: { run_command: 'a browser page cannot start processes', web_search: 'DuckDuckGo does not accept requests from web pages',
          ...Object.fromEntries(GIT_TOOLS.map(name => [name, 'git tools need a repository: open a local folder that contains a .git directory (virtual projects have none)'])) },
        git: workspace => workspace instanceof LocalWorkspace && workspace.isDirectory('.git') ? new BrowserGit(workspace.handle) : undefined,
        capabilities: { workspace: 'virtual text files or user-granted local folder', commands: false, web_search: false, persistence: 'IndexedDB', inference: 'external model provider' },
        workspace(folder) {
          const project: StoredProject = projects.get(folder) ?? projectFromFiles(folder, {});
          const adapter = project.handle ? new LocalWorkspace(project, project.handle) : new BrowserWorkspace(project, value => browser.storage.put('projects', value.root, value));
          // A fabricated adapter for an imported session must not invent a missing workspace.
          if (!projects.has(folder)) adapter.exists = () => false;
          return adapter;
        },
        catalog: workspace => new BrowserCatalog(browser.library, workspace as BrowserWorkspace),
        resolveProject: absolutePath,
        saveProject: folder => browser.storage.put('settings', 'workspace', folder),
        async executeCommand() { throw new BackendError('Bash commands are unavailable in the browser. Use the Node runtime for run_command.'); },
        mcp: {
          source: 'imported MCP configuration (browser storage)', fetch,
          stdioUnsupported: 'stdio servers start local processes, which a browser cannot do. Use the Node runtime.',
          networkHint: 'Check that the MCP server allows this page origin and the MCP request headers (CORS).',
          loadConfig: async () => mcpConfig.value ?? await browser.storage.get('settings', 'mcp-config'),
          async saveConfig(value) {
            const stored = structuredClone(value);
            for (const server of Object.values(stored.mcpServers as Record<string, unknown>)) if (isObject(server)) delete server.headers;
            await browser.storage.put('settings', 'mcp-config', stored);
            mcpConfig.value = value;
          },
        },
        ...browser.runtime,
      };
    super({ ...(browser.orchestrationLimits ? { orchestrationLimits: browser.orchestrationLimits } : {}), workspace, model: browser.model ?? 'qwen3:8b', contextLength: browser.contextLength ?? 8192,
      ...(browser.modelPort ? { ollama: browser.modelPort } : { modelAdapter: router }), sessions: new BrowserSessions(browser.storage),
      ...(browser.approvalTimeoutMs === undefined ? {} : { approvalTimeoutMs: browser.approvalTimeoutMs }), ...(browser.mcpTimeouts ? { mcpTimeouts: browser.mcpTimeouts } : {}), allowSubagents: browser.allowSubagents, childTools: browser.childTools, childRoutes: browser.childRoutes, saveHarnessSettings: async settings => { await browser.storage.put('settings', 'harness-settings', settings); }, runtime });
    this.runtime = runtime;
  }

  static async open(options: BrowserOptions): Promise<BrowserHarness> {
    const projects = new Map((await options.storage.all<StoredProject>('projects')).map(project => [project.root, project]));
    if (!projects.size) { const project = projectFromFiles('/workspace', options.seed); await options.storage.put('projects', project.root, project); projects.set(project.root, project); }
    const saved = await options.storage.get<string>('settings', 'workspace');
    const workspace = saved && projects.has(saved) ? saved : projects.keys().next().value!;
    const url = await options.storage.get<string>('settings', 'ollama-url');
    const router = new ProviderRouter(fetch, { demo: new DemoModel(), ollama: new OllamaAdapter(fetch, url ?? 'http://localhost:11434') }, options.model === DEMO_MODEL ? 'demo' : 'ollama');
    const settings = await options.storage.get<{ allowSubagents: boolean; childTools: string[]; childRoutes: { provider: import('../model.js').Provider; model: string }[] }>('settings', 'harness-settings');
    const helper = await options.storage.get<{ endpoint: string }>('settings', 'tokenizer-helper');
    const harness = new BrowserHarness({ ...options, allowSubagents: settings?.allowSubagents ?? options.allowSubagents ?? false, childTools: settings?.childTools ?? options.childTools ?? [], childRoutes: settings?.childRoutes ?? options.childRoutes ?? [] }, projects, workspace, router);
    harness.helperEndpoint = helper?.endpoint;
    await harness.initialize(options.fresh);
    // A session saved by the retired scripted demo would stay active and be copied by every new session, and "New session" would then
    // try to reach Ollama first and leave the demo in place. Open on a fresh session with the default local model instead; the old one
    // stays in the list. Only a build that predates the "keep-demo" mark can have saved such a session: choosing the demo on purpose
    // (backend tests and fixtures) sets the mark, and so does a harness opened on the demo model.
    if (options.model !== DEMO_MODEL && (harness.state.provider === 'demo' || harness.state.model === DEMO_MODEL) && await options.storage.get<boolean>('settings', 'keep-demo') !== true) {
      harness.state.provider = 'ollama'; harness.state.model = 'qwen3:8b'; harness.state.contextLength = 8192; delete harness.state.maxOutputTokens;
      router.selected = 'ollama';
      await options.storage.put('settings', 'model-connected', false);
      await harness.newSession();
    }
    const reconnect = await options.storage.get<{ connection?: ModelConfiguration }>('settings', AUTO_RECONNECT);
    if (reconnect?.connection) {
      // "Reconnect automatically": when the provider cannot be reached now, the page reports no model connected and the saved connection stays.
      try { await harness.configureModel(reconnect.connection); } catch { /* reported by bootstrap as not connected */ }
    }
    return harness;
  }

  protected override async inspectModelTokens(payload: ModelRequest, signal: AbortSignal, progress?: InspectionProgress): Promise<TokenInspection> {
    if (this.router.selected !== 'ollama' || payload.provider && payload.provider !== 'ollama' || !this.helperEndpoint) return super.inspectModelTokens(payload, signal, progress);
    // A remembered helper reconnects by itself; if it is not running, inspection continues without token pieces.
    if (!this.helper?.connected) await this.connectTokenizer().catch(() => undefined);
    const helper = this.helper, info = helper?.info;
    if (!helper || !info) return super.inspectModelTokens(payload, signal, progress);
    const endpoint = await this.browser.storage.get<string>('settings', 'ollama-url') ?? 'http://localhost:11434';
    // The helper finds the model file through its own Ollama, so both must mean the same server.
    if (endpoint !== info.ollamaUrl) return unavailable(payload.model, 'ollama', 'The browser and the tokenizer helper use different Ollama URLs. Point both at the same Ollama server before inspecting tokens.');
    // The page renders the prompt with Ollama as usual; only the split into tokens comes from the helper.
    const tokenizer: PromptTokenizer = { alias: payload.model, identity: 'tokenizer helper', async tokenize(content, tokenizeSignal) {
      const result = await helper.tokenize(payload.model, content, tokenizeSignal);
      tokenizer.identity = result.identity;
      return { label: 'Ollama-rendered prompt', tokens: result.tokens.map(token => tokenPiece(token.id, token.bytes)) };
    } };
    return new OllamaAdapter(fetch, endpoint, {}, { [payload.model]: tokenizer }).inspectTokens(payload, signal, progress);
  }

  /**
   * Connects the tokenizer helper and remembers the choice, so later sessions reconnect without asking.
   * Nothing secret is stored: only the helper's loopback address. The helper itself decides which websites it serves.
   */
  async connectTokenizer(endpoint = this.helperEndpoint ?? HELPER_DEFAULT_ENDPOINT): Promise<Record<string, unknown>> {
    const client = new TokenHelperClient(endpoint);
    await client.connect();
    this.helper = client; this.helperEndpoint = endpoint;
    await this.browser.storage.put('settings', 'tokenizer-helper', { endpoint });
    return this.tokenizerStatus();
  }
  /** Disconnects the helper and stops reconnecting to it. */
  async forgetTokenizer(): Promise<Record<string, unknown>> {
    this.helper?.close();
    this.helper = undefined; this.helperEndpoint = undefined;
    await this.browser.storage.put('settings', 'tokenizer-helper', undefined);
    return this.tokenizerStatus();
  }
  /** `enabled`: the user chose to use a helper. `connected`: it answered the last request. No network request is made here. */
  tokenizerStatus(): { enabled: boolean; connected: boolean; endpoint: string } & Partial<HelperInfo> {
    return { enabled: this.helperEndpoint !== undefined, connected: this.helper?.connected === true, endpoint: this.helperEndpoint ?? HELPER_DEFAULT_ENDPOINT, ...this.helper?.info };
  }
  override async lockCredentials(reason?: string): Promise<void> {
    await super.lockCredentials(reason);
    this.mcpConfig.value = undefined;
    this.router.clearKeys();
  }
  override async close(): Promise<void> {
    await this.lockCredentials(); this.helper?.close(); await super.close();
  }

  /** Validates and stores an MCP configuration, then reconnects. Header values are not persisted. */
  override async configureMcp(value: unknown): Promise<Record<string, unknown>> {
    this.idle('configuring MCP servers');
    try { parseConfig(value); } catch (error) { throw new BackendError((error as Error).message); }
    const stored = structuredClone(value) as { mcpServers?: Record<string, unknown> };
    for (const server of Object.values(stored.mcpServers ?? {})) if (isObject(server)) delete server.headers;
    await this.browser.storage.put('settings', 'mcp-config', stored);
    this.mcpConfig.value = value;
    return this.reloadMcp();
  }

  /**
   * Remembers that the user chose a model. A key is stored only while "reconnect automatically" is on, in the saved connection
   * (browser settings, never a session or an export); otherwise a cloud provider is not ready again after a reload.
   */
  override async configureModel(raw: ModelConfiguration, startNewSession = false): Promise<void> {
    await super.configureModel(raw, startNewSession);
    await this.browser.storage.put('settings', 'model-connected', true);
    await this.browser.storage.put('settings', 'keep-demo', raw.provider === 'demo' || raw.mode === 'demo');
    const provider = this.state.provider!;
    this.credentials.set(provider, { ...this.credentials.get(provider), ...(raw.apiKey !== undefined ? { apiKey: raw.apiKey } : {}), ...(raw.url !== undefined ? { url: raw.url } : {}) });
    await this.saveConnection();
  }
  /** Writes the current connection, with its key, when "reconnect automatically" is on and a real model is connected. */
  private async saveConnection(): Promise<void> {
    if (await this.browser.storage.get('settings', AUTO_RECONNECT) === undefined || (await this.bootstrap()).model_connected !== true) return;
    const provider = this.state.provider!;
    await this.browser.storage.put('settings', AUTO_RECONNECT, { connection: { provider, model: this.state.model, ...this.credentials.get(provider), contextLength: this.state.contextLength,
      ...(this.state.maxOutputTokens !== undefined ? { maxOutputTokens: this.state.maxOutputTokens } : {}) } });
  }
  /** On: the connection, API key included, is kept in this browser and restored when the page opens. Off: it is deleted. */
  async setAutoReconnect(enabled: boolean): Promise<void> {
    if (!enabled) { await this.browser.storage.delete('settings', AUTO_RECONNECT); return; }
    await this.browser.storage.put('settings', AUTO_RECONNECT, {});
    await this.saveConnection();
  }
  /** Also removes the key from the saved connection; "reconnect automatically" stays on for the next connection. */
  override async forgetApiKey(): Promise<void> {
    super.forgetApiKey();
    this.credentials.delete(this.state.provider!);
    if (await this.browser.storage.get('settings', AUTO_RECONNECT) !== undefined) await this.browser.storage.put('settings', AUTO_RECONNECT, {});
  }

  override async bootstrap(): Promise<Record<string, unknown>> {
    const state = await super.bootstrap();
    // The page's model badge follows this flag: a real model was chosen and its provider can be called now.
    const connected = state.ready === true && state.provider !== 'demo' && await this.browser.storage.get<boolean>('settings', 'model-connected') === true;
    return { ...state, model_connected: connected, auto_reconnect: await this.browser.storage.get('settings', AUTO_RECONNECT) !== undefined, tokenizer: this.tokenizerStatus(), workspace_kind: this.projects.get(this.state.workspace)?.handle ? 'local folder (direct disk access)' : 'virtual workspace (browser storage)', ollama_url: await this.browser.storage.get<string>('settings', 'ollama-url') ?? 'http://localhost:11434' };
  }

  async listModels(raw: ModelConfiguration): Promise<ModelOption[]> {
    const value = modelConfiguration(raw as Record<string, unknown>), provider = providerName(value.provider ?? value.mode!);
    if (provider === 'ollama') {
      const url = new URL(value.url ?? await this.browser.storage.get<string>('settings', 'ollama-url') ?? 'http://localhost:11434');
      if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new BackendError('Use an HTTP(S) Ollama URL without credentials.');
      return new OllamaAdapter(fetch, url.href.replace(/\/$/, '')).listModels();
    }
    const adapter = this.router.adapter(provider, value.apiKey, value.url);
    if (adapter instanceof CloudAdapter || adapter instanceof ChatCompletionsAdapter) return adapter.listModels();
    throw new BackendError('Choose a real model provider to list models.');
  }

  async importProject(value: unknown): Promise<Record<string, unknown>> {
    this.idle('importing a project');
    const data = value as Partial<Project> | null;
    if (!data || data.format !== 'myharness-project' || data.version !== 1 || typeof data.root !== 'string' || !data.files || typeof data.files !== 'object' || Array.isArray(data.files)) throw new BackendError('Choose a valid myharness project JSON export.');
    const project = projectFromFiles(data.root, data.files);
    if (project.root === '/') throw new BackendError('Choose a project name below /, such as /my-project.');
    const store = new BrowserSessions(this.browser.storage);
    if (data.sessions !== undefined && !Array.isArray(data.sessions)) throw new BackendError('Project sessions must be an array.');
    const records = (data.sessions ?? []).map(value => structuredClone(store.validate(value)));
    if (records.some(record => record.workspace !== project.root) || new Set(records.map(record => record.id)).size !== records.length) throw new BackendError('Project sessions must have unique IDs and belong to this project.');
    if (data.active_session_id !== undefined && !records.some(record => record.id === data.active_session_id)) throw new BackendError('The active session must belong to this project.');
    await this.browser.storage.put('projects', project.root, project); this.projects.set(project.root, project);
    const result = await this.setProject(project.root);
    let activeId: string | undefined;
    for (const record of records) {
      const imported = await this.importSession(record);
      if (record.id === data.active_session_id) activeId = imported.id;
    }
    if (activeId) await this.activateSession(activeId);
    return result;
  }
  async attachLocalFolder(handle: LocalDirectory): Promise<Record<string, unknown>> {
    this.idle('opening a local folder');
    if (handle.kind !== 'directory' || await handle.queryPermission({ mode: 'readwrite' }) !== 'granted') throw new BackendError('Choose a local directory and grant read/write access.');
    const project: StoredProject = { ...projectFromFiles('/local-' + handle.name, {}), handle };
    await new LocalWorkspace(project, handle).refresh();
    await this.browser.storage.put('projects', project.root, project); this.projects.set(project.root, project);
    return this.setProject(project.root);
  }
  async exportProject(): Promise<Project> {
    const stored = this.projects.get(this.state.workspace);
    if (!stored) throw new BackendError('Choose a replacement project before exporting.');
    const { handle, ...project } = stored;
    if (handle) {
      const workspace = new LocalWorkspace(project, handle); await workspace.refresh();
      for (const name of Object.keys(project.files)) project.files[name] = await workspace.readText(name);
    }
    const active = this.activeSessionRecord();
    return structuredClone({ ...project,
      sessions: (await this.listSessions()).map(record => record.id === active.id ? active : record).filter(record => record.workspace === project.root),
      active_session_id: active.id,
    });
  }
  browse(raw: string): { path: string; parent: string | null; folders: string[] } {
    const folder = absolutePath(raw);
    if (folder === '/') return { path: '/', parent: null, folders: [...this.projects.keys()].map(root => root.slice(1)).sort() };
    const project = [...this.projects.values()].find(project => folder === project.root || folder.startsWith(project.root + '/'));
    if (!project) throw new BackendError(`'${raw}' is not a virtual folder`);
    const workspace = new BrowserWorkspace(project, async () => {});
    if (!workspace.isDirectory(folder)) throw new BackendError(`'${raw}' is not a virtual folder`);
    const prefix = workspace.relative(folder);
    const folders = workspace.project.directories.filter(name => name !== prefix && name.startsWith(prefix ? prefix + '/' : '')).map(name => name.slice(prefix ? prefix.length + 1 : 0)).filter(name => !name.includes('/')).sort();
    return { path: folder, parent: folder === project.root ? '/' : folder.slice(0, folder.lastIndexOf('/')), folders };
  }
  protected override async saveModelEndpoint(url: string): Promise<void> { await this.browser.storage.put('settings', 'ollama-url', url); }
}
