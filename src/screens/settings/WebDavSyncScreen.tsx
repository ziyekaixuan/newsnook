import { useEffect, useMemo, useState } from 'react'
import type { SyncBootstrapResponse } from '@newsnook/contracts'
import {
  AlertTriangle,
  Check,
  CircleAlert,
  CloudDownload,
  CloudOff,
  CloudUpload,
  Eye,
  EyeOff,
  GitMerge,
  Info,
  LoaderCircle,
  RefreshCw,
  RotateCcw,
  Unplug,
} from 'lucide-react'

import { ConfirmDialog } from '../../components/ConfirmDialog'
import { SettingsSection, SettingsShell } from '../../components/SettingsShell'
import type { WebDavConfigApi } from '../../features/account/useWebDavConfig'
import { ConflictResolutionSheet } from '../../features/sync/ConflictResolutionSheet'
import { CONFLICT_ENTITY_LABEL, summarizeConflicts } from '../../features/sync/conflictView'
import {
  countProjection,
  decideFirstSync,
  type FirstSyncChoice,
  type FirstSyncCounts,
  type FirstSyncDecision,
} from '../../features/sync/firstSync'
import type { LocalRuntimeState } from '../../features/sync/merge'
import { relativeTime, describeSyncError, syncStatusCaption } from '../../features/sync/notifier'
import { projectLocalState } from '../../features/sync/projection'
import type { SyncStatus } from '../../features/sync/SyncEngine'
import type { CloudSyncApi } from '../../features/sync/useCloudSync'
import {
  DEFAULT_WEBDAV_BASE_URL,
  createWebDavSyncTransport,
  normalizeWebDavBaseUrl,
  type WebDavConfig,
} from '../../features/sync/webdavTransport'
import {
  captureSyncSafetySnapshot,
  readSyncSafetySnapshot,
  restoreSyncSafetySnapshot,
} from '../../lib/backup'
import { log } from '../../lib/logger'

interface Props {
  webdav: WebDavConfigApi
  sync: CloudSyncApi
  runtime: LocalRuntimeState
  onBack: () => void
}

const PRIMARY_BUTTON =
  'rounded-full border border-cinnabar/70 bg-cinnabar/15 px-4 py-2 font-mono text-[11px] font-medium text-cinnabar-fg transition-colors hover:bg-cinnabar/25 disabled:opacity-40'
const SECONDARY_BUTTON =
  'rounded-full border border-haze px-4 py-2 font-mono text-[11px] text-paper-muted transition-colors hover:text-paper disabled:opacity-40'
/** 表单主动作：整行可点，拇指友好 */
const CTA_BUTTON =
  'flex w-full items-center justify-center gap-2 rounded-xl border border-cinnabar/70 bg-cinnabar/15 px-4 py-3 text-[13.5px] font-medium text-cinnabar-fg transition-colors hover:bg-cinnabar/25 disabled:opacity-40'
const FIELD_CLASS =
  'w-full rounded-xl border bg-ink px-3.5 py-3 text-[14px] text-paper outline-none placeholder:text-paper-faint focus:border-cinnabar/50'
const FIELD_LABEL = 'mb-1.5 block font-mono text-[10px] tracking-[0.16em] text-paper-faint'
const FIELD_HINT = 'mt-1.5 text-[11px] leading-relaxed text-cinnabar-fg'

type FieldErrors = { baseUrl?: string; username?: string; password?: string }

function fieldClass(hasError: boolean): string {
  return `${FIELD_CLASS} ${hasError ? 'border-cinnabar/60' : 'border-haze'}`
}

function Card({ children, className = '' }: { children: React.ReactNode; className?: string }) {
  return (
    <div className={`rounded-2xl border border-haze bg-ink-raised p-4 shadow-[var(--shadow-lift)] ${className}`}>
      {children}
    </div>
  )
}

