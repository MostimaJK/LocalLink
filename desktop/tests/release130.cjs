'use strict';
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),assert=require('node:assert/strict');
const createLink=require('../lib/temp-link.cjs'),{LocalSend}=require('../src/js/network/localsend');
const {hasBlake,createBodyDigest}=require('../lib/file-digest.cjs');
const root=fs.mkdtempSync(path.join(os.tmpdir(),'ll130-'));
const file=path.join(root,'source.bin');
const data=require('node:crypto').randomBytes(4*1024*1024);
fs.writeFileSync(file,data);
async function links(){
 const settings={address:'127.0.0.1',minutes:5,pin:true,allowHttp:true,file,limit:1};
 await assert.rejects(createLink({...settings,allowHttp:false}));
 const link=await createLink(settings);
 try{
  const {url,code}=link.state();
  const download=pin=>fetch(url,{method:'POST',body:new URLSearchParams({pin})});
  assert.equal((await fetch(url)).status,200);
  assert.equal((await download('bad')).status,403);
  assert.equal(link.state().remaining,1);
  const results=await Promise.allSettled([download(code),download(code)]);
  const passed=results.filter(r=>r.value?.status===200);
  assert.equal(passed.length,1);
  assert.deepEqual(Buffer.from(await passed[0].value.arrayBuffer()),data);
  assert.equal(link.state(),null);
 }finally{link.stop();}
 const other=await createLink({...settings,pin:false});
 try{
  fs.appendFileSync(file,'changed');
  assert.equal((await fetch(other.state().url,{method:'POST'})).status,409);
  fs.writeFileSync(file,data);
 }finally{other.stop();}
 console.log('PASS one-use link, PIN, parallel downloads, changed source');
}
async function transfer(){
 const results=[];
 function make(alias){
  const dataDir=path.join(root,alias);fs.mkdirSync(dataDir);
  return new LocalSend({dataDir,receiveDir:path.join(dataDir,'in'),port:0,alias:()=>alias,discovery:false,accept:async()=>true,result:r=>results.push(r)});
 }
 const a=make('sender'),b=make('receiver');
 try{
  await Promise.all([a.start(),b.start()]);
  const id=a.observe(b.info(),'127.0.0.1').id;
  await assert.rejects(a.sendBatch(id,[file],{expected:new Map([[file,'stale']])}),/Queued file changed/);
  let held;
  a.setBandwidth({upload:2});
  const original=a.progress.bind(a);
  a.progress=(t,n,s)=>{original(t,n,s);if(!held&&n>1024*1024)held=a.pauseBatch(t.id);};
  await assert.rejects(a.send(id,file));
  assert.equal(held.length,1);
  assert.equal(held[0].status,'paused');
  for(let i=0;i<100&&b.sessions.size;i++)await new Promise(r=>setTimeout(r,20));
  a.setBandwidth({});
  const delivered=await a.send(id,file,{retryMap:new Map([[file,held[0]]])});
  assert(delivered.resumedBytes>0);
  const received=results.findLast(r=>r.status==='received');
  assert.deepEqual(fs.readFileSync(received.path),data);
  const digest=createBodyDigest(hasBlake);digest.update(data);
  assert.deepEqual(received.integrity,{algorithm:hasBlake?'BLAKE3':'SHA-256',digest:digest.finish()});
  if(hasBlake)assert.equal(createBodyDigest(true).finish(),'af1349b9f5f9a1a6a0404dea36dcc9499bcb25c9adc112b7cc9a93cae41f3262');
  console.log('PASS paused batch, resumed',delivered.resumedBytes,'bytes, verified',received.integrity.algorithm);
 }finally{a.stop();b.stop();}
}
(async()=>{try{await links();await transfer();}finally{fs.rmSync(root,{recursive:true,force:true});}})().catch(e=>{console.error(e);process.exitCode=1;});
