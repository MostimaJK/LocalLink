const assert = require('node:assert/strict');
const { test } = require('node:test');

test('the 1.2.3 updater skips the independent Tauri preview tag', () => {
  global.window = global;
  require('../../shared/network/update-check.js');
  const updater = window.Orbit.UpdateCheck;
  const preview = {
    tag_name: 'tauri-windows-preview-1.2.4',
    prerelease: true,
    assets: [{ name: 'LocalLink-1.2.4-Tauri-Preview-Portable.exe' }],
  };
  const electron = {
    tag_name: 'v1.2.4',
    assets: [
      { name: 'LocalLink-1.2.4-Portable.exe' },
      { name: 'LocalLink-Setup-1.2.4.exe' },
      { name: 'LocalLink-1.2.4-arm64.dmg' },
    ],
  };
  assert.equal(updater.parseVersion(preview.tag_name), null);
  const release = updater.pickLatest([preview, electron]);
  assert.equal(release, electron);
  assert.equal(updater.pickAsset(release, 'win32', 'x64', true).name, electron.assets[0].name);
  assert.equal(updater.pickAsset(release, 'win32', 'x64', false).name, electron.assets[1].name);
  assert.equal(updater.pickAsset(release, 'darwin', 'arm64').name, electron.assets[2].name);
});
