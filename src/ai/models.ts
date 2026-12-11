// Friendly names for model IDs, which ones cost nothing, and what to fall back
// to when a model can't be used (no credit, quota used up, busy, not on the plan).
import type { ProviderId } from './providers';

export type ModelTag = 'free' | 'cheapest';

export interface ModelOption {
  id: string;
  label: string;
  tag?: ModelTag;
}

/** Used when the farmer's own list hasn't loaded, newest first. */
export const FREE_FALLBACKS: Record<ProviderId, string[]> = {
  anthropic: ['claude-haiku-5-5'],
  openai: [],
  gemini: ['gemini-3.8-flash', 'gemini-3.5-flash-lite'],
};

const WORD_CASE: Record<string, string> = { gpt: 'GPT', o: 'o', tts: 'TTS', lite: 'Lite' };

/** "gemini-3.5-flash-lite" → "Gemini 3.5 Flash-Lite", "claude-opus-5-5" → "Claude Opus 5.5". */
export function modelLabel(id: string): string {
  const claude = /^claude-([a-z]+)-(\d+)(?:-(\d{1,2}))?(?:-(\d{8}))?$/.exec(id);
  if (claude) {
    const [, family = '', major, minor, date] = claude;
    const name = `Claude ${family.charAt(0).toUpperCase()}${family.slice(1)} ${major}${minor ? `.${minor}` : ''}`;
    return date ? `${name} (${date.slice(0, 4)}-${date.slice(4, 6)}-${date.slice(6)})` : name;
  }
  const gpt = /^gpt-([\d.]+[a-z]?)(?:-(.+))?$/.exec(id);
  if (gpt) {
    // OpenAI writes "GPT-5 mini" but "GPT-5.6 Sol".
    const words = (gpt[2] ?? '').split('-').filter(Boolean).map((w) => (/^(mini|nano)$/.test(w) ? w : w.charAt(0).toUpperCase() + w.slice(1)));
    return `GPT-${gpt[1]}${words.length ? ` ${words.join(' ')}` : ''}`;
  }
  const gemini = /^gemini-([\d.]+)-(.+)$/.exec(id);
  if (gemini) {
    const rest = (gemini[2] ?? '').replace(/flash-lite/, 'flash~lite').split('-')
      .map((w) => w.replace('~', '-').replace(/(^|-)([a-z])/g, (_, s: string, c: string) => s + c.toUpperCase()))
      .join(' ');
    return `Gemini ${gemini[1]} ${rest.replace(/Preview/, '(preview)')}`;
  }
  return id.split('-').map((w) => WORD_CASE[w] ?? w).join(' ');
}

const isGeminiChat = (id: string) => /^gemini-/.test(id) && !/(image|live|tts|audio|embedding|robotics|computer)/.test(id);

export function modelTag(provider: ProviderId, id: string): ModelTag | undefined {
  // Gemini's free tier covers its Flash and Flash-Lite models.
  if (provider === 'gemini' && isGeminiChat(id) && /flash/.test(id)) return 'free';
  if (provider === 'anthropic' && /haiku/.test(id)) return 'cheapest';
  if (provider === 'openai' && /-(mini|nano)\b/.test(id)) return 'cheapest';
  return undefined;
}

export function modelOptions(provider: ProviderId, ids: string[]): ModelOption[] {
  return ids.map((id) => {
    const tag = modelTag(provider, id);
    return { id, label: modelLabel(id), ...(tag ? { tag } : {}) };
  });
}

/** Version number in a model ID, for picking the newest. */
function version(id: string): number {
  const claude = /^claude-[a-z]+-(\d+)(?:-(\d{1,2}))?(?:-|$)/.exec(id);
  if (claude) return Number(claude[1]) + Number(claude[2] ?? 0) / 100;
  const m = /-(\d+(?:\.\d+)?)/.exec(id);
  return m ? Number(m[1]) : 0;
}

/**
 * The model to try next when `current` failed for lack of credit, quota or
 * capacity. Gemini falls back to its free Flash models; Claude and ChatGPT
 * have no free models, so they fall back to their cheapest one.
 */
export function fallbackModel(provider: ProviderId, current: string, available: string[], tried: ReadonlySet<string>): string | undefined {
  const pool = available.length ? available : FREE_FALLBACKS[provider];
  const stable = (id: string) => !/(preview|exp|latest)/.test(id);
  const newest = (ids: string[]) => [...ids].sort((a, b) => Number(stable(b)) - Number(stable(a)) || version(b) - version(a));
  let candidates: string[];
  if (provider === 'gemini') {
    const flash = pool.filter((id) => isGeminiChat(id) && /flash/.test(id));
    candidates = [...newest(flash.filter((id) => !/lite/.test(id))), ...newest(flash.filter((id) => /lite/.test(id)))];
  } else if (provider === 'anthropic') {
    candidates = newest(pool.filter((id) => /haiku/.test(id)));
  } else {
    // The OpenAI list is already newest first.
    candidates = [...pool.filter((id) => /-mini\b/.test(id)), ...pool.filter((id) => /-nano\b/.test(id))];
  }
  return candidates.find((id) => id !== current && !tried.has(id));
}
