const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { test } = require('node:test');
const { captureProfile, openImported, transferRecords } = require('../sidecar/profile.cjs');

test('imports a WAL-backed Electron profile without mutating the source', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'locallink-profile-test-'));
  const source = path.join(root, 'Electron');
  const target = path.join(root, 'Tauri');
  await fs.mkdir(path.join(source, 'avatars'), { recursive: true });
  await fs.writeFile(path.join(source, 'avatars', 'sample.png'), 'avatar fixture');
  await fs.writeFile(path.join(source, 'config.json'), '{"pin_enabled":true}');
  const original = new DatabaseSync(path.join(source, 'orbit.db'));
  try {
    original.exec(`
      PRAGMA journal_mode=WAL;
      CREATE TABLE users (username TEXT);
      INSERT INTO users VALUES ('測試裝置');
      CREATE TABLE settings (key TEXT, value TEXT);
      CREATE TABLE locallink_transfers (id TEXT, peerId TEXT, startedAt INTEGER, name TEXT, status TEXT, direction TEXT, payload TEXT);
      INSERT INTO locallink_transfers VALUES ('one','localsend:peer',5,'a.txt','transferring','outgoing','{"size":3}');
      INSERT INTO locallink_transfers VALUES ('two','localsend:peer',6,'b.txt','received','incoming','{"size":7}');
    `);
    original.prepare('INSERT INTO settings VALUES (?, ?)').run('locallink.receiveDir', JSON.stringify(source));

    await assert.rejects(captureProfile(source, target, () => { throw new Error('active transfer'); }), /active transfer/);
    assert.equal(openImported(target), null);
    assert.deepEqual(await fs.readdir(target), []);
    assert.deepEqual(await captureProfile(source, target), { transfers: 2, restartRequired: true });
    await assert.rejects(captureProfile(source, target), /already been imported/);

    const imported = openImported(target);
    try {
      assert.equal(imported.alias, '測試裝置');
      assert.equal(imported.settings.get('locallink.receiveDir'), source);
      const rows = [...transferRecords(imported)];
      assert.equal(rows[0].status, 'failed');
      assert.equal(rows[0].legacy, true);
      assert.equal(rows[1].status, 'received');
      assert.equal(rows[1].size, 7);
      assert.equal(await fs.readFile(path.join(imported.profile, 'avatars', 'sample.png'), 'utf8'), 'avatar fixture');
      assert.equal(await fs.readFile(path.join(imported.profile, 'config.json'), 'utf8'), '{"pin_enabled":true}');
      original.exec("UPDATE locallink_transfers SET status='delivered' WHERE id='one'");
      assert.equal([...transferRecords(imported)][0].status, 'failed');
      assert.equal(original.prepare("SELECT status FROM locallink_transfers WHERE id='one'").get().status, 'delivered');
    } finally {
      imported.db.close();
    }

    // Exercise the import via the same packaged worker entry point after a restart.
    const { spawn } = require('node:child_process');
    const { once } = require('node:events');
    const readline = require('node:readline');
    const child = spawn(process.execPath, [path.resolve(__dirname, '../sidecar/worker.cjs'), target], {
      env: { ...process.env, LOCALLINK_PREVIEW_LOOPBACK: '1', NODE_PATH: path.resolve(__dirname, '../sidecar/node_modules') },
      stdio: ['pipe', 'pipe', 'inherit'],
      windowsHide: true,
    });
    const exit = once(child, 'exit');
    const replies = readline.createInterface({ input: child.stdout })[Symbol.asyncIterator]();
    try {
      child.stdin.write(JSON.stringify({ id: 1, method: 'snapshot' }) + '\n');
      const response = JSON.parse((await replies.next()).value);
      assert.equal(response.error, undefined, response.error);
      assert.equal(response.value.profileImported, true);
      assert.equal(response.value.alias, '測試裝置');
      assert.ok(response.value.transfers.some(record => record.id === 'one' && record.status === 'failed'));
      assert.equal(response.value.receiveDir, source);
    } finally {
      child.stdin.end();
      await exit;
    }
  } finally {
    original.close();
    if (path.dirname(await fs.realpath(root)) === await fs.realpath(os.tmpdir())) {
      await fs.rm(root, { recursive: true, force: true });
    }
  }
});
