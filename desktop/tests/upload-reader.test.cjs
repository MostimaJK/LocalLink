const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const crypto=require('node:crypto');
const {nativeUpload,uploadChunks}=require('../lib/file-digest.cjs');
const SocketManager=require('../src/js/network/socket');

test('bounded queue waits, allows cancellation and rejects replaced connections',async()=>{
  const sock={__orbitKey:'test'};
  const queue=Array(16).fill(1);
  const state={connections:new Map([['peer',sock]]),_writeQueues:new Map([['test',queue]])};
  const wait=cancel=>SocketManager.prototype.waitForFileCapacity.call(state,'peer',null,cancel,sock);
  await wait(()=>true);
  let finished=false;
  const pending=wait(()=>false).then(()=>finished=true);
  await new Promise(resolve=>setTimeout(resolve,25));
  assert.equal(finished,false);
  queue.pop();
  await pending;
  state.connections.set('peer',{});
  await assert.rejects(wait(()=>false),/closed/);
});

test('native uploader handles empty, truncated and interrupted reads', {skip:!nativeUpload},async()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'ll-reader-'));
  const file=path.join(dir,'source');
  const headers=[];
  const req={addTrailers:t=>headers.push(t)};
  try{
    fs.writeFileSync(file,'');
    const read=size=>uploadChunks({path:file,size},req);
    assert.deepEqual(await Array.fromAsync(read(0)),[]);
    assert.equal(headers.pop()['X-LocalLink-SHA256'],crypto.createHash('sha256').digest('hex'));
    const size=1024*1024;
    fs.writeFileSync(file,Buffer.alloc(size));
    const chunks=read(size);
    assert.equal((await chunks.next()).value.length,256*1024);
    fs.truncateSync(file,1);
    await assert.rejects(chunks.next());
    await assert.rejects(read(size).next());
    fs.writeFileSync(file,Buffer.alloc(size));
    const cancelled=read(size);
    await cancelled.next();
    req.destroyed=true;
    assert.equal((await cancelled.next()).done,true);
    assert.equal(headers.length,0);
  } finally {fs.rmSync(dir,{recursive:true,force:true});}
});
test('four independent encrypted uploads keep data and digests separate',async()=>{
  const {LocalSend}=require('../src/js/network/localsend');
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'ll-concurrent-'));
  const received=[];
  function make(alias){
    const dataDir=path.join(root,alias);
    fs.mkdirSync(dataDir);
    return new LocalSend({dataDir,receiveDir:path.join(dataDir,'received'),port:0,discovery:false,
      alias:()=>alias,accept:async()=>true,result:r=>{if(r.status==='received')received.push(r.path);}});
  }
  const a=make('a'), peers=Array.from({length:4},(_,i)=>make('peer'+i));
  try{
    await a.start();
    for(const b of peers){await b.start();a.observe(b.info(),'127.0.0.1');}
    const files=Array.from({length:4},(_,i)=>{
      const file=path.join(root,i+'.bin');
      fs.writeFileSync(file,crypto.randomBytes(4*1024*1024+i));
      return file;
    });
    const tasks=await Promise.all(files.map((file,i)=>a.send('localsend:'+peers[i].fingerprint,file)));
    assert.ok(tasks.every(t=>t.status==='delivered'));
    assert.equal(received.length,4);
    for(const dest of received){
      assert.deepEqual(fs.readFileSync(dest),fs.readFileSync(path.join(root,path.basename(dest))));
    }
  }finally{a.stop();for(const b of peers)b.stop();fs.rmSync(root,{recursive:true,force:true});}
});
