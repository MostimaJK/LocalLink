import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { build, preview } from 'vite'
import { chromium } from 'playwright-core'

const outDir = await mkdtemp(join(tmpdir(), 'locallink-renderer-frame-'))
let browser
let server
try {
  await build({
    build: { outDir, emptyOutDir: false, rollupOptions: { input: resolve('tests/fixtures/shell-frame.html') } },
  })
  server = await preview({ build: { outDir }, preview: { host: '127.0.0.1', port: 0 } })
  const { port } = server.httpServer.address()
  browser = await chromium.launch({ channel: process.env.LOCALLINK_BROWSER ?? 'msedge' })
  const page = await browser.newPage({ viewport: { width: 1040, height: 720 } })
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  page.on('response', response => {
    if (!response.ok()) errors.push(`${response.status()} ${response.url()}`)
  })
  await page.addInitScript(() => {
    window.actions = []
    window.orbitAPI = {
      platform: 'win32',
      getAppVersion: () => '1.2.3',
      dbGetSetting: key => ({ settings: { theme: 'light' }, 'locallink.language': 'zh-Hans' })[key],
      send: (event, action) => window.actions.push([event, action]),
    }
  })
  await page.goto(`http://127.0.0.1:${port}/tests/fixtures/shell-frame.html`)
  await page.locator('#btn-minimize svg').waitFor()
  await page.locator('#panel-right #test-conversation').waitFor({ state: 'attached' })
  assert.equal(await page.locator('html').getAttribute('lang'), 'zh-Hans')
  assert.equal(await page.locator('html').getAttribute('data-theme'), 'light')
  assert.equal(await page.locator('#app-layout').evaluate(node => getComputedStyle(node).gridTemplateColumns), '64px 260px 716px')
  assert.equal(await page.locator('#app-skeleton').isVisible(), false)
  assert.equal(await page.locator('#left-sidebar-container #test-navigation').count(), 1)
  assert.equal(await page.locator('#middle-sidebar-container #test-devices').count(), 1)
  assert.equal(await page.locator('#redesign-css').evaluate(node => node.disabled), true)
  await page.evaluate(() => document.dispatchEvent(new Event('test-redesign')))
  assert.equal(await page.locator('#redesign-css').evaluate(node => node.disabled), false)
  assert.equal(await page.locator('html').getAttribute('data-theme'), 'dark')
  await page.locator('#btn-minimize').click()
  await page.locator('#btn-maximize').click()
  await page.locator('#btn-close').click()
  assert.deepEqual(await page.evaluate(() => window.actions), [
    ['window-controls', 'minimize'], ['window-controls', 'maximize'], ['window-controls', 'close'],
  ])
  assert.deepEqual(errors, [])
  console.log('Original LocalLink frame, stylesheet order, Vue outlets and Electron window controls passed')
} finally {
  await browser?.close()
  await server?.close()
  await rm(outDir, { recursive: true, force: true })
}
