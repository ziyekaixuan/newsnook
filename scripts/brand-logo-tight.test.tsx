import assert from 'node:assert/strict'
import { parseHTML } from 'linkedom'
import React, { act } from 'react'

const { window } = parseHTML('<html><body><div id="root"></div></body></html>')
Object.assign(globalThis, {
  window,
  document: window.document,
  Node: window.Node,
  Element: window.Element,
  HTMLElement: window.HTMLElement,
  React,
  IS_REACT_ACT_ENVIRONMENT: true,
})

const { createRoot } = await import('react-dom/client')
const { BrandLogo } = await import('../src/components/BrandLogo')
const root = createRoot(document.getElementById('root')!)
const container = document.getElementById('root')!

// 位图品牌标：深浅主题统一渲染 public/logo.png，圆形裁切
for (const resolvedTheme of ['light', 'dark'] as const) {
  await act(async () => {
    root.render(<BrandLogo size={32} resolvedTheme={resolvedTheme} />)
  })
  const img = container.querySelector('img[data-brand-logo="bitmap"]')
  assert.ok(img, `${resolvedTheme} 主题下应渲染位图 BrandLogo`)
  assert.equal(img.getAttribute('src'), '/logo.png')
  assert.equal(img.getAttribute('width'), '32')
  assert.equal(img.getAttribute('height'), '32')
  assert.ok(img.className.includes('rounded-full'), '位图 logo 应圆形裁切')
  assert.ok(img.className.includes('object-cover'))
  assert.equal(container.querySelector('svg'), null, '不应再渲染旧 SVG tight 分支')
}

console.log('brand-logo bitmap: ok')
