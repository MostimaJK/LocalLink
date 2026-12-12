'use strict';

const { createPrivateKey, X509Certificate } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { backup, DatabaseSync } = require('node:sqlite');

const importedName = 'electron-profile';
const activeStates = new Set(['queued', 'preparing', 'awaiting', 'transferring', 'confirming', 'receiving', 'verifying']);

function identifyProfile(source) {
  if (!fs.statSync(source).isDirectory()) throw new Error('Select the Electron profile folder');
  const certFile = path.join(source, 'locallink-tls.json');
  if (!fs.existsSync(certFile)) return;
  const pem = JSON.parse(fs.readFileSync(certFile, 'utf8'));
  if (!new X509Certificate(pem.cert).checkPrivateKey(createPrivateKey(pem.private))) {
    throw new Error('The profile has an invalid LocalLink certificate');
  }
}

function readSettings(db) {
  return new Map(db.prepare('SELECT key, value FROM settings').all().map(row => {
    let value;
    try { value = JSON.parse(row.value); } catch { value = row.value; }
    return [row.key, value];
  }));
}

async function copyFolder(root, destination, name) {
  const source = path.join(root, name);
  if (!fs.existsSync(source)) return;
  await fs.promises.cp(source, path.join(destination, name), {
    recursive: true,
    errorOnExist: true,
    force: false,
    filter: async file => {
      const stat = await fs.promises.lstat(file);
      if (stat.isSymbolicLink() || (!stat.isFile() && !stat.isDirectory())) {
        throw new Error('The Electron profile contains a linked or unsupported file');
      }
      return true;
    },
  });
}

async function captureProfile(sourcePath, dataDir, beforeCommit = () => {}) {
  const source = fs.realpathSync(sourcePath);
  const destination = path.join(dataDir, importedName);
  if (fs.existsSync(destination)) throw new Error('An Electron profile has already been imported');
  fs.mkdirSync(dataDir, { recursive: true });
  const canonicalData = fs.realpathSync(dataDir);
  const stage = fs.mkdtempSync(path.join(canonicalData, 'profile-import-'));
  try {
    const database = path.join(source, 'orbit.db');
    if (!fs.lstatSync(database).isFile()) throw new Error('This folder does not contain an Electron profile');
    identifyProfile(source);
    const original = new DatabaseSync(database, { readOnly: true });
    const snapshot = path.join(stage, 'orbit.db');
    try {
      await backup(original, snapshot);
    } finally {
      original.close();
    }
    const copied = new DatabaseSync(snapshot, { readOnly: true });
    let transfers;
    try {
      if (Object.values(copied.prepare('PRAGMA quick_check').get())[0] !== 'ok') {
        throw new Error('The copied database did not pass its integrity check');
      }
      readSettings(copied);
      copied.prepare('SELECT username FROM users LIMIT 1').get();
      transfers = copied.prepare('SELECT count(*) AS count FROM locallink_transfers WHERE json_valid(payload)').get().count;
      const invalid = copied.prepare('SELECT id FROM locallink_transfers WHERE NOT json_valid(payload) LIMIT 1').get();
      if (invalid) throw new Error('The Electron profile contains an invalid transfer record');
    } finally {
      copied.close();
    }
    for (const name of ['config.json', 'locallink-tls.json']) {
      const input = path.join(source, name);
      if (!fs.existsSync(input)) continue;
      if (!fs.lstatSync(input).isFile()) throw new Error('The Electron profile contains a linked configuration');
      JSON.parse(await fs.promises.readFile(input, 'utf8'));
      await fs.promises.copyFile(input, path.join(stage, name), fs.constants.COPYFILE_EXCL);
    }
    identifyProfile(stage);
    await copyFolder(source, stage, 'avatars');
    await copyFolder(source, stage, 'locallink-outbox');
    await fs.promises.writeFile(path.join(stage, 'source.json'), JSON.stringify({ source }), { flag: 'wx' });
    beforeCommit();
    await fs.promises.rename(stage, destination);
    return { transfers, restartRequired: true };
  } finally {
    if (fs.existsSync(stage) && path.dirname(fs.realpathSync(stage)) === canonicalData) {
      await fs.promises.rm(stage, { recursive: true, force: true });
    }
  }
}

function openImported(dataDir) {
  const profile = path.join(dataDir, importedName);
  const file = path.join(profile, 'orbit.db');
  if (!fs.existsSync(file)) return null;
  const { source } = JSON.parse(fs.readFileSync(path.join(profile, 'source.json'), 'utf8'));
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    const settings = readSettings(db);
    const alias = db.prepare('SELECT username FROM users LIMIT 1').get()?.username;
    return { profile, source, db, alias, settings };
  } catch (error) {
    db.close();
    throw error;
  }
}

function transferRecords(imported) {
  const rows = imported.db.prepare('SELECT id, peerId, startedAt, name, status, direction, payload FROM locallink_transfers ORDER BY startedAt');
  return (function* () {
    for (const row of rows.iterate()) {
      const { payload, ...columns } = row;
      const record = { ...JSON.parse(payload), ...columns, legacy: true };
      if (activeStates.has(record.status)) {
        record.status = 'failed';
        record.error = 'Transfer interrupted before profile import';
      }
      yield record;
    }
  })();
}

module.exports = { captureProfile, openImported, transferRecords, importedName, identifyProfile };
