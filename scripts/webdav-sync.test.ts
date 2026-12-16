/**
 * WebDAV 同步传输冒烟测试：本地 mock WebDAV 服务模拟坚果云的
 * GET / PUT / PROPFIND / MKCOL / ETag / If-Match 412 / 401 / 507，
 * 覆盖首次 bootstrap 建文件、push/pull 往返、幂等重放、冲突生成与裁决、
 * 并发写冲突重试、无 ETag 服务器降级、错误分类。
 * 运行：npm run test:webdav-sync
 */
import assert from 'node:assert/strict'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { randomUUID } from 'node:crypto'

import type { SyncMutation } from '@newsnook/contracts'

import { SyncTransportError } from '../src/features/sync/transport'
import {
  createWebDavSyncTransport,
  type WebDavFetch,
} from '../src/features/sync/webdavTransport'

const USERNAME = 'user@example.com'
const PASSWORD = 'app-password-123'
const EXPECTED_AUTH = `Basic ${Buffer.from(`${USERNAME}:${PASSWORD}`).toString('base64')}`

interface MockState {
  files: Map<string, { content: string; etag: string }>
  dirs: Set<string>
  etagCounter: number
  /** 模拟不支持 ETag 的服务器：不返回 ETag、忽略条件头 */
  stripEtag: boolean
  failPutWith507: boolean
  /** 模拟坚果云：不存在的路径 GET 返回 409（父文件夹缺失）/400（文件缺失），
   *  MKCOL 已存在目录返回 409，而不是标准的 404/405 */
  nutstoreMode: boolean
  /** 下一次 PUT 前先被「另一台设备」改掉文件，制造 If-Match 412 */
  concurrentEditBeforeNextPut: (() => void) | null
}

function freshState(): MockState {
  return {
    files: new Map(),
    dirs: new Set(['/dav', '/dav/']),
    etagCounter: 0,
    stripEtag: false,
    failPutWith507: false,
    nutstoreMode: false,
    concurrentEditBeforeNextPut: null,
  }
}

let state = freshState()

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = []
    req.on('data', (chunk: Buffer) => chunks.push(chunk))
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
  })
}

function parentDir(path: string): string {
  return path.slice(0, path.lastIndexOf('/')) || '/'
}

const server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
  const path = new URL(req.url ?? '/', 'http://localhost').pathname
  const method = req.method ?? 'GET'

  if (req.headers.authorization !== EXPECTED_AUTH) {
    res.writeHead(401, { 'www-authenticate': 'Basic realm="dav"' })
    res.end('unauthorized')
    return
  }

  if (method === 'PROPFIND') {
    res.writeHead(207, { 'content-type': 'application/xml' })
    res.end('<?xml version="1.0"?><multistatus xmlns="DAV:"></multistatus>')
    return
  }

  if (method === 'MKCOL') {
    if (state.dirs.has(path) || state.dirs.has(`${path}/`)) {
      res.writeHead(state.nutstoreMode ? 409 : 405)
      res.end()
      return
    }
    state.dirs.add(path)
    res.writeHead(201)
    res.end()
    return
  }

  if (method === 'GET') {
    const file = state.files.get(path)
    if (!file) {
      if (state.nutstoreMode) {
        // 坚果云实测：父文件夹不存在 → 409，文件夹在但文件不存在 → 400
        res.writeHead(state.dirs.has(parentDir(path)) ? 400 : 409)
      } else {
        res.writeHead(404)
      }
      res.end('not found')
      return
    }
    res.writeHead(200, {
      'content-type': 'application/json',
      ...(state.stripEtag ? {} : { etag: file.etag }),
    })
    res.end(file.content)
    return
  }

  if (method === 'PUT') {
    const body = await readBody(req)
    if (state.failPutWith507) {
      res.writeHead(507)
      res.end('insufficient storage')
      return
    }
    if (state.concurrentEditBeforeNextPut) {
      const edit = state.concurrentEditBeforeNextPut
      state.concurrentEditBeforeNextPut = null
      edit()
    }
    if (!state.dirs.has(parentDir(path))) {
      res.writeHead(409)
      res.end('parent missing')
      return
    }
    const existing = state.files.get(path)
    if (!state.stripEtag) {
      const ifMatch = req.headers['if-match']
      const ifNoneMatch = req.headers['if-none-match']
      if (ifMatch && (!existing || existing.etag !== ifMatch)) {
        res.writeHead(412)
        res.end('precondition failed')
        return
      }
      if (ifNoneMatch === '*' && existing) {
        res.writeHead(412)
        res.end('precondition failed')
        return
      }
    }
    state.etagCounter += 1
    const etag = `"etag-${state.etagCounter}"`
    state.files.set(path, { content: body, etag })
    res.writeHead(existing ? 204 : 201, state.stripEtag ? {} : { etag })
    res.end()
    return
  }

  res.writeHead(405)
  res.end()
})

