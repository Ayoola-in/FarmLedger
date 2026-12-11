// Talks to the AI the farmer chose, straight from the browser with their own key.
// The key never reaches FarmLedger's server; it goes only to that provider.
import Anthropic from '@anthropic-ai/sdk';
import type { BetaContentBlockParam, BetaMessageParam } from '@anthropic-ai/sdk/resources/beta/messages/messages';
import type { ToolSpec } from './entries';

export type ProviderId = 'anthropic' | 'openai' | 'gemini';

export interface ProviderInfo {
  label: string;
  company: string;
  /** Where the farmer creates a key. */
  keyUrl: string;
  keyPlaceholder: string;
  /** Shown until the farmer's own model list loads. */
  models: string[];
}

export const PROVIDERS: Record<ProviderId, ProviderInfo> = {
  anthropic: {
    label: 'Claude',
    company: 'Anthropic',
    keyUrl: 'https://platform.claude.com/settings/keys',
    keyPlaceholder: 'sk-ant-…',
    models: ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5'],
  },
  openai: {
    label: 'ChatGPT',
    company: 'OpenAI',
    keyUrl: 'https://platform.openai.com/api-keys',
    keyPlaceholder: 'sk-…',
    models: ['gpt-5.6-sol'],
  },
  gemini: {
    label: 'Gemini',
    company: 'Google',
    keyUrl: 'https://aistudio.google.com/apikey',
    keyPlaceholder: 'AIza…',
    models: ['gemini-3.8-flash', 'gemini-3.5-flash-lite'],
  },
};

export const PROVIDER_IDS = Object.keys(PROVIDERS) as ProviderId[];

export interface ToolCall { id: string; name: string; args: unknown }
export interface ToolResult { id: string; name: string; content: string; isError?: boolean }
export interface Reply { text: string; calls: ToolCall[] }

export interface ChatSession {
  /** Sends results for the last tool calls and/or a new message. History only grows when the call succeeds. */
  send(input: { text?: string; results?: ToolResult[] }, system: string): Promise<Reply>;
}

export type AiErrorKind = 'auth' | 'rate' | 'network' | 'model' | 'declined' | 'other';

export class AiError extends Error {
  constructor(readonly kind: AiErrorKind, message: string) {
    super(message);
  }
}

const MESSAGES: Record<Exclude<AiErrorKind, 'other' | 'declined'>, string> = {
  auth: 'Your API key was not accepted. Check it, or create a new one.',
  rate: 'The AI is busy or your account has run out of credit. Wait a moment, or check your plan with the provider.',
  network: 'Couldn’t reach the AI. Check your internet connection.',
  model: 'That model isn’t available on your account. Choose another one.',
};

const errorFor = (kind: AiErrorKind, detail?: string) =>
  new AiError(kind, kind === 'other' || kind === 'declined' ? detail || 'Something went wrong with the AI.' : MESSAGES[kind]);

const kindForStatus = (status: number): AiErrorKind =>
  status === 401 || status === 403 ? 'auth' : status === 429 || status === 402 ? 'rate' : status === 404 ? 'model' : 'other';

// ---------------------------------------------------------------- Claude

/** Models that take server-side fallbacks, so a declined request is retried on another model. */
const CLAUDE_FALLBACK_MODELS = ['claude-fable-5-2', 'claude-fable-5-1', 'claude-opus-5-5', 'claude-opus-5', 'claude-sonnet-5-5'];

const claudeClient = (key: string) => new Anthropic({ apiKey: key, dangerouslyAllowBrowser: true });

function claudeError(error: unknown): AiError {
  if (error instanceof Anthropic.AuthenticationError || error instanceof Anthropic.PermissionDeniedError) return errorFor('auth');
  if (error instanceof Anthropic.RateLimitError) return errorFor('rate');
  if (error instanceof Anthropic.NotFoundError) return errorFor('model');
  if (error instanceof Anthropic.APIConnectionError) return errorFor('network');
  if (error instanceof Anthropic.APIError) return errorFor(kindForStatus(error.status ?? 0), error.message);
  return errorFor('other', error instanceof Error ? error.message : undefined);
}

