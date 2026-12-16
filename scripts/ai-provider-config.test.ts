/**
 * AI Provider 配置：旧 OpenAI 配置迁移、多 Provider、速读模型解析。
 * 用法：npx tsx scripts/ai-provider-config.test.ts
 */
import assert from 'node:assert/strict'

import { resolveAiFeatureConfig } from '../src/features/translation/aiConfig'
import { normalizeTranslationPrefs } from '../src/features/translation/config'

console.log('Testing AI provider configuration...')

{
  const migrated = normalizeTranslationPrefs({
    provider: 'openai',
    cloud: {
      openai: {
        endpoint: 'https://legacy.example.test/v1',
        apiKey: 'legacy-key',
        model: 'legacy-model',
        concurrency: 4,
      },
    },
  })

  assert.equal(migrated.ai.providers.length, 1)
  assert.equal(migrated.ai.providers[0].endpoint, 'https://legacy.example.test/v1')
  assert.equal(migrated.ai.providers[0].apiKey, 'legacy-key')
  assert.equal(migrated.provider, 'mlkit', '旧 openai 翻译引擎回落 mlkit')
  assert.equal('translation' in migrated.ai, false, '不再生成 ai.translation')
  assert.equal(migrated.ai.speedRead.model, 'legacy-model')
  assert.equal('cloud' in migrated, false, '旧 cloud 配置只作迁移入口，不再保留')
}


{
  const hybrid = normalizeTranslationPrefs({
    cloud: {
      openai: {
        endpoint: 'https://legacy.example.test/v1',
        apiKey: 'legacy-key',
        model: 'legacy-translation-model',
      },
    },
    ai: {
      providers: [
        {
          id: 'translator',
          name: 'Translator',
          endpoint: 'https://translate.example.test/v1',
          apiKey: '',
        },
        {
          id: 'reader',
          name: 'Reader',
          endpoint: 'https://reader.example.test/v1',
          apiKey: 'reader-key',
        },
      ],
      translation: { providerId: 'translator', model: '', concurrency: 2 },
      speedRead: { providerId: 'reader', model: '' },
    },
  })

  assert.equal(hybrid.ai.providers[0].apiKey, 'legacy-key', '混合版本把旧 Key 兜底迁入空 Key 的 AI Provider')
  assert.equal('translation' in hybrid.ai, false)
  assert.equal(hybrid.ai.speedRead.model, '', 'AI 速读模型保持独立，不能被旧翻译模型覆盖')
}

{
  const prefs = normalizeTranslationPrefs({
    provider: 'openai',
    ai: {
      providers: [
        {
          id: 'translator',
          name: '翻译网关',
          endpoint: 'https://translate.example.test/v1',
          apiKey: 'translation-key',
        },
        {
          id: 'reader',
          name: '速读网关',
          endpoint: 'https://reader.example.test/v1',
          apiKey: 'reader-key',
        },
      ],
      translation: { providerId: 'translator', model: 'translation-model', concurrency: 3 },
      speedRead: { providerId: 'reader', model: 'speed-model' },
    },
  })

  assert.deepEqual(resolveAiFeatureConfig(prefs, 'speedRead'), {
    endpoint: 'https://reader.example.test/v1',
    apiKey: 'reader-key',
    model: 'speed-model',
    allowInsecureHttp: false,
  })
  assert.equal('cloud' in prefs, false)
  assert.equal('translation' in prefs.ai, false)
}

{
  const normalized = normalizeTranslationPrefs({
    ai: {
      providers: [
        { id: 'primary', name: 'Primary', endpoint: 'https://primary.example.test/v1', apiKey: '' },
      ],
      translation: { providerId: 'missing', model: 't', concurrency: 99 },
      speedRead: { providerId: 'missing', model: 's' },
    },
  })
  assert.equal(normalized.ai.speedRead.providerId, 'primary')
  assert.equal('translation' in normalized.ai, false)
}

console.log('All AI provider configuration tests passed.')

{
  const prefs = normalizeTranslationPrefs({ ai: {
    providers: [{ id: 'http-gateway', name: 'HTTP gateway', endpoint: 'http://gateway.example.com:8317/v1',
      apiKey: 'test-key', allowInsecureHttp: true, capabilities: { tts: true } }],
    translation: { providerId: 'http-gateway', model: 'model-a', concurrency: 2 },
    speedRead: { providerId: 'http-gateway', model: 'model-b' },
  } })
  assert.equal(prefs.ai.providers[0].allowInsecureHttp, true)
  assert.equal(resolveAiFeatureConfig(prefs, 'speedRead').allowInsecureHttp, true)
  const reset = normalizeTranslationPrefs({ ai: { ...prefs.ai, providers: [{ ...prefs.ai.providers[0], allowInsecureHttp: 'true' }] } })
  assert.equal(reset.ai.providers[0].allowInsecureHttp, false, 'only an actual boolean opt-in grants plaintext access')
}
