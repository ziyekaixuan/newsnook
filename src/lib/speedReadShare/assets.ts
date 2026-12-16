import { injectSpeedReadShareFonts } from './fontMirror'

let logoDataUrl: string | null = null
let warmupPromise: Promise<void> | null = null

function absoluteLogoPath(): string {
  const path = '/logo.png'
  if (typeof window === 'undefined') return path
  return new URL(path, window.location.origin).href
}

async function fetchLogoDataUrl(): Promise<string> {
  const response = await fetch('/logo.png')
  if (!response.ok) throw new Error('logo fetch failed: /logo.png')
  const blob = await response.blob()
  return await new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(reader.error ?? new Error('logo read failed'))
    reader.readAsDataURL(blob)
  })
}

/** 同步取 logo src：优先用已内联的 data URL，避免截图时重复拉取 */
export function getShareLogoSrc(_light: boolean): string {
  return logoDataUrl ?? absoluteLogoPath()
}

/** 面板打开或首次导出前预热：国内镜像字体 + logo 内联 */
export function warmupSpeedReadShareAssets(): Promise<void> {
  injectSpeedReadShareFonts()

  if (logoDataUrl) return Promise.resolve()
  if (!warmupPromise) {
    warmupPromise = fetchLogoDataUrl()
      .then((url) => {
        logoDataUrl = url
      })
      .catch(() => undefined)
      .finally(() => {
        warmupPromise = null
      })
  }
  return warmupPromise
}
