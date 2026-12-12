'use strict';

const { randomUUID } = require('node:crypto');
const { mkdirSync } = require('node:fs');
const { hostname, networkInterfaces } = require('node:os');
const path = require('node:path');
const readline = require('node:readline');
const { DatabaseSync } = require('node:sqlite');
const { checkUpdate, downloadUpdate } = require('./portable-update.cjs');

const fs = require('node:fs');
const { captureProfile, openImported, transferRecords, importedName, identifyProfile } = require('./profile.cjs');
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
let importing = false;
let updateCandidate;
let stagedUpdate;
let updateDownload;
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

const desktopAssets = fs.existsSync(sharePath) ? path.join(__dirname, 'desktop') : path.resolve(__dirname, '../../desktop');
const finder = require(path.join(desktopAssets, 'lib/local-search.cjs'));
const { createEngine } = require(path.join(desktopAssets, 'lib/bundled-everything.cjs'));
const es = path.join(desktopAssets, 'vendor/everything-es/es.exe');
const engineFile = path.join(desktopAssets, 'vendor/everything-engine/Everything.exe');
const engine = createEngine(engineFile, path.join(dataDir, 'search-index'));
db.exec('CREATE TABLE IF NOT EXISTS local_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
const getLocalSetting = db.prepare('SELECT value FROM local_settings WHERE key=?');
const putLocalSetting = db.prepare('INSERT INTO local_settings VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value');
let searchFolder = getLocalSetting.get('searchFolder')?.value || settings.get('search.manualFolder') || '';
let useIndex = (getLocalSetting.get('searchIndex')?.value ?? String(settings.get('search.useIndex') !== false)) === 'true';
let searchResults = new Set();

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
    searchFolder, searchIndex: useIndex,
    update: {
      checked: updateCandidate !== undefined,
      version: updateCandidate?.version,
      size: updateCandidate?.size,
      downloaded: updateDownload?.bytes,
      downloading: updateDownload?.active === true,
      ready: Boolean(stagedUpdate),
      error: updateDownload?.error,
    },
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

function startJob(operation) {
  if (importing || applying) throw new Error('Wait for the current operation to complete');
  const id = randomUUID();
  if (jobs.size >= 20) {
    const finished = [...jobs.values()].find(job => job.state !== 'sending');
    if (!finished) throw new Error('Too many active sends');
    jobs.delete(finished.id);
  }
  const job = { id, state: 'sending' };
  jobs.set(id, job);
  Promise.resolve().then(operation).then(
    () => { job.state = 'finished'; },
    error => { job.state = 'failed'; job.error = error.message; },
  );
  return id;
}

function httpsPeer(peerId) {
  const peer = transport.peers.get(peerId);
  if (!peer || peer.protocol !== 'https') throw new Error('This preview can send to HTTPS peers only');
  return peer;
}

function startSend(peerId, files, retryMap) {
  httpsPeer(peerId);
  const paths = files.map(file => file.path);
  const names = new Map(files.map(file => [file.path, file.name]));
  return startJob(() => transport.sendBatch(peerId, paths, { names, retryMap }));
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
    case 'check_update': {
      if (applying || updateDownload?.active) throw new Error('An update is already in progress');
      const candidate = await checkUpdate(args.current);
      if (candidate?.version !== stagedUpdate?.version && stagedUpdate) {
        await fs.promises.unlink(stagedUpdate.file).catch(() => {});
        stagedUpdate = undefined;
      }
      updateCandidate = candidate;
      updateDownload = undefined;
      return snapshot();
    }
    case 'download_update': {
      if (!updateCandidate || updateDownload?.active || applying || stagedUpdate) throw new Error('No new update is ready to download');
      const pending = { bytes: 0, active: true };
      updateDownload = pending;
      downloadUpdate(updateCandidate, dataDir, bytes => { pending.bytes = bytes; }).then(
        update => { stagedUpdate = update; pending.active = false; },
        error => { pending.error = error.message; pending.active = false; },
      );
      return null;
    }
    case 'apply_update': {
      if (!stagedUpdate) throw new Error('Download and verify a Tauri update first');
      if (process.platform !== 'win32' || applying || importing || importIsBusy()) {
        throw new Error('Finish active transfers and browser sharing before updating');
      }
      applying = true;
      try {
        const updater = require(path.join(desktopAssets, 'lib/update-restart.js'));
        const job = await updater.prepare({
          ...stagedUpdate, target: args.target, userData: dataDir, portable: true, pid: args.pid,
        });
        await updater.start(job);
        await fs.promises.unlink(stagedUpdate.file).catch(() => {});
        return { id: job.id };
      } catch (error) {
        applying = false;
        throw error;
      }
    }
    case 'update_ready': {
      if (typeof args.id !== 'string' || !/^[a-f0-9-]{36}$/.test(args.id)) return null;
      const job = path.join(dataDir, 'locallink-updates', args.id);
      const config = JSON.parse(await fs.promises.readFile(path.join(job, 'config.json'), 'utf8'));
      if (config.id === args.id && config.version === args.current && config.portable === true &&
          path.resolve(config.target).toLowerCase() === path.resolve(args.target).toLowerCase()) {
        await fs.promises.writeFile(path.join(job, 'app-ready'), '1');
      }
      return null;
    }
    case 'device_history': return deviceHistory(args);
    case 'begin_profile_import': beginImport(); return null;
    case 'verify_profile_certificate': {
      if (!importing || importIsBusy()) throw new Error('Finish active transfers before importing');
      const directory = fs.realpathSync(args.path);
      if (path.dirname(directory) !== fs.realpathSync(dataDir) || !path.basename(directory).startsWith('profile-import-')) {
        throw new Error('Invalid import staging folder');
      }
      identifyProfile(directory);
      return null;
    }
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
    case 'decide': {
      const offer = offers.get(args.id);
      if (!offer) throw new Error('This offer has expired');
      offer.finish(args.accept === true);
      return null;
    }
    case 'search_config': return { searchFolder, useIndex };
    case 'search_folder': {
      const directory = await fs.promises.realpath(args.path);
      if (!(await fs.promises.stat(directory)).isDirectory()) throw new Error('Choose a search folder');
      searchFolder = directory;
      searchResults.clear();
      putLocalSetting.run('searchFolder', directory);
      return directory;
    }
    case 'search_index': {
      if (typeof args.enabled !== 'boolean') throw new Error('Invalid search preference');
      useIndex = args.enabled;
      putLocalSetting.run('searchIndex', String(useIndex));
      if (!useIndex) engine.stop();
      return null;
    }
    case 'search': {
      if (typeof args.query !== 'string') throw new Error('Enter a filename');
      searchResults.clear();
      const backend = process.platform === 'win32' && useIndex && fs.existsSync(es) ? { command: es, engine } : null;
      const search = await finder.search(searchFolder, args.query, backend);
      searchResults = new Set(search.results.map(result => result.path));
      return search;
    }
    case 'authorize_search_result': {
      if (!searchResults.has(args.path)) throw new Error('Search for this item again');
      return (await finder.validate(searchFolder, args.path, true)).path;
    }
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
    case 'send': return startSend(args.peerId, args.files);
    case 'retry': {
      const row = readTransfer.get(args.id);
      const prior = row && JSON.parse(row.record);
      if (!prior || prior.direction !== 'outgoing' || !['failed', 'cancelled'].includes(prior.status)) {
        throw new Error('Only failed or cancelled sends can be retried');
      }
      if (prior.legacy) throw new Error('Select the original file to send it again');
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
  engine.stop();
  await browserShare?.stop();
  db.close();
});