function StatusIcon({ status }: { status: SyncStatus }) {
  if (status.phase === 'syncing')
    return <LoaderCircle size={13} strokeWidth={1.8} className="animate-spin text-paper-muted" />
  if (status.phase === 'offline')
    return <CloudOff size={13} strokeWidth={1.8} className="text-paper-faint" />
  if (status.phase === 'paused' || status.phase === 'error')
    return <CircleAlert size={13} strokeWidth={1.8} className="text-cinnabar-fg" />
  if (status.conflictCount > 0)
    return <AlertTriangle size={13} strokeWidth={1.8} className="text-cinnabar-fg" />
  return <Check size={13} strokeWidth={1.8} className="text-paper-faint" />
}

function CountTiles({ counts }: { counts: FirstSyncCounts }) {
  const tiles: Array<[string, number]> = [
    ['订阅', counts.subscriptions],
    ['分类', counts.categories],
    ['设置', counts.settings],
  ]
  return (
    <dl className="grid grid-cols-3 gap-1.5">
      {tiles.map(([label, value]) => (
        <div key={label} className="rounded-lg border border-haze bg-ink px-1 py-1.5 text-center">
          <dd className="font-display text-[16px] leading-tight text-paper">{value}</dd>
          <dt className="mt-0.5 font-mono text-[9px] tracking-[0.2em] text-paper-faint">{label}</dt>
        </div>
      ))}
    </dl>
  )
}

/**
 * 同步（WebDAV）。
 *
 * 四个状态：恢复中、未配置（填写坚果云等 WebDAV 配置）、首次同步待决策
 * （本机 / 网盘 / 合并）、已配置日常态（状态、冲突、修改配置、断开与回滚）。
 * 任何一屏都不阻断本地阅读，网盘不可达时只是这一页显示错误。
 */
