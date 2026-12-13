const {LocalSend}=require('../../../desktop/src/js/network/localsend');
const fs=require('fs'),path=require('path'),crypto=require('crypto'),assert=require('assert/strict');
const {spawn}=require('child_process');
const root=fs.mkdtempSync(path.join(require('os').tmpdir(),'ll-interop-mobile-'));
const file=path.join(root,'sample.bin'),data=crypto.randomBytes(2200000);
fs.writeFileSync(file,data);
const sha=crypto.createHash('sha256').update(data).digest('hex');
const records=[];let cut=true;
const service=new LocalSend({alias:()=>'PC',port:0,discovery:false,dataDir:root,receiveDir:path.join(root,'pc'),maxBytes:1e8,accept:async()=>true,result:r=>records.push(r)});
(async()=>{
 const progress=service.progress.bind(service);
 service.progress=(task,n,status)=>{
  progress(task,n,status);
  if(cut&&status==='receiving'&&n>262144){
   cut=false;for(const s of service.sessions.values())for(const f of s.files.values())f.req?.destroy();
  }
 };
 await service.start();
 const proc=spawn('java',['-cp',process.argv[2],'com.locallink.mobile.Peer',process.argv[3],path.join(root,'phone'),'127.0.0.1:'+service.port,file],{stdio:['pipe','pipe','inherit']});
 let log='';proc.stdout.on('data',chunk=>log+=chunk);
 async function wait(s){for(let n=0;n<300;n++){if(log.includes(s))return;if(proc.exitCode!==null)break;await new Promise(r=>setTimeout(r,100));}throw Error('Missing '+s+' '+log);}
 try{
  await wait('SENT');
  assert.deepEqual(fs.readFileSync(path.join(root,'pc','sample.bin')),data);
  assert(records.some(r=>r.text==='from Android'));
  assert(records.some(r=>r.status==='received'&&r.resumedBytes>0));
  for(const name of ['a.bin','b.bin'])assert.deepEqual(fs.readFileSync(path.join(root,'pc','folder',name)),data);
  const peer=await service.discover('127.0.0.1:'+log.match(/READY (\d+)/)[1]);
  await service.sendMessage(peer.id,'from desktop');
  await wait('TEXT from desktop');
  await assert.rejects(service.send(peer.id,file));await wait('CUT');
  const prior=records.findLast(r=>r.direction==='outgoing'&&r.status==='failed');
  await new Promise(r=>setTimeout(r,300));
  const result=await service.send(peer.id,file,{retryMap:new Map([[file,prior]])});
  assert(result.resumedBytes>0);await wait('RECEIVED '+sha);
  console.log('PASS bidirectional TLS files, batch folders, messages and interrupted transfers resumed both ways');
 }finally{proc.stdin.end('q');service.stop();}
})().catch(e=>{console.error(e);service.stop();process.exitCode=1;});
