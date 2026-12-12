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
    const assertQuery = query => {
      if (query !== 'fixture.zip') throw new Error('unexpected history query')
    }
    const near = { userId: 'localsend:desktop', username: 'Nearby PC', ip: '192.168.1.2', deviceType: 'desktop',
      nearby: true, localLinkClient: true, trust: {}, metadata: {} }
    const offline = { userId: 'localsend:offline', username: 'Offline laptop', ip: '', deviceType: 'laptop',
      nearby: false, localLinkClient: false, trust: {}, metadata: { favorite: true } }
    const share = { roomId: 'room1', members: [{ number: 7, platform: 'Browser' }], pairedCount: 1, messages: [] }
    const snapshot = { peers: [near], devices: [near, offline], port: 53317, shareAddresses: ['192.168.1.10'], share }
    window.orbitAPI = {
      platform: 'win32',
      getAppVersion: () => '1.2.3',
      dbGetSetting: key => ({ settings: { theme: 'light' }, 'locallink.language': 'zh-Hans' })[key],
      send: (event, action) => window.actions.push([event, action]),
      previewCall: async (command, args) => {
        switch (command) {
          case 'snapshot':
          case 'rediscover':
            return snapshot
          case 'search_device_files':
            assertQuery(args.query)
            return ['localsend:offline']
          case 'discover':
            if (args.address !== '192.168.1.2') throw new Error('unexpected connect address')
            return { ...snapshot, discoveredPeerId: near.userId }
          case 'edit_device': {
            const entry = snapshot.devices.find(device => device.userId === args.peerId)
            if (!entry) throw new Error('unknown test device')
            const { deviceType, ...patch } = args.patch
            entry.metadata = { ...entry.metadata, ...patch, ...(deviceType ? { type: deviceType } : {}) }
            return entry.metadata
          }
          default:
            throw new Error('unexpected command: ' + command)
        }
      },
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
  const device = id => page.locator(`#friends-list-container [data-id="localsend:${id}"]`)
  assert.equal(await device('desktop').count(), 1)
  assert.equal(await device('offline').count(), 0)
  await page.getByRole('button', { name: /扫码共享群/ }).first().click()
  assert.equal(await page.locator('#test-conversation').textContent(), 'web-room:room1')
  await page.locator('[data-device-scope=favorites]').click()
  assert.equal(await device('offline').count(), 1)
  assert.equal(await page.locator('.ll-group-members').count(), 0)
  await page.locator('[data-device-scope=history]').click()
  await page.locator('.search-input').fill('fixture.zip')
  await device('offline').waitFor()
  assert.equal(await device('desktop').count(), 0)
  await page.locator('.search-input').clear()
  await device('desktop').click({ button: 'right' })
  await page.locator('#device-alias').fill('工作台')
  await page.locator('#device-type').selectOption('laptop')
  await page.locator('#ll-device-details button[type=submit]').click()
  await device('desktop').getByText('工作台').waitFor()
  await page.locator('[data-favorite-id="localsend:desktop"]').click()
  await page.waitForFunction(() => document.querySelector('[data-favorite-id="localsend:desktop"]').getAttribute('aria-pressed') === 'true')
  await page.locator('#btn-add-friend').click()
  await page.locator('#ll-device-address').fill('192.168.1.2')
  await page.locator('#ll-connect-submit').click()
  await page.waitForFunction(() => document.querySelector('#test-conversation').textContent === 'localsend:desktop')
  await page.locator('[data-device-refresh]').click()
  await page.getByText(/持续更新/).waitFor()
  await page.locator('#btn-toggle-sidebar').click()
  assert.equal(await page.locator('#app-layout.sidebar-collapsed').count(), 1)
  await page.locator('#test-navigation').click()
  assert.equal(await page.locator('#app-layout.sidebar-collapsed').count(), 0)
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
  console.log('Original frame, device scopes, search, metadata edits, discovery and browser room selection passed')
} finally {
  await browser?.close()
  await server?.close()
  await rm(outDir, { recursive: true, force: true })
}
