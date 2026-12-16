/**
 * Build Android launcher icon masters + legacy mipmap PNGs from the bitmap source.
 *
 * Source of truth: assets/android-icon/original_final_icon.png
 * (white background, red N with grey lines; content is extracted by
 * keying out near-white pixels and placed inside the adaptive-icon
 * safe zone). Outputs:
 * - assets/android-icon/ic_launcher_{background,foreground,monochrome,composite}.png (1080)
 * - android/.../res/drawable-nodpi/ic_launcher_{background,foreground,monochrome}.png (432)
 * - android/.../res/mipmap-<density>/ic_launcher{,_round}.png (API < 26)
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import sharp from 'sharp'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const projectRoot = path.resolve(__dirname, '..')
const resRoot = path.join(projectRoot, 'android/app/src/main/res')
const iconDir = path.join(projectRoot, 'assets/android-icon')
const sourcePath = path.join(iconDir, 'original_final_icon.png')

const CANVAS = 1080
/** Content width on the 1080 canvas; keeps ink corners inside the 66% safe circle. */
const CONTENT_WIDTH = 560

const DENSITIES = [
  { folder: 'mipmap-ldpi', size: 36 },
  { folder: 'mipmap-mdpi', size: 48 },
  { folder: 'mipmap-hdpi', size: 72 },
  { folder: 'mipmap-xhdpi', size: 96 },
  { folder: 'mipmap-xxhdpi', size: 144 },
  { folder: 'mipmap-xxxhdpi', size: 192 },
]

/** Crop to non-white content (min channel < 235), padded by 2px. */
async function extractContent() {
  const { data, info } = await sharp(sourcePath)
    .flatten({ background: '#ffffff' })
    .raw()
    .toBuffer({ resolveWithObject: true })
  let minX = info.width
  let minY = info.height
  let maxX = -1
  let maxY = -1
  for (let y = 0; y < info.height; y++) {
    for (let x = 0; x < info.width; x++) {
      const i = (y * info.width + x) * info.channels
      if (Math.min(data[i], data[i + 1], data[i + 2]) < 235) {
        if (x < minX) minX = x
        if (x > maxX) maxX = x
        if (y < minY) minY = y
        if (y > maxY) maxY = y
      }
    }
  }
  if (maxX < 0) throw new Error(`No non-white content in ${sourcePath}`)
  const left = Math.max(0, minX - 2)
  const top = Math.max(0, minY - 2)
  const width = Math.min(info.width, maxX + 3) - left
  const height = Math.min(info.height, maxY + 3) - top
  return sharp(sourcePath)
    .flatten({ background: '#ffffff' })
    .extract({ left, top, width, height })
    .raw()
    .toBuffer({ resolveWithObject: true })
}

/**
 * Foreground: original colours, near-white keyed to transparent
 * (alpha ramps 242 -> 250 on the min channel so JPEG halo disappears).
 * Monochrome: black silhouette whose alpha follows non-white strength,
 * so the white N stays a hole and grey lines stay lighter.
 */
function keyedLayers({ data, info }) {
  const foreground = Buffer.alloc(info.width * info.height * 4)
  const monochrome = Buffer.alloc(info.width * info.height * 4)
  for (let p = 0; p < info.width * info.height; p++) {
    const i = p * info.channels
    const o = p * 4
    const min = Math.min(data[i], data[i + 1], data[i + 2])
    foreground[o] = data[i]
    foreground[o + 1] = data[i + 1]
    foreground[o + 2] = data[i + 2]
    const fgAlpha = Math.min(1, Math.max(0, (250 - min) / 8))
    foreground[o + 3] = fgAlpha < 0.12 ? 0 : Math.round(fgAlpha * 255)
    const monoAlpha = Math.min(1, Math.max(0, (250 - min) / 60))
    monochrome[o + 3] = monoAlpha < 0.12 ? 0 : Math.round(monoAlpha * 255)
  }
  const raw = { width: info.width, height: info.height, channels: 4 }
  return {
    foreground: sharp(foreground, { raw }).png().toBuffer(),
    monochrome: sharp(monochrome, { raw }).png().toBuffer(),
  }
}

async function placeOnCanvas(layerPng) {
  const scaled = await sharp(layerPng).resize(CONTENT_WIDTH).png().toBuffer()
  const meta = await sharp(scaled).metadata()
  return sharp({
    create: {
      width: CANVAS,
      height: CANVAS,
      channels: 4,
      background: { r: 0, g: 0, b: 0, alpha: 0 },
    },
  })
    .composite([
      {
        input: scaled,
        left: Math.round((CANVAS - meta.width) / 2),
        top: Math.round((CANVAS - meta.height) / 2),
      },
    ])
    .png()
    .toBuffer()
}

async function composeIcon(composite, size, round) {
  let composed = composite
  if (round) {
    const mask = Buffer.from(
      `<svg xmlns="http://www.w3.org/2000/svg" width="${CANVAS}" height="${CANVAS}">` +
        `<circle cx="${CANVAS / 2}" cy="${CANVAS / 2}" r="${CANVAS / 2}" fill="#fff"/></svg>`,
    )
    composed = await sharp(composed)
      .ensureAlpha()
      .composite([{ input: mask, blend: 'dest-in', top: 0, left: 0 }])
      .png()
      .toBuffer()
  }
  return sharp(composed).resize(size, size).png().toBuffer()
}

async function main() {
  if (!fs.existsSync(sourcePath)) throw new Error(`Missing icon source: ${sourcePath}`)
  const content = await extractContent()
  const layers = keyedLayers(content)
  const background = await sharp({
    create: { width: CANVAS, height: CANVAS, channels: 3, background: '#ffffff' },
  })
    .png()
    .toBuffer()
  const foreground = await placeOnCanvas(await layers.foreground)
  const monochrome = await placeOnCanvas(await layers.monochrome)
  const composite = await sharp(background)
    .composite([{ input: foreground, top: 0, left: 0 }])
    .png()
    .toBuffer()

  const masters = {
    'ic_launcher_background.png': background,
    'ic_launcher_foreground.png': foreground,
    'ic_launcher_monochrome.png': monochrome,
    'ic_launcher_composite.png': composite,
  }
  for (const [name, buffer] of Object.entries(masters)) {
    await fs.promises.writeFile(path.join(iconDir, name), buffer)
    console.log(`wrote assets/android-icon/${name}`)
  }

  const nodpiDir = path.join(resRoot, 'drawable-nodpi')
  fs.mkdirSync(nodpiDir, { recursive: true })
  for (const name of [
    'ic_launcher_background.png',
    'ic_launcher_foreground.png',
    'ic_launcher_monochrome.png',
  ]) {
    await sharp(masters[name]).resize(432, 432).png().toFile(path.join(nodpiDir, name))
    console.log(`wrote drawable-nodpi/${name} 432x432`)
  }

  for (const { folder, size } of DENSITIES) {
    const dir = path.join(resRoot, folder)
    fs.mkdirSync(dir, { recursive: true })
    await fs.promises.writeFile(
      path.join(dir, 'ic_launcher.png'),
      await composeIcon(composite, size, false),
    )
    await fs.promises.writeFile(
      path.join(dir, 'ic_launcher_round.png'),
      await composeIcon(composite, size, true),
    )
    console.log(`wrote ${folder} ${size}x${size}`)
  }
}

await main()
