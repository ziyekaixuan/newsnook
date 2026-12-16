import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'

// Bitmap brand mark: public/logo.png + favicon.png, no legacy SVG logos.
for (const name of ['logo.png', 'favicon.png']) {
  assert.ok(existsSync(new URL(`../public/${name}`, import.meta.url)), `public/${name} must exist`)
}
for (const name of ['logo-dark.svg', 'logo-light.svg', 'favicon.svg']) {
  assert.ok(!existsSync(new URL(`../public/${name}`, import.meta.url)), `public/${name} must be removed`)
}

// Native splash icon is a bitmap in drawable-nodpi; the vector is gone.
assert.ok(
  existsSync(new URL('../android/app/src/main/res/drawable-nodpi/splash_logo.png', import.meta.url)),
  'Android splash bitmap must exist',
)
assert.ok(
  !existsSync(new URL('../android/app/src/main/res/drawable/splash_logo.xml', import.meta.url)),
  'Legacy vector splash_logo.xml must be removed',
)

// Adaptive icon layers + masters exist.
for (const name of ['ic_launcher_background.png', 'ic_launcher_foreground.png', 'ic_launcher_monochrome.png']) {
  assert.ok(existsSync(new URL(`../assets/android-icon/${name}`, import.meta.url)), `master ${name}`)
  assert.ok(
    existsSync(new URL(`../android/app/src/main/res/drawable-nodpi/${name}`, import.meta.url)),
    `drawable-nodpi ${name}`,
  )
}
const colors = readFileSync(new URL('../android/app/src/main/res/values/colors.xml', import.meta.url), 'utf8')
assert.match(colors, /ic_launcher_background">#FFFFFF</)

const manifest = readFileSync(new URL('../android/app/src/main/AndroidManifest.xml', import.meta.url), 'utf8')
assert.match(manifest, /android:theme="@style\/AppTheme\.NoActionBarLaunch"/)
for (const location of ['values', 'values-night']) {
  const styles = readFileSync(new URL(`../android/app/src/main/res/${location}/styles.xml`, import.meta.url), 'utf8')
  const launchTheme = styles.match(/<style name="AppTheme\.NoActionBarLaunch"[^>]*>([\s\S]*?)<\/style>/)?.[1]
  assert.ok(launchTheme, `${location} needs a launch theme`)
  for (const item of ['android:background', 'android:windowBackground', 'android:colorBackground', 'windowSplashScreenBackground', 'windowSplashScreenIconBackgroundColor']) {
    assert.ok(launchTheme.includes(`<item name="${item}">@android:color/white</item>`), `${location}: ${item} must be pure white`)
  }
  assert.match(launchTheme, /<item name="windowSplashScreenAnimatedIcon">@drawable\/splash_logo<\/item>/)
  assert.match(launchTheme, /<item name="android:windowLightStatusBar">true<\/item>/)
  assert.match(launchTheme, /<item name="android:windowLightNavigationBar">true<\/item>/)
}
const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8')
assert.match(html, /<link rel="icon" type="image\/png" href="\/favicon\.png" \/>/)
const shell = html.match(/<style>([\s\S]*?)<\/style>/)?.[1]
assert.ok(shell, 'The WebView document must have a boot placeholder')
assert.match(shell, /#boot-splash\s*\{[^}]*background: #fff;/s, 'The WebView placeholder should stay white until the real UI paints')
assert.match(shell, /html\[data-boot='splash'\],[\s\S]*?background: #fff;/)
assert.match(html, /<meta name="theme-color" content="#FFFFFF" \/>/, 'Initial theme color should match white native splash')
console.log('Android splash: bitmap logo and uniform white launch background: OK')
