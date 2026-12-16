import type {
  AiModelSelection,
  AiPrefs,
  AiProviderConfig,
  CloudTranslationConfig,
  TranslationPrefs,
} from './types'

export type AiFeatureId = 'speedRead'

export const DEFAULT_AI_PROVIDER_ID = 'openai'
const DEFAULT_AI_ENDPOINT = 'https://api.openai.com/v1'
const AI_PROVIDER_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/

export const DEFAULT_AI_PREFS: AiPrefs = {
  providers: [
    {
      id: DEFAULT_AI_PROVIDER_ID,
      name: 'OpenAI',
      endpoint: DEFAULT_AI_ENDPOINT,
      apiKey: '',
      capabilities: { tts: true },
    },
  ],
  speedRead: {
    providerId: DEFAULT_AI_PROVIDER_ID,
    model: '',
  },
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : {}
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function uniqueProviderId(raw: string, index: number, used: Set<string>): string {
  const preferred = AI_PROVIDER_ID_PATTERN.test(raw) ? raw : ''
  if (preferred && !used.has(preferred)) return preferred

  const base = index === 0 ? DEFAULT_AI_PROVIDER_ID : `provider-${index + 1}`
  if (!used.has(base)) return base
  let suffix = 2
  while (used.has(`${base}-${suffix}`)) suffix += 1
  return `${base}-${suffix}`
}

function normalizeProvider(value: unknown, index: number, used: Set<string>): AiProviderConfig | null {
  const input = asRecord(value)
  const endpoint = text(input.endpoint)
  const rawId = text(input.id)
  const id = uniqueProviderId(rawId, index, used)
  used.add(id)

  const name = text(input.name) || (index === 0 ? 'OpenAI' : `AI 提供商 ${index + 1}`)
  const apiKey = typeof input.apiKey === 'string' ? input.apiKey.trim() : ''
  const capabilitiesInput = asRecord(input.capabilities)
  const tts =
    typeof capabilitiesInput.tts === 'boolean'
      ? capabilitiesInput.tts
      : id === DEFAULT_AI_PROVIDER_ID
  if (!endpoint && !name && !apiKey) return null
  return { id, name, endpoint, apiKey, allowInsecureHttp: input.allowInsecureHttp === true, capabilities: { tts } }
}

function legacyAiPrefs(legacyOpenAi: CloudTranslationConfig): AiPrefs {
  const endpoint = legacyOpenAi.endpoint.trim() || DEFAULT_AI_ENDPOINT
  const model = legacyOpenAi.model?.trim() ?? ''
  return {
    providers: [
      {
        id: DEFAULT_AI_PROVIDER_ID,
        name: 'OpenAI',
        endpoint,
        apiKey: legacyOpenAi.apiKey.trim(),
        capabilities: { tts: true },
      },
    ],
    speedRead: {
      providerId: DEFAULT_AI_PROVIDER_ID,
      model,
    },
  }
}

function normalizeSelection(
  value: unknown,
  providers: AiProviderConfig[],
  fallbackModel: string,
): AiModelSelection {
  const input = asRecord(value)
  const requestedProviderId = text(input.providerId)
  const providerId = providers.some((provider) => provider.id === requestedProviderId)
    ? requestedProviderId
    : providers[0].id
  return {
    providerId,
    model: text(input.model) || fallbackModel,
  }
}

export function normalizeAiPrefs(value: unknown, legacyOpenAi: CloudTranslationConfig): AiPrefs {
  if (!value || typeof value !== 'object') return legacyAiPrefs(legacyOpenAi)

  const input = value as Partial<AiPrefs>
  const used = new Set<string>()
  const providers = Array.isArray(input.providers)
    ? input.providers
        .map((provider, index) => normalizeProvider(provider, index, used))
        .filter((provider): provider is AiProviderConfig => Boolean(provider))
    : []

  if (!providers.length) {
    providers.push({
      id: DEFAULT_AI_PROVIDER_ID,
      name: 'OpenAI',
      endpoint: legacyOpenAi.endpoint.trim() || DEFAULT_AI_ENDPOINT,
      apiKey: legacyOpenAi.apiKey.trim(),
      capabilities: { tts: true },
    })
  }

  // Once the new `ai` object exists, its speedRead model is authoritative, including an
  // intentional empty value. Only configs that predate `ai` use the legacy model migration
  // above; a config with only the removed ai.translation selection (no speedRead at all)
  // falls back to that selection so the chosen provider/model is not lost.
  const legacyTranslation = asRecord((input as Record<string, unknown>).translation)
  const speedRead = normalizeSelection(
    input.speedRead ?? (Object.keys(legacyTranslation).length ? legacyTranslation : undefined),
    providers,
    '',
  )
  const legacyApiKey = legacyOpenAi.apiKey.trim()
  if (legacyApiKey && !providers.some((provider) => provider.apiKey === legacyApiKey)) {
    // Prefer the speedRead provider; if it already has its own key, keep the legacy
    // key on the first provider without one instead of dropping it.
    const selected = providers.find((provider) => provider.id === speedRead.providerId)
    const target = selected && !selected.apiKey ? selected : providers.find((provider) => !provider.apiKey)
    if (target) target.apiKey = legacyApiKey
  }

  return {
    providers,
    speedRead,
  }
}

export function aiProviderById(ai: AiPrefs, providerId: string): AiProviderConfig {
  return ai.providers.find((provider) => provider.id === providerId) ?? ai.providers[0]
}

export function resolveAiFeatureConfig(
  prefs: Pick<TranslationPrefs, 'ai'>,
  feature: AiFeatureId,
): CloudTranslationConfig {
  const selection = prefs.ai[feature]
  const provider = aiProviderById(prefs.ai, selection.providerId)
  return {
    endpoint: provider.endpoint,
    apiKey: provider.apiKey,
    allowInsecureHttp: provider.allowInsecureHttp === true,
    model: selection.model,
  }
}

let providerSequence = 0

export function createAiProviderId(existingIds: Iterable<string>): string {
  const existing = new Set(existingIds)
  providerSequence += 1
  const base = `provider-${Date.now().toString(36)}-${providerSequence.toString(36)}`
  if (!existing.has(base)) return base
  let suffix = 2
  while (existing.has(`${base}-${suffix}`)) suffix += 1
  return `${base}-${suffix}`
}
