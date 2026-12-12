'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { Readable, Transform } = require('node:stream');
const { pipeline } = require('node:stream/promises');

const repository = 'MostimaJK/LocalLink';
const api = 'https://api.github.com/repos/' + repository + '/releases?per_page=15';
const allowedHosts = new Set(['api.github.com', 'github.com', 'release-assets.githubusercontent.com', 'objects.githubusercontent.com']);
const sizeLimit = 82049836;

function compare(left, right) {
  const a = left.split('.').map(Number);
  const b = right.split('.').map(Number);
  return a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
}

function pickUpdate(releases, current) {
  if (!/^\d+\.\d+\.\d+$/.test(current) || !Array.isArray(releases)) throw new Error('Invalid update version list');
  const candidates = [];
  for (const release of releases) {
    const match = /^tauri-windows-preview-(\d+\.\d+\.\d+)$/.exec(release.tag_name);
    if (!match || release.draft || compare(match[1], current) <= 0) continue;
    const version = match[1];
    const name = 'LocalLink-' + version + '-Tauri-Preview-Portable.exe';
    const base = 'https://github.com/' + repository + '/releases/download/' + release.tag_name + '/';
    const file = release.assets?.find(asset => asset.name === name && asset.browser_download_url === base + name);
    const manifest = release.assets?.find(asset => asset.name === 'SHA256SUMS.txt' &&
      asset.browser_download_url === base + 'SHA256SUMS.txt');
    if (!file || !manifest || !Number.isSafeInteger(file.size) || file.size <= 0 || file.size > sizeLimit) continue;
    candidates.push({ version, name, size: file.size, file: file.browser_download_url, manifest: manifest.browser_download_url });
  }
  return candidates.sort((a, b) => compare(b.version, a.version))[0] || null;
}

async function fetchTrusted(start, fetcher, signal) {
  let url = new URL(start);
  for (let jumps = 0; jumps < 5; jumps++) {
    if (url.protocol !== 'https:' || !allowedHosts.has(url.hostname) || url.username || url.password || url.port) {
      throw new Error('Invalid update download host');
    }
    const response = await fetcher(url, { headers: { 'User-Agent': 'LocalLink-Tauri' }, redirect: 'manual', signal });
    if (response.ok) return response;
    if (![301, 302, 303, 307, 308].includes(response.status)) throw new Error('Update request failed (' + response.status + ')');
    const location = response.headers.get('location');
    if (!location) throw new Error('Update redirect did not include a destination');
    await response.body?.cancel();
    url = new URL(location, url);
  }
  throw new Error('Too many update redirects');
}

async function readText(response, maxBytes) {
  const chunks = [];
  let length = 0;
  for await (const chunk of Readable.fromWeb(response.body)) {
    length += chunk.length;
    if (length > maxBytes) throw new Error('Update metadata is too large');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

async function checkUpdate(current, fetcher = fetch) {
  const response = await fetchTrusted(api, fetcher, AbortSignal.timeout(10000));
  return pickUpdate(JSON.parse(await readText(response, 2 * 1024 * 1024)), current);
}

async function downloadUpdate(candidate, dataDir, report = () => {}, fetcher = fetch) {
  const signal = AbortSignal.timeout(20 * 60 * 1000);
  const manifest = await readText(await fetchTrusted(candidate.manifest, fetcher, signal), 64 * 1024);
  const rows = manifest.split(/\r?\n/).map(line => /^([a-f0-9]{64})\s+\*?([^\r\n]+)$/i.exec(line.trim()));
  const hashes = rows.filter(row => row?.[2] === candidate.name).map(row => row[1].toLowerCase());
  if (hashes.length !== 1) throw new Error('The Tauri release has no unique checksum for this file');
  const downloadDir = path.join(dataDir, 'tauri-downloads');
  await fs.promises.mkdir(downloadDir, { recursive: true });
  const destination = path.join(downloadDir, crypto.randomUUID() + '.pending');
  const hash = crypto.createHash('sha256');
  let bytes = 0;
  let lastReport = 0;
  try {
    const response = await fetchTrusted(candidate.file, fetcher, signal);
    await pipeline(Readable.fromWeb(response.body), new Transform({
      transform(chunk, encoding, callback) {
        bytes += chunk.length;
        if (bytes > candidate.size || bytes > sizeLimit) return callback(new Error('Update exceeded its declared size'));
        hash.update(chunk);
        if (Date.now() - lastReport >= 250) {
          lastReport = Date.now();
          report(bytes);
        }
        callback(null, chunk);
      },
    }), fs.createWriteStream(destination, { flags: 'wx' }), { signal });
    const sha256 = hash.digest('hex');
    if (bytes !== candidate.size || sha256 !== hashes[0]) throw new Error('Update download checksum mismatch');
    report(bytes);
    return { file: destination, sha256, version: candidate.version };
  } catch (error) {
    await fs.promises.unlink(destination).catch(() => {});
    throw error;
  }
}

module.exports = { pickUpdate, checkUpdate, downloadUpdate };
