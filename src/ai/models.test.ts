import { describe, expect, it } from 'vitest';
import { fallbackModel, modelLabel, modelOptions } from './models';
import { kindFor } from './providers';

describe('modelLabel', () => {
  it.each([
    ['claude-opus-5-5', 'Claude Opus 5.5'],
    ['claude-haiku-4-5-20251001', 'Claude Haiku 4.5 (2025-10-01)'],
    ['claude-opus-5', 'Claude Opus 5'],
    ['gemini-3.8-flash', 'Gemini 3.8 Flash'],
    ['gemini-3.5-flash-lite', 'Gemini 3.5 Flash-Lite'],
    ['gemini-3.9-pro-preview', 'Gemini 3.9 Pro (preview)'],
    ['gpt-5.6-sol', 'GPT-5.6 Sol'],
    ['gpt-5-mini', 'GPT-5 mini'],
  ])('%s → %s', (id, label) => expect(modelLabel(id)).toBe(label));
});

describe('modelOptions', () => {
  it('marks free Gemini models and the cheapest Claude and ChatGPT ones', () => {
    expect(modelOptions('gemini', ['gemini-3.9-pro', 'gemini-3.8-flash']).map((o) => o.tag)).toEqual([undefined, 'free']);
    expect(modelOptions('anthropic', ['claude-opus-5-5', 'claude-haiku-5-5']).map((o) => o.tag)).toEqual([undefined, 'cheapest']);
    expect(modelOptions('openai', ['gpt-5.6-sol', 'gpt-5-nano']).map((o) => o.tag)).toEqual([undefined, 'cheapest']);
  });
});

describe('fallbackModel', () => {
  const gemini = ['gemini-3.9-pro', 'gemini-3.5-flash-lite', 'gemini-3.6-flash', 'gemini-3.8-flash', 'gemini-3.9-flash-preview', 'gemini-3.8-flash-image'];

  it('moves Gemini to its newest free Flash model, then Flash-Lite', () => {
    const tried = new Set(['gemini-3.9-pro']);
    expect(fallbackModel('gemini', 'gemini-3.9-pro', gemini, tried)).toBe('gemini-3.8-flash');
    tried.add('gemini-3.8-flash');
    expect(fallbackModel('gemini', 'gemini-3.8-flash', gemini, tried)).toBe('gemini-3.6-flash');
    tried.add('gemini-3.6-flash');
    tried.add('gemini-3.9-flash-preview');
    expect(fallbackModel('gemini', 'gemini-3.6-flash', gemini, tried)).toBe('gemini-3.5-flash-lite');
  });

  it('uses the built-in free list before the farmer’s list has loaded', () => {
    expect(fallbackModel('gemini', 'gemini-3.9-pro', [], new Set())).toBe('gemini-3.8-flash');
  });

  it('moves Claude and ChatGPT to their cheapest model and stops when there is none', () => {
    expect(fallbackModel('anthropic', 'claude-opus-5-5', ['claude-opus-5-5', 'claude-haiku-4-5-20251001', 'claude-haiku-5-5'], new Set())).toBe('claude-haiku-5-5');
    expect(fallbackModel('openai', 'gpt-5.6-sol', ['gpt-5.6-sol', 'gpt-5-mini', 'gpt-5-nano'], new Set(['gpt-5.6-sol']))).toBe('gpt-5-mini');
    expect(fallbackModel('anthropic', 'claude-haiku-5-5', ['claude-opus-5-5', 'claude-haiku-5-5'], new Set(['claude-haiku-5-5']))).toBeUndefined();
  });
});

describe('kindFor', () => {
  it('spots running out of credit or quota on each provider', () => {
    expect(kindFor(400, 'Your credit balance is too low to access the Anthropic API.')).toBe('credit');
    expect(kindFor(429, 'You exceeded your current quota', 'insufficient_quota')).toBe('credit');
    expect(kindFor(429, 'Quota exceeded for metric generate_content_free_tier_requests', '429 RESOURCE_EXHAUSTED')).toBe('credit');
  });
  it('tells busy, missing models and bad keys apart', () => {
    expect(kindFor(429, 'Rate limit reached for requests')).toBe('rate');
    expect(kindFor(529, 'Overloaded')).toBe('rate');
    expect(kindFor(404, 'The model `gpt-x` does not exist', 'model_not_found')).toBe('model');
    expect(kindFor(400, 'API key not valid. Please pass a valid API key.', '400 INVALID_ARGUMENT')).toBe('auth');
    expect(kindFor(401, 'invalid x-api-key')).toBe('auth');
  });
});
