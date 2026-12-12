import assert from 'node:assert/strict'
import { execFile, execFileSync, spawn } from 'node:child_process'
import { randomBytes, randomUUID } from 'node:crypto'
import { createRequire } from 'node:module'
import { mkdir, mkdtemp, readdir, readFile, rm, unlink, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { chromium } from 'playwright-core'

const executable = process.argv[2]
if (!executable) throw new Error('Pass the path to the preview EXE')
// Enable the preference-changing checks only for a build with an isolated Tauri app ID.
const verifyLifecycle = process.argv.includes('--verify-lifecycle')
const verifyInboxBridge = process.argv.includes('--verify-inbox-bridge')
const verifyInbox = verifyInboxBridge || process.argv.includes('--verify-inbox')
const verifyMedia = verifyInbox || process.argv.includes('--verify-media')
const profile = await mkdtemp(path.join(tmpdir(), 'locallink-webview-smoke-'))
const reserver = createServer()
await new Promise(resolve => reserver.listen(0, '127.0.0.1', resolve))
const { port } = reserver.address()
await new Promise(resolve => reserver.close(resolve))
const start = performance.now()
const app = spawn(path.resolve(executable), [], {
  env: {
    ...process.env,
    WEBVIEW2_USER_DATA_FOLDER: profile,
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: '--remote-debugging-port=' + port,
  },
  stdio: 'ignore',
  windowsHide: true,
})
const require = createRequire(import.meta.url)
const { LocalSend } = require('../../desktop/src/js/network/localsend')
const selfsigned = require('../sidecar/node_modules/selfsigned')
const fixture = path.join(profile, 'transfer-fixture')
let browser
let transport
let received
try {
  const endpoint = 'http://127.0.0.1:' + port
  for (let attempt = 0; attempt < 240; attempt++) {
    assert.equal(app.exitCode, null, 'preview EXE exited during startup')
    const ready = await fetch(endpoint + '/json/version').catch(() => null)
    if (ready?.ok) {
      browser = await chromium.connectOverCDP(endpoint)
      break
    }
    await delay(250)
  }
  assert.ok(browser, 'the packaged WebView did not start')
  const pages = browser.contexts()[0]
  const page = pages.pages()[0] || await pages.waitForEvent('page', { timeout: 10000 })
  await page.locator('#home-connect-device').waitFor({ timeout: 20000 })
  await page.locator('#btn-nav-settings').click()
  const receiveDirectory = page.locator('#ll-receive-path')
  await receiveDirectory.waitFor()
  const destination = await receiveDirectory.inputValue()
  assert.ok(destination, 'the Windows receive directory is visible in Settings')
  if (verifyLifecycle) {
    await page.locator('#ll-login-start:enabled').waitFor()
    const background = page.locator('#ll-run-in-background')
    assert.equal(await background.isChecked(), false, 'use a fresh, isolated integration profile')
    assert.equal(await page.locator('#ll-transfer-notifications').isChecked(), true)
  }
  if (process.argv.includes('--verify-controls')) {
    const dialog = page.locator('#settings-overlay')
    const language = dialog.getByRole('combobox', { name: 'Language' })
    assert.equal(await language.evaluate(e => getComputedStyle(e).appearance), 'base-select')
    await language.click()
    assert(await language.evaluate(e => e.matches(':open')))
    await page.keyboard.press('Escape')
    assert(await dialog.isVisible())
    assert(!await language.evaluate(e => e.matches(':open')))
    await dialog.locator('[data-tab=appearance]').click()
    await page.waitForFunction(() => parseFloat(document.querySelector('.settings-tabs').style.getPropertyValue('--nav-y')) > 0)
    await dialog.locator('[data-tab=account]').click()
    const gap = await dialog.locator('#ll-run-in-background').evaluate(e => {
      const row = e.closest('label')
      return row.nextElementSibling.getBoundingClientRect().top - row.getBoundingClientRect().bottom
    })
    assert(gap >= 10)
    console.log('Settings dropdown, Escape, sliding tabs and row gap passed')
  }
  await page.locator('#btn-close-settings').click()
  const readyMs = Math.round(performance.now() - start)

  await mkdir(fixture, { recursive: true })
  const certificate = await selfsigned.generate([{ name: 'commonName', value: 'LocalLink smoke' }], { keySize: 2048, algorithm: 'sha256' })
  await writeFile(path.join(fixture, 'locallink-tls.json'), JSON.stringify({ private: certificate.private, cert: certificate.cert }))
  transport = new LocalSend({
    dataDir: fixture, receiveDir: path.join(fixture, 'received'),
    port: 0, discovery: false, alias: () => 'Smoke peer', accept: async () => true,
    ...(verifyInboxBridge ? { pair: async () => true } : {}),
  })
  await transport.start()
  await page.locator('#home-connect-device').click()
  await page.locator('#ll-device-address').fill('127.0.0.1:' + transport.port)
  await page.locator('#ll-connect-submit').click()
  await page.getByRole('button', { name: /Smoke peer/ }).waitFor()
  const target = [...transport.peers.values()][0]
  assert.ok(target, 'packaged app registered with the existing LocalSend peer')

  const bytes = verifyMedia
    ? Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=', 'base64')
    : randomBytes(128 * 1024 + 3)
  const filename = 'locallink-smoke-' + randomUUID() + (verifyMedia ? '.png' : '.bin')
  const file = path.join(fixture, filename)
  await writeFile(file, bytes)
  const sending = transport.send(target.id, file)
  sending.catch(() => {})
  await page.getByRole('button', { name: 'Accept', exact: true }).click()
  await sending
  received = path.join(destination, filename)
  assert.deepEqual(await readFile(received), bytes)
  if (verifyLifecycle) {
    const toast = page.locator('#toast-container .ll-transfer-toast', { hasText: filename })
    await toast.waitFor({ timeout: 4000 })
    await toast.getByRole('button', { name: 'Dismiss notification' }).click()
    await toast.waitFor({ state: 'detached' })
  }
  if (verifyMedia) {
    await page.getByRole('button', { name: /Smoke peer/ }).click()
    const imageCard = page.locator('.ll-transfer').filter({ hasText: filename })
    await imageCard.getByRole('button', { name: 'Copy image' }).waitFor()
    await imageCard.locator('img.ll-image-preview').waitFor({ timeout: 10000 })
    if (verifyInbox) {
      const config = await page.evaluate(() => window.__TAURI_INTERNALS__.invoke('inbox_mcp_config'))
      const launch = config.mcpServers['locallink-inbox']
      assert.equal(path.resolve(launch.command), path.resolve(executable))
      assert.equal(launch.args[0], '--mcp-inbox')
      const mcp = (method, params) => JSON.parse(execFileSync(launch.command, launch.args, {
        input: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) + '\n',
        encoding: 'utf8', timeout: 8000, windowsHide: true,
      })).result
      const callMcp = (name, args = {}) => mcp('tools/call', { name, arguments: args })
      const listInbox = () => JSON.parse(callMcp('list_received_items', { kind: 'file' }).content[0].text)
      assert.equal(mcp('initialize').serverInfo.name, 'locallink-inbox')
      assert(mcp('tools/list').tools.some(tool => tool.name === 'read_attachment'))
      await page.locator('#btn-nav-settings').click()
      await page.getByRole('button', { name: 'MCP', exact: true }).click()
      const enable = page.locator('#ll-mcp-enabled')
      await enable.uncheck()
      await page.locator('#ll-mcp-enabled:enabled').waitFor()
      assert.equal(callMcp('list_received_items').isError, true, 'an inactive inbox cannot be read')
      await enable.check()
      await page.locator('#ll-mcp-enabled:enabled').waitFor()
      if (verifyInboxBridge) {
        const scope = page.locator('#ll-search-grant')
        await scope.selectOption('off')
        await page.locator('#ll-search-grant:enabled').waitFor()
        assert.equal(callMcp('search_local_files', { query: file }).isError, true)
        await scope.selectOption('all')
        await page.locator('#ll-search-grant:enabled').waitFor()
        const invoke = (name, args) => page.evaluate(([command, values]) => window.__TAURI_INTERNALS__.invoke(command, values), [name, args])
        const oldIndex = (await invoke('snapshot')).searchIndex
        await invoke('set_search_index', { enabled: false })
        const result = (name, args) => {
          const reply = callMcp(name, args)
          assert(!reply.isError, reply.content[0].text)
          return JSON.parse(reply.content[0].text)
        }
        const folder = path.join(fixture, 'scope')
        await mkdir(folder)
        const scopedFile = path.join(folder, 'Authorized local file.txt')
        const content = Buffer.from('LocalLink MCP transfer fixture')
        await writeFile(scopedFile, content)
        assert.equal(result('search_local_files', { query: scopedFile }).results[0].size, content.length)

        // Use fixture-only settings to cover a selected directory without automating the OS picker.
        const { DatabaseSync } = require('node:sqlite')
        const db = new DatabaseSync(launch.args[1])
        db.exec('PRAGMA busy_timeout=3000')
        const keys = ['search.folder', 'agent.search', 'agent.searchAll', 'agent.nativeBridge']
        const saved = keys.map(key => [key, db.prepare('SELECT value FROM tauri_preferences WHERE key=?').get(key)?.value])
        const set = db.prepare('INSERT OR REPLACE INTO tauri_preferences VALUES (?, ?)')
        try {
          const bridge = db.prepare("SELECT value FROM tauri_preferences WHERE key='agent.nativeBridge'").get().value
          set.run('agent.nativeBridge', JSON.stringify({ ...JSON.parse(bridge), token: 'invalid test credential' }))
          const rejected = callMcp('list_send_devices')
          assert.equal(rejected.isError, true)
          assert.equal(rejected.content[0].text, 'Unauthorized')
          set.run('agent.nativeBridge', bridge)
          set.run('search.folder', JSON.stringify(folder))
          set.run('agent.searchAll', 'false')
          await page.locator('#btn-close-settings').click()
          const peerId = await page.locator('.ll-timeline').getAttribute('data-peer-id')
          assert(!result('list_send_devices').some(peer => peer.id === peerId))
          assert.equal(callMcp('send_local_file', { path: scopedFile, peerId }).isError, true)
          await page.locator('#btn-device-details').click()
          await page.getByRole('button', { name: 'Pair device', exact: true }).click()
          await page.getByRole('button', { name: 'Remove trust', exact: true }).waitFor()
          assert(result('list_send_devices').some(peer => peer.id === peerId))
          const matches = result('search_local_files', { query: 'Authorized local' }).results
          assert.equal(matches.length, 1)
          assert.equal(matches[0].size, content.length)
          assert.equal(typeof matches[0].modified, 'number')
          assert.equal(result('search_local_files', { query: file }).results.length, 0)
          assert.equal(callMcp('send_local_file', { path: file, peerId }).isError, true)
          // The simulated receiver runs in this Node process and must stay responsive during the send.
          const sendReply = await new Promise((resolve, reject) => {
            const child = execFile(launch.command, launch.args, { encoding: 'utf8', timeout: 12000, windowsHide: true },
              (error, stdout) => error ? reject(error) : resolve(stdout))
            child.stdin.end(JSON.stringify({
              jsonrpc: '2.0', id: 2, method: 'tools/call',
              params: { name: 'send_local_file', arguments: { path: scopedFile, peerId } },
            }) + '\n')
          })
          const response = JSON.parse(sendReply).result
          assert(!response.isError, response.content[0].text)
          const sentResult = JSON.parse(response.content[0].text)
          assert.equal(sentResult.ok, true, sentResult.error ?? 'The authorized file did not transfer')
          assert.equal(sentResult.records[0].status, 'delivered')
          let sent
          for (let attempt = 0; attempt < 60 && !sent; attempt++) {
            sent = await readFile(path.join(fixture, 'received', path.basename(scopedFile))).catch(() => null)
            if (!sent) await delay(250)
          }
          assert.deepEqual(sent, content)
          await page.getByRole('button', { name: 'Remove trust', exact: true }).click()
          await page.getByRole('button', { name: 'Pair device', exact: true }).waitFor()
          assert(!result('list_send_devices').some(peer => peer.id === peerId))
          assert.equal(callMcp('send_local_file', { path: scopedFile, peerId }).isError, true)
          await page.locator('#ll-device-details').press('Escape')
          await page.locator('#btn-nav-settings').click()
          await page.locator('#ll-search-grant:enabled').waitFor()
          await scope.selectOption('off')
          await page.locator('#ll-search-grant:enabled').waitFor()
          assert.equal(callMcp('list_send_devices').isError, true)
        } finally {
          for (const [key, value] of saved) {
            if (value === undefined) db.prepare('DELETE FROM tauri_preferences WHERE key=?').run(key)
            else set.run(key, value)
          }
          db.close()
          await invoke('set_search_index', { enabled: oldIndex })
        }
      }
      await page.locator('#btn-close-settings:enabled').click()
      const id = await imageCard.getAttribute('data-transfer-id')
      assert(!listInbox().some(item => item.id === id), 'a received file starts private')
      await imageCard.click({ button: 'right' })
      await page.getByRole('button', { name: 'Allow MCP to read this item' }).click()
      await imageCard.locator('.ll-inbox-grant:popover-open').waitFor({ state: 'detached' })
      assert(listInbox().some(item => item.id === id))
      assert.equal(callMcp('read_attachment', { id }).content[0].data, bytes.toString('base64'))
      await writeFile(received, 'replaced after receipt')
      assert.equal(callMcp('read_attachment', { id }).isError, true, 'the inbox rejects an altered attachment')
      await imageCard.click({ button: 'right' })
      await page.getByRole('button', { name: 'Revoke this item’s MCP grant' }).click()
      await imageCard.locator('.ll-inbox-grant:popover-open').waitFor({ state: 'detached' })
      assert(!listInbox().some(item => item.id === id), 'revoking the grant removes the item')
      await page.locator('#btn-nav-settings').click()
      await enable.uncheck()
      await page.locator('#ll-mcp-enabled:enabled').waitFor()
      await page.locator('#btn-close-settings:enabled').click()
    }
    const peerId = await page.locator('.ll-timeline').getAttribute('data-peer-id')
    const job = await page.evaluate(async ([peer, values]) => {
      const body = new Uint8Array(values)
      return window.__TAURI_INTERNALS__.invoke('send_pasted_image', body, {
        headers: { 'x-locallink-peer': peer, 'x-locallink-image': 'image/png' },
      })
    }, [peerId, Array.from(bytes)])
    assert.ok(job, 'the native paste command queued an image transfer')
    const receiveFolder = path.join(fixture, 'received')
    let uploaded
    for (let attempt = 0; attempt < 60 && !uploaded; attempt++) {
      const [name] = (await readdir(receiveFolder).catch(() => [])).filter(name => /^Image-.*\.png$/.test(name))
      if (name) uploaded = await readFile(path.join(receiveFolder, name)).catch(() => null)
      if (!uploaded) await delay(250)
    }
    assert.deepEqual(uploaded, bytes, 'the legacy receiver got the original pasted image bytes')
  }
  await page.locator('#btn-nav-storage').click()
  await page.locator('.ll-center[data-mode=received]').getByText(filename, { exact: true }).waitFor()
  await page.locator('#btn-nav-dms').click()
  await page.locator('#home-phone-share').click()
  const networkSelect = page.locator('#ll-share-address')
  if (await networkSelect.locator('option').count()) {
    await page.locator('.share-start').click()
    await page.locator('#ll-browser-share .share-pin b').waitFor()
    await page.getByRole('img', { name: 'Scan to open the LocalLink browser share' }).waitFor()
    await page.locator('.share-stop').click()
    await page.locator('.share-start').waitFor()
  }
  if (verifyLifecycle) {
    await page.locator('.share-hide').click()
    await page.locator('#btn-maximize').click({ timeout: 5000 })
    await page.locator('#btn-maximize[data-maximized=true]').waitFor({ timeout: 5000 })
    await page.locator('#btn-maximize').click()
    await page.locator('#btn-maximize[data-maximized=false]').waitFor({ timeout: 5000 })
    // Exercise the same preference command and native caption close as Settings.
    const call = (name, args) => page.evaluate(([command, payload]) => window.__TAURI_INTERNALS__.invoke(command, payload), [name, args])
    const windowHandle = () => execFileSync('powershell.exe', [
      '-NoProfile', '-NonInteractive', '-Command',
      `(Get-Process -Id ${app.pid} -ErrorAction Stop).MainWindowHandle.ToInt64()`,
    ], { encoding: 'utf8', windowsHide: true }).trim()
    const captionHandle = windowHandle()
    assert.match(captionHandle, /^[1-9]\d*$/, 'the app has a visible native window before closing')
    await call('save_shell_preference', { key: 'locallink.runInBackground', value: true })
    try {
      await page.locator('#btn-close').click()
      const state = execFileSync('powershell.exe', [
        '-NoProfile', '-NonInteractive', '-Command', `
          Add-Type -Name Native -Namespace Smoke -MemberDefinition '
            [System.Runtime.InteropServices.DllImport("user32.dll")]
            public static extern bool IsWindowVisible(System.IntPtr handle);
            [System.Runtime.InteropServices.DllImport("user32.dll")]
            public static extern bool IsWindow(System.IntPtr handle);'
          $handle = [IntPtr]${captionHandle}
          for ($i = 0; $i -lt 40 -and [Smoke.Native]::IsWindowVisible($handle); $i++) {
            Start-Sleep -Milliseconds 125
          }
          if (-not [Smoke.Native]::IsWindow($handle)) { 'closed' }
          elseif ([Smoke.Native]::IsWindowVisible($handle)) { 'visible' }
          else { 'hidden' }
        `,
      ], { encoding: 'utf8', windowsHide: true }).trim()
      assert.equal(state, 'hidden', 'closing to the tray hides and retains the native window')
      assert.equal(app.exitCode, null, 'closing to the tray kept the app running')
    } finally {
      await call('save_shell_preference', { key: 'locallink.runInBackground', value: false })
    }
    // Hidden WebView windows can still invoke the same native close command.
    await call('shell_window_control', { action: 'close' }).catch(() => {})
    for (let attempt = 0; attempt < 40 && app.exitCode === null; attempt++) await delay(125)
    assert.equal(app.exitCode, 0, 'closing with background mode disabled exited cleanly')
  }
  console.log(JSON.stringify({ result: 'pass', readyMs, packagedReceiveBytes: bytes.length, verifiedLifecycle: verifyLifecycle, verifiedMedia: verifyMedia, verifiedInbox: verifyInbox, verifiedInboxBridge: verifyInboxBridge }))
} finally {
  transport?.stop()
  if (received) await unlink(received).catch(() => {})
  await browser?.close()
  if (app.exitCode === null) {
    await new Promise(resolve => {
      const killer = spawn('taskkill.exe', ['/F', '/T', '/PID', String(app.pid)], { windowsHide: true, stdio: 'ignore' })
      killer.on('close', resolve)
      killer.on('error', resolve)
    })
  }
  const canonicalParent = path.resolve(tmpdir())
  if (path.dirname(path.resolve(profile)) === canonicalParent && path.basename(profile).startsWith('locallink-webview-smoke-')) {
    await rm(profile, { recursive: true, force: true, maxRetries: 3 }).catch(() => {})
  }
}
