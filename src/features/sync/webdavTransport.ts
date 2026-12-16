/**
 * WebDAV 同步传输：把整个同步域存成用户自己网盘（坚果云等）里的一个 JSON 文件。
 *
 * 引擎只依赖 `SyncTransport` 接口，这里在文件之上复刻原云端服务的语义：
 * 全局 revision 递增、实体 tombstone、mutationId 幂等、结构性分歧生成冲突。
 * 冲突分类规则与 `cloud/src/sync/conflicts.ts` 保持一致（纯函数移植）。
 *
 * 文件位置：`<服务器地址>/newsnook/sync.json`，文件夹不存在时先 MKCOL。
 * 并发：读-改-写；服务器返回 ETag 时 PUT 带 If-Match，412 时重新拉取合并重试；
 * 不支持 ETag 的服务器退化为普通读-改-写（窗口很小，靠 revision 与冲突分类兜底）。
 *
 * 注意：同步范围内的 Secret（AI Key、代理地址）以明文存在这个 JSON 里，
 * 文件只放在用户自己的网盘账户下，经 HTTPS 传输；这与原云端服务端加密落库不同。
 */

import { Capacitor } from '@capacitor/core'
import { SYNC_LIMITS, SYNC_PROTOCOL_VERSION } from '@newsnook/contracts/protocol'
import type {
  BootstrapEntity,
  SyncBootstrapReplaceResponse,
  SyncBootstrapResponse,
  SyncConflict,
  SyncConflictReason,
  SyncConflictResolution,
  SyncEntityType,
  SyncMutation,
  SyncMutationResult,
  SyncPullResponse,
  SyncPushResponse,
  SyncRecord,
} from '@newsnook/contracts'

import { log } from '../../lib/logger'
import { decodeBase64ToArrayBuffer, nativeProxiedRequest } from '../proxy/nativeHttp'
import { randomUuid } from './ids'
import { SyncTransportError, type SyncTransport } from './transport'

export const WEBDAV_SYNC_DIR = 'newsnook'
export const WEBDAV_SYNC_FILE = 'sync.json'
export const DEFAULT_WEBDAV_BASE_URL = 'https://dav.jianguoyun.com/dav/'

const FILE_FORMAT = 'newsnook-webdav-sync'
const FILE_VERSION = 1
/** 幂等记录保留条数；超出后最旧的 mutation 重放会按当前状态重新分类，仍可收敛 */
const MAX_MUTATION_LOG = 1000
/** 412 / 父目录缺失等可恢复冲突的最大重试轮次 */
const MAX_WRITE_ATTEMPTS = 4

export interface WebDavConfig {
  /** 服务器地址，如 https://dav.jianguoyun.com/dav/ */
  baseUrl: string
  /** 账号（坚果云为注册邮箱） */
  username: string
  /** 第三方应用密码（不是登录密码） */
  password: string
}

export interface WebDavResponse {
  status: number
  /** 响应头，键已统一小写 */
  headers: Record<string, string>
  text: string
}

export interface WebDavRequest {
  method: string
  url: string
  headers: Record<string, string>
  body?: string
}

/** 可注入的网络出口：Android 走 CapacitorHttp，Web 走 fetch，测试走本地 mock */
export type WebDavFetch = (request: WebDavRequest) => Promise<WebDavResponse>

interface StoredEntity {
  entityType: SyncEntityType
  entityId: string
  revision: number
  deleted: boolean
  updatedAt: number
  payload: unknown
}

interface SyncFileDoc {
  format: typeof FILE_FORMAT
  version: number
  revision: number
  updatedAt: number
  entities: Record<string, StoredEntity>
  conflicts: SyncConflict[]
  mutations: Record<string, SyncMutationResult>
}

function emptyDoc(): SyncFileDoc {
  return {
    format: FILE_FORMAT,
    version: FILE_VERSION,
    revision: 0,
    updatedAt: 0,
    entities: {},
    conflicts: [],
    mutations: {},
  }
}

