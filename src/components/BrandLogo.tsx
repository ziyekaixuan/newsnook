import { brandLogoSrc, type ResolvedTheme } from '../lib/theme'

interface Props {
  resolvedTheme?: ResolvedTheme
  size?: number
  className?: string
}

/** 统一渲染位图品牌标（public/logo.png，白底红 N），圆形裁切适配深浅 UI。 */
export function BrandLogo({ size = 36, className }: Props) {
  return (
    <img
      src={brandLogoSrc()}
      alt=""
      width={size}
      height={size}
      className={`rounded-full object-cover ${className ?? ''}`}
      draggable={false}
      data-brand-logo="bitmap"
    />
  )
}