await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
const address = server.address()
assert.ok(address && typeof address === 'object')
const baseUrl = `http://127.0.0.1:${address.port}/dav/`
const filePath = '/dav/newsnook/sync.json'

/** 用真实 HTTP 打 mock 服务，顺带覆盖 fetch 出口的形状 */
const httpFetch: WebDavFetch = async (request) => {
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

function transport(password = PASSWORD) {
  return createWebDavSyncTransport({
    config: { baseUrl, username: USERNAME, password },
    fetchImpl: httpFetch,
  })
}

function mutation(patch: Partial<SyncMutation>): SyncMutation {
  return {
    mutationId: randomUUID(),
    entityType: 'subscription',
    entityId: 'source-a',
    operation: 'upsert',
    baseRevision: null,
    payload: { kind: 'builtin', enabled: true, sortRank: '000001' },
    ...patch,
  }
}

try {
  // ---------- 测试连接与 401 分类 ----------
  await transport().testConnection()
  await assert.rejects(
    () => transport('wrong-password').testConnection(),
    (error: unknown) =>
      error instanceof SyncTransportError &&
      error.code === 'AUTH_REQUIRED' &&
      error.fatal &&
      /应用密码/.test(error.message),
    '401 应分类为 AUTH_REQUIRED 并提示应用密码',
  )
  console.log('webdav test-connection + 401: ok')

  // ---------- 首次 bootstrap：文件不存在 → MKCOL + 创建 ----------
  const deviceA = transport()
  const empty = await deviceA.bootstrap()
  assert.equal(empty.currentRevision, 0)
  assert.deepEqual(empty.counts, { subscriptions: 0, categories: 0, settings: 0, secrets: 0 })
  assert.ok(state.dirs.has('/dav/newsnook'), '应先 MKCOL 建 newsnook 文件夹')
  assert.ok(state.files.has(filePath), 'bootstrap 应创建 sync.json')
  console.log('webdav bootstrap creates file: ok')

  // ---------- push / pull 往返 ----------
  const subMutation = mutation({})
  const settingMutation = mutation({
    entityType: 'setting',
    entityId: 'prefs.theme',
    payload: { value: 'dark' },
  })
  const pushed = await deviceA.push([subMutation, settingMutation])
  assert.deepEqual(
    pushed.results.map((result) => result.status),
    ['accepted', 'accepted'],
  )
  assert.equal(pushed.currentRevision, 2)

  const pulled = await deviceA.pull(0)
  assert.equal(pulled.records.length, 2)
  assert.equal(pulled.cursor, 2)
  assert.equal(pulled.hasMore, false)
  const pulledAgain = await deviceA.pull(2)
  assert.equal(pulledAgain.records.length, 0)
  assert.equal(pulledAgain.cursor, 2)

  const summary = await deviceA.bootstrap()
  assert.equal(summary.counts.subscriptions, 1)
  assert.equal(summary.counts.settings, 1)
  assert.equal(summary.currentRevision, 2)
  console.log('webdav push/pull roundtrip: ok')

  // ---------- 幂等重放：同一 mutationId 不重复分配 revision ----------
  const replayed = await deviceA.push([subMutation])
  assert.equal(replayed.results[0]?.status, 'accepted')
  assert.equal(replayed.results[0]?.revision, pushed.results[0]?.revision)
  assert.equal(replayed.currentRevision, 2, '重放不应推进 revision')
  console.log('webdav mutation replay idempotent: ok')

  // ---------- 第二台设备：拉取 + 删除传播 tombstone ----------
  const deviceB = transport()
  const bPulled = await deviceB.pull(0)
  assert.equal(bPulled.records.length, 2)
  const deleted = await deviceB.push([
    mutation({ operation: 'delete', baseRevision: 1, payload: null }),
  ])
  assert.equal(deleted.results[0]?.status, 'accepted')
  const aDelta = await deviceA.pull(2)
  assert.equal(aDelta.records.length, 1)
  assert.equal(aDelta.records[0]?.deleted, true)
  assert.equal(aDelta.records[0]?.payload, null)
  console.log('webdav tombstone propagation: ok')

  // ---------- 结构性冲突：分类双改 → 冲突 → accept_local 裁决 ----------
  const categoryPayload = (label: string) => ({
    kind: 'custom',
    visible: true,
    sortRank: '000001',
    sourceIds: [],
    label,
  })
  const seeded = await deviceA.push([
    mutation({ entityType: 'category', entityId: 'cat-1', payload: categoryPayload('原名') }),
  ])
  const seedRevision = seeded.results[0]!.revision!
  await deviceA.push([
    mutation({
      entityType: 'category',
      entityId: 'cat-1',
      baseRevision: seedRevision,
      payload: categoryPayload('A 改的名'),
    }),
  ])
  const conflicted = await deviceB.push([
    mutation({
      entityType: 'category',
      entityId: 'cat-1',
      baseRevision: seedRevision,
      payload: categoryPayload('B 改的名'),
    }),
  ])
  assert.equal(conflicted.results[0]?.status, 'conflict')
  assert.equal(conflicted.conflicts.length, 1)
  assert.equal(conflicted.conflicts[0]?.reason, 'category_stale_mutation')

  const openConflicts = await deviceB.listConflicts()
  assert.equal(openConflicts.length, 1)
  await deviceB.resolveConflicts([
    { conflictId: openConflicts[0]!.id, resolution: 'accept_local' },
  ])
  assert.equal((await deviceB.listConflicts()).length, 0)
  const afterResolve = await deviceA.pull(0)
  const category = afterResolve.records.find((record) => record.entityId === 'cat-1')
  assert.equal((category?.payload as { label?: string })?.label, 'B 改的名')
  console.log('webdav conflict + resolve accept_local: ok')

  // ---------- 并发写：PUT 前文件被另一台设备改掉 → 412 → 重拉合并重试 ----------
  const beforeDoc = JSON.parse(state.files.get(filePath)!.content) as {
    revision: number
    entities: Record<string, unknown>
  }
  state.concurrentEditBeforeNextPut = () => {
    const doc = JSON.parse(state.files.get(filePath)!.content) as {
      revision: number
      entities: Record<string, unknown>
    }
    doc.revision += 1
    doc.entities['setting:other.device'] = {
      entityType: 'setting',
      entityId: 'other.device',
      revision: doc.revision,
      deleted: false,
      updatedAt: Date.now(),
      payload: { value: true },
    }
    state.etagCounter += 1
    state.files.set(filePath, {
      content: JSON.stringify(doc),
      etag: `"etag-${state.etagCounter}"`,
    })
  }
  const raced = await deviceA.push([
    mutation({ entityType: 'setting', entityId: 'prefs.lang', payload: { value: 'zh' } }),
  ])
  assert.equal(raced.results[0]?.status, 'accepted')
  const finalPull = await deviceA.pull(0)
  const ids = finalPull.records.map((record) => record.entityId)
  assert.ok(ids.includes('other.device'), '并发写入的实体不能被覆盖丢失')
  assert.ok(ids.includes('prefs.lang'), '重试后本机 mutation 应落盘')
  assert.ok(finalPull.currentRevision > beforeDoc.revision + 1)
  console.log('webdav 412 concurrent-write retry: ok')

  // ---------- bootstrapReplace：以本机为准，未提交的留 tombstone ----------
  const replaced = await deviceA.bootstrapReplace([
    {
      entityType: 'subscription',
      entityId: 'only-one',
      payload: { kind: 'builtin', enabled: true, sortRank: '000001' },
    },
  ])
  assert.equal(replaced.written, 1)
  assert.ok(replaced.tombstoned >= 1)
  const afterReplace = await deviceB.pull(0)
  const live = afterReplace.records.filter((record) => !record.deleted)
  assert.deepEqual(
    live.map((record) => record.entityId),
    ['only-one'],
  )
  console.log('webdav bootstrapReplace: ok')

  // ---------- 507 空间不足分类 ----------
  state.failPutWith507 = true
  await assert.rejects(
    () =>
      deviceA.push([
        mutation({ entityType: 'setting', entityId: 'prefs.x', payload: { value: 1 } }),
      ]),
    (error: unknown) =>
      error instanceof SyncTransportError &&
      error.code === 'PAYLOAD_TOO_LARGE' &&
      /空间不足/.test(error.message),
  )
  state.failPutWith507 = false
  console.log('webdav 507 classification: ok')

  // ---------- 无 ETag 服务器降级：读-改-写照常工作 ----------
  state = freshState()
  state.stripEtag = true
  const legacy = transport()
  await legacy.bootstrap()
  const legacyPush = await legacy.push([mutation({})])
  assert.equal(legacyPush.results[0]?.status, 'accepted')
  const legacyPull = await legacy.pull(0)
  assert.equal(legacyPull.records.length, 1)
  console.log('webdav no-etag fallback: ok')

  // ---------- 坚果云式状态码：首次同步全流程 ----------
  // 文件夹/文件都不存在时 GET 返回 409/400（不是 404），MKCOL 已存在返回 409。
  // v1.9.6 真机故障即此：bootstrap 把 409 当未知错误，首次同步走不通。
  state = freshState()
  state.nutstoreMode = true
  const nutstore = transport()
  await nutstore.testConnection()
  const nutEmpty = await nutstore.bootstrap()
  assert.equal(nutEmpty.currentRevision, 0)
  assert.ok(state.dirs.has('/dav/newsnook'), '坚果云模式应建好 newsnook 文件夹')
  assert.ok(state.files.has(filePath), '坚果云模式 bootstrap 应创建 sync.json')
  const nutPush = await nutstore.push([mutation({})])
  assert.equal(nutPush.results[0]?.status, 'accepted')
  const nutPull = await nutstore.pull(0)
  assert.equal(nutPull.records.length, 1)
  // 文件被删、文件夹还在（GET 400）：同样按不存在处理并重建
  state.files.delete(filePath)
  const nutRebootstrap = await nutstore.bootstrap()
  assert.equal(nutRebootstrap.currentRevision, 0)
  assert.ok(state.files.has(filePath), '文件缺失（400）时 bootstrap 应重建')
  console.log('webdav nutstore-style status codes: ok')

  // ---------- 网络不通分类 ----------
  const unreachable = createWebDavSyncTransport({
    config: { baseUrl: 'http://127.0.0.1:1/dav/', username: USERNAME, password: PASSWORD },
    fetchImpl: httpFetch,
  })
  await assert.rejects(
    () => unreachable.testConnection(),
    (error: unknown) =>
      error instanceof SyncTransportError && error.code === 'NETWORK_ERROR' && error.retryable,
  )
  console.log('webdav network error classification: ok')

  console.log('webdav-sync: all ok')
} finally {
  server.close()
}