function entityKey(entityType: SyncEntityType, entityId: string): string {
  return `${entityType}:${entityId}`
}

function basicAuthHeader(username: string, password: string): string {
  const bytes = new TextEncoder().encode(`${username}:${password}`)
  let binary = ''
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000))
  }
  return `Basic ${btoa(binary)}`
}

export function normalizeWebDavBaseUrl(raw: string): string {
  return raw.trim().replace(/\/+$/, '')
}

/**
 * 默认网络出口：原生壳走自有 OkHttp 插件（绕开 WebView CORS，且支持
 * PROPFIND / MKCOL 等 WebDAV 方法——CapacitorHttp 的 HttpURLConnection 不支持），
 * Web 用 fetch（受目标服务器 CORS 限制，坚果云 Web 端大概率被拦，以 Android 为主）。
 */
export const defaultWebDavFetch: WebDavFetch = async (request) => {
  if (Capacitor.isNativePlatform()) {
    const response = await nativeProxiedRequest({
      url: request.url,
      method: request.method,
      headers: request.headers,
      data: request.body,
      connectTimeout: 15_000,
      readTimeout: 30_000,
      followRedirects: true,
    })
    const headers: Record<string, string> = {}
    for (const [key, value] of Object.entries(response.headers ?? {})) {
      headers[key.toLowerCase()] = value
    }
    const text = new TextDecoder().decode(decodeBase64ToArrayBuffer(response.data ?? ''))
    return { status: response.status, headers, text }
  }

  const response = await fetch(request.url, {
    method: request.method,
    headers: request.headers,
    body: request.body,
  })
  const headers: Record<string, string> = {}
  response.headers.forEach((value, key) => {
    headers[key.toLowerCase()] = value
  })
  return { status: response.status, headers, text: await response.text() }
}

function parseRetryAfter(header: string | undefined): number | null {
  if (!header) return null
  const seconds = Number(header)
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000)
  const date = Date.parse(header)
  return Number.isNaN(date) ? null : Math.max(0, date - Date.now())
}

/** HTTP 状态 → 引擎能懂的错误码 + 中文提示 */
function statusError(status: number, headers: Record<string, string>): SyncTransportError {
  if (status === 401 || status === 403) {
    return new SyncTransportError({
      code: 'AUTH_REQUIRED',
      message: '账号或应用密码错误，请检查 WebDAV 配置（坚果云需使用第三方应用密码，不是登录密码）',
      status,
    })
  }
  if (status === 507) {
    return new SyncTransportError({
      code: 'PAYLOAD_TOO_LARGE',
      message: '网盘空间不足（507），请清理空间后重试',
      status,
    })
  }
  if (status === 429) {
    return new SyncTransportError({
      code: 'RATE_LIMITED',
      message: 'WebDAV 请求过于频繁，稍后自动重试',
      status,
      retryAfterMs: parseRetryAfter(headers['retry-after']),
    })
  }
  if (status >= 500) {
    return new SyncTransportError({
      code: 'SERVICE_UNAVAILABLE',
      message: `网盘服务器暂时不可用（HTTP ${status}），稍后自动重试`,
      status,
    })
  }
  return new SyncTransportError({
    code: 'INTERNAL_ERROR',
    message: `网盘请求失败（HTTP ${status}）`,
    status,
  })
}

// ---------------------------------------------------------------------------
// 冲突分类：与 cloud/src/sync/conflicts.ts 同规则（能自动收敛的绝不打扰用户）
// ---------------------------------------------------------------------------

interface ExistingEntityState {
  revision: number
  deleted: boolean
  payload?: unknown
}

type MutationDecision =
  | { kind: 'accept' }
  | { kind: 'noop' }
  | { kind: 'conflict'; reason: SyncConflictReason }

function isStale(existing: ExistingEntityState | null, baseRevision: number | null): boolean {
  if (!existing) return false
  return existing.revision > (baseRevision ?? 0)
}

