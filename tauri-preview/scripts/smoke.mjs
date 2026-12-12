import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { randomBytes, randomUUID } from 'node:crypto'
import { createRequire } from 'node:module'
import { mkdir, mkdtemp, readFile, rm, unlink, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { chromium } from 'playwright-core'

const executable = process.argv[2]
if (!executable) throw new Error('Pass the path to the preview EXE')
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
  await page.getByRole('heading', { name: 'Devices', exact: true }).waitFor()
  await page.getByText('Received files', { exact: true }).waitFor({ timeout: 20000 })
  assert.equal(await page.getByRole('button', { name: 'Send', exact: true }).isEnabled(), false)
  const readyMs = Math.round(performance.now() - start)

  await mkdir(fixture, { recursive: true })
  const certificate = await selfsigned.generate([{ name: 'commonName', value: 'LocalLink smoke' }], { keySize: 2048, algorithm: 'sha256' })
  await writeFile(path.join(fixture, 'locallink-tls.json'), JSON.stringify({ private: certificate.private, cert: certificate.cert }))
  transport = new LocalSend({
    dataDir: fixture, receiveDir: path.join(fixture, 'received'),
    port: 0, discovery: false, alias: () => 'Smoke peer', accept: async () => true,
  })
  await transport.start()
  await page.getByRole('textbox', { name: 'Device IPv4 address' }).fill('127.0.0.1:' + transport.port)
  await page.getByRole('button', { name: 'Add', exact: true }).click()
  await page.getByRole('button', { name: /Smoke peer/ }).waitFor()
  const target = [...transport.peers.values()][0]
  assert.ok(target, 'packaged app registered with the existing LocalSend peer')

  const bytes = randomBytes(128 * 1024 + 3)
  const filename = 'locallink-smoke-' + randomUUID() + '.bin'
  const file = path.join(fixture, filename)
  await writeFile(file, bytes)
  const sending = transport.send(target.id, file)
  sending.catch(() => {})
  await page.getByRole('button', { name: 'Accept', exact: true }).click()
  await sending
  const destination = await page.locator('footer').evaluate(footer =>
    Array.from(footer.childNodes).filter(node => node.nodeType === Node.TEXT_NODE).map(node => node.textContent).join('').trim()
  )
  received = path.join(destination, filename)
  assert.deepEqual(await readFile(received), bytes)
  await page.getByRole('button', { name: 'Browser share', exact: true }).click()
  const networkSelect = page.getByRole('combobox', { name: 'Network address' })
  if (await networkSelect.locator('option').count() > 1) {
    await networkSelect.selectOption({ index: 1 })
    const httpPermission = page.getByRole('checkbox', { name: /Allow unencrypted HTTP/ })
    if (await httpPermission.isVisible()) await httpPermission.check()
    await page.getByRole('button', { name: 'Start', exact: true }).click()
    await page.getByRole('img', { name: 'Scan to open the LocalLink browser share' }).waitFor()
    await page.getByRole('button', { name: 'End share' }).click()
    await page.getByRole('button', { name: 'Start', exact: true }).waitFor()
  }
  console.log(JSON.stringify({ result: 'pass', readyMs, packagedReceiveBytes: bytes.length }))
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
