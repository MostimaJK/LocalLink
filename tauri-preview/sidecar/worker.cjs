'use strict';

const { randomUUID } = require('node:crypto');
const { mkdirSync } = require('node:fs');
const { hostname, networkInterfaces } = require('node:os');
const path = require('node:path');
const readline = require('node:readline');
const { DatabaseSync } = require('node:sqlite');

const fs = require('node:fs');
const { captureProfile, openImported, transferRecords, importedName } = require('./profile.cjs');
const packaged = path.join(__dirname, 'desktop/src/js/network/localsend.js');
const { LocalSend } = require(fs.existsSync(packaged)
  ? packaged
  : '../../desktop/src/js/network/localsend.js');
const sharePath = path.join(__dirname, 'desktop/lib/browser-share.js');
const { startShare, usesTLS } = require(fs.existsSync(sharePath) ? sharePath : '../../desktop/lib/browser-share.js');

const dataDir = path.resolve(process.argv[2]);
const imported = openImported(dataDir);
const preferredDir = imported?.settings.get('locallink.receiveDir');
let receiveDir = path.join(dataDir, 'Received');
if (typeof preferredDir === 'string' && path.isAbsolute(preferredDir)) {
  try {
    mkdirSync(preferredDir, { recursive: true });
    receiveDir = preferredDir;
  } catch {}
}
mkdirSync(receiveDir, { recursive: true });
const db = new DatabaseSync(path.join(dataDir, 'preview.sqlite'));
db.exec('PRAGMA busy_timeout=3000');
db.exec('CREATE TABLE IF NOT EXISTS transfers (id TEXT PRIMARY KEY, record TEXT NOT NULL, updated INTEGER NOT NULL)');
const save = db.prepare('INSERT INTO transfers VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET record=excluded.record, updated=excluded.updated');
const history = db.prepare('SELECT record FROM transfers ORDER BY updated DESC LIMIT 100');
db.exec('CREATE TABLE IF NOT EXISTS receipts (peer_id TEXT NOT NULL, receipt_id TEXT NOT NULL, record TEXT NOT NULL, PRIMARY KEY(peer_id, receipt_id))');
const removeTransfer = db.prepare('DELETE FROM transfers WHERE id=?');
const removeReceipt = db.prepare('DELETE FROM receipts WHERE peer_id=? AND receipt_id=?');
const saveReceipt = db.prepare('INSERT INTO receipts VALUES (?, ?, ?) ON CONFLICT(peer_id, receipt_id) DO UPDATE SET record=excluded.record');
const readReceipt = db.prepare('SELECT record FROM receipts WHERE peer_id=? AND receipt_id=?');
const readTransfer = db.prepare('SELECT record FROM transfers WHERE id=?');
db.exec('CREATE TABLE IF NOT EXISTS profile_import (id INTEGER PRIMARY KEY CHECK(id=1))');
if (imported && !db.prepare('SELECT id FROM profile_import WHERE id=1').get()) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const insertLegacy = db.prepare('INSERT OR IGNORE INTO transfers VALUES (?, ?, ?)');
    for (const record of transferRecords(imported)) {
      insertLegacy.run(record.id, JSON.stringify(record), record.startedAt);
      if (record.status === 'received' && record.authenticated && record.receiptId) {
        saveReceipt.run(record.peerId, record.receiptId, JSON.stringify(record));
      }
    }
    db.exec('INSERT INTO profile_import VALUES (1); COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}
const importedAlias = imported?.alias;
const settings = imported?.settings || new Map();
db.exec('CREATE TABLE IF NOT EXISTS peer_trust (peer_id TEXT PRIMARY KEY, value TEXT NOT NULL)');
const trustOverrides = db.prepare('SELECT value FROM peer_trust WHERE peer_id=?');
const putTrust = db.prepare('INSERT INTO peer_trust VALUES (?, ?) ON CONFLICT(peer_id) DO UPDATE SET value=excluded.value');
function getTrust(peerId) {
  const row = trustOverrides.get(peerId);
  return row ? JSON.parse(row.value) : settings.get('locallink.trust.' + peerId) || {};
}
function saveTrust(peerId, value) {
  putTrust.run(peerId, JSON.stringify(value));
}
imported?.db.close();
const peers = new Map();
const offers = new Map();
const transfers = new Map();
const jobs = new Map();
const nativeSends = new Map();
let importing = false;
let applying = false;
const configured = {
  dataDir: imported && fs.existsSync(path.join(imported.profile, 'locallink-tls.json')) ? imported.profile : dataDir,
  receiveDir,
  alias: () => importedAlias || hostname(),
  accept: (offer, response) => new Promise(resolve => {
    if (importing || applying) return resolve(false);
    const trusted = offer.authenticatedPeerId && getTrust(offer.authenticatedPeerId);
    const limit = settings.get('locallink.largeTransferGB') ?? settings.get('locallink.largeTransferGiB') ?? 10;
    const threshold = Number.isFinite(limit) && limit > 0 ? limit : 10;
    if (!(offer.total > offer.freeBytes) && offer.total <= threshold * 1e9 && trusted?.paired === true && trusted.autoReceive === true) {
      return resolve(true);
    }
    requestDecision({ kind: 'receive', ...offer }, response).then(resolve);
  }),
  pair: async peer => {
    if (importing || applying || !await requestDecision({ kind: 'pair', peerId: peer.id, alias: peer.alias, fingerprint: peer.fingerprint, files: [] })) {
      return false;
    }
    if (!getTrust(peer.id).paired) saveTrust(peer.id, { paired: true, alias: peer.alias, autoReceive: false });
    return true;
  },
  peer: peer => peers.set(peer.userId, peer),
  lookupReceipt: (peerId, id) => {
    const row = readReceipt.get(peerId, id);
    return row ? JSON.parse(row.record) : null;
  },
  result: recordTransfer,
  error: error => { networkNotice = String(error); },
};
let networkNotice = '';
if (process.env.LOCALLINK_NATIVE_DISCOVERY === '1') configured.discovery = false;
const nativePort = Number(process.env.LOCALLINK_NATIVE_LISTENER_PORT);
if (Number.isInteger(nativePort) && nativePort > 0 && nativePort <= 65535) configured.externalListenerPort = nativePort;
if (process.env.LOCALLINK_PREVIEW_LOOPBACK === '1') {
  configured.port = 0;
  configured.discovery = false;
}
const transport = new LocalSend(configured);
function recordTransfer(record) {
    transfers.set(record.id, record);
    if (['delivered', 'received', 'failed', 'canceled', 'cancelled', 'rejected'].includes(record.status)) {
      const payload = JSON.stringify(record);
      save.run(record.id, payload, Date.now());
      if (record.status === 'received' && record.authenticated && record.receiptId) {
        saveReceipt.run(record.peerId, record.receiptId, payload);
      }
      transfers.delete(record.id);
    }
  }

// The standalone Electron development host still uses the legacy search adapter.
const desktopAssets = path.resolve(__dirname, '../../desktop');
const search = fs.existsSync(sharePath) ? null : require('./electron-search.cjs').open(db, settings, desktopAssets, dataDir);

let browserShare;
function shareAddresses() {
  if (process.env.LOCALLINK_PREVIEW_LOOPBACK === '1') return ['127.0.0.1'];
  return [...new Set(Object.values(networkInterfaces()).flat().filter(item => item.family === 'IPv4' && !item.internal).map(item => item.address))];
}

function requestDecision(offer, response) {
  return new Promise(resolve => {
    const id = randomUUID();
    const timer = setTimeout(() => finish(false), 90000);
    function finish(accepted) {
      clearTimeout(timer);
      response?.off('close', onClose);
      offers.delete(id);
      resolve(accepted);
    }
    const onClose = () => finish(false);
    response?.once('close', onClose);
    offers.set(id, { info: { id, ...offer }, finish });
  });
}

// Advertise only capabilities the prototype exposes to the user.
const originalInfo = transport.info.bind(transport);
transport.info = () => {
  const info = originalInfo();
  return { ...info, locallink: { ...info.locallink, speedTest: 0 } };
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
    ...search?.snapshot(),
    update: { checked: false, downloading: false, ready: false },
    shareTls: usesTLS(),
    shareAddresses: shareAddresses(),
    share: browserShare && !browserShare.closed ? browserShare.snapshot() : null,
    profileImported: Boolean(imported),
    restartRequired: !imported && fs.existsSync(path.join(dataDir, importedName)),
    peers: [...peers.values()].map(peer => ({ ...peer, trust: getTrust(peer.userId) })),
    offers: [...offers.values()].map(offer => offer.info),
    transfers: [...records.values()].sort((a, b) => (b.startedAt || 0) - (a.startedAt || 0)),
    jobs: [...jobs.values()],
  };
}

