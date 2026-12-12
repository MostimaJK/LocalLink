import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtemp } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { chromium } from 'playwright-core'

if (!process.argv[2]) throw new Error('Pass the path to the released 1.2.3 Portable.exe')
const profile = await mkdtemp(path.join(tmpdir(), 'locallink-legacy-update-'))
const reservation = createServer()
await new Promise(resolve => reservation.listen(0, '127.0.0.1', resolve))
const { port } = reservation.address()
await new Promise(resolve => reservation.close(resolve))
const executable = path.resolve(process.argv[2])
const app = spawn(executable, [
  '--user-data-dir=' + profile,
  '--remote-debugging-port=' + port,
], {
  env: { ...process.env, LOCALLINK_TEST_NO_DISCOVERY: '1' },
  stdio: 'ignore',
  windowsHide: true,
})
let browser
try {
  const endpoint = 'http://127.0.0.1:' + port
  for (let attempt = 0; attempt < 360; attempt++) {
    assert.equal(app.exitCode, null, 'legacy EXE stopped before initialization')
    const ready = await fetch(endpoint + '/json/version').catch(() => null)
    if (ready?.ok) {
      browser = await chromium.connectOverCDP(endpoint)
      break
    }
    await delay(250)
  }
  assert.ok(browser, 'legacy package did not expose its test debugging endpoint')
  const context = browser.contexts()[0]
  const page = context.pages()[0] || await context.waitForEvent('page', { timeout: 10000 })
  await page.waitForFunction(() => window.Orbit?.UpdateCheck && window.orbitAPI?.getAppVersion())
  const result = await page.evaluate(() => {
    const updater = window.Orbit.UpdateCheck
    const preview = {
      tag_name: 'tauri-windows-preview-1.2.4',
      prerelease: true,
      assets: [{ name: 'LocalLink-1.2.4-Tauri-Preview-Portable.exe' }],
    }
    const electron = {
      tag_name: 'v1.2.4',
      assets: [{ name: 'LocalLink-1.2.4-Portable.exe' }, { name: 'LocalLink-Setup-1.2.4.exe' }],
    }
    const release = updater.pickLatest([preview, electron])
    return {
      version: window.orbitAPI.getAppVersion(),
      name: updater.pickAsset(release, 'win32', 'x64', true)?.name,
    }
  })
  assert.deepEqual(result, { version: '1.2.3', name: 'LocalLink-1.2.4-Portable.exe' })
  console.log(JSON.stringify({ result: 'pass', ...result }))
} finally {
  await browser?.close()
  if (app.exitCode === null) {
    await new Promise(resolve => {
      const killer = spawn('taskkill.exe', ['/F', '/T', '/PID', String(app.pid)], { windowsHide: true, stdio: 'ignore' })
      killer.on('close', resolve)
      killer.on('error', resolve)
    })
  }
}
