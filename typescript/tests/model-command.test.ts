import assert from 'node:assert/strict';
import test from 'node:test';
import { findModel, parseModelCommand } from '../src/model-command.js';

test('/model is read with an optional provider after the last colon, and only when the suffix names a provider', () => {
  assert.deepEqual(parseModelCommand('/model'), { show: true });
  assert.deepEqual(parseModelCommand('  /model   '), { show: true });
  assert.deepEqual(parseModelCommand('/model claude-fable-5-2'), { show: false, name: 'claude-fable-5-2' });
  assert.deepEqual(parseModelCommand('/model fable : OpenRouter'), { show: false, name: 'fable', provider: 'openrouter' });
  assert.deepEqual(parseModelCommand('/model qwen3:8b'), { show: false, name: 'qwen3:8b' });
  assert.deepEqual(parseModelCommand('/model deepseek/deepseek-chat:free'), { show: false, name: 'deepseek/deepseek-chat:free' });
  assert.deepEqual(parseModelCommand('/model :anthropic'), { show: false, name: ':anthropic' });
  for (const text of ['/models', 'model x', 'hello /model', '']) assert.equal(parseModelCommand(text), undefined);
});

test('a model is found by exact ID first, then by a unique part, in provider order; OpenRouter vendor prefixes name the same model', () => {
  const lists = [
    { provider: 'anthropic' as const, models: [{ id: 'claude-fable-5-2', label: 'Claude Fable 5.2' }, { id: 'claude-haiku-5-5', label: 'Claude Haiku 5.5' }] },
    { provider: 'openrouter' as const, models: [{ id: 'anthropic/claude-fable-5-2', label: 'Fable' }, { id: 'openai/gpt-5.5', label: 'GPT 5.5' }] },
  ];
  assert.deepEqual(findModel(lists, 'claude-fable-5-2'), { found: { provider: 'anthropic', model: 'claude-fable-5-2' } });
  assert.deepEqual(findModel([...lists].reverse(), 'CLAUDE-FABLE-5-2'), { found: { provider: 'openrouter', model: 'anthropic/claude-fable-5-2' } });
  assert.deepEqual(findModel(lists, 'fable'), { found: { provider: 'anthropic', model: 'claude-fable-5-2' } });
  assert.deepEqual(findModel(lists, 'fable', 'openrouter'), { found: { provider: 'openrouter', model: 'anthropic/claude-fable-5-2' } });
  assert.deepEqual(findModel(lists, 'gpt 5.5'), { found: { provider: 'openrouter', model: 'openai/gpt-5.5' } });
  assert.deepEqual(findModel(lists, '5.5'), { candidates: [{ provider: 'anthropic', model: 'claude-haiku-5-5' }, { provider: 'openrouter', model: 'openai/gpt-5.5' }] });
  assert.deepEqual(findModel(lists, 'haiku', 'openrouter'), { candidates: [] });
});
