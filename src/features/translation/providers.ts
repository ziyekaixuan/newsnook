import { Capacitor, CapacitorHttp } from '@capacitor/core'

import {
  BergamotTranslation,
  isBergamotTranslationAvailable,
  isLocalTranslationAvailable,
  MlKitTranslation,
} from './native'
import type {
  CloudTranslationProviderId,
  TranslationLanguage,
  TranslationProvider,
  TranslationProviderId,
  TranslationRequest,
  TranslationSourceLanguage,
} from './types'

const LANGUAGE_MAP: Record<
  TranslationProviderId,
  Record<TranslationLanguage, string>
> = {
  mlkit: {
    en: 'en',
    'zh-Hans': 'zh',
    'zh-Hant': 'zh',
    ja: 'ja',
    ko: 'ko',
    fr: 'fr',
    de: 'de',
    es: 'es',
  },
  bergamot: {
    en: 'en',
    'zh-Hans': 'zh',
    'zh-Hant': 'zh',
    ja: 'ja',
    ko: 'ko',
    fr: 'fr',
    de: 'de',
    es: 'es',
  },
  google: {
    en: 'en',
    'zh-Hans': 'zh-CN',
    'zh-Hant': 'zh-TW',
    ja: 'ja',
    ko: 'ko',
    fr: 'fr',
    de: 'de',
    es: 'es',
  },
  azure: {
    en: 'en',
    'zh-Hans': 'zh-Hans',
    'zh-Hant': 'zh-Hant',
    ja: 'ja',
    ko: 'ko',
    fr: 'fr',
    de: 'de',
    es: 'es',
  },
}

function language(provider: TranslationProviderId, code: TranslationLanguage): string {
  return LANGUAGE_MAP[provider][code]
}

function requireConcreteSource(
  provider: TranslationProviderId,
  sourceLanguage: TranslationSourceLanguage,
): TranslationLanguage {
  if (sourceLanguage === 'auto') {
    throw new Error(`${provider} 需要具体原文语言，请先完成自动检测`)
  }
  return sourceLanguage
}

export function mlKitLanguage(code: TranslationLanguage): TranslationLanguage {
  return language('mlkit', code) as TranslationLanguage
}

function decodeHtmlEntities(value: string): string {
  if (typeof document !== 'undefined') {
    const textarea = document.createElement('textarea')
    textarea.innerHTML = value
    // Some DOM implementations leave entities untouched in textarea.value.
    if (textarea.value !== value) return textarea.value
  }
  return value
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex: string) =>
      String.fromCodePoint(Number.parseInt(hex, 16)),
    )
    .replace(/&#(\d+);/g, (_, dec: string) => String.fromCodePoint(Number(dec)))
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
}

interface JsonResponse {
  status: number
  data: unknown
}

interface RequestJsonOptions {
  readTimeoutMs?: number
}

const DEFAULT_CONNECT_TIMEOUT_MS = 15_000
const DEFAULT_READ_TIMEOUT_MS = 45_000

function abortError(message = '翻译已取消'): DOMException {
  return new DOMException(message, 'AbortError')
}

function timeoutError(timeoutMs: number): DOMException {
  return new DOMException(`请求超过 ${Math.round(timeoutMs / 1000)} 秒未返回`, 'TimeoutError')
}

function isAbortError(error: unknown): boolean {
  return error instanceof DOMException && error.name === 'AbortError'
}

async function raceAbort<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise
  if (signal.aborted) throw abortError()

  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(abortError())
    signal.addEventListener('abort', onAbort, { once: true })
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort)
        resolve(value)
      },
      (error) => {
        signal.removeEventListener('abort', onAbort)
        reject(error)
      },
    )
  })
}

/** CapacitorHttp 在部分 Content-Type 下把 JSON 当字符串返回；Web fetch 则已 parse。 */
export function coerceHttpJsonData(data: unknown): unknown {
  if (typeof data !== 'string') return data
  const trimmed = data.trim()
  if (!trimmed || (trimmed[0] !== '{' && trimmed[0] !== '[')) return data
  try {
    return JSON.parse(trimmed) as unknown
  } catch {
    return data
  }
}

