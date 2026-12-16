export type LocalTranslationProviderId = 'mlkit' | 'bergamot'

export type CloudTranslationProviderId = 'google' | 'azure'

export type TranslationProviderId = LocalTranslationProviderId | CloudTranslationProviderId

export type TranslationDisplayMode = 'compare' | 'replace'

export type TranslationLanguage =
  | 'en'
  | 'zh-Hans'
  | 'zh-Hant'
  | 'ja'
  | 'ko'
  | 'fr'
  | 'de'
  | 'es'

/** 原文语言：`auto` 表示自动检测（云端交给 API；本地先客户端识别）。 */
export type TranslationSourceLanguage = 'auto' | TranslationLanguage

/** OpenAI 兼容 AI 功能（速读 / TTS / 模型列表）的通用配置。 */
export interface CloudTranslationConfig {
  apiKey: string
  endpoint: string
  /** 区域字段（历史兼容保留，当前 AI 功能不使用）。 */
  region?: string
  /** OpenAI 兼容模型名。 */
  model?: string
  /** 并发字段（历史兼容保留，当前 AI 功能不使用）。 */
  concurrency?: number
  /** Allow explicitly opted-in plaintext HTTP for an OpenAI-compatible API on Android. */
  allowInsecureHttp?: boolean
}

export interface AiProviderCapabilities {
  /** 是否明确声明支持 OpenAI-compatible /audio/speech TTS。 */
  tts: boolean
}

export interface AiProviderConfig {
  /** 稳定同步标识；用户改名称不会造成 Key 与功能选择错配。 */
  id: string
  name: string
  endpoint: string
  apiKey: string
  /** Explicit per-provider consent to use unencrypted HTTP; off by default. */
  allowInsecureHttp?: boolean
  /**
   * 能力必须显式声明。聊天接口可用不代表 /audio/speech 一定存在。
   * 老配置缺字段时由 normalizeAiPrefs 做兼容迁移。
   */
  capabilities: AiProviderCapabilities
}

export interface AiModelSelection {
  providerId: string
  model: string
}

export interface AiPrefs {
  providers: AiProviderConfig[]
  speedRead: AiModelSelection
}

export interface TranslationPrefs {
  provider: TranslationProviderId
  displayMode: TranslationDisplayMode
  sourceLanguage: TranslationSourceLanguage
  targetLanguage: TranslationLanguage
  /** 是否自动翻译信息流（首页及各分类）中的外文标题与摘要 */
  translateFeed?: boolean
  /** OpenAI-compatible AI Provider，以及 AI 速读的 Provider/Model 选择。 */
  ai: AiPrefs
}

export interface TranslatedFeedItem {
  articleId: string
  title: string
  summary?: string
  targetLanguage: TranslationLanguage
  translatedAt: number
}

/** 翻译文本场景；provider 可忽略 */
export type TranslationTextKind = 'headline' | 'paragraph'

export interface TranslationRequest {
  texts: string[]
  sourceLanguage: TranslationSourceLanguage
  targetLanguage: TranslationLanguage
  /** 与 texts 等长；缺省时按 paragraph 处理 */
  textKinds?: TranslationTextKind[]
  signal?: AbortSignal
  onBatch?: (batchTranslations: string[], startIndex: number) => void
}

export interface TranslationProvider {
  readonly id: TranslationProviderId
  translate(request: TranslationRequest): Promise<string[]>
}

export interface TranslatedArticleContent {
  title: string
  html: string
  /** 双语对照排版 HTML（保留原文并在各语义段落后追加 .reader-translation） */
  compareHtml?: string
  /** 仅显示译文排版 HTML（以译文段落替换原文，保留媒体节点） */
  replaceHtml?: string
  /** 实际用于翻译的原文语言（auto 解析后）；云端 auto 时可能仍为 auto */
  resolvedSourceLanguage?: TranslationSourceLanguage
  /** 本地检测置信不足或不支持时已回退英语 */
  usedFallback?: boolean
}

export interface TranslationProgress {
  completed: number
  total: number
}

export interface TranslateArticleOptions {
  signal?: AbortSignal
  onProgress?: (progress: TranslationProgress) => void
  onPartial?: (content: TranslatedArticleContent) => void
}

export function isLocalTranslationProviderId(
  id: TranslationProviderId,
): id is LocalTranslationProviderId {
  return id === 'mlkit' || id === 'bergamot'
}

