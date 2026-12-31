/**
 * 瓦斯阅读公开推荐与早报。只索引正文入口，公众号头像、热榜和会员订阅不是新闻条目。
 * 正文使用通用的微信公众号阅读链路；不抓取账号订阅、RSS 令牌或受限内容。
 */
import { parseHTML } from 'linkedom'
import type { NewsSource } from '../../sources/registry'
import type { Article } from '../types'
import { buildArticle } from './shared'

const origin = 'https://qnmlgb.tech'
const validCursor = /^[0-9a-f]{24}$/

function publicIndex(href: string): URL | undefined {
  try {
    const url = new URL(href, origin)
    if (url.origin === origin && url.pathname === '/' && !url.username && !url.password) return url
  } catch { /* malformed site link */ }
  return undefined
}

export function wasiCursor(html: string, previous?: string): string | undefined {
  const { document } = parseHTML(html)
  const href = document.querySelector('.feed a.load-more[href]')?.getAttribute('href')
  const cursor = href && publicIndex(href)?.searchParams.get('_lst')
  return cursor && validCursor.test(cursor) && (!previous || cursor < previous) ? cursor : undefined
}

export function wasiPageUrl(base: string, cursor: string): string | undefined {
  if (!publicIndex(base) || !validCursor.test(cursor)) return undefined
  return `${origin}/?_lst=${cursor}&per_page=20`
}

function originalArticle(href: string): string | undefined {
  try {
    const url = new URL(href)
    if (!['http:', 'https:'].includes(url.protocol) || url.hostname !== 'mp.weixin.qq.com'
      || url.port || url.username || url.password) return undefined
    if (!/^\/s\/[\w-]+$/.test(url.pathname) && !(url.pathname === '/s'
      && url.searchParams.get('__biz') && url.searchParams.get('mid'))) return undefined
    url.protocol = 'https:'
    url.hash = ''
    for (const key of ['scene', 'from', 'isappinstalled']) url.searchParams.delete(key)
    return url.href
  } catch { return undefined }
}

export function parseWasiReading(source: NewsSource, payload: string, fetchedAt: number): Article[] {
  const { document } = parseHTML(payload)
  const daily = source.id === 'wasi-daily'
  const rows = document.querySelectorAll(daily ? '.feed .daily-group article.ae' : '.feed .ae-hub article.ae')
  const articles: Article[] = []
  for (const row of rows) {
    const anchor = row.querySelector(daily ? 'a.article-link[href]' : 'a.article-link-title[href]')
    const link = originalArticle(anchor?.getAttribute('href') || '')
    const title = anchor?.querySelector(daily ? '.tp' : '.entry-title')?.textContent?.trim()
    if (!link || !title) continue
    const dateRaw = row.querySelector('time[datetime]')?.getAttribute('datetime') || ''
    const article = buildArticle(source, { title, link, dateRaw, html: '', summaryText: '' }, fetchedAt)
    if (!article) continue
    article.sourceLabel = row.querySelector('.meta-author')?.textContent?.trim() || source.label
    articles.push(article)
  }
  return articles
}
