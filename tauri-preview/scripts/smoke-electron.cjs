'use strict';

const assert = require('node:assert/strict');
const { mkdtemp, realpath, rm } = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { _electron } = require('playwright-core');
const electron = require('../../desktop/node_modules/electron');

(async () => {
  const profile = await mkdtemp(path.join(os.tmpdir(), 'locallink-electron-vue-smoke-'));
  let app;
  try {
    app = await _electron.launch({
      executablePath: electron,
      args: [path.join(__dirname, 'electron-preview.cjs'), '--preview-profile=' + profile],
      env: { ...process.env, LOCALLINK_PREVIEW_LOOPBACK: '1' },
    });
    const page = await app.firstWindow();
    await page.getByRole('heading', { name: 'Devices', exact: true }).waitFor();
    await page.getByText('Received files', { exact: true }).waitFor({ timeout: 20000 });
    const state = await page.evaluate(() => window.orbitAPI.previewCall('snapshot'));
    assert.equal(state.receiveDir, path.join(profile, 'Received'));
    assert.ok(state.port > 0);
    console.log('Shared Vue renderer boots in Electron and reads the LocalLink worker state');
  } finally {
    await app?.close();
    if (path.dirname(await realpath(profile)) === await realpath(os.tmpdir())) {
      await rm(profile, { recursive: true, force: true, maxRetries: 3 });
    }
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