async function requestJson(
  method: 'GET' | 'POST',
  url: string,
  body: unknown,
  headers: Record<string, string>,
  signal?: AbortSignal,
  options?: RequestJsonOptions,
): Promise<JsonResponse> {
  if (signal?.aborted) throw abortError()
  const readTimeoutMs = options?.readTimeoutMs ?? DEFAULT_READ_TIMEOUT_MS
  const hasContentType = Object.keys(headers).some(
    (key) => key.toLowerCase() === 'content-type',
  )
  const requestHeaders =
    method === 'POST' && !hasContentType
      ? { 'Content-Type': 'application/json; charset=UTF-8', ...headers }
      : headers

  if (Capacitor.isNativePlatform()) {
    const nativeOptions = {
      url,
      headers: requestHeaders,
      disableRedirects: url.startsWith('http://'),
      connectTimeout: DEFAULT_CONNECT_TIMEOUT_MS,
      readTimeout: readTimeoutMs,
    }
    const response = await raceAbort(
      method === 'POST'
        ? CapacitorHttp.post({ ...nativeOptions, data: body })
        : CapacitorHttp.get(nativeOptions),
      signal,
    )
    return { status: response.status, data: coerceHttpJsonData(response.data) }
  }

  const controller = new AbortController()
  let timedOut = false
  const onAbort = () => controller.abort()
  signal?.addEventListener('abort', onAbort, { once: true })
  const timer = setTimeout(() => {
    timedOut = true
    controller.abort()
  }, readTimeoutMs)

  try {
    const response = await fetch(url, {
      method,
      headers: requestHeaders,
      ...(method === 'POST' ? { body: JSON.stringify(body) } : {}),
      signal: controller.signal,
    })
    const data = (await response.json().catch(() => null)) as unknown
    return { status: response.status, data: coerceHttpJsonData(data) }
  } catch (error) {
    if (signal?.aborted) throw abortError()
    if (timedOut) throw timeoutError(readTimeoutMs)
    throw error
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', onAbort)
  }
}

async function postJson(
  url: string,
  body: unknown,
  headers: Record<string, string>,
  signal?: AbortSignal,
  options?: RequestJsonOptions,
): Promise<JsonResponse> {
  return requestJson('POST', url, body, headers, signal, options)
}

async function getJson(
  url: string,
  headers: Record<string, string>,
  signal?: AbortSignal,
  options?: RequestJsonOptions,
): Promise<JsonResponse> {
  return requestJson('GET', url, undefined, headers, signal, options)
}

function errorMessage(provider: string, response: JsonResponse): Error {
  const data = response.data as {
    error?: { message?: string; code?: string | number }
    message?: string
  } | null
  const detail = data?.error?.message ?? data?.message
  if (detail) {
    return new Error(`${provider}：${detail}`)
  }
  if (response.status === 429) {
    return new Error(
      `${provider}：触发速率限制（429 Too Many Requests），请求过于频繁，请稍候重试。`,
    )
  }
  return new Error(`${provider} 请求失败（HTTP ${response.status}）`)
}

/**
 * 默认每批请求的最大段落数（设为 10 段，兼顾首屏快速响应、请求开销与逐段流式滚动）
 */
const DEFAULT_BATCH_ITEMS = 10

/**
 * 默认每批请求的最大字符数（避免单个超长文本撑大请求体）
 */
const DEFAULT_BATCH_CHARS = 6000

async function inBatches(
  texts: string[],
  maxItems: number,
  maxChars: number,
  translateBatch: (batch: string[]) => Promise<string[]>,
  signal?: AbortSignal,
  onBatch?: (batchTranslations: string[], startIndex: number) => void,
): Promise<string[]> {
  const result: string[] = []
  let batch: string[] = []
  let chars = 0

  const flush = async () => {
    if (!batch.length) return
    if (signal?.aborted) throw new DOMException('翻译已取消', 'AbortError')
    const currentStartIndex = result.length
    const currentBatch = batch
    batch = []
    chars = 0

    const translated = await translateBatch(currentBatch)
    if (translated.length !== currentBatch.length) throw new Error('翻译服务返回的段落数量不匹配')
    result.push(...translated)
    onBatch?.(translated, currentStartIndex)
  }

  for (const text of texts) {
    if (batch.length && (batch.length >= maxItems || chars + text.length > maxChars)) await flush()
    batch.push(text)
    chars += text.length
  }
  await flush()
  return result
}

export class MlKitProvider implements TranslationProvider {
  readonly id = 'mlkit' as const

  async translate(request: TranslationRequest): Promise<string[]> {
    if (!isLocalTranslationAvailable()) throw new Error('当前安装包不包含 ML Kit 本地翻译')
    const sourceLanguage = requireConcreteSource(this.id, request.sourceLanguage)
    const response = await inBatches(
      request.texts,
      DEFAULT_BATCH_ITEMS,
      DEFAULT_BATCH_CHARS,
      async (texts) =>
        (
          await MlKitTranslation.translate({
            texts,
            sourceLanguage: language(this.id, sourceLanguage) as TranslationLanguage,
            targetLanguage: language(this.id, request.targetLanguage) as TranslationLanguage,
          })
        ).translations,
      request.signal,
      request.onBatch,
    )
    return response
  }
}

export class BergamotProvider implements TranslationProvider {
  readonly id = 'bergamot' as const

  async translate(request: TranslationRequest): Promise<string[]> {
    if (!isBergamotTranslationAvailable()) {
      throw new Error('当前安装包不包含 Bergamot 离线翻译')
    }
    const engine = await BergamotTranslation.getEngineState()
    if (!engine.engineReady) {
      throw new Error(engine.engineError ?? 'Bergamot 引擎未就绪')
    }
    const sourceLanguage = requireConcreteSource(this.id, request.sourceLanguage)
    const response = await inBatches(
      request.texts,
      4,
      3000,
      async (texts) =>
        (
          await BergamotTranslation.translate({
            texts,
            sourceLanguage: language(this.id, sourceLanguage) as TranslationLanguage,
            targetLanguage: language(this.id, request.targetLanguage) as TranslationLanguage,
          })
        ).translations,
      request.signal,
      request.onBatch,
    )
    return response
  }
}