function claudeSession(model: string, key: string, tool: ToolSpec): ChatSession {
  const client = claudeClient(key);
  let history: BetaMessageParam[] = [];
  return {
    async send({ text, results = [] }, system) {
      const content: BetaContentBlockParam[] = [
        ...results.map((r): BetaContentBlockParam => ({ type: 'tool_result', tool_use_id: r.id, content: r.content, is_error: r.isError })),
        ...(text ? [{ type: 'text' as const, text }] : []),
      ];
      const messages: BetaMessageParam[] = [...history, { role: 'user', content }];
      let response;
      try {
        response = await client.beta.messages.create({
          model,
          max_tokens: 16000,
          system,
          tools: [{ name: tool.name, description: tool.description, input_schema: tool.parameters as { type: 'object' } }],
          messages,
          ...(CLAUDE_FALLBACK_MODELS.includes(model) ? { betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' as const } : {}),
        });
      } catch (error) {
        throw claudeError(error);
      }
      if (response.stop_reason === 'refusal') throw errorFor('declined', 'The AI declined to answer that. Try saying it another way.');
      // Content goes back unchanged, thinking blocks included, as the API requires.
      history = [...messages, { role: 'assistant', content: response.content as unknown as BetaContentBlockParam[] }];
      let reply = '';
      const calls: ToolCall[] = [];
      for (const block of response.content) {
        if (block.type === 'text') reply += block.text;
        else if (block.type === 'tool_use') calls.push({ id: block.id, name: block.name, args: block.input });
      }
      return { text: reply.trim(), calls };
    },
  };
}

// ---------------------------------------------------------------- shared HTTP

async function request<T>(url: string, init: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(url, init);
  } catch {
    throw errorFor('network');
  }
  const body = (await res.json().catch(() => ({}))) as { error?: { message?: string } };
  if (!res.ok) throw errorFor(kindForStatus(res.status), body.error?.message);
  return body as T;
}

function parseArgs(raw: unknown): unknown {
  if (typeof raw !== 'string') return raw;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------- OpenAI

interface OpenAiMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string | null;
  tool_calls?: { id: string; type: 'function'; function: { name: string; arguments: string } }[];
  tool_call_id?: string;
}

function openAiSession(model: string, key: string, tool: ToolSpec): ChatSession {
  let history: OpenAiMessage[] = [];
  return {
    async send({ text, results = [] }, system) {
      const messages: OpenAiMessage[] = [
        ...history,
        ...results.map((r): OpenAiMessage => ({ role: 'tool', tool_call_id: r.id, content: r.content })),
        ...(text ? [{ role: 'user' as const, content: text }] : []),
      ];
      const data = await request<{ choices?: { message?: OpenAiMessage & { refusal?: string | null } }[] }>(
        'https://api.openai.com/v1/chat/completions',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
          body: JSON.stringify({
            model,
            messages: [{ role: 'system', content: system }, ...messages],
            tools: [{ type: 'function', function: { name: tool.name, description: tool.description, parameters: tool.parameters } }],
          }),
        },
      );
      const message = data.choices?.[0]?.message;
      if (!message) throw errorFor('other', 'The AI sent an empty reply.');
      if (message.refusal) throw errorFor('declined', message.refusal);
      const calls = (message.tool_calls ?? []).filter((c) => c.type === 'function');
      history = [...messages, { role: 'assistant', content: message.content ?? null, ...(calls.length ? { tool_calls: calls } : {}) }];
      return {
        text: (message.content ?? '').trim(),
        calls: calls.map((c) => ({ id: c.id, name: c.function.name, args: parseArgs(c.function.arguments) })),
      };
    },
  };
}

// ---------------------------------------------------------------- Gemini

