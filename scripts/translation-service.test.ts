import assert from 'node:assert/strict'
import { parseHTML } from 'linkedom'

import { normalizeTranslationPrefs } from '../src/features/translation/config'
import { AzureProvider, GoogleProvider } from '../src/features/translation/providers'
import { TranslationService } from '../src/features/translation/service'
import type { TranslationProvider } from '../src/features/translation/types'

const window = parseHTML('<html><body></body></html>')
Object.assign(globalThis, {
  DOMParser: window.DOMParser,
  NodeFilter: { SHOW_TEXT: 4 },
  document: window.document,
})

const provider: TranslationProvider = {
  id: 'mlkit',
  async translate(request) {
    return request.texts.map((text) => `译:${text}`)
  },
}

const service = new TranslationService(provider)
const translated = await service.translateArticle(
  'A useful title',
  '<p>Hello <strong>world</strong>.</p><pre><span>const hello = 1</span></pre><img src="cover.jpg" alt="Cover">',
  { sourceLanguage: 'en', targetLanguage: 'zh-Hans', displayMode: 'replace' },
)

assert.equal(translated.title, '译:A useful title')
assert.match(translated.html, /译:Hello/)
assert.match(translated.html, /<strong[^>]*>译:world<\/strong>/)
assert.match(translated.html, /const hello = 1/)
assert.doesNotMatch(translated.html, /译:const hello/)
assert.match(translated.html, /src="cover.jpg"/)

const labeled = await service.translateArticle(
  'Reference',
  '<p>Main paragraph</p><h5>Small heading</h5><dl><dt>Label</dt><dd>Definition</dd></dl>',
  { sourceLanguage: 'en', targetLanguage: 'zh-Hans', displayMode: 'compare' },
)
assert.match(labeled.html, /译:Small heading/)
assert.match(labeled.html, /译:Label/)
assert.match(labeled.html, /译:Definition/)

const compared = await service.translateArticle(
  'A useful title',
  '<p>Hello <strong>world</strong>.</p><blockquote><p>Quoted text</p></blockquote><pre><span>const hello = 1</span></pre>',
  { sourceLanguage: 'en', targetLanguage: 'zh-Hans', displayMode: 'compare' },
)
assert.equal(compared.title, '译:A useful title')
assert.match(compared.html, /Hello <strong>world<\/strong>\./)
assert.match(compared.html, /class="reader-translation"/)
assert.match(compared.html, /译:Hello world\./)
assert.match(compared.html, /译:Quoted text/)
assert.doesNotMatch(compared.html, /译:const hello/)

const normalized = normalizeTranslationPrefs({
  provider: 'unknown',
  sourceLanguage: 'en',
  targetLanguage: 'en',
  translateFeed: false,
  cloud: { google: { apiKey: 'local-key', endpoint: 'https://example.com' } },
})
assert.equal(normalized.provider, 'mlkit')
assert.equal(normalized.displayMode, 'replace')
assert.notEqual(normalized.sourceLanguage, normalized.targetLanguage)
assert.equal('cloud' in normalized, false, '归一化后不再保留 cloud 配置')
assert.equal(normalized.translateFeed, true, '外文标题始终自动翻译，旧 false 也强制开启')
for (const legacyProvider of ['deepl', 'deeplx', 'openai']) {
  assert.equal(
    normalizeTranslationPrefs({ provider: legacyProvider }).provider,
    'mlkit',
    `旧 provider ${legacyProvider} 回落 mlkit`,
  )
}

const normalizedAuto = normalizeTranslationPrefs({})
assert.equal(normalizedAuto.sourceLanguage, 'auto')
assert.equal(normalizedAuto.targetLanguage, 'zh-Hans')

const autoKeepsTarget = normalizeTranslationPrefs({
  sourceLanguage: 'auto',
  targetLanguage: 'zh-Hans',
})
assert.equal(autoKeepsTarget.sourceLanguage, 'auto')
assert.equal(autoKeepsTarget.targetLanguage, 'zh-Hans')

const invalidSource = normalizeTranslationPrefs({ sourceLanguage: 'xx' })
assert.equal(invalidSource.sourceLanguage, 'auto')

const mlkitAuto = await service.translateArticle(
  'A useful title',
  '<p>Hello <strong>world</strong> and more english sentences for detection.</p>',
  { sourceLanguage: 'auto', targetLanguage: 'zh-Hans', displayMode: 'replace' },
)
assert.equal(mlkitAuto.usedFallback, false)
assert.equal(mlkitAuto.resolvedSourceLanguage, 'en')
assert.equal(mlkitAuto.title, '译:A useful title')

const mlkitFallback = await service.translateArticle(
  'Hi',
  '<p>ok</p>',
  { sourceLanguage: 'auto', targetLanguage: 'zh-Hans', displayMode: 'replace' },
)
assert.equal(mlkitFallback.usedFallback, true)
assert.equal(mlkitFallback.resolvedSourceLanguage, 'en')