function reserveJob() {
  if (importing || applying) throw new Error('Wait for the current operation to complete');
  const id = randomUUID();
  if (jobs.size >= 20) {
    const finished = [...jobs.values()].find(job => job.state !== 'sending');
    if (!finished) throw new Error('Too many active sends');
    jobs.delete(finished.id);
  }
  const job = { id, state: 'sending' };
  jobs.set(id, job);
  return job;
}

function startJob(operation) {
  const job = reserveJob();
  Promise.resolve().then(operation).then(
    () => { job.state = 'finished'; },
    error => { job.state = 'failed'; job.error = error.message; },
  );
  return job.id;
}

function httpsPeer(peerId) {
  const peer = transport.peers.get(peerId);
  if (!peer || peer.protocol !== 'https') throw new Error('This preview can send to HTTPS peers only');
  return peer;
}

function startSend(peerId, files, retryMap) {
  httpsPeer(peerId);
  if ([...nativeSends.values()].includes(peerId)) throw new Error('A transfer to this device is already running');
  const paths = files.map(file => file.path);
  const names = new Map(files.map(file => [file.path, file.name]));
  return startJob(() => transport.sendBatch(peerId, paths, { names, retryMap }));
}

async function reserveNativeSend(peerId) {
  httpsPeer(peerId);
  const peer = await transport.reachable(peerId);
  if (peer.protocol !== 'https') throw new Error('This preview can send to HTTPS peers only');
  if ([...nativeSends.values()].includes(peerId) ||
      [...transport.outgoing.values()].some(batch => batch.peerId === peerId)) {
    throw new Error('A transfer to this device is already running');
  }
  const job = reserveJob();
  nativeSends.set(job.id, peerId);
  const { ip, port, fingerprint, localAddress, routeLabel } = peer;
  const streamDigest = peer.locallink?.streamDigest === 1;
  const receipts = peer.locallink?.receipts === 1;
  return { jobId: job.id, target: { ip, port, fingerprint, localAddress, routeLabel, streamDigest, receipts }, info: transport.info() };
}

