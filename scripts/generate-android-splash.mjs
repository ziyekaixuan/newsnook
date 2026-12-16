#!/usr/bin/env node
/** Generate the native Android 12+ launch mark (bitmap) from the icon masters.
 * The system masks the 288dp drawable to a 192dp safe circle; the composite
 * master already keeps its ink inside that circle on a white background.
 * Run via `npm run android:splash` or automatically through `npm run android:sync`.
 */
import { existsSync, mkdirSync, unlinkSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import sharp from 'sharp'

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const source = join(projectRoot, 'assets/android-icon/ic_launcher_composite.png')
const outDir = join(projectRoot, 'android/app/src/main/res/drawable-nodpi')
const output = join(outDir, 'splash_logo.png')
const legacyVector = join(projectRoot, 'android/app/src/main/res/drawable/splash_logo.xml')

if (!existsSync(source)) {
  throw new Error('Missing assets/android-icon/ic_launcher_composite.png; run npm run assets:icons first')
}
mkdirSync(outDir, { recursive: true })
await sharp(source).flatten({ background: '#ffffff' }).resize(864, 864).png().toFile(output)
if (existsSync(legacyVector)) unlinkSync(legacyVector)
console.log('Android splash generated from ic_launcher_composite.png (bitmap, white background)')
