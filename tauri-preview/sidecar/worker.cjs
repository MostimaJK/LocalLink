'use strict';

const { randomUUID } = require('node:crypto');
const { mkdirSync } = require('node:fs');
const { hostname } = require('node:os');
const path = require('node:path');
const readline = require('node:readline');
const { DatabaseSync } = require('node:sqlite');

const fs = require('node:fs');
const packaged = path.join(__dirname, 'desktop/src/js/network/localsend.js');
const { LocalSend } = require(fs.existsSync(packaged)
  ? packaged
  : '../../desktop/src/js/network/localsend.js');

const dataDir = path.resolve(process.argv[2]);
const receiveDir = path.join(dataDir, 'Received');
mkdirSync(receiveDir, { recursive: true });
const db = new DatabaseSync(path.join(dataDir, 'preview.sqlite'));
db.exec('CREATE TABLE IF NOT EXISTS transfers (id TEXT PRIMARY KEY, record TEXT NOT NULL, updated INTEGER NOT NULL)');
const save = db.prepare('INSERT INTO transfers VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET record=excluded.record, updated=excluded.updated');
const history = db.prepare('SELECT record FROM transfers ORDER BY updated DESC LIMIT 100');
const peers = new Map();
const offers = new Map();
const transfers = new Map();
const jobs = new Map();
const configured = {
  dataDir,
  receiveDir,
  alias: () => hostname(),
  accept: (offer, response) => new Promise(resolve => {
    const id = randomUUID();
    const timer = setTimeout(() => finish(false), 90000);
    function finish(accepted) {
      clearTimeout(timer);
      response.off('close', onClose);
      offers.delete(id);
      resolve(accepted);
    }
    const onClose = () => finish(false);
    response.once('close', onClose);
    offers.set(id, { info: { id, ...offer }, finish });
  }),
  peer: peer => peers.set(peer.userId, peer),
  result: record => {
    transfers.set(record.id, record);
    if (['delivered', 'received', 'failed', 'canceled', 'cancelled', 'rejected'].includes(record.status)) {
      save.run(record.id, JSON.stringify(record), Date.now());
      transfers.delete(record.id);
    }
  },
  error: error => { networkNotice = String(error); },
};
let networkNotice = '';
if (process.env.LOCALLINK_PREVIEW_LOOPBACK === '1') {
  configured.port = 0;
  configured.discovery = false;
}
const transport = new LocalSend(configured);
// Advertise only capabilities the prototype exposes to the user.
const originalInfo = transport.info.bind(transport);
transport.info = () => {
  const info = originalInfo();
  return { ...info, locallink: { ...info.locallink, messages: 0, speedTest: 0 } };
};
const started = transport.start();
started.catch(() => {});

function snapshot() {
  const cutoff = Date.now() - 120000;
  for (const [id, peer] of peers) if (peer.lastSeen < cutoff) peers.delete(id);
  const records = new Map(history.all().map(row => JSON.parse(row.record)).map(row => [row.id, row]));
  for (const [id, record] of transfers) records.set(id, record);
  return {
    alias: configured.alias(), port: transport.port, receiveDir,
    warning: transport.discoveryError || networkNotice,
    peers: [...peers.values()],
    offers: [...offers.values()].map(offer => offer.info),
    transfers: [...records.values()].sort((a, b) => (b.startedAt || 0) - (a.startedAt || 0)),
    jobs: [...jobs.values()],
  };
}

async function dispatch(method, args) {
  await started;
  switch (method) {
    case 'snapshot': return snapshot();
    case 'rediscover': await transport.rediscover(); return snapshot();
    case 'discover': await transport.discover(args.address); return snapshot();
    case 'decide': {
      const offer = offers.get(args.id);
      if (!offer) throw new Error('This offer has expired');
      offer.finish(args.accept === true);
      return null;
    }
    case 'send': {
      const id = randomUUID();
      if (jobs.size >= 20) {
        const finished = [...jobs.values()].find(job => job.state !== 'sending');
        if (!finished) throw new Error('Too many active sends');
        jobs.delete(finished.id);
      }
      const job = { id, state: 'sending' };
      jobs.set(id, job);
      const selected = args.files.map(file => file.path);
      const names = new Map(args.files.map(file => [file.path, file.name]));
      const peer = transport.peers.get(args.peerId);
      if (!peer || peer.protocol !== 'https') {
        jobs.delete(id);
        throw new Error('This preview can send files to HTTPS peers only');
      }
      transport.sendBatch(args.peerId, selected, { names }).then(
        () => { job.state = 'finished'; },
        error => { job.state = 'failed'; job.error = error.message; },
      );
      return id;
    }
    case 'cancel': return transport.cancelTask(args.id);
    default: throw new Error('Unknown preview command');
  }
}

const input = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
input.on('line', async line => {
  let request;
  try {
    request = JSON.parse(line);
    const value = await dispatch(request.method, request.args || {});
    process.stdout.write(JSON.stringify({ id: request.id, value }) + '\n');
  } catch (error) {
    process.stdout.write(JSON.stringify({ id: request?.id, error: error.message }) + '\n');
  }
});
input.on('close', () => {
  for (const offer of offers.values()) offer.finish(false);
  transport.stop();
  db.close();
});
