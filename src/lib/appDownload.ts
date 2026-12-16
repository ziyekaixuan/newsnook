/** Web 公开下载入口直达 fork 的 GitHub Releases 最新版。 */
export const ANDROID_APP_DOWNLOAD_URL =
  'https://github.com/ziyekaixuan/newsnook/releases/latest'

/** 原生 App 不展示下载自身的提示；桌面与手机浏览器都属于 Web。 */
export function shouldShowWebAppDownloadBanner(isNativePlatform: boolean): boolean {
  return !isNativePlatform
}
