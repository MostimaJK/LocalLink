'use strict';
// LocalSend v2 upload API. No implicit trust and no automatic acceptance.
const {hasBlake,fileDigest,createBodyDigest,nativeUpload,uploadChunks} = require('../../../lib/file-digest.cjs');
const https = require('https');
const http = require('http');
const dgram = require('dgram');
const net = require('net');
const os = require('os');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { Transform } = require('stream');
const { pipeline } = require('stream/promises');
const {Budget,normalizeLimits} = require('./bandwidth');
const {identity:diskIdentity,statIdentity}=require('../../../lib/transfer-staging');
const PREFIX = '/api/localsend/v2/';
const hash = value => crypto.createHash('sha256').update(value).digest('hex');
const normalize = value => String(value || '').replace(/:/g, '').toLowerCase();
async function jsonBody(req,limit=1024*1024) {
 let size=0;const chunks=[];
 for await(const chunk of req){size+=chunk.length;if(size>limit)throw new Error('Metadata too large');chunks.push(chunk);}
 return JSON.parse(Buffer.concat(chunks).toString());
}
function safeName(name) {
 return typeof name==='string' && name.length>0 && name.length<=180 && !/[<>:"/\\|?*\x00-\x1f]/.test(name) && !/[. ]$/.test(name) && !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name) && name!=='.' && name!=='..';
}
function validRelative(name){
 return typeof name==='string' && name.length<=4096 && name.split('/').every(part=>safeName(part)&&part.toLowerCase()!=='.locallink-partials');
}
async function destinationParent(root,name){
 let dir=root;
 for(const part of name.split('/').slice(0,-1)){
  dir=path.join(dir,part);
  try{await fs.promises.mkdir(dir);}catch(e){if(e.code!=='EEXIST')throw e;}
  const stat=await fs.promises.lstat(dir);
  if(!stat.isDirectory()||stat.isSymbolicLink())throw Error('Invalid destination directory');
 }
 return dir;
}
const resume=require('../../../lib/resume.cjs');
const manifestLimit=32*1024*1024;
const probeBytes=8*1024*1024;
const probeChunk=Buffer.alloc(64*1024);
function* probePayload(){
 for(let offset=0;offset<probeBytes;offset+=probeChunk.length)yield probeChunk;
}
class LocalSend {
 constructor(opts){this.routeTests=new Map();this.endpoints=new Map();this.manualEndpoints=new Map();this.uploadBudget=new Budget();this.downloadBudget=new Budget();this.setBandwidth(opts.bandwidth);this.opts={...opts,maxBytes:opts.maxBytes ?? Number.MAX_SAFE_INTEGER};this.peers=new Map();this.sessions=new Map();this.waiters=new Set();this.sockets=new Set();this.closed=false;this.outgoing=new Map();this.requests=new Set();this.idleMs=opts.idleTimeoutMs||120000;}
 setBandwidth(value){const limits=normalizeLimits(value);this.uploadBudget.set(limits.upload);this.downloadBudget.set(limits.download);}
 availableBytes(dir,volume){
  const disk=fs.statfsSync(dir);
  let available=disk.bavail*disk.bsize;
  for(const session of this.sessions.values()){
   if(session.volume!==volume)continue;
   available-=session.reservedBytes;
   // Bytes already written are reflected in statfs; reserve only outstanding bytes.
   for(const stream of session.writers)available+=stream.bytesWritten;
  }
  return Math.max(0,available);
 }
 get pending(){return this.waiters.size>0;}
 info(){return {alias:this.opts.alias(),version:'2.2',deviceModel:process.platform,deviceType:'desktop',fingerprint:this.fingerprint,port:this.port,protocol:'https',download:false,locallink:{clipboard:this.opts.clipboardManager?1:0,receipts:1,messages:1,speedTest:1,streamDigest:1,resume:1,...(hasBlake?{blake3:1}:{})}};}
 async start(){
  const certFile=path.join(this.opts.dataDir,'locallink-tls.json');
  let pem;
  if(fs.existsSync(certFile))pem=JSON.parse(fs.readFileSync(certFile,'utf8'));
  else {pem=await require('selfsigned').generate([{name:'commonName',value:'LocalLink'}],{keySize:2048,algorithm:'sha256'});fs.writeFileSync(certFile,JSON.stringify({private:pem.private,cert:pem.cert}),{mode:0o600,flag:'wx'});}
  if(this.closed)throw new Error('Transport stopped');
  this.fingerprint=hash(new crypto.X509Certificate(pem.cert).raw);
  this.pem=pem;
  this.server=https.createServer({key:pem.private,cert:pem.cert,requestCert:true,rejectUnauthorized:false},(req,res)=>{this.route(req,res).catch(error=>{if(!res.headersSent)res.writeHead(400);res.end();this.opts.error?.(error.message);});});
  this.server.requestTimeout=0;this.server.setTimeout(this.idleMs,socket=>socket.destroy());this.server.headersTimeout=15000;
  const listen=port=>new Promise((resolve,reject)=>{this.server.once('error',reject);this.server.listen(port,'0.0.0.0',()=>{this.server.removeListener('error',reject);resolve();});});
  try{await listen(this.opts.port??53317);}catch(error){if(error.code==='EADDRINUSE'&&this.opts.port==null)await listen(0);else throw error;}
  this.port=this.server.address().port;
  this.server.on('connection',socket=>{this.sockets.add(socket);socket.on('close',()=>this.sockets.delete(socket));});
  this.cleanup=setInterval(()=>this.sweep(),this.opts.cleanupIntervalMs||5000);
  // Receiving and manual registration only need HTTPS. Keep them available
  // when multicast is unavailable, and let Discover again retry the bind.
  await this.rediscover().catch(()=>{});
  if(this.closed)throw new Error('Transport stopped');
  return this.info();
 }
 async rediscover(){
  if(this.opts.discovery===false)return;
  if(this.closed)throw new Error('Transport stopped');
  if(this.discoveryStarting)return this.discoveryStarting;
  if(this.udp)return this.announce(true);
  this.discoveryStarting=this.startDiscovery();
  try{await this.discoveryStarting;}finally{this.discoveryStarting=null;}
 }
 async startDiscovery(){
  const socket=dgram.createSocket({type:'udp4',reuseAddr:true});
  try{
   await new Promise((resolve,reject)=>{
    socket.once('error',reject);
    socket.bind(this.opts.discoveryPort??53317,()=>{socket.removeListener('error',reject);resolve();});
   });
   if(this.closed)throw new Error('Transport stopped');
   socket.on('error',error=>this.opts.error?.(error.message));
   this.udp=socket;
   this.interfaces=new Set();
   socket.setMulticastTTL(1);
   socket.on('message',(bytes,r)=>{if(bytes.length>65536)return;try{const p=JSON.parse(bytes);this.observe(p,r.address);if(p.announce===true&&p.fingerprint!==this.fingerprint)this.announce(false);}catch{}});
   await this.announce(true);
   if(this.closed)throw new Error('Transport stopped');
   this.discoveryError=null;
   this.beacons=setInterval(()=>this.announce(true),10000);
  }catch(error){
   this.udp=null;
   this.discoveryError=error.message;
   try{socket.close();}catch{}
   throw error;
  }
 }
 refreshInterfaces(){
  const addresses=new Set(Object.values(os.networkInterfaces()).flat().filter(a=>a.family==='IPv4'&&!a.internal).map(a=>a.address));
  for(const ip of this.interfaces||[])if(!addresses.has(ip)){try{this.udp.dropMembership('224.0.0.167',ip);}catch{}this.interfaces.delete(ip);}
  for(const ip of addresses)if(!this.interfaces.has(ip))try{this.udp.addMembership('224.0.0.167',ip);this.interfaces.add(ip);}catch(error){this.opts.error?.(error.message);}
 }
 async announce(announce=true){
  if(!this.udp||this.closed||this.announcing)return;
  this.announcing=true;
  try{
   this.refreshInterfaces();const bytes=Buffer.from(JSON.stringify({...this.info(),announce}));
   // send() completes asynchronously. Do not change the socket interface before
   // the previous datagram has actually been submitted to the operating system.
   for(const ip of [...this.interfaces]){
    if(this.closed)break;
    try{this.udp.setMulticastInterface(ip);await new Promise((resolve,reject)=>this.udp.send(bytes,this.opts.discoveryPort??53317,'224.0.0.167',error=>error?reject(error):resolve()));}
    catch(error){this.opts.error?.(error.message);}
   }
  }finally{this.announcing=false;}
 }
 observe(p,ip,manual=false){
  if(!p||typeof p.alias!=='string'||p.alias.length>100||!net.isIP(ip)||!['http','https'].includes(p.protocol)||!Number.isInteger(p.port)||p.port<1||p.port>65535||!p.version?.startsWith('2.')||typeof p.fingerprint!=='string'||p.fingerprint.length>128||!p.fingerprint)return;
  if(normalize(p.fingerprint)===this.fingerprint)return;
  const id='localsend:'+normalize(p.fingerprint);
  if(manual)this.manualEndpoints.set(id,{ip,port:p.port,protocol:p.protocol,fingerprint:p.fingerprint});
  const peer={...p,ip,id,seen:Date.now()};this.peers.set(id,peer);
  if(!this.endpoints.has(id))this.endpoints.set(id,new Map());
  const entries=this.endpoints.get(id);
  for(const [key,value] of entries)if(Date.now()-value.seen>45000)entries.delete(key);
  entries.set(ip,peer);
  const localLinkClient=['clipboard','receipts','messages','speedTest','streamDigest'].some(key=>p.locallink?.[key]===1);
  this.opts.peer?.({userId:id,username:p.alias,manualEndpoint:this.manualEndpoints.has(id),usertag:'LocalSend',status:'online',ip,transport:'localsend',lastSeen:Date.now(),deviceType:p.deviceType,deviceModel:p.deviceModel,localLinkClient});
  return peer;
 }
 async route(req,res){
  const url=new URL(req.url,'https://localhost');const action=url.pathname.slice(PREFIX.length);
  const reply=(code,data)=>{res.writeHead(code,{'Content-Type':'application/json'});res.end(data?JSON.stringify(data):'');};
  if(!url.pathname.startsWith(PREFIX))return reply(404);
  const ip=req.socket.remoteAddress.replace(/^::ffff:/,'');
  const clientCert=req.socket.getPeerCertificate?.();
  const authenticatedPeerId=clientCert?.raw?'localsend:'+hash(clientCert.raw):null;
  if(action==='info'&&req.method==='GET')return reply(200,this.info());
  if(req.method!=='POST')return reply(405);
  if(action==='speed-upload' || action==='speed-download'){
   if(!authenticatedPeerId || !this.opts.canTestSpeed?.(authenticatedPeerId))return reply(403);
   if(this.probeServing)return reply(409);
   this.probeServing=true;
   const deadline=setTimeout(()=>req.socket.destroy(),30000);
   try{
    if(action==='speed-upload'){
     if(Number(req.headers['content-length'])!==probeBytes)return reply(400);
     let bytes=0;for await(const chunk of req){bytes+=chunk.length;if(bytes>probeBytes)return reply(400);}
     return reply(bytes===probeBytes?200:400,{bytes});
    }
    res.writeHead(200,{'Content-Type':'application/octet-stream','Content-Length':probeBytes});
    await pipeline(probePayload(),res);
    return;
   }finally{clearTimeout(deadline);this.probeServing=false;}
  }
  if(action==='register'){const p=await jsonBody(req);this.observe(p,ip);return reply(200,this.info());}
  const waiter=authenticatedPeerId||ip;
  if(action==='ll-workspace'){
   if(!authenticatedPeerId||!this.opts.workspace)return reply(403);
   try{return reply(200,await this.opts.workspace(authenticatedPeerId,await jsonBody(req,40*1024)));}
   catch{return reply(403);}
  }
  if(action==='locallink-clipboard'){
   const manager=this.opts.clipboardManager;
   if(!authenticatedPeerId || !manager?.allowed(authenticatedPeerId))return reply(403);
   if(!await manager.receive(authenticatedPeerId,await jsonBody(req,12*1024*1024)))return reply(403);
   return reply(200,{received:true});
  }
  if(action==='locallink-pair'){
   if(this.waiters.has(waiter)||this.waiters.size>=16)return reply(409);
   this.waiters.add(waiter);
   try{const body=await jsonBody(req);const peer=this.observe(body.info,ip);
    if(!peer||peer.id!==authenticatedPeerId||!this.opts.pair)return reply(403);
    if(!await this.opts.pair(peer))return reply(403);
    return reply(200,{paired:true});
   }finally{this.waiters.delete(waiter);}
  }
  if(action==='locallink-receipts'){
   if(!authenticatedPeerId)return reply(403);
   const {ids}=await jsonBody(req);
   if(!Array.isArray(ids)||ids.length>200)return reply(400);
   const confirmed=[];
   for(const id of ids){
    if(typeof id!=='string'||!/^[0-9a-f-]{36}$/.test(id))return reply(400);
    const record=this.opts.lookupReceipt?.(authenticatedPeerId,id);
    if(record?.diskIdentity&&record.path){
     try{if(diskIdentity(record.path,true)===record.diskIdentity)confirmed.push(id);}catch{}
    }
   }
   return reply(200,{confirmed});
  }
  if(action==='locallink-message'){
   if(this.waiters.has(waiter)||this.waiters.size>=16)return reply(409);
   this.waiters.add(waiter);
   try{
    const body=await jsonBody(req);
    if(typeof body.text!=='string'||!body.text.trim()||Buffer.byteLength(body.text)>65536)return reply(400);
    const peer=this.observe(body.info,ip);if(!peer)return reply(400);
    req.socket.setTimeout(0);
    const allowed=await this.opts.accept({peerId:peer.id,authenticatedPeerId:peer.id===authenticatedPeerId?authenticatedPeerId:null,alias:peer.alias,ip,files:[{name:body.text.slice(0,160),size:Buffer.byteLength(body.text)}],total:Buffer.byteLength(body.text)},res);
    if(!allowed||this.closed||res.destroyed)return reply(403);
    const task={id:crypto.randomUUID(),peerId:peer.id,authenticated:peer.id===authenticatedPeerId,name:'Message',kind:'text',text:body.text,direction:'incoming',startedAt:Date.now(),size:Buffer.byteLength(body.text),bytes:Buffer.byteLength(body.text)};
    this.publish(task,'received');return reply(200,{received:true});
   }finally{this.waiters.delete(waiter);}
  }
  if(action==='prepare-upload'){
   if(this.waiters.has(waiter)||this.waiters.size+this.sessions.size>=16)return reply(409);
   this.waiters.add(waiter);
   try{
    const body=await jsonBody(req,manifestLimit);this.observe(body.info,ip);const entries=Object.entries(body.files||{});
    if(!body.info?.fingerprint||!entries.length)return reply(400);
    let total=0;
    for(const [id,f] of entries){if((f.blake3&&(!hasBlake||f.streamDigest!==true))||!id||id.length>128||!validRelative(f.fileName)||!Number.isSafeInteger(f.size)||f.size<0||f.size>this.opts.maxBytes|| (f.sha256 && !/^[0-9a-f]{64}$/i.test(f.sha256)))return reply(400);total+=f.size;}
    if(!Number.isSafeInteger(total)||total>this.opts.maxBytes)return reply(400);
    const receiveDir=this.opts.receiveDir;
    await fs.promises.mkdir(receiveDir,{recursive:true});
    const volume=(await fs.promises.stat(receiveDir,{bigint:true})).dev;
    const slots=new Map();
    const keys=new Set();
    let requiredBytes=total;
    if(authenticatedPeerId==='localsend:'+normalize(body.info.fingerprint)){
     for(const [id,f] of entries){
      const slot=resume.inspect(receiveDir,authenticatedPeerId,f);
      if(!slot)continue;
      if(keys.has(slot.file))return reply(400);
      keys.add(slot.file);slots.set(id,slot);requiredBytes-=slot.offset;
     }
    }
    const freeBytes=this.availableBytes(receiveDir,volume);
    req.socket.setTimeout(0);
    const allowed=await this.opts.accept({freeBytes,requiredBytes,peerId:'localsend:'+normalize(body.info.fingerprint),authenticatedPeerId:'localsend:'+normalize(body.info.fingerprint)===authenticatedPeerId?authenticatedPeerId:null,alias:String(body.info?.alias||ip).slice(0,100),ip,files:entries.map(([,f])=>({name:f.fileName,size:f.size})),total},res);
    if(!allowed||this.closed||res.destroyed)return reply(403);
    // No await between this check and session registration: concurrent approvals serialize.
    if(requiredBytes>this.availableBytes(receiveDir,volume))return reply(507);
    const sessionId=crypto.randomUUID();const files=new Map();
    for(const [id,f] of entries)files.set(id,{...f,slot:slots.get(id),token:crypto.randomUUID(),state:'ready',task:{id:crypto.randomUUID(),authenticated:authenticatedPeerId==='localsend:'+normalize(body.info.fingerprint),receiptId:authenticatedPeerId==='localsend:'+normalize(body.info.fingerprint)?id:undefined,batchId:sessionId,batchCount:entries.length,peerId:'localsend:'+normalize(body.info.fingerprint),name:f.fileName,size:f.size,direction:'incoming',startedAt:Date.now()+files.size,bytes:0}});
    this.sessions.set(sessionId,{ip,files,volume,reservedBytes:requiredBytes,remaining:files.size,active:0,writers:new Set(),expires:Date.now()+10*60*1000,receiveDir,peerId:'localsend:'+normalize(body.info?.fingerprint),alias:String(body.info?.alias||ip).slice(0,100)});
    await this.queueTasks([...files.values()].map(f=>f.task));
    if(!this.sessions.has(sessionId))return reply(409);
    return reply(200,{sessionId,offsets:Object.fromEntries([...slots].map(([id,s])=>[id,s.offset])),files:Object.fromEntries([...files].map(([id,f])=>[id,f.token]))});
   }finally{this.waiters.delete(waiter);}
  }
  const sid=url.searchParams.get('sessionId');const session=this.sessions.get(sid);
  if(!session||session.ip!==ip)return reply(403);
  if(action==='cancel'){if(url.searchParams.get('pause')==='1')this.cancel(sid,'Paused by sender','failed');else this.cancel(sid,'Cancelled by sender');return reply(200);}
  if(action!=='upload')return reply(404);
  const file=session.files.get(url.searchParams.get('fileId'));
  if(!file||file.token!==url.searchParams.get('token'))return reply(403);
  if(file.slot&&authenticatedPeerId!==file.task.peerId)return reply(403);
  const offset=file.slot?.offset||0;
  if(file.state!=='ready')return reply(409);
  session.active++;file.state='receiving';file.req=req;session.expires=Date.now()+this.idleMs;
  const task=file.task;task.routeLocal=req.socket.localAddress;task.routeRemote=ip;task.routeLabel=req.socket.localAddress?.replace(/^::ffff:/,'');
  const incomingRoutes=require('./routes').candidates([{ip,seen:Date.now()}],await this.opts.adapters?.()||[]);
  const incomingRoute=incomingRoutes.find(r=>r.localAddress===task.routeLabel);
  if(incomingRoute)task.routeLabel=incomingRoute.label;task.transferStartedAt=Date.now();let dir,partial,dest,tempRoot,writer,tracked;
  this.publish(task,'receiving');
  const sha=createBodyDigest(file.blake3===true);let received=offset;
  try{
   fs.mkdirSync(session.receiveDir,{recursive:true});
   const parent=await destinationParent(session.receiveDir,file.fileName);
   const disk=fs.statfsSync(parent);
   if(Number(disk.bavail)*Number(disk.bsize)<file.size-offset)throw new Error('Not enough disk space');
   tempRoot=path.join(parent,'.locallink-partials');
   fs.mkdirSync(tempRoot,{recursive:true});
   if(fs.lstatSync(tempRoot).isSymbolicLink())throw new Error('Invalid temporary directory');
   dir=fs.mkdtempSync(path.join(tempRoot,'transfer-'));
   tracked=this.opts.staging?.track(dir,'desktop');
   partial=path.join(dir,'.partial');
   const transport=this;
   resume.claim(file.slot,partial);
   if(offset){
    task.resumedBytes=offset;
    for await(const chunk of fs.createReadStream(partial,{highWaterMark:1024*1024})){
     if(req.destroyed)throw Error('Transfer interrupted');
     session.expires=Date.now()+this.idleMs;sha.update(chunk);
    }
   }
   writer=fs.createWriteStream(partial,{flags:offset?'a':'wx',mode:0o600});
   session.writers.add(writer);
   await pipeline(req,this.downloadBudget.stream(),new Transform({transform(chunk,enc,cb){
    received+=chunk.length;if(received>file.size)return cb(new Error('Size exceeded'));
    session.expires=Date.now()+transport.idleMs;sha.update(chunk);
    transport.progress(task,received,'receiving');cb(null,chunk);
   }}),writer);
   if(['cancelled','failed'].includes(task.status))throw new Error(task.error||'Cancelled');
   this.publish(task,'verifying');
   const expected=file.streamDigest===true?req.trailers[file.blake3===true?'x-locallink-blake3':'x-locallink-sha256']:file.sha256;
   if(received!==file.size||(file.streamDigest===true&&!expected)||(expected&&normalize(expected)!==sha.finish())){
    const error=new Error('File integrity check failed');error.statusCode=422;throw error;
   }
   if(expected)task.integrity={algorithm:file.blake3===true?'BLAKE3':'SHA-256',digest:normalize(expected)};
   dest=await require('./receive-file').publishFile(partial,await destinationParent(session.receiveDir,file.fileName),path.posix.basename(file.fileName),{consume:true});
   if(['cancelled','failed'].includes(task.status)){await fs.promises.unlink(dest);dest=null;throw new Error(task.error||'Cancelled');}
   file.state='complete';task.path=dest;task.diskIdentity=diskIdentity(dest,true);task.bytes=received;
   if(file.fileType==='text/plain'&&typeof file.preview==='string'&&received<=1024*1024){task.kind='text';task.text=fs.readFileSync(dest,'utf8');}
   this.publish(task,'received');reply(200);
  }catch(error){
   file.state='failed';
   if(!['cancelled','failed'].includes(task.status)){task.error=error.message;this.publish(task,'failed');}
   if(!res.destroyed)reply(error.statusCode||500);
  }finally{
   resume.release(file.slot,partial,!dest&&task.status==='failed',file.size);
   if(partial)try{fs.unlinkSync(partial);}catch{}
   if(dir)try{fs.rmdirSync(dir);}catch{}
   if(tempRoot)try{fs.rmdirSync(tempRoot);}catch{}
   this.opts.staging?.forgetIfGone(tracked);
   file.req=null;
   session.writers.delete(writer);
   session.reservedBytes-=file.size-offset;
   session.active--;
   if(--session.remaining===0)this.sessions.delete(sid);
   else if(session.active===0)session.expires=Date.now()+10*60*1000;
  }
 }
 async queueTasks(tasks,onRegistered){
  for(let start=0;start<tasks.length;start+=200){
   const recordChunk=()=>{
    for(const task of tasks.slice(start,start+200)){
     if(task.status)continue;
     this.publish(task,'queued');onRegistered?.(task.path);
    }
   };
   if(this.opts.transaction)this.opts.transaction(recordChunk);else recordChunk();
   if(start+200<tasks.length)await new Promise(resolve=>setImmediate(resolve));
  }
 }
 publish(task,status){
  task.status=status;task.time=Date.now();
  const record={...task};delete record.lastProgress;
  this.opts.result?.(record);return record;
 }
 progress(task,bytes,status){
  task.bytes=Math.min(bytes,task.size);
  const now=Date.now();
  if(now-(task.lastProgress||0)<250&&bytes!==task.size)return;
  task.lastProgress=now;
  task.rate=Math.round(Math.max(0,bytes-(task.resumedBytes||0))*1000/Math.max(1,now-(task.transferStartedAt||task.startedAt)));
  this.publish(task,status);
 }
 sweep(){if(this.opts.receiveDir&&Date.now()>(this.nextPrune||0)){this.nextPrune=Date.now()+3600000;void resume.prune(this.opts.receiveDir);}for(const [id,s] of this.sessions)if(Date.now()>s.expires)this.cancel(id,'Transfer timed out','failed');}
 cancel(id,reason='Cancelled',status='cancelled'){
  const session=this.sessions.get(id);
  if(session)for(const f of session.files.values()){
   if(['complete','failed','cancelled'].includes(f.state))continue;
   f.state=status;f.task.error=reason;this.publish(f.task,status);f.req?.destroy(new Error(reason));
  }
  this.sessions.delete(id);
 }
 pauseBatch(id){
  const batch=this.outgoing.get(id);
  if(!batch?.tasks?.some(t=>t.status==='transferring'&&t.resumeId)||batch.controller.signal.aborted)return;
  const pending=batch.tasks.filter(t=>t.status!=='delivered');
  if(pending.some(t=>!t.diskIdentity))return;
  batch.paused=true;
  batch.controller.abort(new Error('Paused'));
  return pending;
 }
 cancelTask(id){
  const batch=this.outgoing.get(id);if(batch){batch.controller.abort(new Error('Cancelled'));return true;}
  for(const [sid,s] of this.sessions)if([...s.files.values()].some(f=>f.task.id===id)){this.cancel(sid);return true;}
  return false;
 }
 async routes(id,options){
  const routes=require('./routes').candidates(this.endpoints.get(id)?.values()||[],await this.opts.adapters?.(options)||[]);
  for(const r of routes){
   const test=this.routeTests.get([id,r.localAddress,r.peer.ip].join('/'));
   if(test&&Date.now()-test.time<300000)r.measured=test.bps;
  }
  return routes.sort((a,b)=>Number(!!b.measured)-Number(!!a.measured)||(b.measured??b.speed)-(a.measured??a.speed));
 }
 async reachable(id,override){
  const peer=this.peers.get(id);
  if(!peer)throw Error('Device is no longer nearby');
  const routes=await this.routes(id,{wait:false}), pref=override??this.opts.routePreference?.(id);
  const route=pref?routes.find(r=>r.key===pref):routes[0];
  if(route){
   for(const r of pref?[route]:routes){
    const endpoint={...r.peer,localAddress:r.localAddress,routeLabel:r.label};
    if(routes.length===1||pref)return endpoint;
    // Verify candidates before sending the transfer manifest. Never replay an upload.
    try{
     const info=await this.request(endpoint,'register',this.info(),null,{timeout:1500,signal:AbortSignal.timeout(1500)});
     if(normalize(info?.fingerprint)===normalize(endpoint.fingerprint))return endpoint;
    }catch{}
   }
   throw Error('No reachable transfer route');
  }
  if(pref)throw Error('Selected network interface is offline');
  if(Date.now()-peer.seen<=45000)return peer;
  if(!this.manualEndpoints.has(id))throw Error('Device is no longer nearby');
  const endpoint=this.manualEndpoints.get(id);
  let info;
  try{info=await this.request(endpoint,'register',this.info(),null,{timeout:3500,signal:AbortSignal.timeout(3500)});}
  catch(error){
   if(error.message.startsWith('Device certificate changed'))throw error;
   throw Error('Device is no longer nearby',{cause:error});
  }
  // HTTPS verifies the remembered certificate before sending the register request.
  if(endpoint.protocol==='http' && normalize(info?.fingerprint)!==normalize(endpoint.fingerprint))throw Error('Device identity changed');
  const refreshed=this.observe({...info,...endpoint},endpoint.ip);
  if(!refreshed)throw Error('Device is no longer nearby');
  return refreshed;
 }
 async discover(address){
  const url=typeof address==='string'?URL.parse(address.includes('://')?address:'https://'+address):null;
  if(!url)throw new Error('Enter an IP address with an optional port');
  const ip=url.hostname.replace(/^\[|\]$/g,'');
  if(!net.isIP(ip)||!['https:','http:'].includes(url.protocol)||url.username||url.password||url.pathname!=='/'||url.search||url.hash)throw new Error('Enter an IP address with an optional port');
  const endpoint={ip,port:Number(url.port||53317),protocol:url.protocol.slice(0,-1)};
  // First contact discovers identity from the TLS certificate; it does not grant trust.
  const data=await this.request(endpoint,'register',this.info(),null,{discover:true,timeout:10000});
  const peer=this.observe({...data,...endpoint,fingerprint:endpoint.fingerprint||data.fingerprint},ip,true);
  if(!peer)throw new Error('Not a compatible nearby device');
  return peer;
 }
 speedPeers(){
  return [...this.peers.values()].filter(p=>p.protocol==='https' && p.locallink?.speedTest===1 && Date.now()-p.seen<120000 && this.opts.canTestSpeed?.(p.id));
 }
 async measureSpeed(id,override){
  const eligible=this.speedPeers().find(p=>p.id===id);
  if(!eligible || this.probeRunning)throw Error('Device unavailable or busy');
  this.probeRunning=true;
  try{
   const peer=await this.reachable(id,override);const speeds={};
   for(const direction of ['upload','download']){
    const body={};
    const start=performance.now();
    const result=await this.request(peer,'speed-'+direction,body,null,{probeDownload:direction==='download',signal:AbortSignal.timeout(30000)});
    if(result.bytes!==probeBytes)throw Error('Incomplete speed test');
    speeds[direction]=probeBytes*8/(performance.now()-start)/1000;
   }
   if(peer.localAddress)this.routeTests.set([id,peer.localAddress,peer.ip].join('/'),{time:Date.now(),bps:speeds.upload*1e6});
   return {...speeds,routeLabel:peer.routeLabel||peer.ip};
  }finally{this.probeRunning=false;}
 }
 async request(peer,action,body,file,options={}){
  const raw=file?null:Buffer.isBuffer(body)?body:Buffer.from(JSON.stringify(body||{}));
  if(action.startsWith('prepare-upload') && raw.length>manifestLimit)throw Error('File list too large');
  return new Promise((resolve,reject)=>{
   const client=peer.protocol==='https'?https:http;
   const req=client.request({host:peer.ip,localAddress:peer.localAddress,port:peer.port,path:PREFIX+action,method:'POST',agent:options.agent||false,rejectUnauthorized:false,cert:this.pem?.cert,key:this.pem?.private,signal:options.signal,headers:{'Content-Type':file?'application/octet-stream':'application/json',...(file?.streamDigest?{Trailer:file.blake3?'X-LocalLink-BLAKE3':'X-LocalLink-SHA256'}:{'Content-Length':file?file.size:action==='speed-upload'?probeBytes:raw.length})}},res=>{
    if(peer.localAddress && res.socket?.localAddress?.replace(/^::ffff:/,'')!==peer.localAddress){
     res.destroy();return reject(Error('Unexpected transfer interface'));
    }
    if(options.task){
     options.task.routeLocal=res.socket?.localAddress;
     options.task.routeRemote=res.socket?.remoteAddress;
     options.task.routeLabel=peer.routeLabel||options.task.routeLocal;
    }
    if(options.probeDownload && res.statusCode===200){
     let bytes=0;res.on('data',chunk=>{bytes+=chunk.length;if(bytes>probeBytes)res.destroy(new Error('Invalid speed response'));});
     res.on('error',reject);res.on('end',()=>resolve({bytes}));return;
    }
    const chunks=[];let size=0;res.on('data',chunk=>{size+=chunk.length;if(size>(action.startsWith('prepare-upload')?32:1)*1024*1024)res.destroy(new Error('Response too large'));else chunks.push(chunk);});res.on('error',reject);res.on('end',()=>{if(![200,204].includes(res.statusCode)){const e=new Error(({401:'PIN required or incorrect',403:'Receiver declined the transfer',409:'Receiver is busy',422:'File integrity check failed',429:'Too many attempts',507:'Not enough disk space'}[res.statusCode]||'LocalSend error')+' (HTTP '+res.statusCode+')');e.statusCode=res.statusCode;return reject(e);}try{resolve(res.statusCode===204?{finished:true}:chunks.length?JSON.parse(Buffer.concat(chunks).toString()):{});}catch(error){reject(error);}});
   });
   this.requests.add(req);req.once('close',()=>this.requests.delete(req));
   req.setTimeout(options.timeout??(action.startsWith('prepare-upload')||action==='locallink-message'?0:this.idleMs),()=>req.destroy(new Error('Transfer timed out')));req.on('error',reject);
   const send=()=>{
    if(action==='speed-upload'){pipeline(probePayload(),req).catch(error=>req.destroy(error));return;}
    if(!file){req.end(raw);return;}
    const useReader=file.streamDigest && nativeUpload && !file.offset && !file.blake3;
    const input=useReader?uploadChunks(file,req):fs.createReadStream(file.path);
    const limiter=this.uploadBudget.stream();
    let bytes=file.offset||0;
    limiter.on('data',chunk=>{bytes+=chunk.length;options.progress?.(bytes);});
    req.once('finish',()=>options.flushed?.());
    const stages=[input,limiter];
    if(file.streamDigest && !useReader){
     const digest=createBodyDigest(file.blake3);
     let skip=file.offset||0;
     // Hash the complete source, but only charge bandwidth for the suffix.
     stages.splice(1,0,new Transform({transform(chunk,enc,cb){
      digest.update(chunk);const cut=Math.min(skip,chunk.length);skip-=cut;cb(null,chunk.subarray(cut));
     },flush(cb){const hex=digest.finish();req.addTrailers({[file.blake3?'X-LocalLink-BLAKE3':'X-LocalLink-SHA256']:hex});if(options.task)options.task.integrity={algorithm:file.blake3?'BLAKE3':'SHA-256',digest:hex};cb();}}));
    }
    pipeline(...stages,req).catch(error=>req.destroy(error));
   };
   if(peer.protocol==='https')req.on('socket',socket=>{const verify=()=>{const cert=socket.getPeerCertificate();if(options.discover&&cert.raw)peer.fingerprint=hash(cert.raw);if(!cert.raw||hash(cert.raw)!==normalize(peer.fingerprint))return req.destroy(new Error('Device certificate changed; rediscover the device'));send();};if(req.reusedSocket)verify();else socket.once('secureConnect',verify);});else send();
  });
 }
 async send(peerId,filePath,options={}){return (await this.sendBatch(peerId,[filePath],options))[0];}
 async sendMessage(peerId,text){
  if(typeof text!=='string'||!text.trim()||Buffer.byteLength(text)>65536)throw new Error('Text must contain 1 byte to 65.536 KB');
  const peer=await this.reachable(peerId);
  if(peer.protocol!=='https'||peer.locallink?.messages!==1)throw new Error('Native messages are not supported');
  const task={id:crypto.randomUUID(),peerId,name:'Message',kind:'text',text,direction:'outgoing',startedAt:Date.now(),size:Buffer.byteLength(text),bytes:0};
  const controller=new AbortController();this.outgoing.set(task.id,{peerId,controller});
  this.publish(task,'awaiting');
  try{const result=await this.request(peer,'locallink-message',{info:this.info(),text},null,{signal:controller.signal});if(result.received!==true)throw new Error('Message was not acknowledged');task.bytes=task.size;return this.publish(task,'delivered');}
  catch(error){if(controller.signal.aborted)error.cancelled=true;task.error=error.message;this.publish(task,error.cancelled?'cancelled':'failed');throw error;}
  finally{this.outgoing.delete(task.id);}
 }
 async sendBatch(peerId,paths,options={}){
  if(!Array.isArray(paths)||!paths.length)throw new Error('Choose at least one file');
  if([...this.outgoing.values()].some(b=>b.peerId===peerId))throw new Error('A transfer to this device is already running');
  const batch={peerId,controller:new AbortController()};const signal=batch.controller.signal;
  const batchStartedAt=Date.now();
  const batchId=crypto.randomUUID();
  const tasks=paths.map((filePath,index)=>({id:crypto.randomUUID(),batchId,batchCount:paths.length,peerId,name:options.names?.get(filePath)||path.basename(filePath),size:0,path:filePath,direction:'outgoing',startedAt:batchStartedAt+index,bytes:0,...(options.text!=null?{kind:'text',text:options.text}:{})}));
  batch.tasks=tasks;
  tasks.forEach(t=>this.outgoing.set(t.id,batch));
  let peer,prepared,agent;
  try{
   await this.queueTasks(tasks,options.onRegistered);signal.throwIfAborted();
   peer=await this.reachable(peerId);
   for(const task of tasks)task.routeLabel=peer.routeLabel;
   if(peer.protocol==='https')agent=new https.Agent({keepAlive:true,maxSockets:1,maxCachedSessions:0});
   let total=0;const files={}, info=this.info();
   const retries=[];
   let manifestBytes=Buffer.byteLength(JSON.stringify({info,files}));
   const streaming=peer.locallink?.streamDigest===1;
   // Bound outstanding metadata reads and reuse the same stat for retry identity.
   let stats;
   for(const [index,task] of tasks.entries()){
    signal.throwIfAborted();
    if(index%16===0)stats=await Promise.all(tasks.slice(index,index+16).map(item=>fs.promises.lstat(item.path,{bigint:true})));
    const entry=stats[index%16],stat={size:Number(entry.size)};
    total+=stat.size;
    if(!entry.isFile()||!Number.isSafeInteger(stat.size)||!Number.isSafeInteger(total)||!validRelative(task.name)||total>this.opts.maxBytes)throw new Error('File selection exceeds transfer limit or has an unsupported name');
    task.size=stat.size;task.diskIdentity=statIdentity(entry,true);
    if(options.expected&&(!task.diskIdentity||options.expected.get(task.path)!==task.diskIdentity||peer.protocol!=='https'))throw Error('Queued file changed or device identity unavailable');
    const prior=options.retryMap?.get(task.path);
    task.receiptId=task.id;
    if(prior?.receiptId && task.diskIdentity && prior.diskIdentity===task.diskIdentity && prior.name===task.name && peer.protocol==='https' && peer.locallink?.receipts===1){
     task.receiptId=prior.receiptId;retries.push(task);
    }
    const resumable=streaming&&peer.protocol==='https'&&peer.locallink?.resume===1&&stat.size>=1024*1024;
    if(resumable)task.resumeId=prior?.resumeId&&task.diskIdentity&&prior.diskIdentity===task.diskIdentity&&prior.name===task.name?prior.resumeId:task.id;
    this.publish(task,'preparing');
    const integrity=streaming?{streamDigest:true,...(hasBlake&&peer.locallink?.blake3===1?{blake3:true}:{}),...(resumable?{resumeId:task.resumeId}:{})}:{sha256:'0'.repeat(64)};
    const mime={png:'image/png',jpg:'image/jpeg',jpeg:'image/jpeg',webp:'image/webp',gif:'image/gif',txt:'text/plain',pdf:'application/pdf',mp4:'video/mp4'};
    files[task.id]={id:task.id,fileName:task.name,size:task.size,fileType:mime[path.extname(task.name).slice(1).toLowerCase()]||'application/octet-stream',...integrity,...(options.text!=null?{preview:options.text}:{})};
    manifestBytes+=Buffer.byteLength(JSON.stringify(task.id))+1+Buffer.byteLength(JSON.stringify(files[task.id]))+(task===tasks[0]?0:1);
    if(manifestBytes>manifestLimit)throw Error('File list too large');
   }
   for(let start=0;start<retries.length;start+=200){
    const chunk=retries.slice(start,start+200);
    const reply=await this.request(peer,'locallink-receipts',{ids:chunk.map(t=>t.receiptId)},null,{signal,agent});
    const confirmed=new Set(reply.confirmed);
    for(const task of chunk){
     if(confirmed.has(task.receiptId)){delete files[task.id];task.bytes=task.size;this.publish(task,'delivered');}
     else task.receiptId=task.id;
    }
   }
   if(!Object.keys(files).length)return tasks.map(t=>({...t}));
   for(const task of tasks){
    if(task.status==='delivered')continue;
    signal.throwIfAborted();
    if(!streaming){
     files[task.id].sha256=await fileDigest(task.path,signal);
    }
    this.publish(task,'awaiting');
   }
   const action='prepare-upload'+(options.pin?'?'+new URLSearchParams({pin:options.pin}):'');
   prepared=await this.request(peer,action,{info,files},null,{signal,agent});
   if(prepared.finished)return tasks.map(t=>{t.bytes=t.size;return t.status==='delivered'?{...t}:this.publish(t,'delivered');});
   if(!prepared.sessionId)throw new Error('Receiver did not create a transfer session');
   for(const task of tasks){
    signal.throwIfAborted();
    if(task.status==='delivered')continue;
    if(!prepared.files?.[task.id]){task.error='Receiver did not accept this file';this.publish(task,'failed');continue;}
    const offset=task.resumeId?(prepared.offsets?.[task.id]??0):0;
    if(!Number.isSafeInteger(offset)||offset<0||(offset&&offset>=task.size))throw Error('Invalid resume offset');
    task.resumedBytes=offset;task.bytes=offset;
    task.transferStartedAt=Date.now();this.publish(task,'transferring');
    await this.request(peer,'upload?'+new URLSearchParams({sessionId:prepared.sessionId,fileId:task.id,token:prepared.files[task.id]}),null,{path:task.path,size:task.size,offset,blake3:files[task.id].blake3,streamDigest:files[task.id].streamDigest},{signal,agent,task,
     progress:bytes=>this.progress(task,bytes,'transferring'),flushed:()=>this.publish(task,'confirming')});
    task.bytes=task.size;this.publish(task,'delivered');
   }
   return tasks.map(t=>({...t}));
  }catch(error){
   if(signal.aborted)error.cancelled=true;
   for(const task of tasks)if(!['delivered','failed'].includes(task.status)){task.error=batch.paused?'Paused':signal.aborted?'Cancelled':error.message;this.publish(task,batch.paused?'paused':signal.aborted?'cancelled':'failed');}
   error.remaining=tasks.filter(t=>t.status!=='delivered').map(t=>({path:t.path,name:t.name,retryId:t.id}));
   if(prepared?.sessionId)await this.request(peer,'cancel?'+new URLSearchParams({sessionId:prepared.sessionId,...(batch.paused?{pause:'1'}:{})}),null,null,{timeout:3000}).catch(()=>{});
   throw error;
  }finally{agent?.destroy();tasks.forEach(t=>this.outgoing.delete(t.id));}
 }
 stop(){this.closed=true;for(const b of this.outgoing.values())b.controller.abort(new Error('Transport stopped'));for(const req of this.requests)req.destroy(new Error('Transport stopped'));clearInterval(this.cleanup);clearInterval(this.beacons);for(const id of this.sessions.keys())this.cancel(id);try{this.udp?.close();}catch{}for(const socket of this.sockets)socket.destroy();this.server?.close();}
}
module.exports={LocalSend,safeName,validRelative,destinationParent};
