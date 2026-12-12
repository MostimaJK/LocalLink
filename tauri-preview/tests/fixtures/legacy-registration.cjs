'use strict';

const { LocalSend } = require('../../../desktop/src/js/network/localsend.js');
const transport = new LocalSend({
  alias: () => 'LocalLink 1.2.3 fixture',
  dataDir: process.argv[2],
  port: 0,
  discovery: false,
});
transport.start().then(info => {
  process.stdout.write(JSON.stringify(info) + '\n');
}).catch(error => {
  process.stderr.write(error.message + '\n');
  process.exitCode = 1;
});
process.stdin.resume();
process.stdin.on('end', () => transport.stop());
