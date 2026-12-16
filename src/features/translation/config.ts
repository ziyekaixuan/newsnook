import { DEFAULT_AI_PREFS, normalizeAiPrefs } from './aiConfig'
import type {
  CloudTranslationConfig,
  TranslationDisplayMode,
  TranslationLanguage,
  TranslationPrefs,
  TranslationProviderId,
  TranslationSourceLanguage,
} from './types'

export const TRANSLATION_LANGUAGES: {
  id: TranslationLanguage
  label: string
  shortLabel: string
}[] = [
  { id: 'en', label: '英语', shortLabel: 'EN' },
  { id: 'zh-Hans', label: '简体中文', shortLabel: '简中' },
  { id: 'zh-Hant', label: '繁体中文', shortLabel: '繁中' },
  { id: 'ja', label: '日语', shortLabel: '日本語' },
  { id: 'ko', label: '韩语', shortLabel: '한국어' },
  { id: 'fr', label: '法语', shortLabel: 'FR' },
  { id: 'de', label: '德语', shortLabel: 'DE' },
  { id: 'es', label: '西班牙语', shortLabel: 'ES' },
]

export const TRANSLATION_SOURCE_LANGUAGES: {
  id: TranslationSourceLanguage
  label: string
  shortLabel: string
}[] = [
  { id: 'auto', label: '自动检测', shortLabel: '自动' },
  ...TRANSLATION_LANGUAGES,
]

export const TRANSLATION_PROVIDERS: {
  id: TranslationProviderId
  label: string
  caption: string
}[] = [
  { id: 'mlkit', label: 'Android 本地翻译', caption: '语言包离线，无需密钥' },
  { id: 'bergamot', label: 'Bergamot 离线翻译', caption: '按语对下载，完全离线' },
  { id: 'google', label: 'Google Translate', caption: '免费通道 · 无需密钥' },
  { id: 'azure', label: 'Microsoft Translator', caption: '免费 Edge 通道 · 无需密钥' },
]

export const DEFAULT_TRANSLATION_PREFS: TranslationPrefs = {
  provider: 'mlkit',
  displayMode: 'replace',
  sourceLanguage: 'auto',
  targetLanguage: 'zh-Hans',
  translateFeed: true,
  ai: DEFAULT_AI_PREFS,
}

const PROVIDER_IDS = new Set(TRANSLATION_PROVIDERS.map((provider) => provider.id))
const LANGUAGE_IDS = new Set(TRANSLATION_LANGUAGES.map((language) => language.id))
const SOURCE_LANGUAGE_IDS = new Set<TranslationSourceLanguage>([
  'auto',
  ...TRANSLATION_LANGUAGES.map((language) => language.id),
])
const DISPLAY_MODES = new Set<TranslationDisplayMode>(['compare', 'replace'])

const DEFAULT_LEGACY_OPENAI: CloudTranslationConfig = {
  apiKey: '',
  endpoint: 'https://api.openai.com/v1',
  model: '',
}

/**
 * 旧版 cloud.openai 只作为 AI Provider / 速读模型的迁移入口读取，
 * 不再进入归一化后的偏好形状。
 */
function legacyOpenAiConfig(value: unknown): CloudTranslationConfig {
  const input = (value ?? {}) as Partial<CloudTranslationConfig>
  return {
    apiKey: typeof input.apiKey === 'string' ? input.apiKey : '',
    endpoint:
      typeof input.endpoint === 'string' && input.endpoint.trim()
        ? input.endpoint.trim()
        : DEFAULT_LEGACY_OPENAI.endpoint,
    model: typeof input.model === 'string' ? input.model.trim() : '',
    allowInsecureHttp: input.allowInsecureHttp === true,
  }
}

export function normalizeTranslationPrefs(value: unknown): TranslationPrefs {
  const input = (value ?? {}) as Partial<TranslationPrefs>
  const cloud = ((input as Record<string, unknown>).cloud ?? {}) as Record<string, unknown>
  const provider = PROVIDER_IDS.has(input.provider as TranslationProviderId)
    ? (input.provider as TranslationProviderId)
    : DEFAULT_TRANSLATION_PREFS.provider
  const sourceLanguage = SOURCE_LANGUAGE_IDS.has(input.sourceLanguage as TranslationSourceLanguage)
    ? (input.sourceLanguage as TranslationSourceLanguage)
    : DEFAULT_TRANSLATION_PREFS.sourceLanguage
  let targetLanguage = LANGUAGE_IDS.has(input.targetLanguage as TranslationLanguage)
    ? (input.targetLanguage as TranslationLanguage)
    : DEFAULT_TRANSLATION_PREFS.targetLanguage
  if (sourceLanguage !== 'auto' && sourceLanguage === targetLanguage) {
    targetLanguage = sourceLanguage === 'en' ? 'zh-Hans' : 'en'
  }
  // 外文标题始终自动翻译，不再提供关闭开关；旧设置里存的 false 也强制开启。
  const translateFeed = true
  const legacyOpenAi = legacyOpenAiConfig(cloud.openai)

  return {
    provider,
    displayMode: DISPLAY_MODES.has(input.displayMode as TranslationDisplayMode)
      ? (input.displayMode as TranslationDisplayMode)
      : DEFAULT_TRANSLATION_PREFS.displayMode,
    sourceLanguage,
    targetLanguage,
    translateFeed,
    ai: normalizeAiPrefs(input.ai, legacyOpenAi),
  }
}

export function translationProviderLabel(id: TranslationProviderId): string {
  return TRANSLATION_PROVIDERS.find((provider) => provider.id === id)?.label ?? id
}

export function translationLanguageLabel(id: TranslationSourceLanguage): string {
  return TRANSLATION_SOURCE_LANGUAGES.find((language) => language.id === id)?.label ?? id
}

export function translationDisplayModeLabel(mode: TranslationDisplayMode): string {
  return mode === 'compare' ? '双语对照' : '仅显示译文'
}
