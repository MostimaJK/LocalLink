// Run with ELECTRON_RUN_AS_NODE=1 and the packaged Electron runtime.
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { execFileSync } = require('node:child_process');
const Transfer = require('../src/js/network/transfer');
const size = 65536;
const bytes = require('node:crypto').randomBytes(8 * 1024 * 1024 + 7);
const source = 'desktop/src/js/views/chat-panel.js';
const root = path.resolve(__dirname, '../..');
async function run(code, fallback = false) {
  const helper = code.match(/function encodeAttachmentBytes[\s\S]*?\n\}/)?.[0] || '';
  const setup = fallback ? 'Uint8Array.prototype.toBase64 = undefined;' : '';
  const start = code.indexOf('async _sendFileChunks(');
  const method = code.slice(start, code.indexOf('\n  },', start) + 4);
  const events = [], chunks = [];
  const panel = vm.runInNewContext(setup + helper + '\n({' + method + '})', {
    CHUNK_SIZE: size, btoa, performance, setTimeout: setImmediate,
    window: {Protocol:{Types:{FILE_CHUNK:'chunk'}}, store:{
      getState:()=>({}), setState:s=>events.push(s.transferProgress.test.received)
    }}
  });
  panel._resumeRequests = {};
  panel._sendToRecipients = (_, type, p) => { if(type === 'chunk') chunks.push(p); };
  const session = {fileId:'test', data:bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.length),
    totalChunks:Math.ceil(bytes.length/size)};
  const t = performance.now();
  await panel._sendFileChunks(session,0);
  const elapsed = performance.now()-t;
  assert.equal(chunks.length,session.totalChunks);
  chunks.forEach(({chunkIndex,data},i)=>{
    assert.equal(chunkIndex,i);
    assert.equal(data,bytes.subarray(i*size,(i+1)*size).toString('base64'));
  });
  assert.equal(events.at(-1),session.totalChunks);
  return {ms:Math.round(elapsed),events:events.length};
}
(async()=>{
  const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(),'ll-read-'));
  const file = path.join(dir,'中文.bin');
  try {
    fs.writeFileSync(file,bytes);
    const read = (length,index)=>Transfer.prototype._makeChunkGenerator(file,length,index,size);
    const tail = await Array.fromAsync(read(bytes.length,127));
    assert.deepEqual(tail.map(c=>c.chunkIndex),[127,128]);
    assert.deepEqual(Buffer.concat(tail.map(c=>c.data)),bytes.subarray(127*size));
    assert.deepEqual(await Array.fromAsync(read(0,0)),[]);
    await assert.rejects(Array.fromAsync(read(bytes.length+1,128)),/EOF/);
  } finally { fs.rmSync(dir,{recursive:true}); }
  const current = fs.readFileSync(path.join(root,source),'utf8');
  console.log('fallback',await run(current,true));
  if(process.argv.includes('--bench')) {
    const old = execFileSync('git',['show','v1.2.3:'+source],{cwd:root,encoding:'utf8'});
    for(let i=0;i<5;i++) console.log({baseline:await run(old),current:await run(current)});
  } else console.log(await run(current));
})().catch(e=>{ console.error(e); process.exitCode=1; });
