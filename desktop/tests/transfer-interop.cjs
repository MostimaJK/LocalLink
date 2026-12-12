// Pass the path to an extracted v1.2.3 desktop directory with dependencies installed.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const current = require('../src/js/network/localsend');
const previous = require(path.resolve(process.argv[2], 'src/js/network/localsend'));
const root = fs.mkdtempSync(path.join(os.tmpdir(),'ll-interop-'));
const size = (process.argv.includes('--large') ? 10 : 1) * 1024 ** 3 + 13;
const received = [];
function peer(api, name) {
  const dataDir = path.join(root,name);
  fs.mkdirSync(dataDir);
  return new api.LocalSend({dataDir,receiveDir:path.join(dataDir,'inbox'),port:0,discovery:false,
    maxBytes:size+1024,alias:()=>name,accept:async()=>true,
    result:r=>{if (r.status==='received') received.push(r.path);}});
}
async function verify(a,b,source,expected) {
  a.observe(b.info(),'127.0.0.1');
  await a.send('localsend:'+b.fingerprint,source);
  assert.equal(received.length,1);
  const dest=received.pop();
  const sha=crypto.createHash('sha256');
  for await(const chunk of fs.createReadStream(dest))sha.update(chunk);
  assert.equal(sha.digest('hex'),expected);
  fs.unlinkSync(dest);
  console.log(a.info().alias,'->',b.info().alias,size,'bytes, SHA-256 verified');
}
(async()=>{
  const a=peer(current,'1.2.5'), b=peer(previous,'1.2.3');
  try {
    const file=path.join(root,'传输-大文件.bin');
    const sha=crypto.createHash('sha256');
    const data=crypto.randomBytes(1024*1024);
    for(let pos=0;pos<size;pos+=data.length){
      const chunk=data.subarray(0,Math.min(data.length,size-pos));
      fs.appendFileSync(file,chunk);
      sha.update(chunk);
    }
    const expected=sha.digest('hex');
    await a.start();await b.start();
    await verify(a,b,file,expected);
    await verify(b,a,file,expected);
  } finally { a.stop();b.stop();fs.rmSync(root,{recursive:true,force:true}); }
})().catch(e=>{console.error(e);process.exitCode=1;});