interface GeminiPart {
  text?: string;
  thought?: boolean;
  functionCall?: { id?: string; name: string; args?: unknown };
  functionResponse?: { id?: string; name: string; response: unknown };
  [other: string]: unknown;
}
interface GeminiContent { role: 'user' | 'model'; parts: GeminiPart[] }

const GEMINI = 'https://generativelanguage.googleapis.com/v1beta';

function geminiSession(model: string, key: string, tool: ToolSpec): ChatSession {
  let history: GeminiContent[] = [];
  let counter = 0;
  return {
    async send({ text, results = [] }, system) {
      const parts: GeminiPart[] = [
        ...results.map((r): GeminiPart => ({
          functionResponse: {
            ...(r.id.startsWith('local-') ? {} : { id: r.id }),
            name: r.name,
            response: r.isError ? { error: r.content } : { result: r.content },
          },
        })),
        ...(text ? [{ text }] : []),
      ];
      const contents: GeminiContent[] = [...history, { role: 'user', parts }];
      const data = await request<{
        candidates?: { content?: GeminiContent; finishReason?: string }[];
        promptFeedback?: { blockReason?: string };
      }>(`${GEMINI}/models/${encodeURIComponent(model)}:generateContent`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: system }] },
          contents,
          tools: [{ functionDeclarations: [{ name: tool.name, description: tool.description, parameters: tool.parameters }] }],
        }),
      });
      const content = data.candidates?.[0]?.content;
      if (!content?.parts?.length) {
        throw errorFor('declined', data.promptFeedback?.blockReason ? 'The AI declined to answer that. Try saying it another way.' : 'The AI sent an empty reply.');
      }
      // Parts go back unchanged so Gemini keeps its thought signatures.
      history = [...contents, { role: 'model', parts: content.parts }];
      const calls: ToolCall[] = [];
      let reply = '';
      for (const part of content.parts) {
        if (part.text && !part.thought) reply += part.text;
        if (part.functionCall) {
          calls.push({ id: part.functionCall.id ?? `local-${++counter}`, name: part.functionCall.name, args: part.functionCall.args ?? {} });
        }
      }
      return { text: reply.trim(), calls };
    },
  };
}

// ---------------------------------------------------------------- entry points

export function createSession(provider: ProviderId, model: string, key: string, tool: ToolSpec): ChatSession {
  if (provider === 'anthropic') return claudeSession(model, key, tool);
  if (provider === 'openai') return openAiSession(model, key, tool);
  return geminiSession(model, key, tool);
}

const OPENAI_CHAT = /^(gpt-|o\d|chatgpt-|chat-)/;
const OPENAI_NOT_CHAT = /(audio|realtime|transcribe|tts|image|search|embedding|instruct|moderation|dall-e|whisper|codex|live|davinci|babbage)/;

/** The models this key can use. Also proves the key works. */
export async function listModels(provider: ProviderId, key: string): Promise<string[]> {
  if (provider === 'anthropic') {
    try {
      const ids: string[] = [];
      for await (const model of claudeClient(key).models.list()) ids.push(model.id);
      return ids;
    } catch (error) {
      throw claudeError(error);
    }
  }
  if (provider === 'openai') {
    const data = await request<{ data?: { id: string; created?: number }[] }>('https://api.openai.com/v1/models', {
      headers: { Authorization: `Bearer ${key}` },
    });
    return (data.data ?? [])
      .filter((m) => OPENAI_CHAT.test(m.id) && !OPENAI_NOT_CHAT.test(m.id))
      .sort((a, b) => (b.created ?? 0) - (a.created ?? 0))
      .map((m) => m.id);
  }
  const data = await request<{ models?: { name: string; supportedGenerationMethods?: string[] }[] }>(`${GEMINI}/models?pageSize=1000`, {
    headers: { 'x-goog-api-key': key },
  });
  return (data.models ?? [])
    .filter((m) => m.supportedGenerationMethods?.includes('generateContent') && /gemini/.test(m.name) && !/(embedding|tts|image|audio|live)/.test(m.name))
    .map((m) => m.name.replace(/^models\//, ''))
    .reverse();
}
