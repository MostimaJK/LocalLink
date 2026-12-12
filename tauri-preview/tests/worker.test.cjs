const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { randomBytes } = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const readline = require('node:readline');
const { once } = require('node:events');
const { setTimeout: delay } = require('node:timers/promises');
const { test } = require('node:test');
const { LocalSend } = require('../../desktop/src/js/network/localsend');

async function until(callback) {
  for (let attempt = 0; attempt < 150; attempt++) {
    const result = await callback();
    if (result) return result;
    await delay(100);
  }
  assert.fail('condition did not become true');
}

test('preview worker transfers in both directions with the existing transport', { timeout: 45000 }, async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'locallink-worker-test-'));
  const preview = path.join(root, 'preview');
  const original = path.join(root, 'original');
  await fs.mkdir(original);
  const pem = await require('../sidecar/node_modules/selfsigned').generate([{ name: 'commonName', value: 'LocalLink test' }], { keySize: 2048, algorithm: 'sha256' });
  await fs.writeFile(path.join(original, 'locallink-tls.json'), JSON.stringify({ private: pem.private, cert: pem.cert }));
  const received = [];
  let allow = true;
  const transport = new LocalSend({
    dataDir: original, receiveDir: path.join(original, 'received'),
    port: 0, discovery: false, alias: () => 'Electron test peer',
    accept: async () => allow,
    pair: async () => true,
    result: row => { if (row.status === 'received') received.push(row); },
  });
  const child = spawn(process.execPath, [path.resolve(__dirname, '../sidecar/worker.cjs'), preview], {
    env: { ...process.env, LOCALLINK_PREVIEW_LOOPBACK: '1', NODE_PATH: path.resolve(__dirname, '../sidecar/node_modules') },
    stdio: ['pipe', 'pipe', 'inherit'],
    windowsHide: true,
  });
  const exit = once(child, 'exit');
  const replies = readline.createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  let sequence = 0;
  async function request(method, args, expectedError) {
    const id = ++sequence;
    child.stdin.write(JSON.stringify({ id, method, args }) + '\n');
    const reply = await replies.next();
    assert.equal(reply.done, false, 'worker exited before answering');
    const response = JSON.parse(reply.value);
    assert.equal(response.id, id);
    if (expectedError) {
      assert.match(response.error, expectedError);
    } else {
      assert.equal(response.error, undefined, response.error);
    }
    return response.value;
  }
  try {
    const info = await transport.start();
    const state = await request('snapshot');
    const discovery = await request('discover', { address: '127.0.0.1:' + info.port });
    const existingPeerId = 'localsend:' + info.fingerprint;
    assert.ok(discovery.peers.some(peer => peer.userId === existingPeerId));

    const sent = randomBytes(512 * 1024 + 1);
    const source = path.join(root, 'from-preview.bin');
    await fs.writeFile(source, sent);
    await request('send', { peerId: existingPeerId, files: [{ path: source, name: 'folder/from-preview.bin' }] });
    const record = await until(() => received[0]);
    assert.deepEqual(await fs.readFile(record.path), sent);

    await transport.discover('127.0.0.1:' + state.port);
    const previewPeer = [...transport.peers.values()].find(peer => peer.port === state.port);
    assert.ok(previewPeer);
    const returning = randomBytes(128 * 1024 + 1);
    const reply = path.join(root, 'from-electron.bin');
    await fs.writeFile(reply, returning);
    const incoming = transport.send(previewPeer.id, reply);
    incoming.catch(() => {});
    const offer = await until(async () => (await request('snapshot')).offers[0]);
    if (process.platform === 'win32') await request('begin_update', {}, /Finish active transfers/);
    await request('decide', { id: offer.id, accept: true });
    await incoming;
    assert.deepEqual(await fs.readFile(path.join(state.receiveDir, 'from-electron.bin')), returning);
    assert.ok((await request('snapshot')).transfers.some(row => row.status === 'received'));

    const declined = transport.send(previewPeer.id, reply);
    declined.catch(() => {});
    const secondOffer = await until(async () => (await request('snapshot')).offers[0]);
    await request('decide', { id: secondOffer.id, accept: false });
    await assert.rejects(declined, /403/);

    allow = false;
    await request('send', { peerId: existingPeerId, files: [{ path: source, name: 'retry.bin' }] });
    const failed = await until(async () => (await request('snapshot')).transfers.find(row => row.name === 'retry.bin' && row.status === 'failed'));
    allow = true;
    await request('retry', { id: failed.id });
    const retried = await until(() => received.find(row => row.name === 'retry.bin'));
    assert.deepEqual(await fs.readFile(retried.path), sent);

    const pairing = transport.request(previewPeer, 'locallink-pair', { info: transport.info() });
    pairing.catch(() => {});
    const pairOffer = await until(async () => (await request('snapshot')).offers.find(item => item.kind === 'pair'));
    assert.equal(pairOffer.fingerprint, info.fingerprint);
    await request('decide', { id: pairOffer.id, accept: true });
    assert.equal((await pairing).paired, true);
    assert.equal((await request('snapshot')).peers.find(item => item.userId === existingPeerId).trust.paired, true);

    await request('send_text', { peerId: existingPeerId, text: 'LocalLink 文字傳輸' });
    assert.ok(await until(() => received.find(item => item.text === 'LocalLink 文字傳輸')));
    await request('set_trust', { peerId: existingPeerId, autoReceive: true });
    await transport.sendMessage(previewPeer.id, 'Auto-receive approved');
    assert.ok((await request('snapshot')).transfers.some(item => item.text === 'Auto-receive approved'));
    await request('set_trust', { peerId: existingPeerId, revoke: true });
    const confirmation = transport.sendMessage(previewPeer.id, 'Confirmation required after revoking trust');
    confirmation.catch(() => {});
    const textOffer = await until(async () => (await request('snapshot')).offers.find(item => item.kind === 'receive'));
    await request('decide', { id: textOffer.id, accept: false });
    await assert.rejects(confirmation, /403/);

    const sharing = await request('start_share', { address: '127.0.0.1', allowHttp: true, multiple: false });
    const origin = new URL(sharing.share.url).origin;
    const paired = await fetch(sharing.share.url + 'pair', {
      method: 'POST',
      headers: { Origin: origin, 'X-Pair-Code': sharing.share.code },
    });
    assert.equal(paired.status, 204);
    const auth = { Origin: origin, Cookie: paired.headers.get('set-cookie').split(';')[0] };
    const phoneBytes = Buffer.from([0, 2, 255]);
    const pendingUpload = fetch(sharing.share.url + 'offer', {
      method: 'POST', headers: auth, body: JSON.stringify([{ name: 'phone.bin', size: phoneBytes.length }]),
    });
    const browserOffer = await until(async () => (await request('snapshot')).offers.find(item => item.kind === 'receive'));
    await request('decide', { id: browserOffer.id, accept: true });
    const response = await pendingUpload;
    assert.equal(response.status, 200);
    const [token] = await response.json();
    const uploaded = await fetch(sharing.share.url + 'upload', {
      method: 'POST',
      headers: { ...auth, 'X-File-Name': 'phone.bin', 'X-File-Size': phoneBytes.length, 'X-Upload-Token': token },
      body: phoneBytes,
    });
    assert.equal(uploaded.status, 201);
    assert.deepEqual(await fs.readFile(path.join(state.receiveDir, 'phone.bin')), phoneBytes);
    if (process.platform === 'win32') await request('begin_update', {}, /Finish active transfers and browser sharing/);
    assert.equal((await request('stop_share')).share, null);
    if (process.platform === 'win32') {
      await request('begin_update');
      await request('send', { peerId: existingPeerId, files: [{ path: source, name: 'while-updating.bin' }] }, /Wait for the current operation/);
      await request('end_update');
    }

    await request('search_folder', { path: state.receiveDir });
    await request('search_index', { enabled: false });
    const search = await request('search', { query: 'phone.bin' });
    assert.equal(search.results.length, 1);
    const authorized = await request('authorize_search_result', { path: search.results[0].path });
    assert.equal(authorized, path.join(state.receiveDir, 'phone.bin'));

    const counts = await request('device_history', { peerId: existingPeerId });
    assert.ok(counts.incoming > 0 && counts.outgoing > 0);
    const stale = await request('device_history', { peerId: existingPeerId, expected: { ...counts, total: counts.total + 1 } });
    assert.equal(stale.changed, true);
    assert.deepEqual(await request('device_history', { peerId: existingPeerId }), counts);
    const deleted = await request('device_history', { peerId: existingPeerId, expected: counts });
    assert.equal(deleted.deleted, counts.total);
    assert.equal((await request('device_history', { peerId: existingPeerId })).total, 0);
    assert.deepEqual(await fs.readFile(path.join(state.receiveDir, 'from-electron.bin')), returning);

    assert.equal(await request('begin_native_send', { peerId: existingPeerId }), null);
    const legacyInfo = transport.info.bind(transport);
    transport.info = () => {
      const info = legacyInfo();
      delete info.locallink;
      return info;
    };
    await request('discover', { address: '127.0.0.1:' + info.port });
    const native = await request('begin_native_send', { peerId: existingPeerId });
    assert.equal(native.target.fingerprint, info.fingerprint);
    await request('begin_native_send', { peerId: existingPeerId }, /already running/);
    if (process.platform === 'win32') await request('begin_update', {}, /Finish active transfers/);
    await request('finish_native_send', {
      jobId: native.jobId,
      error: 'Transfer fixture declined',
      records: [{
        id: native.jobId, peerId: existingPeerId, direction: 'outgoing', status: 'failed',
        path: source, name: 'native-fixture.bin', startedAt: Date.now(),
      }],
    });
    assert.deepEqual(await request('retry_source', { id: native.jobId }), {
      peerId: existingPeerId, path: source, name: 'native-fixture.bin',
    });
  } finally {
    transport.stop();
    child.stdin.end();
    await exit;
  }
});
