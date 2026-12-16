/**
 * WebDAV 同步配置。整个 hook 的默认答案是「未配置」：
 * 未配置、密码读不到都只是停在本地模式，不阻断任何本地阅读。
 *
 * 存放分工：服务器地址与账号是非密配置，走普通存储（冷启动镜像）；
 * 第三方应用密码只进 SecureStore（Android Keystore 加密），不明文落盘。
 * Web 端 SecureStore 是进程内内存实现，刷新后需重新输入应用密码。
 */

import { useCallback, useEffect, useRef, useState } from 'react'

import { clearWebDavConfig, loadWebDavConfig, saveWebDavConfig } from '../../lib/storage'
import { clearApplyJournal, readSyncState, writeSyncState } from '../sync/state'
import { normalizeWebDavBaseUrl, type WebDavConfig } from '../sync/webdavTransport'
import { SECURE_KEYS, getSecureStore } from './secureStore'

export type { WebDavConfig }

export interface SavedWebDavConfig {
  baseUrl: string
  username: string
}

export interface WebDavConfigApi {
  /** 完整配置（含应用密码）；null = 未配置或密码不可用，同步引擎不启动 */
  config: WebDavConfig | null
  /** 已保存的非密部分，用于表单预填（Web 刷新后密码丢失时仍在） */
  saved: SavedWebDavConfig | null
  /** 冷启动读取是否完成 */
  ready: boolean
  save: (config: WebDavConfig) => Promise<void>
  /** 断开：清配置与密码并重置同步进度，本机订阅与配置一律保留 */
  clear: () => Promise<void>
}

function parseSaved(raw: unknown): SavedWebDavConfig | null {
  if (!raw || typeof raw !== 'object') return null
  const value = raw as Partial<SavedWebDavConfig>
  if (typeof value.baseUrl !== 'string' || !value.baseUrl.trim()) return null
  if (typeof value.username !== 'string' || !value.username.trim()) return null
  return { baseUrl: normalizeWebDavBaseUrl(value.baseUrl), username: value.username.trim() }
}

function sameIdentity(a: SavedWebDavConfig | null, b: SavedWebDavConfig): boolean {
  return (
    a !== null &&
    normalizeWebDavBaseUrl(a.baseUrl) === normalizeWebDavBaseUrl(b.baseUrl) &&
    a.username.trim() === b.username.trim()
  )
}

/**
 * 换服务器/账号或断开时重置同步进度：旧文件的 revision/shadow 对新文件毫无意义，
 * 必须重新走首次同步决策，避免把另一份数据当增量覆盖本机。
 */
function resetSyncProgress(): void {
  clearApplyJournal()
  const state = readSyncState()
  writeSyncState({
    ...state,
    cursor: 0,
    shadow: {},
    outbox: [],
    conflicted: {},
    firstSyncCompleted: false,
    retryAttempt: 0,
    nextRetryAt: null,
  })
}

export function useWebDavConfig(): WebDavConfigApi {
  const [saved, setSaved] = useState<SavedWebDavConfig | null>(null)
  const [config, setConfig] = useState<WebDavConfig | null>(null)
  const [ready, setReady] = useState(false)
  const mounted = useRef(true)

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  useEffect(() => {
    let disposed = false
    void (async () => {
      const stored = parseSaved(loadWebDavConfig())
      const password = stored ? await getSecureStore().get(SECURE_KEYS.webdavPassword) : null
      if (disposed || !mounted.current) return
      setSaved(stored)
      setConfig(stored && password ? { ...stored, password } : null)
      setReady(true)
    })()
    return () => {
      disposed = true
    }
  }, [])

  const save = useCallback(
    async (next: WebDavConfig) => {
      const normalized: WebDavConfig = {
        baseUrl: normalizeWebDavBaseUrl(next.baseUrl),
        username: next.username.trim(),
        password: next.password,
      }
      // 先落密码再落非密配置：中途失败时宁可停在未配置，也不留半套配置
      await getSecureStore().set(SECURE_KEYS.webdavPassword, normalized.password)
      if (!sameIdentity(saved, normalized)) resetSyncProgress()
      saveWebDavConfig({ baseUrl: normalized.baseUrl, username: normalized.username })
      if (!mounted.current) return
      setSaved({ baseUrl: normalized.baseUrl, username: normalized.username })
      setConfig(normalized)
      setReady(true)
    },
    [saved],
  )

  const clear = useCallback(async () => {
    clearWebDavConfig()
    await getSecureStore().remove(SECURE_KEYS.webdavPassword)
    resetSyncProgress()
    if (!mounted.current) return
    setSaved(null)
    setConfig(null)
    setReady(true)
  }, [])

  return { config, saved, ready, save, clear }
}
