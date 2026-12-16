/**
 * Web brand bitmaps from the Android icon source
 * (assets/android-icon/original_final_icon.png, white bg / red N):
 * - public/logo.png    512px, in-app BrandLogo + share cards
 * - public/favicon.png 256px, browser tab / apple-touch-icon
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import sharp from 'sharp'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const projectRoot = path.resolve(__dirname, '..')
const sourcePath = path.join(projectRoot, 'assets/android-icon/original_final_icon.png')
const publicDir = path.join(projectRoot, 'public')

if (!fs.existsSync(sourcePath)) throw new Error(`Missing icon source: ${sourcePath}`)

for (const [name, size] of [['logo.png', 512], ['favicon.png', 256]]) {
  const dest = path.join(publicDir, name)
  await sharp(sourcePath)
    .flatten({ background: '#ffffff' })
    .resize(size, size, { fit: 'cover' })
    .png()
    .toFile(dest)
  console.log(`wrote public/${name} ${size}x${size} (${fs.statSync(dest).size} bytes)`)
}
