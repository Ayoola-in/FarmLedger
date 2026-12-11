// The farmer's AI choice and keys, kept only on this device.
// wipeLocalData (src/data/db.ts) removes this key on sign-out.
import { PROVIDER_IDS, PROVIDERS, type ProviderId } from './providers';

export const AI_SETTINGS_KEY = 'farmledger.ai';

export interface AiSettings {
  provider: ProviderId;
  /** Chosen model for each provider. */
  models: Record<ProviderId, string>;
  /** API key for each provider the farmer has connected. */
  keys: Partial<Record<ProviderId, string>>;
  /** Models each key can use, as last loaded. */
  available: Partial<Record<ProviderId, string[]>>;
}

export const defaultAiSettings = (): AiSettings => ({
  provider: 'anthropic',
  models: Object.fromEntries(PROVIDER_IDS.map((p) => [p, PROVIDERS[p].models[0]])) as Record<ProviderId, string>,
  keys: {},
  available: {},
});

export function loadAiSettings(): AiSettings {
  const fallback = defaultAiSettings();
  try {
    const stored = JSON.parse(localStorage.getItem(AI_SETTINGS_KEY) ?? 'null') as Partial<AiSettings> | null;
    if (!stored || !PROVIDER_IDS.includes(stored.provider as ProviderId)) return fallback;
    return {
      provider: stored.provider as ProviderId,
      models: { ...fallback.models, ...stored.models },
      keys: stored.keys ?? {},
      available: stored.available ?? {},
    };
  } catch {
    return fallback;
  }
}

export function saveAiSettings(settings: AiSettings): void {
  localStorage.setItem(AI_SETTINGS_KEY, JSON.stringify(settings));
}
