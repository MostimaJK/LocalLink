const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {LocalSend}=require('../src/js/network/localsend');
const root=fs.mkdtempSync(path.join(os.tmpdir(),'ll-resume-'));
const offers=[],results=[];
function make(name){
 const dataDir=path.join(root,name);
 fs.mkdirSync(dataDir,{recursive:true});
 return new LocalSend({dataDir,receiveDir:path.join(dataDir,'received'),port:0,discovery:false,maxBytes:1e8,alias:()=>name,accept:async offer=>{offers.push(offer);return true},result:r=>results.push(r)});
}
(async()=>{
 const a=make('a');let b=make('b');
 try{
  await a.start();await b.start();
  const id='localsend:'+b.fingerprint;
  a.observe(b.info(),'127.0.0.1');
  const file=path.join(root,'data.bin'),data=require('crypto').randomBytes(8*1024*1024+17);
  fs.writeFileSync(file,data);
  const progress=b.progress.bind(b);
  let cut=false;
  b.progress=(task,bytes,status)=>{
   progress(task,bytes,status);
   if(!cut&&bytes>1024*1024){
    cut=true;
    for(const session of b.sessions.values())for(const f of session.files.values())f.req?.destroy();
   }
  };
  await assert.rejects(a.send(id,file));
  for(let i=0;i<100&&b.sessions.size;i++)await new Promise(r=>setTimeout(r,20));
  const prior=results.findLast(r=>r.direction==='outgoing');
  assert(prior.resumeId);
  b.stop();b=make('b');await b.start();a.observe(b.info(),'127.0.0.1');
  const sent=await a.send(id,file,{retryMap:new Map([[file,prior]])});
  assert(sent.resumedBytes>0);
  assert.equal(offers.at(-1).requiredBytes,data.length-sent.resumedBytes);
  assert.deepEqual(fs.readFileSync(results.findLast(r=>r.status==='received').path),data);
  console.log('Verified HTTPS retry after restart. Bytes saved:',sent.resumedBytes);
  const resume=require('../lib/resume.cjs');
  const dir=b.opts.receiveDir;
  const request={resumeId:prior.resumeId,fileName:'data.bin',size:data.length,streamDigest:true};
  const owner='localsend:'+a.fingerprint;
  const {file:cache}=resume.inspect(dir,owner,request);
  fs.mkdirSync(path.dirname(cache),{recursive:true});
  fs.writeFileSync(cache,Buffer.alloc(1200,7));
  assert.equal(resume.inspect(dir,'localsend:other',request).offset,0);
  await assert.rejects(a.send(id,file,{retryMap:new Map([[file,prior]])}),/integrity|422/i);
  assert(!fs.existsSync(cache));
  fs.mkdirSync(path.dirname(cache),{recursive:true});
  fs.writeFileSync(cache,data.subarray(0,1500));
  fs.utimesSync(cache,new Date(0),new Date(0));
  await resume.prune(dir);assert(!fs.existsSync(cache));
  fs.writeFileSync(cache,data.subarray(0,1000));
  fs.writeFileSync(file,data.subarray(1));
  const changed=await a.send(id,file,{retryMap:new Map([[file,prior]])});
  assert.equal(changed.resumedBytes,0);assert.notEqual(changed.resumeId,prior.resumeId);
  const info=b.info();delete info.locallink.resume;
  a.observe(info,'127.0.0.1');
  const legacy=await a.send(id,file);
  assert.equal(legacy.resumedBytes,0);assert.equal(legacy.resumeId,undefined);
  const c=make('c');
  try{
   await c.start();a.observe(c.info(),'127.0.0.1');
   a.setBandwidth({upload:8});
   const start=performance.now();
   await Promise.all([a.send(id,file),a.send('localsend:'+c.fingerprint,file)]);
   assert.deepEqual(fs.readFileSync(path.join(c.opts.receiveDir,'data.bin')),data.subarray(1));
   assert(performance.now()-start>1700);
   console.log('Two simultaneous HTTPS receivers shared 8 MB/s in',Math.round(performance.now()-start),'ms');
  }finally{c.stop();}
  console.log('Verified changed source, corrupt prefix rejection, peer isolation and expiry');
 }finally{a.stop();b.stop();fs.rmSync(root,{recursive:true,force:true});}
})().catch(e=>{console.error(e);process.exitCode=1;});