/** 顺序无关的深比较：JSON 往返后键序不同不代表内容不同 */
function samePayload(left: unknown, right: unknown): boolean {
  if (left === right) return true
  if (left === null || right === null) return false
  if (typeof left !== 'object' || typeof right !== 'object') return false

  if (Array.isArray(left) || Array.isArray(right)) {
    if (!Array.isArray(left) || !Array.isArray(right)) return false
    if (left.length !== right.length) return false
    return left.every((item, index) => samePayload(item, right[index]))
  }

  const leftEntries = Object.entries(left as Record<string, unknown>).filter(
    ([, value]) => value !== undefined,
  )
  const rightRecord = right as Record<string, unknown>
  const rightKeys = Object.keys(rightRecord).filter((key) => rightRecord[key] !== undefined)
  if (leftEntries.length !== rightKeys.length) return false

  return leftEntries.every(
    ([key, value]) =>
      Object.prototype.hasOwnProperty.call(rightRecord, key) &&
      samePayload(value, rightRecord[key]),
  )
}

function classifyMutation(
  mutation: Pick<SyncMutation, 'entityType' | 'operation' | 'baseRevision' | 'payload'>,
  existing: ExistingEntityState | null,
): MutationDecision {
  const { entityType, operation } = mutation

  if (!existing) {
    return operation === 'delete' ? { kind: 'noop' } : { kind: 'accept' }
  }
  if (operation === 'delete' && existing.deleted) return { kind: 'noop' }
  if (!isStale(existing, mutation.baseRevision)) return { kind: 'accept' }

  switch (entityType) {
    // 普通设置与 Secret：后提交的生效，文件里的提交顺序即真相
    case 'setting':
    case 'secret':
      return { kind: 'accept' }
    case 'subscription':
      if (operation === 'upsert') {
        return existing.deleted
          ? { kind: 'conflict', reason: 'update_vs_delete' }
          : { kind: 'accept' }
      }
      return { kind: 'conflict', reason: 'delete_vs_update' }
    case 'category':
      if (existing.deleted) {
        return operation === 'upsert'
          ? { kind: 'conflict', reason: 'update_vs_delete' }
          : { kind: 'noop' }
      }
      // 两台设备基于默认分类做同一件事：内容逐字相同只是回声，不是分歧
      if (operation === 'upsert' && samePayload(existing.payload, mutation.payload)) {
        return { kind: 'noop' }
      }
      return { kind: 'conflict', reason: 'category_stale_mutation' }
  }
}

/** Secret 的值永远不进冲突快照，只留键名与操作 */
function conflictSnapshot(entityType: SyncEntityType, payload: unknown): unknown {
  if (entityType === 'secret') return { redacted: true }
  return payload ?? null
}

// ---------------------------------------------------------------------------
// 传输实现
// ---------------------------------------------------------------------------

export interface WebDavTransportOptions {
  config: WebDavConfig
  fetchImpl?: WebDavFetch
  now?: () => number
}

