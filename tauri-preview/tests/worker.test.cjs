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
  async function request(method, args) {
    const id = ++sequence;
    child.stdin.write(JSON.stringify({ id, method, args }) + '\n');
    const reply = await replies.next();
    assert.equal(reply.done, false, 'worker exited before answering');
    const response = JSON.parse(reply.value);
    assert.equal(response.id, id);
    assert.equal(response.error, undefined, response.error);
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
  } finally {
    transport.stop();
    child.stdin.end();
    await exit;
  }
});
