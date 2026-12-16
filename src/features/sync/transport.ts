/**
 * 同步网络边界。
 *
 * 引擎只依赖这个接口，不关心数据存在哪里——当前实现是用户自己网盘里的
 * WebDAV JSON 文件（见 `webdavTransport.ts`），原自建云端 HTTP 传输已移除。
 */

import { isFatalErrorCode, isRetryableErrorCode, type ApiErrorCode } from '@newsnook/contracts/errors'
import type {
  BootstrapEntity,
  SyncBootstrapReplaceResponse,
  SyncBootstrapResponse,
  SyncConflict,
  SyncConflictResolution,
  SyncMutation,
  SyncPullResponse,
  SyncPushResponse,
} from '@newsnook/contracts'

/** 网络层失败与业务错误码统一成这一个类型，引擎据此决定重试还是暂停 */
export class SyncTransportError extends Error {
  readonly code: ApiErrorCode | 'NETWORK_ERROR'
  readonly status: number
  /** 服务端 request id；出错提示里给用户看的短编号（WebDAV 传输恒为 null） */
  readonly requestId: string | null
  readonly retryAfterMs: number | null

  constructor(params: {
    code: ApiErrorCode | 'NETWORK_ERROR'
    message: string
    status?: number
    requestId?: string | null
    retryAfterMs?: number | null
  }) {
    super(params.message)
    this.name = 'SyncTransportError'
    this.code = params.code
    this.status = params.status ?? 0
    this.requestId = params.requestId ?? null
    this.retryAfterMs = params.retryAfterMs ?? null
  }

  /** 需要用户处理（改配置 / 升级）：自动重试没有意义 */
  get fatal(): boolean {
    return this.code !== 'NETWORK_ERROR' && isFatalErrorCode(this.code)
  }

  get retryable(): boolean {
    return this.code === 'NETWORK_ERROR' || isRetryableErrorCode(this.code)
  }
}

export interface SyncTransport {
  bootstrap(): Promise<SyncBootstrapResponse>
  bootstrapReplace(entities: BootstrapEntity[]): Promise<SyncBootstrapReplaceResponse>
  push(mutations: SyncMutation[]): Promise<SyncPushResponse>
  pull(since: number, limit?: number): Promise<SyncPullResponse>
  listConflicts(): Promise<SyncConflict[]>
  resolveConflict(conflictId: string, resolution: SyncConflictResolution): Promise<void>
  resolveConflicts(
    decisions: ReadonlyArray<{ conflictId: string; resolution: SyncConflictResolution }>,
  ): Promise<void>
}