function finishNativeSend({ jobId, records, error }) {
  const peerId = nativeSends.get(jobId);
  const job = jobs.get(jobId);
  if (!peerId || !job) throw new Error('Unknown native transfer');
  db.exec('BEGIN IMMEDIATE');
  try {
    for (const record of records) {
      if (record.peerId !== peerId || record.direction !== 'outgoing' ||
          !['delivered', 'failed', 'cancelled'].includes(record.status)) {
        throw new Error('Invalid native transfer record');
      }
      save.run(record.id, JSON.stringify(record), Date.now());
    }
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    job.error = error.message;
    job.state = 'failed';
    throw error;
  } finally {
    nativeSends.delete(jobId);
  }
  job.state = error ? 'failed' : 'finished';
  if (error) job.error = error;
  return null;
}

function retrySource(id) {
  const row = readTransfer.get(id);
  const prior = row && JSON.parse(row.record);
  if (!prior || prior.direction !== 'outgoing' || !['failed', 'cancelled'].includes(prior.status)) {
    throw new Error('Only failed or cancelled sends can be retried');
  }
  if (prior.legacy) throw new Error('Select the original file to send it again');
  return prior;
}

function deviceHistory({ peerId, from, to, expected }) {
  if (typeof peerId !== 'string' || !peerId.startsWith('localsend:') || peerId.length > 138 ||
      ((from != null || to != null) && (!Number.isSafeInteger(from) || !Number.isSafeInteger(to) || from >= to))) {
    throw new Error('Invalid device history selection');
  }
  const sql = "SELECT id, record FROM transfers WHERE json_extract(record,'$.peerId')=? AND json_extract(record,'$.status') IN ('received','delivered','failed','cancelled')";
  const select = () => {
    const rows = from == null ? db.prepare(sql).all(peerId) :
      db.prepare(sql + " AND json_extract(record,'$.startedAt')>=? AND json_extract(record,'$.startedAt')<?").all(peerId, from, to);
    const records = rows.map(({ id, record }) => ({ ...JSON.parse(record), id }));
    const incoming = records.filter(record => record.direction === 'incoming').length;
    return { records, counts: { total: records.length, incoming, outgoing: records.length - incoming } };
  };
  if (expected == null) return select().counts;
  db.exec('BEGIN IMMEDIATE');
  try {
    const { records, counts } = select();
    if (!['total', 'incoming', 'outgoing'].every(key => counts[key] === expected[key])) {
      db.exec('ROLLBACK');
      return { ...counts, changed: true, deleted: 0 };
    }
    let deleted = 0;
    for (const record of records) {
      deleted += Number(removeTransfer.run(record.id).changes);
      if (record.status === 'received' && record.receiptId) removeReceipt.run(peerId, record.receiptId);
    }
    db.exec('COMMIT');
    return { ...counts, changed: false, deleted };
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

function importIsBusy() {
  return (browserShare && !browserShare.closed) || transport.pending || transport.sessions.size ||
    transport.outgoing.size || [...jobs.values()].some(job => job.state === 'sending');
}

function beginImport() {
  if (importing || applying || importIsBusy()) throw new Error('Finish active transfers before importing');
  if (fs.existsSync(path.join(dataDir, importedName))) throw new Error('An Electron profile has already been imported');
  importing = true;
}

async function dispatch(method, args) {
  await started;
  switch (method) {
    case 'snapshot': return snapshot();
    case 'begin_update': {
      if (process.platform !== 'win32' || applying || importing || importIsBusy()) {
        throw new Error('Finish active transfers and browser sharing before updating');
      }
      applying = true;
      return null;
    }
    case 'end_update': applying = false; return null;
    case 'device_history': return deviceHistory(args);
    case 'begin_profile_import': beginImport(); return null;
    case 'end_profile_import': importing = false; return null;
    case 'import_profile': {
      beginImport();
      try {
        return await captureProfile(args.path, dataDir, () => {
          if (importIsBusy()) throw new Error('Finish active transfers before importing');
        });
      } finally {
        importing = false;
      }
    }
    case 'rediscover': await transport.rediscover(); return snapshot();
    case 'discover': await transport.discover(args.address); return snapshot();
    case 'registration_info': return transport.info();
    case 'remember_multicast':
      for (const { info, ip } of args) transport.observe(info, ip);
      return null;
    case 'remember_registration':
      if (!transport.observe(args.info, args.ip, true)) throw new Error('Not a compatible nearby device');
      return snapshot();
    case 'decide': {
      const offer = offers.get(args.id);
      if (!offer) throw new Error('This offer has expired');
      offer.finish(args.accept === true);
      return null;
    }
    case 'search_folder':
    case 'search_index':
    case 'search':
    case 'authorize_search_result':
      if (!search) throw new Error('Search is handled by the desktop application');
      return search.dispatch(method, args);
    case 'start_share': {
      if (importing || applying) throw new Error('Wait for the current operation to complete');
      if (browserShare && !browserShare.closed) return snapshot();
      if (!shareAddresses().includes(args.address)) throw new Error('Select an available network address');
      browserShare = await startShare({
        address: args.address,
        receiveDir: () => receiveDir,
        record: recordTransfer,
        accept: (offer, response) => requestDecision({ kind: 'receive', alias: 'Phone browser', ...offer }, response),
        allowHttp: args.allowHttp === true,
        multiple: args.multiple !== false,
        receiptMinutes: () => settings.get('locallink.receiptMinutes') || 0,
      });
      return snapshot();
    }
    case 'share_add': {
      if (!browserShare || browserShare.closed || args.roomId !== browserShare.snapshot().roomId) {
        throw new Error('Open a browser share session first');
      }
      return browserShare.add(args.paths);
    }
    case 'share_message':
      if (!browserShare || browserShare.closed || args.roomId !== browserShare.snapshot().roomId) {
        throw new Error('Open a browser share session first');
      }
      return browserShare.message(args.text);
    case 'stop_share':
      await browserShare?.stop();
      return snapshot();
    case 'send_text': {
      const peer = httpsPeer(args.peerId);
      if (typeof args.text !== 'string' || !args.text.trim() || Buffer.byteLength(args.text) > 65536) {
        throw new Error('Enter text up to 64 KiB');
      }
      if (peer.locallink?.messages !== 1) throw new Error('This device does not support LocalLink messages');
      return startJob(() => transport.sendMessage(args.peerId, args.text));
    }
    case 'pair': {
      const peer = httpsPeer(args.peerId);
      return startJob(async () => {
        const endpoint = await transport.reachable(args.peerId);
        const result = await transport.request(endpoint, 'locallink-pair', { info: transport.info() }, null, { timeout: 95000 });
        if (result.paired !== true) throw new Error('The other device did not approve pairing');
        if (!getTrust(peer.id).paired) saveTrust(peer.id, { paired: true, alias: peer.alias, autoReceive: false });
      });
    }
    case 'set_trust': {
      const trust = getTrust(args.peerId);
      if (!trust.paired) throw new Error('Pair this device first');
      if (args.revoke === true) saveTrust(args.peerId, {});
      else if (typeof args.autoReceive === 'boolean') saveTrust(args.peerId, { ...trust, autoReceive: args.autoReceive });
      else throw new Error('Invalid trust permission');
      return null;
    }
    case 'begin_native_send': return reserveNativeSend(args.peerId);
    case 'finish_native_send': return finishNativeSend(args);
    case 'retry_source': {
      const { peerId, path, name, diskIdentity, receiptId } = retrySource(args.id);
      const result = { peerId, path, name };
      if (typeof diskIdentity === 'string' && /^[a-f0-9-]{36}$/.test(receiptId)) {
        result.previous = { diskIdentity, receiptId };
      }
      return result;
    }
    case 'send': return startSend(args.peerId, args.files);
    case 'retry': {
      const prior = retrySource(args.id);
      return startSend(prior.peerId, [{ path: prior.path, name: prior.name }], new Map([[prior.path, prior]]));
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
input.on('close', async () => {
  for (const offer of offers.values()) offer.finish(false);
  transport.stop();
  search?.stop();
  await browserShare?.stop();
  db.close();
});
