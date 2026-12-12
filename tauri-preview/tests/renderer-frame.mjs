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
    const received = 'localsend:desktop'
    const history = Array.from({ length: 101 }, (_, i) => ({
      id: `file-${i}`, name: `File ${i}.txt`, peerId: received, direction: 'incoming', status: 'received',
      size: 33, startedAt: 1_780_000_000_000 + (101 - i) * 1_000, path: `C:/Received/File ${i}.txt`,
    }))
    const offers = [{ id: 'offer1', kind: 'receive', alias: near.username, peerId: received,
      total: 5, freeBytes: 900, mayRemember: true, files: [{ name: 'proposal.txt', size: 5 }] }]
    const snapshot = { peers: [near], devices: [near, offline], port: 53317, shareAddresses: ['192.168.1.10'], share,
      offers, transfers: history.slice(0, 5) }
    window.transferCalls = []
    const centerItems = [
      { id: 'running', name: 'still-sending.zip', peerId: received, direction: 'outgoing', status: 'transferring', size: 9, bytes: 3 },
      { id: 'failed', name: 'retry.zip', peerId: received, direction: 'outgoing', status: 'failed' },
      { id: 'preview', name: 'photo.png', peerId: received, direction: 'incoming', status: 'received', path: 'C:/Received/photo.png' },
      { id: 'browser', name: 'browser.txt', peerId: 'web:browser', direction: 'incoming', status: 'received', path: 'C:/Received/browser.txt' },
    ]
    window.centerCalls = []
    window.orbitAPI = {
      platform: 'win32',
      getAppVersion: () => '1.2.3',
      dbGetSetting: key => ({ settings: { theme: 'light' }, 'locallink.language': 'zh-Hans' })[key],
      send: (event, action) => window.actions.push([event, action]),
      onFilesDropped: listener => {
        window.droppedFiles = listener
        return () => { delete window.droppedFiles }
      },
      previewCall: async (command, args) => {
        switch (command) {
          case 'conversation_records': {
            const rows = args.peerId === received ? history.filter(entry => entry.name.toLowerCase().includes(args.query.toLowerCase())) : []
            return { records: rows.slice(args.offset, args.offset + 100), more: rows.length > args.offset + 100 }
          }
          case 'transfer_rows': {
            const f = args.filters
            window.centerCalls.push(['filter', f])
            const rows = centerItems.filter(row => (!f.statuses || f.statuses.includes(row.status))
              && (!f.peerId || row.peerId === f.peerId) && (!f.direction || row.direction === f.direction)
              && (!f.kind || (f.kind === 'image' && row.name.endsWith('.png')))
              && (!f.filesOnly || row.path || row.fileRemoved))
            return { records: rows, more: false }
          }
          case 'retry':
          case 'cancel':
            window.centerCalls.push([command, args])
            return true
          case 'preview_transfer_file':
            return 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jfukAAAAASUVORK5CYII='
          case 'recycle_received_files':
            window.centerCalls.push([command, args])
            for (const row of centerItems.filter(row => args.ids.includes(row.id))) {
              row.path = null
              row.fileRemoved = true
            }
            return { count: args.ids.length, errors: [] }
          case 'remove_transfer_record': {
            window.centerCalls.push([command, args])
            const index = centerItems.findIndex(row => row.id === args.id)
            if (index >= 0) centerItems.splice(index, 1)
            return
          }
          case 'decide':
            snapshot.offers = offers.filter(offer => offer.id !== args.id)
            window.transferCalls.push([command, args])
            return
          case 'pick_files':
            return ['C:/fixture/manual.txt']
          case 'pick_folder':
            return ['C:/fixture/folder']
          case 'send_text':
          case 'send_files':
          case 'open_transfer_file':
            window.transferCalls.push([command, args])
            return 'job1'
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
  await page.locator('[data-transfer-id=file-0]').waitFor()
  await page.locator('.ll-timeline [data-offer-id=offer1] input[type=checkbox]').check()
  await page.locator('.ll-receipt-accept').click()
  await page.locator('[data-offer-id=offer1]').waitFor({ state: 'detached' })
  const timeline = page.locator('.ll-timeline')
  await timeline.evaluate(node => { node.scrollTop = 187 })
  await page.waitForFunction(() => document.querySelector('.ll-timeline').scrollTop === 187)
  const input = page.locator('#ll-message-input')
  await input.fill('仍在编辑')
  await device('offline').click()
  await page.getByText(/设备离线/).waitFor()
  await page.waitForFunction(() => document.querySelector('#ll-message-input').value === '')
  await device('desktop').click()
  await page.waitForFunction(() => document.querySelector('#ll-message-input').value === '仍在编辑')
  await page.waitForFunction(() => document.querySelector('.ll-timeline').scrollTop === 187)
  await input.press('Enter')
  await page.waitForFunction(() => document.querySelector('#ll-message-input').value === '')
  await page.locator('#localsend-send').click()
  await page.locator('#ll-send-folder').click()
  await page.evaluate(() => window.droppedFiles(['C:/fixture/dropped.txt']))
  await page.getByText('dropped.txt').waitFor()
  await page.locator('.ll-composer .ll-file-main .ll-send').click()
  await page.getByText('dropped.txt').waitFor({ state: 'detached' })
  await page.getByRole('button', { name: '加载更早记录' }).click()
  await page.locator('[data-transfer-id=file-100]').waitFor()
  assert.equal(await page.locator('[data-transfer-id=file-0]').count(), 0)
  await page.getByRole('button', { name: '较新记录' }).click()
  await page.locator('[data-transfer-id=file-0]').getByRole('button', { name: '在文件夹中显示' }).click()
  assert.deepEqual(await page.evaluate(() => window.transferCalls), [
    ['decide', { id: 'offer1', accept: true, remember: true }],
    ['send_text', { peerId: 'localsend:desktop', text: '仍在编辑' }],
    ['send_files', { peerId: 'localsend:desktop', paths: ['C:/fixture/manual.txt'] }],
    ['send_files', { peerId: 'localsend:desktop', paths: ['C:/fixture/folder'] }],
    ['send_files', { peerId: 'localsend:desktop', paths: ['C:/fixture/dropped.txt'] }],
    ['open_transfer_file', { id: 'file-0', reveal: true }],
  ])
  await page.locator('#test-tasks').click()
  const running = page.locator('[data-record-id=running]')
  await running.locator('progress').waitFor()
  assert.equal(await running.locator('progress').getAttribute('value'), '3')
  await running.getByRole('button', { name: '取消' }).click()
  await page.locator('#ll-center-filter').selectOption('failed')
  await page.locator('[data-record-id=failed]').getByRole('button', { name: '重试' }).click()
  await page.locator('#test-received').click()
  const photo = page.locator('[data-record-id=preview]')
  await photo.waitFor()
  await page.locator('#ll-center-filter').selectOption('image')
  await page.locator('[data-record-id=browser]').waitFor({ state: 'detached' })
  await photo.getByRole('button', { name: '预览' }).click()
  await photo.locator('img').waitFor()
  await page.locator('#ll-multi').click()
  await photo.getByRole('checkbox').check()
  await page.locator('#ll-center-clean').click()
  await photo.getByText('文件已清理').waitFor()
  assert.equal(await photo.getByRole('button', { name: '打开', exact: true }).count(), 0)
  await page.locator('#ll-center-filter').selectOption('')
  await page.locator('[data-record-id=browser]').getByRole('button', { name: '查看记录' }).click()
  await page.locator('.ll-center[data-mode=history]').waitFor()
  await page.locator('[data-record-id=browser]').getByRole('button', { name: '移除记录' }).click()
  await page.locator('[data-record-id=browser]').waitFor({ state: 'detached' })
  assert.deepEqual(await page.evaluate(() => window.centerCalls.filter(([command]) => command !== 'filter')), [
    ['cancel', { id: 'running' }], ['retry', { id: 'failed' }],
    ['recycle_received_files', { ids: ['preview'] }], ['remove_transfer_record', { id: 'browser' }],
  ])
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
  console.log('Original frame, device workflow, transfer-center filters, preview, selected cleanup and record removal passed')
} finally {
  await browser?.close()
  await server?.close()
  await rm(outDir, { recursive: true, force: true })
}