const identityProvider: TranslationProvider = {
  id: 'mlkit',
  async translate(request) {
    return request.texts
  },
}
const identityService = new TranslationService(identityProvider)
const tradToSimp = await identityService.translateArticle(
  '今日國際新聞',
  '<p>關注世界經濟與科技發展，多家媒體報導了相關進展。</p>',
  { sourceLanguage: 'auto', targetLanguage: 'zh-Hans', displayMode: 'replace' },
)
assert.equal(tradToSimp.resolvedSourceLanguage, 'zh-Hant')
assert.equal(tradToSimp.title, '今日国际新闻')
assert.match(tradToSimp.html, /关注世界经济与科技发展/)
assert.match(tradToSimp.html, /媒体/)
assert.doesNotMatch(tradToSimp.html, /國際|關注|經濟/)

const originalFetch = globalThis.fetch

// Google 主通道：translateHtml 批量请求、<br> 换行与 HTML 实体还原
{
  const requests: { url: string; body: unknown; headers: Headers }[] = []
  globalThis.fetch = async (input, init) => {
    const body = JSON.parse(String(init?.body)) as unknown
    requests.push({ url: String(input), body, headers: new Headers(init?.headers) })
    return Response.json([['你好', '第一行<br>第二行 &amp; 更多'], 'en'])
  }
  const google = new GoogleProvider()
  const result = await google.translate({
    texts: ['Hello', 'Line1\nLine2'],
    sourceLanguage: 'en',
    targetLanguage: 'zh-Hans',
  })
  assert.deepEqual(result, ['你好', '第一行\n第二行 & 更多'])
  assert.equal(requests.length, 1)
  assert.equal(requests[0].url, 'https://translate-pa.googleapis.com/v1/translateHtml')
  assert.equal(requests[0].headers.get('content-type'), 'application/json+protobuf')
  assert.ok((requests[0].headers.get('x-goog-api-key') ?? '').length > 10)
  assert.deepEqual(requests[0].body, [[['Hello', 'Line1<br>Line2'], 'en', 'zh-CN'], 'wt_lib'])
}

// Google auto：source 传 auto
{
  let autoBody: unknown = null
  globalThis.fetch = async (_input, init) => {
    autoBody = JSON.parse(String(init?.body)) as unknown
    return Response.json([['自动译文'], 'en'])
  }
  await new GoogleProvider().translate({
    texts: ['Hello world for auto detect'],
    sourceLanguage: 'auto',
    targetLanguage: 'zh-Hans',
  })
  assert.deepEqual(autoBody, [[['Hello world for auto detect'], 'auto', 'zh-CN'], 'wt_lib'])
}

// Google 主通道失败：逐段回退 gtx GET，sentences[].trans 拼接
{
  const urls: string[] = []
  globalThis.fetch = async (input) => {
    const url = String(input)
    urls.push(url)
    if (url.includes('translateHtml')) {
      return Response.json({ error: { message: 'boom' } }, { status: 500 })
    }
    const parsed = new URL(url)
    assert.equal(parsed.origin + parsed.pathname, 'https://translate.googleapis.com/translate_a/single')
    assert.equal(parsed.searchParams.get('client'), 'gtx')
    assert.equal(parsed.searchParams.get('dt'), 't')
    assert.equal(parsed.searchParams.get('dj'), '1')
    assert.equal(parsed.searchParams.get('ie'), 'UTF-8')
    assert.equal(parsed.searchParams.get('sl'), 'en')
    assert.equal(parsed.searchParams.get('tl'), 'zh-CN')
    return Response.json({
      sentences: [{ trans: '译:' }, { trans: parsed.searchParams.get('q') ?? '' }],
    })
  }
  const result = await new GoogleProvider().translate({
    texts: ['Hello', 'World'],
    sourceLanguage: 'en',
    targetLanguage: 'zh-Hans',
  })
  assert.deepEqual(result, ['译:Hello', '译:World'])
  assert.equal(urls.length, 3, '主通道 1 次 + 逐段 gtx 2 次')
}

// Google abort 不回退 gtx
{
  let calls = 0
  globalThis.fetch = async () => {
    calls += 1
    throw new DOMException('翻译已取消', 'AbortError')
  }
  await assert.rejects(
    () =>
      new GoogleProvider().translate({
        texts: ['Hello'],
        sourceLanguage: 'en',
        targetLanguage: 'zh-Hans',
      }),
    (error: unknown) => error instanceof DOMException && error.name === 'AbortError',
  )
  assert.equal(calls, 1)
}

// Microsoft Edge 免费端点：纯字符串数组 body、无鉴权头、auto 时 from 为空
{
  const requests: { url: string; body: unknown; headers: Headers }[] = []
  globalThis.fetch = async (input, init) => {
    requests.push({
      url: String(input),
      body: JSON.parse(String(init?.body)) as unknown,
      headers: new Headers(init?.headers),
    })
    return Response.json([
      { translations: [{ text: '你好' }] },
      { translations: [{ text: '世界' }] },
    ])
  }
  const result = await new AzureProvider().translate({
    texts: ['Hello', 'World'],
    sourceLanguage: 'auto',
    targetLanguage: 'zh-Hans',
  })
  assert.deepEqual(result, ['你好', '世界'])
  const parsed = new URL(requests[0].url)
  assert.equal(parsed.origin + parsed.pathname, 'https://edge.microsoft.com/translate/translatetext')
  assert.equal(parsed.searchParams.get('from'), '')
  assert.equal(parsed.searchParams.get('to'), 'zh-Hans')
  assert.equal(parsed.searchParams.get('isEnterpriseClient'), 'false')
  assert.deepEqual(requests[0].body, ['Hello', 'World'])
  assert.equal(requests[0].headers.get('authorization'), null)
  assert.equal(requests[0].headers.get('ocp-apim-subscription-key'), null)
}