export function WebDavSyncScreen({ webdav, sync, runtime, onBack }: Props) {
  const [editing, setEditing] = useState(false)
  const [baseUrl, setBaseUrl] = useState(DEFAULT_WEBDAV_BASE_URL)
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({})
  const [showPassword, setShowPassword] = useState(false)
  const [testing, setTesting] = useState(false)
  const [saving, setSaving] = useState(false)
  const [formError, setFormError] = useState<string | null>(null)
  const [formNotice, setFormNotice] = useState<string | null>(null)
  const [bootstrap, setBootstrap] = useState<SyncBootstrapResponse | null>(null)
  const [bootstrapError, setBootstrapError] = useState<string | null>(null)
  const [choosing, setChoosing] = useState<FirstSyncChoice | null>(null)
  const [confirmChoice, setConfirmChoice] = useState<FirstSyncChoice | null>(null)
  const [conflictSheetOpen, setConflictSheetOpen] = useState(false)
  const [confirmDisconnect, setConfirmDisconnect] = useState(false)
  const [confirmRollback, setConfirmRollback] = useState(false)
  const [snapshotAt, setSnapshotAt] = useState<number | null>(
    () => readSyncSafetySnapshot()?.createdAt ?? null,
  )

  const configured = webdav.config !== null
  const status = sync.status
  const needsFirstSync = configured && !status.firstSyncCompleted
  const caption = syncStatusCaption(status, { configured })

  // 配置就绪后把表单预填成现值（修改配置时不用重打）；未配置时预填已保存的非密部分
  useEffect(() => {
    if (!webdav.ready) return
    if (webdav.config) {
      setBaseUrl(webdav.config.baseUrl)
      setUsername(webdav.config.username)
      setPassword(webdav.config.password)
    } else if (webdav.saved) {
      setBaseUrl(webdav.saved.baseUrl)
      setUsername(webdav.saved.username)
    }
    // 只在冷启动恢复完成时预填一次，避免覆盖用户正在输入的内容
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [webdav.ready])

  const decision: FirstSyncDecision | null = useMemo(() => {
    if (!bootstrap) return null
    return decideFirstSync(projectLocalState(runtime), bootstrap)
  }, [bootstrap, runtime])

  const localCounts = useMemo(() => countProjection(projectLocalState(runtime)), [runtime])
  const conflictSummary = useMemo(() => summarizeConflicts(sync.conflicts), [sync.conflicts])

  useEffect(() => {
    if (!needsFirstSync || !sync.engine) return
    let disposed = false
    setBootstrapError(null)
    void sync.engine
      .bootstrapSummary()
      .then((summary) => {
        if (!disposed) setBootstrap(summary)
      })
      .catch((error: unknown) => {
        if (!disposed) setBootstrapError(describeSyncError(error, '网盘同步文件读取失败'))
      })
    return () => {
      disposed = true
    }
  }, [needsFirstSync, sync.engine])

  const formConfig = (): WebDavConfig | null => {
    const errors: FieldErrors = {}
    const trimmedUrl = baseUrl.trim()
    if (!trimmedUrl) errors.baseUrl = '请输入服务器地址'
    else {
      try {
        const parsed = new URL(trimmedUrl)
        if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
          errors.baseUrl = '服务器地址需以 https:// 开头'
        }
      } catch {
        errors.baseUrl = '服务器地址格式不对'
      }
    }
    if (!username.trim()) errors.username = '请输入账号（坚果云为注册邮箱）'
    if (!password) errors.password = '请输入第三方应用密码'
    setFieldErrors(errors)
    if (Object.keys(errors).length > 0) return null
    return {
      baseUrl: normalizeWebDavBaseUrl(trimmedUrl),
      username: username.trim(),
      password,
    }
  }

  const testConnection = async (): Promise<WebDavConfig | null> => {
    const config = formConfig()
    if (!config) return null
    setTesting(true)
    setFormError(null)
    setFormNotice(null)
    try {
      await createWebDavSyncTransport({ config }).testConnection()
      setFormNotice('连接成功，账号与应用密码可用。')
      return config
    } catch (error) {
      setFormError(describeSyncError(error, '连接失败，请检查服务器地址与网络'))
      return null
    } finally {
      setTesting(false)
    }
  }

  /** 保存前先测通：配置错了当场说清，不留一个永远同步失败的引擎 */
  const saveConfig = async () => {
    const config = await testConnection()
    if (!config) return
    setSaving(true)
    try {
      await webdav.save(config)
      setEditing(false)
      setBootstrap(null)
      setFormNotice(null)
    } catch (error) {
      log.sync.warn('webdav config save failed', { error })
      setFormError('配置保存失败，请重试')
    } finally {
      setSaving(false)
    }
  }

  /** 三选一都先留一份本机安全快照，选错了还能整包回滚同步域 */
  const chooseFirstSync = async (choice: FirstSyncChoice) => {
    if (!sync.engine || choosing) return
    setChoosing(choice)
    try {
      setSnapshotAt(captureSyncSafetySnapshot(__APP_VERSION__).createdAt)
      if (choice === 'local') await sync.engine.adoptLocal()
      else if (choice === 'cloud') await sync.engine.adoptCloud()
      else await sync.engine.adoptMerge()
      await sync.refreshConflicts()
    } catch (error: unknown) {
      log.sync.warn('first sync choice failed', { choice, error })
      setBootstrapError('首次同步没能完成，稍后可以重试；本机数据没有被改动。')
    } finally {
      setChoosing(null)
    }
  }

  const disconnect = async () => {
    sync.engine?.reset()
    await webdav.clear()
    setBootstrap(null)
    setEditing(false)
  }

  const rollback = async () => {
    const result = await restoreSyncSafetySnapshot()
    if (result) window.location.reload()
  }

  const openConflictSheet = () => {
    setConflictSheetOpen(true)
    void sync.refreshConflicts()
  }

  const configForm = (
    <Card>
      <form
        noValidate
        className="space-y-3.5"
        onSubmit={(event) => {
          event.preventDefault()
          void saveConfig()
        }}
      >
        <label className="block">
          <span className={FIELD_LABEL}>服务器地址</span>
          <input
            className={fieldClass(Boolean(fieldErrors.baseUrl))}
            type="url"
            autoComplete="url"
            inputMode="url"
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
            aria-invalid={Boolean(fieldErrors.baseUrl)}
            placeholder={DEFAULT_WEBDAV_BASE_URL}
            value={baseUrl}
            onChange={(event) => setBaseUrl(event.target.value)}
          />
          {fieldErrors.baseUrl && (
            <p role="status" aria-live="polite" className={FIELD_HINT}>
              {fieldErrors.baseUrl}
            </p>
          )}
        </label>
        <label className="block">
          <span className={FIELD_LABEL}>账号（邮箱）</span>
          <input
            className={fieldClass(Boolean(fieldErrors.username))}
            type="text"
            autoComplete="email"
            inputMode="email"
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
            aria-invalid={Boolean(fieldErrors.username)}
            placeholder="you@example.com"
            value={username}
            onChange={(event) => setUsername(event.target.value)}
          />
          {fieldErrors.username && (
            <p role="status" aria-live="polite" className={FIELD_HINT}>
              {fieldErrors.username}
            </p>
          )}
        </label>
        <label className="block">
          <span className={FIELD_LABEL}>应用密码</span>
          <span className="relative block">
            <input
              className={`${fieldClass(Boolean(fieldErrors.password))} pr-11`}
              type={showPassword ? 'text' : 'password'}
              autoComplete="current-password"
              autoCapitalize="off"
              autoCorrect="off"
              spellCheck={false}
              aria-invalid={Boolean(fieldErrors.password)}
              placeholder="第三方应用密码"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
            />
            <button
              type="button"
              onClick={() => setShowPassword((value) => !value)}
              aria-label={showPassword ? '隐藏应用密码' : '显示应用密码'}
              className="absolute inset-y-0 right-0 flex w-11 items-center justify-center text-paper-faint transition-colors hover:text-paper"
            >
              {showPassword ? (
                <EyeOff size={16} strokeWidth={1.6} />
              ) : (
                <Eye size={16} strokeWidth={1.6} />
              )}
            </button>
          </span>
          {fieldErrors.password && (
            <p role="status" aria-live="polite" className={FIELD_HINT}>
              {fieldErrors.password}
            </p>
          )}
        </label>

        <p className="flex items-start gap-2 rounded-xl border border-haze bg-ink px-3 py-2.5 text-[11.5px] leading-relaxed text-paper-muted">
          <Info size={14} strokeWidth={1.8} className="mt-0.5 shrink-0 text-paper-faint" />
          <span>
            这里填的不是坚果云登录密码。请在坚果云网页版「账户设置 → 安全选项」里生成
            <span className="text-paper">第三方应用密码</span>
            后填入。同步数据保存在该地址下的 newsnook/sync.json，应用密码只加密存放在本机。
          </span>
        </p>

        {formError && (
          <p className="flex items-start gap-2 rounded-xl border border-cinnabar/40 bg-cinnabar/10 px-3 py-2.5 text-[12px] leading-relaxed text-cinnabar-fg">
            <CircleAlert size={14} strokeWidth={1.8} className="mt-0.5 shrink-0" />
            <span className="min-w-0">{formError}</span>
          </p>
        )}
        {formNotice && !formError && (
          <p className="flex items-start gap-2 rounded-xl border border-haze bg-ink px-3 py-2.5 text-[12px] leading-relaxed text-paper-muted">
            <Check size={14} strokeWidth={1.8} className="mt-0.5 shrink-0 text-paper-faint" />
            <span className="min-w-0">{formNotice}</span>
          </p>
        )}

        <div className="flex gap-2">
          <button
            type="button"
            disabled={testing || saving}
            onClick={() => void testConnection()}
            className={`${SECONDARY_BUTTON} flex-1 py-3`}
          >
            {testing && <LoaderCircle size={13} className="mr-1 inline animate-spin align-[-2px]" />}
            测试连接
          </button>
          <button type="submit" disabled={testing || saving} className={`${CTA_BUTTON} flex-[2]`}>
            {(testing || saving) && <LoaderCircle size={15} className="animate-spin" />}
            {configured ? '保存配置' : '保存并开启同步'}
          </button>
        </div>
        {editing && configured && (
          <button
            type="button"
            onClick={() => setEditing(false)}
            className="w-full text-center text-[11.5px] text-paper-faint underline-offset-4 transition-colors hover:text-paper hover:underline"
          >
            取消修改
          </button>
        )}
      </form>
    </Card>
  )

  return (
    <SettingsShell title="同步" caption={caption} onBack={onBack}>
      {!webdav.ready && (
        <div className="page-x pt-6">
          <Card>
            <p className="flex items-center gap-2 text-[13px] text-paper-muted">
              <LoaderCircle size={14} className="animate-spin" />
              正在读取同步配置…
            </p>
          </Card>
        </div>
      )}

      {webdav.ready && (!configured || editing) && (
        <div className="page-x pt-4">
          <div className="mx-auto w-full max-w-md">
            {!configured && (
              <div className="flex flex-col items-center gap-2.5 px-2 pt-4 pb-5 text-center">
                <span className="flex h-12 w-12 items-center justify-center rounded-2xl border border-haze bg-ink-raised shadow-[var(--shadow-lift)]">
                  <CloudUpload size={21} strokeWidth={1.5} className="text-paper-muted" />
                </span>
                <h2 className="font-display text-[19px] text-paper">同一份订阅，随处可读</h2>
                <p className="max-w-xs text-[12px] leading-relaxed text-paper-faint">
                  通过坚果云 WebDAV 同步订阅源、分类排序、应用配置与密钥；不配置也能完整使用「新闻」。
                </p>
              </div>
            )}

            {configForm}

            <p className="mt-6 border-t border-haze/60 px-1 pt-4 text-[11px] leading-relaxed text-paper-faint">
              不配置也能完整使用「新闻」：订阅、正文抽取、离线缓存与全部本地设置都不依赖同步。
              同步只包含订阅源、分类排序、应用配置与密钥；正文、缓存、稍后读、已读、阅读位置永远只留在本机。
              同步文件包含密钥（如 AI Key），请只存放在自己的网盘账户中，不要分享该文件。
            </p>
          </div>
        </div>
      )}

      {webdav.ready && configured && !editing && needsFirstSync && (
        <div className="page-x pt-6">
          <div className="mx-auto w-full max-w-md">
            <Card>
              {bootstrapError && (
                <p className="mb-3 flex items-start gap-2 rounded-xl border border-cinnabar/40 bg-cinnabar/10 px-3 py-2.5 text-[12px] leading-relaxed text-cinnabar-fg">
                  <CircleAlert size={14} strokeWidth={1.8} className="mt-0.5 shrink-0" />
                  <span className="min-w-0">{bootstrapError}</span>
                </p>
              )}
              {!decision && !bootstrapError && (
                <p className="flex items-center gap-2 py-2 text-[13px] text-paper-muted">
                  <LoaderCircle size={14} className="animate-spin" />
                  正在读取网盘同步文件…
                </p>
              )}
              {decision && (
                <>
                  <h3 className="font-display text-[16px] font-medium text-paper">
                    决定首次同步的方向
                  </h3>
                  <p className="mt-1.5 text-[12px] leading-relaxed text-paper-muted">
                    这台设备与网盘各有一份配置。选择只影响同步范围（订阅、分类、应用配置与密钥），
                    不会动正文缓存与阅读记录。
                  </p>

                  <div className="mt-4 grid grid-cols-2 gap-2">
                    <div className="rounded-xl border border-haze p-2.5">
                      <p className="mb-2 font-mono text-[10px] tracking-[0.2em] text-paper-faint">
                        本机
                      </p>
                      <CountTiles counts={decision.local} />
                    </div>
                    <div className="rounded-xl border border-haze p-2.5">
                      <p className="mb-2 font-mono text-[10px] tracking-[0.2em] text-paper-faint">
                        网盘
                        {decision.cloudLastUpdatedAt && (
                          <span className="ml-1.5 normal-case tracking-normal">
                            {relativeTime(decision.cloudLastUpdatedAt)}更新
                          </span>
                        )}
                      </p>
                      <CountTiles counts={decision.cloud} />
                    </div>
                  </div>

                  <div className="mt-4 space-y-2">
                    <FirstSyncOption
                      icon={GitMerge}
                      title="合并两边"
                      description="两边内容都保留；无法自动合并的交给你逐项决定。"
                      recommended={decision.suggestion === 'merge'}
                      busy={choosing === 'merge'}
                      disabled={choosing !== null}
                      onClick={() => void chooseFirstSync('merge')}
                    />
                    <FirstSyncOption
                      icon={CloudUpload}
                      title="以本机为准"
                      description="把这台设备的配置写成网盘同步文件的新基线，网盘多出的内容会被移除。"
                      recommended={decision.suggestion === 'local'}
                      busy={choosing === 'local'}
                      disabled={choosing !== null}
                      onClick={() => setConfirmChoice('local')}
                    />
                    <FirstSyncOption
                      icon={CloudDownload}
                      title="以网盘为准"
                      description="这台设备的同步范围整包换成网盘内容，本机改动会被覆盖。"
                      recommended={decision.suggestion === 'cloud'}
                      busy={choosing === 'cloud'}
                      disabled={choosing !== null}
                      onClick={() => setConfirmChoice('cloud')}
                    />
                  </div>

                  <p className="mt-3.5 text-[11px] leading-relaxed text-paper-faint">
                    选择前会自动留一份「同步前配置」快照，之后随时可以在本页整包退回。
                  </p>
                </>
              )}

              <div className="mt-4 flex items-center justify-between gap-2 border-t border-haze/60 pt-3">
                <button
                  type="button"
                  onClick={() => setEditing(true)}
                  className="text-[11.5px] text-paper-faint underline-offset-4 transition-colors hover:text-paper hover:underline"
                >
                  修改 WebDAV 配置
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmDisconnect(true)}
                  className="text-[11.5px] text-paper-faint underline-offset-4 transition-colors hover:text-paper hover:underline"
                >
                  断开连接
                </button>
              </div>
            </Card>
          </div>
        </div>
      )}

      {webdav.ready && configured && !editing && !needsFirstSync && (
        <>
          <SettingsSection variant="plain" title="同步状态">
            <div className="page-x">
              <Card>
                <div className="flex items-center gap-3">
                  <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full border border-haze bg-ink">
                    <CloudUpload size={18} strokeWidth={1.6} className="text-paper-muted" />
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-[14.5px] font-medium text-paper">
                      {webdav.config?.username}
                    </p>
                    <p className="mt-0.5 truncate font-mono text-[10.5px] text-paper-faint">
                      {webdav.config?.baseUrl}/newsnook/sync.json
                    </p>
                  </div>
                  <button
                    type="button"
                    disabled={status.phase === 'syncing'}
                    onClick={() => void sync.syncNow()}
                    className={`${SECONDARY_BUTTON} whitespace-nowrap`}
                  >
                    <RefreshCw
                      size={12}
                      className={`mr-1 inline align-[-1.5px] ${status.phase === 'syncing' ? 'animate-spin' : ''}`}
                    />
                    立即同步
                  </button>
                </div>

                <p className="mt-3 flex items-center gap-1.5 border-t border-haze/60 pt-3 font-mono text-[10.5px] text-paper-faint">
                  <StatusIcon status={status} />
                  {caption}
                  {status.lastError && status.phase !== 'syncing' && (
                    <span className="min-w-0 truncate text-cinnabar-fg">
                      · {status.lastError.message}
                    </span>
                  )}
                </p>

                <div className="mt-3">
                  <CountTiles counts={localCounts} />
                </div>
              </Card>
            </div>
          </SettingsSection>

          {sync.conflicts.length > 0 && (
            <SettingsSection variant="plain" title="需要你决定">
              <div className="page-x">
                <div className="rounded-2xl border border-cinnabar/50 bg-cinnabar/10 p-4">
                  <div className="flex items-start gap-3">
                    <AlertTriangle
                      size={17}
                      strokeWidth={1.6}
                      className="mt-0.5 shrink-0 text-cinnabar-fg"
                    />
                    <div className="min-w-0 flex-1">
                      <p className="text-[13.5px] font-medium text-paper">
                        {sync.conflicts.length} 处改动在两台设备上不一致
                      </p>
                      <p className="mt-1 text-[11.5px] leading-relaxed text-paper-muted">
                        {conflictSummary.groups
                          .map(({ entityType, count }) => `${CONFLICT_ENTITY_LABEL[entityType]} ${count}`)
                          .join(' · ')}
                        ，可以按类批量处理，也可以逐项裁决；没决定的会一直保留。
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={openConflictSheet}
                      className={`${PRIMARY_BUTTON} shrink-0 whitespace-nowrap`}
                    >
                      去处理
                    </button>
                  </div>
                </div>
              </div>
            </SettingsSection>
          )}

          <SettingsSection variant="plain" title="WebDAV 配置">
            <div className="page-x">
              <Card>
                <ul className="divide-y divide-haze/60">
                  <li className="flex items-center gap-3 py-3 first:pt-0 last:pb-0">
                    <RefreshCw size={16} strokeWidth={1.6} className="shrink-0 text-paper-muted" />
                    <span className="min-w-0 flex-1">
                      <span className="block text-[13.5px] text-paper">修改配置</span>
                      <span className="mt-0.5 block text-[11px] leading-relaxed text-paper-faint">
                        换服务器或账号后会重新走首次同步决策；只改应用密码不影响已有同步进度。
                      </span>
                    </span>
                    <button
                      type="button"
                      onClick={() => setEditing(true)}
                      className={`${SECONDARY_BUTTON} shrink-0`}
                    >
                      修改
                    </button>
                  </li>
                  {snapshotAt && (
                    <li className="flex items-center gap-3 py-3 first:pt-0 last:pb-0">
                      <RotateCcw size={16} strokeWidth={1.6} className="shrink-0 text-paper-muted" />
                      <span className="min-w-0 flex-1">
                        <span className="block text-[13.5px] text-paper">恢复同步前配置</span>
                        <span className="mt-0.5 block font-mono text-[10px] text-paper-faint">
                          快照留于 {relativeTime(snapshotAt)}
                        </span>
                      </span>
                      <button
                        type="button"
                        onClick={() => setConfirmRollback(true)}
                        className={`${SECONDARY_BUTTON} shrink-0`}
                      >
                        恢复
                      </button>
                    </li>
                  )}
                  <li className="flex items-center gap-3 py-3 first:pt-0 last:pb-0">
                    <Unplug size={16} strokeWidth={1.6} className="shrink-0 text-paper-muted" />
                    <span className="min-w-0 flex-1">
                      <span className="block text-[13.5px] text-paper">断开连接</span>
                      <span className="mt-0.5 block text-[11px] leading-relaxed text-paper-faint">
                        只清掉这台设备的 WebDAV 配置并停止同步，本机订阅、配置与密钥都会留下，网盘里的同步文件也不删除。
                      </span>
                    </span>
                    <button
                      type="button"
                      onClick={() => setConfirmDisconnect(true)}
                      className={`${SECONDARY_BUTTON} shrink-0`}
                    >
                      断开
                    </button>
                  </li>
                </ul>
              </Card>
            </div>
          </SettingsSection>
        </>
      )}

      <ConflictResolutionSheet
        open={conflictSheetOpen}
        conflicts={sync.conflicts}
        onApply={(decisions, onProgress) => sync.resolveConflicts(decisions, onProgress)}
        onClose={() => setConflictSheetOpen(false)}
      />

      <ConfirmDialog
        open={confirmChoice !== null}
        title={confirmChoice === 'local' ? '以本机为准？' : '以网盘为准？'}
        message={
          confirmChoice === 'local'
            ? '这台设备的订阅、分类与配置会成为网盘同步文件的新基线，网盘多出的内容会被移除。已同步的其它设备下次同步时会跟随这份基线。'
            : '这台设备的订阅、分类与配置会整包换成网盘内容，本机的相应改动会被覆盖。正文缓存与阅读记录不受影响。'
        }
        confirmLabel={confirmChoice === 'local' ? '以本机为准' : '以网盘为准'}
        onConfirm={() => {
          const choice = confirmChoice
          setConfirmChoice(null)
          if (choice) void chooseFirstSync(choice)
        }}
        onCancel={() => setConfirmChoice(null)}
      />

      <ConfirmDialog
        open={confirmDisconnect}
        title="断开 WebDAV 同步？"
        message="只清掉这台设备的 WebDAV 配置并停止同步，本机订阅、配置与密钥都会留下，网盘里的同步文件也不删除。重新配置后可以继续同步。"
        confirmLabel="断开连接"
        onConfirm={() => {
          setConfirmDisconnect(false)
          void disconnect()
        }}
        onCancel={() => setConfirmDisconnect(false)}
      />

      <ConfirmDialog
        open={confirmRollback}
        title="恢复同步前配置？"
        message={`把同步范围内的配置整包退回到 ${
          snapshotAt ? relativeTime(snapshotAt) : ''
        }留下的快照，之后应用会重新加载。正文缓存与阅读记录不受影响。`}
        confirmLabel="恢复并重载"
        onConfirm={() => {
          setConfirmRollback(false)
          void rollback()
        }}
        onCancel={() => setConfirmRollback(false)}
      />
    </SettingsShell>
  )
}

