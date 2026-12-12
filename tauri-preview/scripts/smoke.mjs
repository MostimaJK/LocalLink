import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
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
let browser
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
  console.log(JSON.stringify({ result: 'pass', readyMs: Math.round(performance.now() - start) }))
} finally {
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