globalThis.fetch = originalFetch

// Test streaming onPartial progressive updates
const streamingPartials: string[] = []
const progressiveProvider: TranslationProvider = {
  id: 'google',
  async translate(request) {
    const results: string[] = []
    for (let i = 0; i < request.texts.length; i++) {
      const translated = `流:${request.texts[i]}`
      results.push(translated)
      request.onBatch?.([translated], i)
    }
    return results
  },
}

const progressiveService = new TranslationService(progressiveProvider)
await progressiveService.translateArticle(
  'Stream Title',
  '<p>First paragraph.</p><p>Second paragraph.</p>',
  { sourceLanguage: 'en', targetLanguage: 'zh-Hans', displayMode: 'compare' },
  {
    onPartial: (partial) => {
      streamingPartials.push(partial.html)
    },
  },
)

assert.ok(streamingPartials.length >= 2) // 中间 batch 会被节流合并，首末必达
assert.match(streamingPartials[0], /First paragraph\./)
assert.doesNotMatch(streamingPartials[0], /流:Second paragraph\./)
assert.match(
  streamingPartials[streamingPartials.length - 1],
  /流:Second paragraph\./,
)

// 长文部分失败时，异常抛出前必须强制 flush 最新成功段，不能被 120ms 节流吞掉。
const retainedPartials: { title: string; html: string }[] = []
const partialFailureProvider: TranslationProvider = {
  id: 'azure',
  async translate(request) {
    request.onBatch?.(['译:Partial Title'], 0)
    request.onBatch?.(['译:First paragraph.'], 1)
    request.onBatch?.(['译:Third paragraph.'], 3)
    throw new Error('one paragraph failed')
  },
}
const partialFailureService = new TranslationService(partialFailureProvider)
await assert.rejects(
  () =>
    partialFailureService.translateArticle(
      'Partial Title',
      '<p>First paragraph.</p><p>Second paragraph.</p><p>Third paragraph.</p>',
      { sourceLanguage: 'en', targetLanguage: 'zh-Hans', displayMode: 'replace' },
      {
        onPartial: (partial) => retainedPartials.push(partial),
      },
    ),
  /one paragraph failed/,
)
const retainedLatest = retainedPartials[retainedPartials.length - 1]
assert.ok(retainedLatest)
assert.equal(retainedLatest.title, '译:Partial Title')
assert.match(retainedLatest.html, /译:First paragraph\./)
assert.match(retainedLatest.html, />Second paragraph\.</)
assert.match(retainedLatest.html, /译:Third paragraph\./)

// Test Google batching limits (10 items per batch)
const batchSizes: number[] = []
globalThis.fetch = async (_input, init) => {
  const body = JSON.parse(String(init?.body)) as [[string[], string, string], string]
  const texts = body[0][0]
  batchSizes.push(texts.length)
  return Response.json([texts.map((t) => `G:${t}`), 'en'])
}

const google = new GoogleProvider()
const twentyFiveTexts = Array.from({ length: 25 }, (_, i) => `Paragraph ${i + 1}`)
const googleResults = await google.translate({
  texts: twentyFiveTexts,
  sourceLanguage: 'en',
  targetLanguage: 'zh-Hans',
})
assert.equal(googleResults.length, 25)
assert.deepEqual(batchSizes, [10, 10, 5]) // 10 paragraphs per batch rolling!

globalThis.fetch = originalFetch

const kindsLog: (
  | import('../src/features/translation/types').TranslationTextKind[]
  | undefined
)[] = []
const kindProbe: TranslationProvider = {
  id: 'mlkit',
  async translate(request) {
    kindsLog.push(request.textKinds)
    return request.texts.map((text) => `译:${text}`)
  },
}
const kindService = new TranslationService(kindProbe)
await kindService.translateArticle(
  'Title One',
  '<p>Body A</p><p>Body B</p>',
  { sourceLanguage: 'en', targetLanguage: 'zh-Hans', displayMode: 'replace' },
)
{
  const last = kindsLog[kindsLog.length - 1]
  assert.equal(last, undefined)
}

kindsLog.length = 0
await kindService.translateArticle(
  'Title Two',
  '<p>Only body</p>',
  { sourceLanguage: 'en', targetLanguage: 'zh-Hans', displayMode: 'compare' },
)
{
  const last = kindsLog[kindsLog.length - 1]
  assert.equal(last, undefined)
}

console.log('translation-service: ok')


