import { ProviderRouter, configuredModel, providerName } from '../providers.js';
import path from 'node:path';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { NodeHarness } from './harness.js';
import { SessionStore } from './sessions.js';
import { OllamaAdapter } from './ollama.js';
import { GeminiAdapter } from '../gemini.js';
import { tokenizerBindings } from '../llama-tokenizer.js';

export async function loadHarness(env: NodeJS.ProcessEnv = process.env): Promise<NodeHarness> {
  const root = path.resolve(env.MYHARNESS_ROOT ?? process.cwd());
  const settingsFile = path.resolve(env.MYHARNESS_SETTINGS ?? path.join(root, 'settings.json'));
  let workspace = env.MYHARNESS_WORKSPACE ?? path.join(root, 'workspace');
  if (!env.MYHARNESS_WORKSPACE && existsSync(settingsFile)) {
    const saved = JSON.parse(readFileSync(settingsFile, 'utf8')) as { project?: string; allowSubagents?: boolean };
    if (saved.project && existsSync(saved.project) && statSync(saved.project).isDirectory()) workspace = saved.project;
  }
  const provider = providerName(env.MYHARNESS_PROVIDER ?? 'ollama');
  const model = configuredModel(provider, env.MYHARNESS_MODEL);
  const ollama = new OllamaAdapter(fetch, env.OLLAMA_URL ?? 'http://localhost:11434', tokenizerBindings(env.MYHARNESS_TOKENIZERS ?? '{}'));
  const router = new ProviderRouter(fetch, { ollama,
    ...(provider === 'vertex' ? { vertex: new GeminiAdapter(fetch, { kind: 'vertex', project: env.GOOGLE_CLOUD_PROJECT ?? '', location: env.GOOGLE_CLOUD_LOCATION ?? 'global', accessToken: env.GOOGLE_ACCESS_TOKEN ?? '' }) } : {})
  }, provider, { gemini: env.GEMINI_API_KEY ?? '', openai: env.OPENAI_API_KEY ?? '', anthropic: env.ANTHROPIC_API_KEY ?? '', openrouter: env.OPENROUTER_API_KEY ?? '', groq: env.GROQ_API_KEY ?? '', mistral: env.MISTRAL_API_KEY ?? '', cerebras: env.CEREBRAS_API_KEY ?? '', custom: env.CUSTOM_API_KEY ?? '' });
  if (provider === 'custom') router.setBase('custom', env.MYHARNESS_CUSTOM_URL ?? '');
  // Ollama reports the model's maximum; a context set in the environment skips that request, so the maximum stays unknown.
  const contextMaximum = provider === 'ollama' && env.MYHARNESS_CONTEXT_LENGTH === undefined ? await ollama.contextLength(model) : undefined;
  const contextLength = Number(env.MYHARNESS_CONTEXT_LENGTH ?? contextMaximum ?? 8192);
  if (!Number.isInteger(contextLength) || contextLength <= 0) throw new Error('MYHARNESS_CONTEXT_LENGTH must be a positive integer');
  const maxOutput = env.MYHARNESS_MAX_OUTPUT_TOKENS === undefined ? undefined : Number(env.MYHARNESS_MAX_OUTPUT_TOKENS);
  if (maxOutput !== undefined && (!Number.isInteger(maxOutput) || maxOutput <= 0 || maxOutput >= contextLength)) throw new Error('MYHARNESS_MAX_OUTPUT_TOKENS must be positive and smaller than context length');
  const savedSettings = existsSync(settingsFile) ? JSON.parse(readFileSync(settingsFile, 'utf8')) : {};
  const savedAllow = savedSettings.allowSubagents === true;
  const configuredAllow = env.MYHARNESS_ALLOW_SUBAGENTS === undefined ? savedAllow : env.MYHARNESS_ALLOW_SUBAGENTS === 'true';
  if (env.MYHARNESS_ALLOW_SUBAGENTS !== undefined && !['true', 'false'].includes(env.MYHARNESS_ALLOW_SUBAGENTS)) throw new Error('MYHARNESS_ALLOW_SUBAGENTS must be true or false');
  const harness = new NodeHarness({ workspace, model, contextLength, ...(contextMaximum ? { contextMaximum } : {}), modelAdapter: router, allowSubagents: configuredAllow,
    ...(env.MYHARNESS_ORCHESTRATION_LIMITS === undefined ? {} : { orchestrationLimits: JSON.parse(env.MYHARNESS_ORCHESTRATION_LIMITS) }),
    settingsLocked: env.MYHARNESS_ALLOW_SUBAGENTS !== undefined, childTools: savedSettings.childTools ?? [], childRoutes: savedSettings.childRoutes ?? [],
    ...(provider !== 'ollama' ? { provider } : {}), ...(maxOutput === undefined ? {} : { maxOutputTokens: maxOutput }),
    projectRoot: root, settingsFile, mcpConfigFile: path.resolve(env.MYHARNESS_MCP ?? path.join(root, 'mcp.json')), libraryFolder: path.resolve(env.MYHARNESS_LIBRARY ?? path.join(root, 'library')), sessions: new SessionStore(env.MYHARNESS_SESSIONS ?? path.join(root, 'sessions')) });
  await harness.initialize();
  return harness;
}
