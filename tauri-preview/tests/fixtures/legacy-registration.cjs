'use strict';

const path = require('node:path');
const { LocalSend } = require('../../../desktop/src/js/network/localsend.js');
const discoveryPort = Number(process.argv[3]) || 0;
let ready = false;
const sendMode = process.argv[4];
const receipts = new Map();
const transport = new LocalSend({
  alias: () => 'LocalLink 1.2.3 fixture',
  dataDir: process.argv[2],
  receiveDir: path.join(process.argv[2], 'received'),
  accept: async offer => {
    process.stdout.write(JSON.stringify({ offered: true, names: offer.files.map(file => file.name) }) + '\n');
    if (sendMode === 'hold') return new Promise(() => {});
    return sendMode === 'accept' || sendMode === 'approve_control';
  },
  pair: async peer => {
    process.stdout.write(JSON.stringify({ pairedPeer: peer.id }) + '\n');
    return sendMode === 'approve_control';
  },
  lookupReceipt: (peer, id) => receipts.get(peer + ':' + id),
  result: record => {
    if (record.status !== 'received') return;
    if (record.authenticated && record.receiptId) receipts.set(record.peerId + ':' + record.receiptId, record);
    process.stdout.write(JSON.stringify({ received: record.path, authenticated: record.authenticated, text: record.text }) + '\n');
  },
  port: 0,
  discovery: discoveryPort !== 0,
  discoveryPort,
  peer: peer => {
    if (ready && discoveryPort) process.stdout.write(JSON.stringify({ peer }) + '\n');
  },
});
const route = transport.route.bind(transport);
transport.route = (request, response) => {
  if (ready && discoveryPort && request.method === 'POST' && request.url === '/api/localsend/v2/register') {
    process.stdout.write(JSON.stringify({ registered: true }) + '\n');
  }
  return route(request, response);
};
transport.start().then(async info => {
  process.stdout.write(JSON.stringify(info) + '\n');
  ready = true;
  if (sendMode === 'control') {
    const port = Number(process.argv[5]);
    const peer = await transport.discover('127.0.0.1:' + port);
    const result = await transport.request(peer, 'locallink-pair', { info: transport.info() });
    const input = require('node:readline').createInterface({ input: process.stdin });
    const words = require('node:events').once(input, 'line');
    process.stdout.write(JSON.stringify({ paired: result.paired }) + '\n');
    const [text] = await words;
    const record = await transport.sendMessage(peer.id, text);
    process.stdout.write(JSON.stringify({ text: record.status }) + '\n');
    input.close();
  }
  if (sendMode === 'send') {
    const port = Number(process.argv[5]);
    const peer = await transport.discover('127.0.0.1:' + port);
    const record = await transport.send(peer.id, process.argv[6]);
    process.stdout.write(JSON.stringify({ sent: record.status }) + '\n');
  }
}).catch(error => {
  process.stderr.write(error.message + '\n');
  process.exitCode = 1;
});
process.stdin.resume();
process.stdin.on('end', () => transport.stop());