abstract class CloudProvider implements TranslationProvider {
  abstract readonly id: CloudTranslationProviderId
  abstract translate(request: TranslationRequest): Promise<string[]>
}

const GOOGLE_TRANSLATE_HTML_URL = 'https://translate-pa.googleapis.com/v1/translateHtml'
const GOOGLE_GTX_URL = 'https://translate.googleapis.com/translate_a/single'
// Google 网页翻译前端的公开 key（非用户密钥），与 kiss-translator 内置预设一致。
const GOOGLE_FREE_API_KEY = 'AIzaSyATBXajvzQLTDHEQbcpq0Ihe0vWDHmO520'

export class GoogleProvider extends CloudProvider {
  readonly id = 'google' as const

  async translate(request: TranslationRequest): Promise<string[]> {
    const source =
      request.sourceLanguage === 'auto'
        ? 'auto'
        : language(this.id, request.sourceLanguage)
    const target = language(this.id, request.targetLanguage)
    return inBatches(
      request.texts,
      DEFAULT_BATCH_ITEMS,
      DEFAULT_BATCH_CHARS,
      async (texts) => {
        try {
          return await this.translateHtml(texts, source, target, request.signal)
        } catch (error) {
          if (isAbortError(error) || request.signal?.aborted) throw abortError()
          const translated: string[] = []
          for (const text of texts) {
            translated.push(await this.translateGtx(text, source, target, request.signal))
          }
          return translated
        }
      },
      request.signal,
      request.onBatch,
    )
  }

  private async translateHtml(
    texts: string[],
    source: string,
    target: string,
    signal?: AbortSignal,
  ): Promise<string[]> {
    const response = await postJson(
      GOOGLE_TRANSLATE_HTML_URL,
      [
        [texts.map((text) => text.replace(/\r\n|\r|\n/g, '<br>')), source, target],
        'wt_lib',
      ],
      {
        'Content-Type': 'application/json+protobuf',
        'X-Goog-API-Key': GOOGLE_FREE_API_KEY,
      },
      signal,
    )
    if (response.status < 200 || response.status >= 300) {
      throw errorMessage('Google Translate', response)
    }
    const data = response.data as unknown
    const items = Array.isArray(data) && Array.isArray(data[0]) ? data[0] : null
    if (!items || items.length !== texts.length) {
      throw new Error('Google Translate 返回的数据格式不正确')
    }
    return items.map((item) =>
      decodeHtmlEntities(String(item ?? '').replace(/<br\s*\/?>[\t ]*/gi, '\n')),
    )
  }

  private async translateGtx(
    text: string,
    source: string,
    target: string,
    signal?: AbortSignal,
  ): Promise<string> {
    const params = new URLSearchParams({
      client: 'gtx',
      dt: 't',
      dj: '1',
      ie: 'UTF-8',
      sl: source,
      tl: target,
      q: text,
    })
    const response = await getJson(`${GOOGLE_GTX_URL}?${params.toString()}`, {}, signal)
    if (response.status < 200 || response.status >= 300) {
      throw errorMessage('Google Translate', response)
    }
    const data = response.data as { sentences?: { trans?: string }[] } | null
    if (!data || !Array.isArray(data.sentences)) {
      throw new Error('Google Translate 返回的数据格式不正确')
    }
    return data.sentences.map((sentence) => sentence.trans ?? '').join('')
  }
}

const MICROSOFT_EDGE_TRANSLATE_URL = 'https://edge.microsoft.com/translate/translatetext'

export class AzureProvider extends CloudProvider {
  readonly id = 'azure' as const

  async translate(request: TranslationRequest): Promise<string[]> {
    const params = new URLSearchParams({
      from:
        request.sourceLanguage === 'auto'
          ? ''
          : language(this.id, request.sourceLanguage),
      to: language(this.id, request.targetLanguage),
      isEnterpriseClient: 'false',
    })
    const url = `${MICROSOFT_EDGE_TRANSLATE_URL}?${params.toString()}`
    return inBatches(
      request.texts,
      DEFAULT_BATCH_ITEMS,
      DEFAULT_BATCH_CHARS,
      async (texts) => {
        const response = await postJson(url, texts, {}, request.signal)
        if (response.status < 200 || response.status >= 300) {
          throw errorMessage('Microsoft Translator', response)
        }
        const data = response.data as { translations?: { text?: string }[] }[]
        return Array.isArray(data)
          ? data.map((item) => item.translations?.[0]?.text ?? '')
          : []
      },
      request.signal,
      request.onBatch,
    )
  }
}

export function createTranslationProvider(
  providerId: TranslationProviderId,
): TranslationProvider {
  if (providerId === 'mlkit') return new MlKitProvider()
  if (providerId === 'bergamot') return new BergamotProvider()
  if (providerId === 'google') return new GoogleProvider()
  return new AzureProvider()
}
