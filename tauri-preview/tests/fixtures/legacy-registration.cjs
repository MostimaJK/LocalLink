'use strict';

const path = require('node:path');
const { LocalSend } = require('../../../desktop/src/js/network/localsend.js');
const discoveryPort = Number(process.argv[3]) || 0;
let ready = false;
const sendMode = process.argv[4];
const transport = new LocalSend({
  alias: () => 'LocalLink 1.2.3 fixture',
  dataDir: process.argv[2],
  receiveDir: path.join(process.argv[2], 'received'),
  accept: async () => {
    process.stdout.write(JSON.stringify({ offered: true }) + '\n');
    if (sendMode === 'hold') return new Promise(() => {});
    return sendMode === 'accept';
  },
  result: record => {
    if (record.status === 'received') process.stdout.write(JSON.stringify({ received: record.path }) + '\n');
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
transport.start().then(info => {
  process.stdout.write(JSON.stringify(info) + '\n');
  ready = true;
}).catch(error => {
  process.stderr.write(error.message + '\n');
  process.exitCode = 1;
});
process.stdin.resume();
process.stdin.on('end', () => transport.stop());
