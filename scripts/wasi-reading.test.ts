import assert from 'node:assert/strict'
import { findSource, pagingStrategyOf } from '../src/sources/registry'
import { CATEGORIES } from '../src/sources/categories'
import { BUILTIN_BIZ_ID, BUILTIN_PRESETS } from '../src/sources/presets'
import { parseSourcePayload } from '../src/lib/parseFeed'
import { wasiCursor, wasiPageUrl } from '../src/lib/parseFeed/wasi'

const picks = findSource('wasi-picks')!
const daily = findSource('wasi-daily')!
assert.ok(picks && daily)
const cursor = '62de71c186210000145de001'
const older = '62db71c186210000145de001'
const articleUrl = 'http://mp.weixin.qq.com/s?__biz=account&amp;mid=101&amp;idx=1&amp;sn=sample'
const row = (href: string, title: string) => `<article class="ae"><a class="article-link-title" href="${href}"><h2 class="entry-title">${title}</h2></a><div class="meta"><time datetime="2026-12-28T00:01:02Z">12.28 08:01</time><a class="meta-author" href="/authors/demo">示例编辑部</a></div><a class="ae-avatar"><img src="https://wx.qlogo.cn/avatar"></a></article>`
const head = `<main><section class="feed"><div class="ae-hub">${row(articleUrl,'示例甲 &amp; 乙')}${row(articleUrl+'&amp;scene=2','重复')}${row('javascript:alert(1)','bad')}${row('https://mp.weixin.qq.com.evil.test/s/x','bad')}${row('https://mp.weixin.qq.com@example.org/s/x','bad')}${row('https://mp.weixin.qq.com:444/s/x','bad')}</div><a class="load-more" href="/?_lst=${cursor}&amp;per_page=20">加载更多</a></section><aside class="hot">${row('https://mp.weixin.qq.com/s/sidebar','侧栏')}</aside></main>`
const result = parseSourcePayload(picks, head)
assert.equal(result.length,1)
const a = result[0]
assert.equal(a.title,'示例甲 & 乙')
assert.match(a.originUrl,/^https:\/\/mp\.weixin\.qq\.com\/s\?__biz=account&mid=101&idx=1&sn=sample/)
assert.equal(a.sourceLabel,'示例编辑部')
assert.equal(a.sourceId,picks.id)
assert.equal(a.publishedAt,Date.parse('2026-12-28T00:01:02Z'))
assert.equal(a.hasRealDate,true)
assert.equal(a.image,undefined)
assert.equal(a.contentHtml,undefined)
// BusinessCars can legitimately publish different articles at exactly the same instant.
const simultaneous = parseSourcePayload(picks, head.replace('</div><a class="load-more"', row('https://mp.weixin.qq.com/s/second','另一篇') + '</div><a class="load-more"'))
assert.equal(simultaneous.length, 2)
assert.equal(simultaneous[0].publishedAt, simultaneous[1].publishedAt)
assert.equal(simultaneous[0].sourceLabel, simultaneous[1].sourceLabel)
assert.notEqual(simultaneous[0].id, simultaneous[1].id)
assert.equal(wasiCursor(head), cursor)
assert.equal(wasiPageUrl(picks.url,cursor),`https://qnmlgb.tech/?_lst=${cursor}&per_page=20`)
assert.equal(wasiPageUrl(picks.url,'//outside.test'),undefined)
assert.equal(wasiCursor(head.replace('/?_lst=','https://other.example/?_lst=')),undefined)
assert.equal(wasiCursor(head.replace('/?_lst=','/vip?_lst=')),undefined)
assert.equal(wasiCursor(head.replace(cursor,older),cursor),older)
assert.equal(wasiCursor(head,cursor),undefined)
assert.equal(wasiCursor(head,older),undefined)
const last = `<section class="feed"><section class="daily-group"><article class="ae"><a class="article-link" href="https://mp.weixin.qq.com/s/daily"><div class="tp"><span>今日早报</span></div><time datetime="2026-12-28T01:00:00Z">08:00</time></a></article></section></section>`
assert.deepEqual(parseSourcePayload(daily,last).map(a=>a.title),['今日早报'])
assert.equal(wasiCursor(last),undefined)
assert.equal(pagingStrategyOf(picks),'upstream-cursor')
assert.equal(pagingStrategyOf(daily),'client-catalog')
for(const [source,categoryId] of [[picks,'biz-company'],[daily,'biz-finance']] as const){
  assert.deepEqual(CATEGORIES.filter(c=>c.sourceIds?.includes(source.id)).map(c=>c.id),[categoryId])
  assert.deepEqual(BUILTIN_PRESETS.filter(p=>p.snapshot.categorySources[categoryId]?.includes(source.id)).map(p=>p.id),[BUILTIN_BIZ_ID])
}
console.log('wasi-reading: parser, attribution, paging and preset checks passed')

// Exercise the actual offline candidate loader, including the final page with no "more" link.
const { fetchSourcePrestoreCandidates } = await import('../src/features/prestore/sourceWindow')
const savedFetch = globalThis.fetch
const requests: string[] = []
const finalPage = `<section class="feed"><div class="ae-hub">${row('https://mp.weixin.qq.com/s/older', '旧文章')}</div></section>`
try {
  globalThis.fetch = async (input) => {
    const request = String(input)
    requests.push(request)
    const response = request.includes('wasi-daily') ? last : requests.length === 1 ? head : finalPage
    return new Response(response, { headers: { 'content-type': 'text/html; charset=UTF-8' } })
  }
  const signal = new AbortController().signal
  const window = await fetchSourcePrestoreCandidates(picks, 10, signal)
  assert.deepEqual(window.map(item => item.title).sort(), ['旧文章', '示例甲 & 乙'].sort())
  assert.equal(requests.length, 2)
  assert.equal(new URL(requests[1], 'https://local.invalid').searchParams.get('url'), wasiPageUrl(picks.url, cursor))
  requests.length = 0
  assert.equal((await fetchSourcePrestoreCandidates(daily, 10, signal)).length, 1)
  assert.equal(requests.length, 1)
} finally {
  globalThis.fetch = savedFetch
}
console.log('wasi-reading: public catalog and terminal-page offline traversal passed')
