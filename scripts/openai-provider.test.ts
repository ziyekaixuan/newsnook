import assert from 'node:assert/strict'
import { normalizeTranslationPrefs } from '../src/features/translation/config'
import {
  assertOpenAiConfig,
  cleanOpenAiTranslation,
  extractOpenAiChatContent,
  normalizeOpenAiBaseUrl,
} from '../src/features/translation/openai'
const empty = normalizeTranslationPrefs({})
assert.equal('cloud' in empty, false)
assert.equal(empty.ai.providers[0].endpoint, 'https://api.openai.com/v1')
assert.equal(empty.ai.providers[0].apiKey, '')
assert.equal(empty.ai.speedRead.model, '')

const saved = normalizeTranslationPrefs({
  provider: 'openai',
  cloud: {
    openai: {
      apiKey: 'sk-test',
      endpoint: 'https://gateway.example/v1/',
      model: 'gpt-4o-mini',
    },
  },
})
assert.equal(saved.provider, 'mlkit', '旧 openai 翻译引擎回落 mlkit')
assert.equal('cloud' in saved, false)
assert.equal(saved.ai.providers[0].apiKey, 'sk-test', 'legacy cloud.openai Key 迁入 AI Provider')
assert.equal(saved.ai.providers[0].endpoint, 'https://gateway.example/v1/')
assert.equal(saved.ai.speedRead.model, 'gpt-4o-mini', 'legacy model 迁入速读选择')

assert.equal(normalizeOpenAiBaseUrl('https://api.openai.com/v1/'), 'https://api.openai.com/v1')
assert.equal(
  normalizeOpenAiBaseUrl('https://api.openai.com/v1/chat/completions'),
  'https://api.openai.com/v1',
)
assert.equal(
  normalizeOpenAiBaseUrl('https://gateway.example/v1/chat/completions/'),
  'https://gateway.example/v1',
)

assert.equal(cleanOpenAiTranslation('  你好世界  '), '你好世界')
assert.equal(cleanOpenAiTranslation('"你好世界"'), '你好世界')
assert.equal(cleanOpenAiTranslation('```\n你好世界\n```'), '你好世界')
assert.equal(cleanOpenAiTranslation('「你好」'), '「你好」')
assert.equal(cleanOpenAiTranslation('“你好”'), '你好')
assert.equal(cleanOpenAiTranslation('<source_text>关于</source_text>'), '关于')
assert.equal(cleanOpenAiTranslation('<translation>关于</translation>'), '关于')
assert.equal(cleanOpenAiTranslation('Translation: 关于'), '关于')
assert.equal(cleanOpenAiTranslation('译文：关于'), '关于')
assert.equal(cleanOpenAiTranslation('翻译结果：关于我们'), '关于我们')
assert.equal(
  cleanOpenAiTranslation('最终以69票的优势获胜。</center>'),
  '最终以69票的优势获胜。',
)
assert.equal(
  cleanOpenAiTranslation(
    '最终赢得 279 票。</target_text>< | hy_end__of__translation | >',
  ),
  '最终赢得 279 票。',
)
assert.equal(
  cleanOpenAiTranslation(
    '在美国，癌症手术的等待时间正日益延长。</target_text><｜hy_end▁of▁sentence｜>',
  ),
  '在美国，癌症手术的等待时间正日益延长。',
)
assert.equal(
  cleanOpenAiTranslation(
    '美国癌症手术的等待时间正越来越长。</target_text>< | hy_end__of__sentence | >',
  ),
  '美国癌症手术的等待时间正越来越长。',
)
assert.equal(
  cleanOpenAiTranslation('<target_text>关于我们</target_text>'),
  '关于我们',
)

assert.equal(
  extractOpenAiChatContent(
    JSON.stringify({ choices: [{ message: { content: '手机端字符串体' } }] }),
  ),
  '手机端字符串体',
)
assert.equal(
  extractOpenAiChatContent({
    choices: [{ message: { content: [{ type: 'text', text: '分段' }, { type: 'text', text: '内容' }] } }],
  }),
  '分段内容',
)
assert.equal(extractOpenAiChatContent('not-json'), null)

assert.throws(
  () => assertOpenAiConfig({ apiKey: '', endpoint: 'https://api.openai.com/v1', model: 'x' }),
  /API Key/,
)
assert.throws(
  () => assertOpenAiConfig({ apiKey: 'k', endpoint: 'https://api.openai.com/v1', model: '' }),
  /Model/,
)
assert.throws(
  () => assertOpenAiConfig({ apiKey: 'k', endpoint: 'http://insecure.example/v1', model: 'x' }),
  /HTTPS/,
)

assert.equal(assertOpenAiConfig({ apiKey: 'k', endpoint: 'http://gateway.example.com:8317/v1/chat/completions', model: 'x', allowInsecureHttp: true }), 'http://gateway.example.com:8317/v1')
for (const endpoint of ['ftp://gateway.example.com/v1', 'http://user:pass@gateway.example.com/v1', 'http://gateway.example.com/v1?token=a', 'http://gateway.example.com/v1#fragment']) {
  assert.throws(() => assertOpenAiConfig({ apiKey: 'k', endpoint, model: 'x', allowInsecureHttp: true }), undefined, endpoint)
}

console.log('openai-provider: ok')