export function createWebDavSyncTransport(options: WebDavTransportOptions): SyncTransport & {
  testConnection(): Promise<void>
} {
  const baseUrl = normalizeWebDavBaseUrl(options.config.baseUrl)
  const dirUrl = `${baseUrl}/${WEBDAV_SYNC_DIR}`
  const fileUrl = `${dirUrl}/${WEBDAV_SYNC_FILE}`
  const doFetch = options.fetchImpl ?? defaultWebDavFetch
  const now = options.now ?? (() => Date.now())
  const authorization = basicAuthHeader(options.config.username, options.config.password)

  // 同一客户端内串行化：引擎单飞，但 bootstrap / 冲突裁决可能与日常同步交错
  let queue: Promise<unknown> = Promise.resolve()
  function serialized<T>(run: () => Promise<T>): Promise<T> {
    const result = queue.then(run, run)
    queue = result.catch(() => undefined)
    return result
  }

  async function request(
    method: string,
    url: string,
    init: { headers?: Record<string, string>; body?: string } = {},
  ): Promise<WebDavResponse> {
    try {
      return await doFetch({
        method,
        url,
        headers: { authorization, ...init.headers },
        body: init.body,
      })
    } catch {
      // 原始错误可能带 URL/凭证细节，只收敛成分类提示
      throw new SyncTransportError({
        code: 'NETWORK_ERROR',
        message: '连不上 WebDAV 服务器，请检查网络与服务器地址',
        status: 0,
      })
    }
  }

  function parseDoc(text: string): SyncFileDoc {
    let parsed: unknown
    try {
      parsed = JSON.parse(text)
    } catch {
      throw new SyncTransportError({
        code: 'SYNC_SCHEMA_UNSUPPORTED',
        message: `同步文件不是有效的 JSON，请检查网盘中的 ${WEBDAV_SYNC_DIR}/${WEBDAV_SYNC_FILE}`,
      })
    }
    const doc = parsed as Partial<SyncFileDoc> | null
    if (!doc || doc.format !== FILE_FORMAT || typeof doc.revision !== 'number') {
      throw new SyncTransportError({
        code: 'SYNC_SCHEMA_UNSUPPORTED',
        message: `同步文件格式无法识别，请检查网盘中的 ${WEBDAV_SYNC_DIR}/${WEBDAV_SYNC_FILE}`,
      })
    }
    if ((doc.version ?? 0) > FILE_VERSION) {
      throw new SyncTransportError({
        code: 'SYNC_SCHEMA_UNSUPPORTED',
        message: '同步文件来自更新版本的应用，请先升级后再同步',
      })
    }
    return {
      format: FILE_FORMAT,
      version: doc.version ?? FILE_VERSION,
      revision: doc.revision,
      updatedAt: typeof doc.updatedAt === 'number' ? doc.updatedAt : 0,
      entities: doc.entities && typeof doc.entities === 'object' ? doc.entities : {},
      conflicts: Array.isArray(doc.conflicts) ? doc.conflicts : [],
      mutations: doc.mutations && typeof doc.mutations === 'object' ? doc.mutations : {},
    }
  }

  interface LoadedDoc {
    doc: SyncFileDoc
    etag: string | null
    /** 文件还不存在：doc 是空文档，写入时需先建文件夹 */
    missing: boolean
  }

  async function load(): Promise<LoadedDoc> {
    const response = await request('GET', fileUrl, {
      headers: { accept: 'application/json' },
    })
    // 文件不存在：标准服务器返回 404；坚果云对不存在的路径（尤其父文件夹
    // 还没建时）返回 409，个别情况 400——都按「还没有同步文件」处理，
    // 否则首次同步会在 bootstrap 直接失败。
    if (response.status === 404 || response.status === 409 || response.status === 400) {
      return { doc: emptyDoc(), etag: null, missing: true }
    }
    if (response.status < 200 || response.status >= 300) {
      throw statusError(response.status, response.headers)
    }
    return {
      doc: parseDoc(response.text),
      etag: response.headers['etag'] ?? null,
      missing: false,
    }
  }

  async function ensureDir(): Promise<void> {
    const response = await request('MKCOL', dirUrl)
    // 201 新建；405/301/409/403 多为已存在（坚果云对已存在目录返回不一）；
    // 401/507 等真错误照常抛出。403 若真是无权限，后续 PUT 会报出真错误。
    if (
      response.status === 201 ||
      response.status === 405 ||
      response.status === 301 ||
      response.status === 409 ||
      response.status === 403
    ) {
      return
    }
    if (response.status >= 200 && response.status < 300) return
    throw statusError(response.status, response.headers)
  }

  /**
   * 把修改后的文档写回。返回 false 表示需要重试（412 条件失败或父目录缺失），
   * 调用方重新 load 后在新文档上重放修改——mutation 的 baseRevision 判定
   * 在新文档上重新分类，并发写入因此不会被静默覆盖。
   */
  async function store(loaded: LoadedDoc): Promise<boolean> {
    // 首次同步文件还不存在：先建文件夹再 PUT，不依赖服务器对
    // 父目录缺失的 PUT 返回什么状态码（坚果云 409、其他家不一）。
    if (loaded.missing) await ensureDir()
    const headers: Record<string, string> = { 'content-type': 'application/json' }
    if (loaded.etag) headers['if-match'] = loaded.etag
    else if (loaded.missing) headers['if-none-match'] = '*'

    const response = await request('PUT', fileUrl, {
      headers,
      body: JSON.stringify(loaded.doc),
    })
    if (response.status >= 200 && response.status < 300) return true
    if (response.status === 412) return false
    if (response.status === 409 || response.status === 404) {
      // 父目录不存在（首次同步）：建好后重试
      await ensureDir()
      return false
    }
    throw statusError(response.status, response.headers)
  }

  /**
   * 读-改-写一轮事务：mutate 在最新文档上执行并返回结果；
   * 写入冲突时整轮重放（mutate 必须可重入、只依赖传入的 doc）。
   */
  async function transact<T>(
    mutate: (doc: SyncFileDoc) => { result: T; dirty: boolean },
  ): Promise<T> {
    for (let attempt = 0; attempt < MAX_WRITE_ATTEMPTS; attempt += 1) {
      const loaded = await load()
      const { result, dirty } = mutate(loaded.doc)
      if (!dirty) return result
      loaded.doc.updatedAt = now()
      if (await store(loaded)) return result
      log.sync.debug('webdav write conflict, retrying', { attempt })
    }
    throw new SyncTransportError({
      code: 'SERVICE_UNAVAILABLE',
      message: '同步文件被另一台设备同时修改，多次重试仍未成功，稍后自动重试',
    })
  }

  function pruneMutationLog(doc: SyncFileDoc): void {
    const keys = Object.keys(doc.mutations)
    if (keys.length <= MAX_MUTATION_LOG) return
    for (const key of keys.slice(0, keys.length - MAX_MUTATION_LOG)) {
      delete doc.mutations[key]
    }
  }

  function applyUpsert(
    doc: SyncFileDoc,
    entityType: SyncEntityType,
    entityId: string,
    payload: unknown,
  ): number {
    doc.revision += 1
    doc.entities[entityKey(entityType, entityId)] = {
      entityType,
      entityId,
      revision: doc.revision,
      deleted: false,
      updatedAt: now(),
      payload: payload ?? null,
    }
    return doc.revision
  }

  function applyDelete(doc: SyncFileDoc, entityType: SyncEntityType, entityId: string): number {
    doc.revision += 1
    const key = entityKey(entityType, entityId)
    const existing = doc.entities[key]
    doc.entities[key] = {
      entityType,
      entityId,
      revision: doc.revision,
      deleted: true,
      updatedAt: now(),
      payload: existing?.payload ?? null,
    }
    return doc.revision
  }

  return {
    /** 测试连接：PROPFIND 服务器根目录，只验证地址与凭证，不写任何文件 */
    testConnection: () =>
      serialized(async () => {
        const response = await request('PROPFIND', `${baseUrl}/`, {
          headers: { depth: '0', 'content-type': 'application/xml' },
          body: '<?xml version="1.0" encoding="utf-8"?><propfind xmlns="DAV:"><prop><resourcetype/></prop></propfind>',
        })
        if (response.status === 207 || (response.status >= 200 && response.status < 300)) return
        throw statusError(response.status, response.headers)
      }),

    bootstrap: () =>
      serialized(() =>
        transact((doc) => {
          const counts = { subscriptions: 0, categories: 0, settings: 0, secrets: 0 }
          const secretKeys: string[] = []
          let lastUpdatedAt: number | null = null
          for (const entity of Object.values(doc.entities)) {
            if (entity.deleted) continue
            if (entity.entityType === 'subscription') counts.subscriptions += 1
            else if (entity.entityType === 'category') counts.categories += 1
            else if (entity.entityType === 'setting') counts.settings += 1
            else {
              counts.secrets += 1
              secretKeys.push(entity.entityId)
            }
            if (lastUpdatedAt === null || entity.updatedAt > lastUpdatedAt) {
              lastUpdatedAt = entity.updatedAt
            }
          }
          const result: SyncBootstrapResponse = {
            protocolVersion: SYNC_PROTOCOL_VERSION,
            currentRevision: doc.revision,
            counts,
            secretKeys: secretKeys.sort(),
            lastUpdatedAt,
          }
          // 文件不存在时顺手建出来（空文档）：首次同步前就验证写权限，
          // 也让用户能在网盘里看到同步文件的位置。已存在则纯读。
          return { result, dirty: doc.revision === 0 && doc.updatedAt === 0 }
        }),
      ),

    bootstrapReplace: (entities: BootstrapEntity[]) =>
      serialized(() =>
        transact((doc) => {
          const submitted = new Set(
            entities.map((entity) => entityKey(entity.entityType, entity.entityId)),
          )
          let tombstoned = 0
          for (const entity of Object.values(doc.entities)) {
            if (entity.deleted) continue
            if (submitted.has(entityKey(entity.entityType, entity.entityId))) continue
            applyDelete(doc, entity.entityType, entity.entityId)
            tombstoned += 1
          }
          let written = 0
          for (const entity of entities) {
            applyUpsert(doc, entity.entityType, entity.entityId, entity.payload)
            written += 1
          }
          const result: SyncBootstrapReplaceResponse = {
            protocolVersion: SYNC_PROTOCOL_VERSION,
            currentRevision: doc.revision,
            written,
            tombstoned,
          }
          return { result, dirty: true }
        }),
      ),

    push: (mutations: SyncMutation[]) =>
      serialized(() =>
        transact((doc) => {
          const results: SyncMutationResult[] = []
          const conflictsById = new Map<string, SyncConflict>()
          let dirty = false

          for (const mutation of mutations) {
            const replayed = doc.mutations[mutation.mutationId]
            if (replayed) {
              results.push(replayed)
              continue
            }

            const key = entityKey(mutation.entityType, mutation.entityId)
            const existing = doc.entities[key]
            const decision = classifyMutation(
              mutation,
              existing
                ? {
                    revision: existing.revision,
                    deleted: existing.deleted,
                    payload: existing.deleted ? null : existing.payload,
                  }
                : null,
            )

            let result: SyncMutationResult
            if (decision.kind === 'noop') {
              result = {
                mutationId: mutation.mutationId,
                entityType: mutation.entityType,
                entityId: mutation.entityId,
                status: 'noop',
                revision: existing?.revision ?? null,
                conflictId: null,
              }
            } else if (decision.kind === 'conflict') {
              const details = {
                reason: decision.reason,
                serverRevision: existing?.revision ?? 0,
                baseRevision: mutation.baseRevision,
                localChange: {
                  operation: mutation.operation,
                  payload: conflictSnapshot(mutation.entityType, mutation.payload),
                },
                serverState: {
                  deleted: existing?.deleted ?? false,
                  payload: conflictSnapshot(
                    mutation.entityType,
                    existing && !existing.deleted ? existing.payload : null,
                  ),
                },
              }
              // 同一实体只维护一条待裁决冲突：重试或多轮 push 刷新它，不新增
              const open = doc.conflicts.find(
                (conflict) =>
                  conflict.resolvedAt === null &&
                  conflict.entityType === mutation.entityType &&
                  conflict.entityId === mutation.entityId,
              )
              const conflict: SyncConflict = open
                ? { ...open, ...details }
                : {
                    id: randomUuid(),
                    entityType: mutation.entityType,
                    entityId: mutation.entityId,
                    ...details,
                    createdAt: now(),
                    resolvedAt: null,
                  }
              if (open) {
                doc.conflicts = doc.conflicts.map((item) =>
                  item.id === open.id ? conflict : item,
                )
              } else {
                doc.conflicts.push(conflict)
              }
              conflictsById.set(conflict.id, conflict)
              result = {
                mutationId: mutation.mutationId,
                entityType: mutation.entityType,
                entityId: mutation.entityId,
                status: 'conflict',
                revision: existing?.revision ?? null,
                conflictId: conflict.id,
              }
              dirty = true
            } else {
              const revision =
                mutation.operation === 'delete'
                  ? applyDelete(doc, mutation.entityType, mutation.entityId)
                  : applyUpsert(doc, mutation.entityType, mutation.entityId, mutation.payload)
              result = {
                mutationId: mutation.mutationId,
                entityType: mutation.entityType,
                entityId: mutation.entityId,
                status: 'accepted',
                revision,
                conflictId: null,
              }
              dirty = true
            }

            results.push(result)
            doc.mutations[mutation.mutationId] = result
            dirty = true
          }

          pruneMutationLog(doc)
          const response: SyncPushResponse = {
            protocolVersion: SYNC_PROTOCOL_VERSION,
            results,
            conflicts: [...conflictsById.values()],
            currentRevision: doc.revision,
          }
          return { result: response, dirty }
        }),
      ),

    pull: (since: number, limit = SYNC_LIMITS.defaultPullLimit) =>
      serialized(async () => {
        const { doc } = await load()
        // 文件里每实体只留最新状态：revision > since 的即增量，
        // 中间版本被最新版覆盖对引擎等价（它只应用最终状态推进 shadow）。
        const changed = Object.values(doc.entities)
          .filter((entity) => entity.revision > since)
          .sort((a, b) => a.revision - b.revision || a.entityId.localeCompare(b.entityId))
        const hasMore = changed.length > limit
        const page = hasMore ? changed.slice(0, limit) : changed
        const records: SyncRecord[] = page.map((entity) => ({
          entityType: entity.entityType,
          entityId: entity.entityId,
          revision: entity.revision,
          deleted: entity.deleted,
          updatedAt: entity.updatedAt,
          payload: entity.deleted ? null : entity.payload,
        }))
        const cursor = hasMore
          ? (page[page.length - 1]?.revision ?? since)
          : Math.max(since, doc.revision)
        const response: SyncPullResponse = {
          records,
          cursor,
          currentRevision: doc.revision,
          hasMore,
        }
        return response
      }),

    listConflicts: () =>
      serialized(async () => {
        const { doc } = await load()
        return doc.conflicts.filter((conflict) => conflict.resolvedAt === null)
      }),

    resolveConflict: (conflictId, resolution) =>
      serialized(() => resolveDecisions([{ conflictId, resolution }])),

    resolveConflicts: (decisions) =>
      serialized(() => resolveDecisions([...decisions])),
  }

  async function resolveDecisions(
    decisions: Array<{ conflictId: string; resolution: SyncConflictResolution }>,
  ): Promise<void> {
    if (!decisions.length) return
    const byId = new Map(decisions.map((decision) => [decision.conflictId, decision.resolution]))

    await transact((doc) => {
      let dirty = false
      for (const [conflictId, resolution] of byId) {
        const conflict = doc.conflicts.find((item) => item.id === conflictId)
        if (!conflict || conflict.resolvedAt !== null) continue

        if (resolution === 'accept_local') {
          if (conflict.entityType === 'secret') {
            throw new SyncTransportError({
              code: 'VALIDATION_FAILED',
              message: '密钥类冲突需要重新推送该密钥的值',
            })
          }
          const localChange = conflict.localChange as
            | { operation?: 'upsert' | 'delete'; payload?: unknown }
            | null
          if (localChange?.operation === 'delete') {
            applyDelete(doc, conflict.entityType, conflict.entityId)
          } else {
            applyUpsert(doc, conflict.entityType, conflict.entityId, localChange?.payload)
          }
        }
        conflict.resolvedAt = now()
        dirty = true
      }
      // 已裁决冲突不长期占文件；引擎靠 listConflicts 的缺席解除本地标记
      if (dirty) doc.conflicts = doc.conflicts.filter((item) => item.resolvedAt === null)
      return { result: undefined, dirty }
    })
  }
}
