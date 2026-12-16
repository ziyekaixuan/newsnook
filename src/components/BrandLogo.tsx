import { brandLogoSrc, type ResolvedTheme } from '../lib/theme'

interface Props {
  resolvedTheme?: ResolvedTheme
  size?: number
  className?: string
}

/** 统一渲染位图品牌标（public/logo.png，透明底红 N 标记，无底色无裁切）。size 为显示宽度，高度按标记比例自适应。 */
export function BrandLogo({ size = 36, className }: Props) {
  return (
    <img
      src={brandLogoSrc()}
      alt=""
      width={size}
      className={`h-auto object-contain ${className ?? ''}`}
      draggable={false}
      data-brand-logo="bitmap"
    />
  )
}