function FirstSyncOption({
  icon: Icon,
  title,
  description,
  recommended,
  busy,
  disabled,
  onClick,
}: {
  icon: typeof GitMerge
  title: string
  description: string
  recommended: boolean
  busy: boolean
  disabled: boolean
  onClick: () => void
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      className={`flex w-full items-start gap-3 rounded-xl border p-3.5 text-left transition-colors disabled:opacity-50 ${
        recommended
          ? 'border-cinnabar/60 bg-cinnabar/10 hover:bg-cinnabar/15'
          : 'border-haze bg-ink hover:border-paper-faint'
      }`}
    >
      <span
        className={`mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border ${
          recommended ? 'border-cinnabar/50 bg-cinnabar/10' : 'border-haze bg-ink-raised'
        }`}
      >
        {busy ? (
          <LoaderCircle size={16} strokeWidth={1.8} className="animate-spin text-paper-muted" />
        ) : (
          <Icon
            size={16}
            strokeWidth={1.6}
            className={recommended ? 'text-cinnabar-fg' : 'text-paper-muted'}
          />
        )}
      </span>
      <span className="min-w-0">
        <span className="flex items-center gap-2">
          <span className="text-[13.5px] font-medium text-paper">{title}</span>
          {recommended && (
            <span className="rounded-full border border-cinnabar/50 bg-cinnabar/10 px-2 py-0.5 font-mono text-[9px] tracking-[0.1em] text-cinnabar-fg">
              推荐
            </span>
          )}
        </span>
        <span className="mt-1 block text-[11.5px] leading-relaxed text-paper-faint">
          {description}
        </span>
      </span>
    </button>
  )
}
