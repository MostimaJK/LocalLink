'use strict';

const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { pickUpdate, checkUpdate, downloadUpdate } = require('../sidecar/portable-update.cjs');

const base = 'https://github.com/MostimaJK/LocalLink/releases/download/';
const bytes = Buffer.from('local update test');
const digest = createHash('sha256').update(bytes).digest('hex');

function preview(version) {
  const tag_name = 'tauri-windows-preview-' + version;
  const name = 'LocalLink-' + version + '-Tauri-Preview-Portable.exe';
  return { tag_name, assets: [
    { name, size: bytes.length, browser_download_url: base + tag_name + '/' + name },
    { name: 'SHA256SUMS.txt', browser_download_url: base + tag_name + '/SHA256SUMS.txt' },
  ] };
}

test('Tauri update selection is isolated from Electron and ignores unverified release metadata', () => {
  const releases = [
    { tag_name: 'v9.0.0', assets: [] },
    { ...preview('5.0.0'), draft: true },
    preview('1.2.4'),
    preview('1.2.5'),
    preview('1.2.10'),
  ];
  const invalid = preview('3.0.0');
  invalid.assets[0].browser_download_url = 'https://example.test/Portable.exe';
  const oversize = preview('4.0.0');
  oversize.assets[0].size = 82049837;
  const chosen = pickUpdate([...releases, invalid, oversize], '1.2.4');
  assert.equal(chosen.version, '1.2.10');
  assert.equal(pickUpdate(releases, '1.2.10'), null);
});

test('the staged download enforces its declared size, checksum and redirect hosts', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'locallink-update-test-'));
  const [asset] = preview('1.2.5').assets;
  const candidate = await checkUpdate('1.2.4', async () => Response.json([preview('1.2.5')]));
  const canonicalDir = await fs.realpath(directory);
  try {
    const verified = await downloadUpdate(candidate, directory, () => {}, async url => url.pathname.endsWith('SHA256SUMS.txt')
      ? new Response(digest + '  ' + asset.name + '\n')
      : new Response(bytes));
    assert.equal(verified.sha256, digest);
    assert.deepEqual(await fs.readFile(verified.file), bytes);
    await fs.unlink(verified.file);
    await assert.rejects(downloadUpdate(candidate, directory, () => {}, async url => url.pathname.endsWith('SHA256SUMS.txt')
      ? new Response('0'.repeat(64) + '  ' + asset.name + '\n')
      : new Response(bytes)), /checksum mismatch/);
    await assert.rejects(downloadUpdate(candidate, directory, () => {}, async url => url.pathname.endsWith('SHA256SUMS.txt')
      ? new Response(digest + '  ' + asset.name + '\n')
      : new Response(null, { status: 302, headers: { location: 'https://example.test/update.exe' } })), /Invalid update download host/);
    assert.deepEqual(await fs.readdir(path.join(directory, 'tauri-downloads')), []);
  } finally {
    if (path.dirname(canonicalDir) === await fs.realpath(os.tmpdir())) {
      await fs.rm(canonicalDir, { recursive: true, force: true });
    }
  }
});
