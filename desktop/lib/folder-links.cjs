'use strict';
const fs=require('node:fs/promises'),path=require('node:path'),crypto=require('node:crypto');
const {grant}=require('./workspace.cjs');
const {statIdentity}=require('./transfer-staging');
const transfer=require('./folder-transfer.cjs'),{ignore}=transfer;
const fail=()=>{throw Error('目录关联无效或授权已失效')};
const valid=s=>typeof s==='string'&&s.length<=512&&s.trim()&&!/[\x00-\x1f]/.test(s);
// Paths are relative to one link. Match complete components, including on
// case-insensitive filesystems. Never treat a peer-supplied path as a local root.
function rules(list=[]){
 if(!Array.isArray(list)||list.length>100||list.some(n=>!valid(n)||n.includes('\\')||
    n.split('/').some(c=>!c||c==='.'||c==='..'))||Buffer.byteLength(JSON.stringify(list))>16384)fail();
 return list;
}
function exclusion(local,remote){
 const blocked=new Set([...rules(local),...rules(remote)].map(s=>s.normalize('NFC').toLowerCase()));
 return name=>{
  if(!blocked.size)return false;
  let part='';
  for(const c of name.normalize('NFC').toLowerCase().split('/')){
   part=part?part+'/'+c:c;
   if(blocked.has(part))return true;
  }
  return false;
 };
}
const P=require('./folder-policy.cjs');
const revision=i=>i.revision||i.folder.id;
function filter(item,peer={}){
 const skip=exclusion(item.excluded,peer.excluded);
 return (name,dir)=>skip(name)||!P.included(item,name,dir)||!P.included(peer,name,dir);
}
async function scan(folder,excluded=()=>false,cache=new Map(),abort=()=>false,stats={}){
 const next=new Map();
 stats.bytesRead=0;stats.hits=0;
 const now=Date.now();
 const check=async()=>{if((await grant(folder.root)).identity!==folder.identity)fail()};
 await check();
 const rows=[],dirs=[folder.root];
 let count=0;
 while(dirs.length){
  const dir=dirs.pop();
  if(await fs.realpath(dir)!==dir)fail();
  for await(const e of await fs.opendir(dir)){
   if(abort())throw Error('Scan cancelled');
   const name=path.relative(folder.root,path.join(dir,e.name)).split(path.sep).join('/');
   if(excluded(name,e.isDirectory()))continue;
   if(++count>100000)throw Error('目录条目过多，请缩小范围');
   if(ignore.test(e.name)||e.isSymbolicLink())continue;
   const file=path.join(dir,e.name);
   if(e.isDirectory()){dirs.push(file);continue}
   if(!e.isFile())continue;
   const stat=await fs.lstat(file,{bigint:true}),identity=statIdentity(stat,true);
   if(!identity||await fs.realpath(file)!==file)continue;
   const stamp=identity+':'+stat.ctimeNs;
   const prior=cache.get(name);
   if(prior&&prior.stamp===stamp&&now-prior.time>=0&&now-prior.time<600000){
    stats.hits++;rows.push(prior.row);next.set(name,prior);continue;
   }
   const handle=await fs.open(file,'r');
   try{
    if(statIdentity(await handle.stat({bigint:true}),true)!==identity)fail();
    const hash=crypto.createHash('sha256');
    for await(const chunk of handle.createReadStream({autoClose:false})){
     if(abort())throw Error('Scan cancelled');
     stats.bytesRead+=chunk.length;hash.update(chunk);
    }
    if(statIdentity(await handle.stat({bigint:true}),true)!==identity)throw Error('比对时文件已改变，请重试');
    const row={name:path.relative(folder.root,file).split(path.sep).join('/'),size:Number(stat.size),mtime:Number(stat.mtimeMs),hash:hash.digest('hex')};
    if(stat.ctimeNs)next.set(name,{stamp,row,time:now});
    rows.push(row);
   }finally{await handle.close()}
  }
 }
 await check();
 cache.clear();for(const [n,f] of next)cache.set(n,f);
 return rows;
}
function compare(local,remote,base=new Map()){
 const map=new Map();
 for(const [side,rows] of [['local',local],['remote',remote]])for(const f of rows){
  if(!valid(f.name)||!Number.isSafeInteger(f.size)||f.size<0||!Number.isFinite(f.mtime)||!/^[a-f0-9]{64}$/.test(f.hash))fail();
  const row=map.get(f.name)||{name:f.name};
  if(row[side])fail();
  row[side]={size:f.size,mtime:f.mtime,hash:f.hash};
  map.set(f.name,row);
 }
 return [...map.values()].filter(r=>r.local?.hash!==r.remote?.hash).map(r=>{
  const old=base.get(r.name);
  const kind=old?(!r.local||!r.remote?'conflict':r.local.hash===old?'download':r.remote.hash===old?'upload':'conflict'):!r.remote?'upload':!r.local?'download':'conflict';
  return {...r,kind};
 }).sort((a,b)=>a.name.localeCompare(b.name));
}
function create(db,send,notify=()=>{},archive,emit=()=>{}){
 const running=new Set();
 function progress(d){
  const key='ll.syncHistory.v17';
  if(d.status||!running.has(d.run)){
   if(d.status)running.delete(d.run);else running.add(d.run);
   const recent=db.getSetting(key,[]).filter(r=>r.run!==d.run);
   db.setSetting(key,[{...d,status:d.status||'unconfirmed'},...recent.slice(0,99)]);
  }
  emit(d);
 }
 const caches=new Map(),snapshots=new Map(),cancelled=new Set(),inbound=new Map();
 function cache(folder){
  if(!caches.has(folder.id)){
   if(caches.size>=12)caches.delete(caches.keys().next().value);
   caches.set(folder.id,new Map());
  }
  return caches.get(folder.id);
 }
 const key=p=>'ll.links.'+p;
 const read=p=>{if(!db.getSetting('locallink.trust.'+p,{}).paired)fail();return db.getSetting(key(p),[])};
 const watchers=require('./folder-watch.cjs').createWatchers(automatic);
 const versions=require('./folder-history.cjs');
 const write=(p,rows)=>{db.setSetting(key(p),rows);watchers.reconcile(p,rows)};
 const find=(p,id)=>read(p).find(r=>r.id===id);
 const save=(p,item)=>write(p,[item,...read(p).filter(i=>i.id!==item.id)]);
 const trusted=p=>db.getSetting('ll.syncTrust.'+p,false)===true;
 const meters=new Map();
 const mirror=require('./folder-progress.cjs').mirror(progress);
 function taskInfo(p){
  const {run,done,total,completed,bytesTotal,size}=meters.get(p);
  return {run,done,total,completed,bytesTotal,size};
 }
 function report(p,id,name,offset){
  const meter=meters.get(p);
  if(!meter||meter.id!==id||meter.name!==name)return;
  const now=Date.now();
  if(meter.tick&&now-meter.tick<120)return;
  meter.tick=now;
  progress({...meter,bytes:meter.completed+Math.min(meter.size,offset)});
 }
 const receiving=new Set(),syncing=new Set(),stopped=new Set();
 const baseKey=item=>'ll.sync.'+item.folder.id;
 function remember(item,name,hash){
  const key=baseKey(item),base=new Map(db.getSetting(key,[]));base.set(name,hash);
  db.setSetting(key,[...base]);
 }
 function ensure(p,item){
  if(!active(p,item)||!find(p,item.id).allowed||find(p,item.id).revision!==item.revision)fail();
 }
 async function take(p,item,file,expected,origin=false,task,guard,copyFrom){
  ensure(p,item);
  if(receiving.has(p))throw Error('接收端正忙');
  receiving.add(p);
  try{
   await transfer.receive(item.folder,file,expected,async msg=>{
    if(msg.op==='read'){
     if(origin)report(p,item.id,msg.name,msg.offset);
     else if(msg.offset)mirror.update(p,item,task,msg.name,'download',msg.offset);
    }
    return send(p,{...msg,...(copyFrom&&msg.op==='read'?{name:copyFrom}:{}),guard,id:item.id,...(origin&&msg.op==='read'?{task:taskInfo(p)}:{})});
   },()=>ensure(p,item),archive);
   if(!copyFrom)remember(item,file.name,file.hash);
   return {ok:true};
  }finally{receiving.delete(p)}
 }
 const busy=new Set(),scanning=new Set();
 function active(p,item){
  const current=find(p,item.id);
  return current?.state==='linked'&&!current.paused&&current.folder.id===item.folder.id;
 }
 async function remote(p,m){
  const rows=read(p);
  if(m.op==='ping')return {ok:true,trusted:trusted(p)};
  if(typeof m.id!=='string'||! /^[a-f0-9-]{36}$/.test(m.id))fail();
  let item=rows.find(r=>r.id===m.id);
  if(m.op==='invite'&&!item){
   if(!valid(m.name)||!valid(m.root)||rows.length>=100)fail();
   item={id:m.id,name:m.name,other:m.root,state:'incoming'};
   save(p,item);notify(p,'invite',item);
  }
  if(!item&&m.op==='status')return {state:'missing'};
  if(!item)fail();
  if(m.op==='unlink'){write(p,rows.filter(r=>r.id!==m.id));return {ok:true}}
  if(m.guard!==undefined&&(!item.folder||revision(item)!==m.guard))fail();
  if(m.op==='cancelScan'){
   if(inbound.get(p)===m.scanId)inbound.delete(p);
   return {ok:true};
  }
  if(m.op==='directories'){
   if(!active(p,item))fail();
   const skip=exclusion(item.excluded,m.excluded);
   if(m.parent&&!P.included(item,m.parent,true))fail();
   if(m.parent&&skip(m.parent))fail();
   const names=await P.dirs(item.folder,m.parent,skip).catch(e=>{if(e.code==='ENOENT')return [];throw e});
   if(!active(p,item)||revision(find(p,item.id))!==revision(item))fail();
   return {names:names.filter(n=>P.included(item,m.parent?m.parent+'/'+n:n,true)),excluded:item.excluded||[],...P.policy(item)};
  }
  if(m.op==='page'){
   const snap=snapshots.get(p);
   if(!active(p,item)||!snap||snap.id!==item.id||snap.token!==m.token||
    revision(item)!==snap.revision||snap.next!==m.index||Date.now()>snap.until)fail();
   const files=snap.pages[snap.next++];
   if(snap.next===snap.pages.length)snapshots.delete(p);
   return {files,index:m.index,token:m.token};
  }
  if(m.op==='check'){ensure(p,item);return {ok:true}}
  if(m.op==='finished'){
   mirror.finish(p,item.id,m.run,['completed','stopped','unconfirmed'].includes(m.status)?m.status:'failed');
   return {ok:true};
  }
  if(m.op==='read'){ensure(p,item);if(filter(item)(m.name)||item.mode==='receive')fail();
   if(m.task)mirror.update(p,item,m.task,m.name,'upload',m.offset);
   else report(p,item.id,m.name,m.offset);
   return transfer.read(item.folder,m,()=>ensure(p,item))}
  if(m.op==='receive'){
   if(m.to!==item.folder?.id||item.mode==='send'||filter(item)(m.file?.name))fail();
   if(m.auto && (!item.auto||item.otherId!==m.from))fail();
   ensure(p,item);
   mirror.update(p,item,m.task,m.file?.name,'download',0);
   const result=await take(p,item,m.file,m.expected,false,m.task,m.sourceRevision);
   if(m.auto&&active(p,item))save(p,{...find(p,item.id),lastSync:Date.now()});
   return result;
  }
  if(m.op==='invite'||m.op==='status')return {state:item.state,allowed:!!item.allowed,paused:!!item.paused,root:item.state==='linked'&&!item.paused?item.folder.root:null};
  if(m.op!=='manifest'||!active(p,item)||busy.has(p))fail();
  busy.add(p);
  try{
   const modern=m.protocol===17;
   if(!modern&&(item.only||item.excluded?.length||item.mode&&item.mode!=='both'))fail();
   inbound.set(p,m.scanId);
   const all=await scan(item.folder,filter(item,{...P.policy(m),excluded:m.excluded}),cache(item.folder),()=>inbound.get(p)!==m.scanId);
   if(!active(p,item)||find(p,item.id).revision!==item.revision)fail();
   const pages=P.split(all),token=crypto.randomUUID();
   if(!modern&&pages.length>1)throw Error('文件清单过大，请选择较小的目录');
   snapshots.delete(p);
   if(pages.length>1){
    snapshots.set(p,{pages,id:item.id,revision:revision(item),token,next:1,until:Date.now()+120000});
    setTimeout(()=>{if(snapshots.get(p)?.token===token)snapshots.delete(p)},120000).unref();
   }
   return {files:pages[0],token,pages:pages.length,total:all.length,protocol:17,revision:revision(item),...P.policy(item),
    excluded:item.excluded||[],mirror:true,auto:modern&&!!item.auto&&item.otherId===m.from,root:item.folder.root,allowed:!!item.allowed,folderId:item.folder.id};
  }finally{busy.delete(p);inbound.delete(p)}
 }
 async function manifest(p,item,options){
    const theirs=await send(p,{id:item.id,op:'manifest',protocol:17,scanId:item.id,...P.policy(options),from:item.folder.id,excluded:options.excluded||[]});
    const modern=theirs.protocol===17;
    if(modern){
     if(!Number.isSafeInteger(theirs.pages)||theirs.pages<1||theirs.pages>600||!theirs.revision||!Array.isArray(theirs.files))fail();
     for(let i=1;i<theirs.pages;i++){
      if(cancelled.has(item.id)||theirs.files.length>100000)fail();
      const page=await send(p,{id:item.id,op:'page',index:i,token:theirs.token});
      if(page.index!==i||page.token!==theirs.token||!Array.isArray(page.files)||!page.files.length)fail();
      theirs.files.push(...page.files);
     }
     if(theirs.files.length!==theirs.total||theirs.total>100000)fail();
    }
    return theirs;
 }
 async function local(p,m,folder){
  let item=find(p,m.id);
  if(m.op==='trustState'||m.op==='trust'){
   if(m.op==='trust'){
    db.setSetting('ll.syncTrust.'+p,m.value===true);
    write(p,read(p).map(r=>r.folder?{...r,allowed:m.value===true,auto:!!r.auto&&m.value===true,revision:crypto.randomUUID()}:r));
   }
   let other=null;
   try{const result=await send(p,{op:'ping'});if(typeof result.trusted==='boolean')other=result.trusted}catch{}
   return {mine:trusted(p),other};
  }
  if(m.op==='ping'){const start=Date.now();await send(p,{op:'ping'});return Date.now()-start}
  const interval=m.interval??0;
  if(![0,5,15,30,60,120,360,720,1440].includes(interval))fail();
  if(m.op==='allow'){
   if(item?.state!=='linked'||m.folderId!==item.folder.id)fail();
   save(p,{...item,allowed:m.value===true,auto:!!item.auto&&m.value===true,revision:crypto.randomUUID()});
  }
  if(m.op==='pause'){
   if(item?.state!=='linked')fail();
   save(p,{...item,paused:m.value??!item.paused,revision:crypto.randomUUID()});
  }
  if(m.op==='edit'){
   if(!item?.folder||!valid(m.name))fail();
   const next={...item,name:m.name.trim(),interval,folder:folder||item.folder};
   if(folder){next.mode='both';next.only=null;next.excluded=[];next.otherExcluded=[];next.auto=false;next.revision=crypto.randomUUID();next.allowed=trusted(p);next.synced=false;delete next.count;delete next.checkedAt;delete next.failed}
   if(folder||interval!==item.interval)next.attempted=Date.now();
   save(p,next);
  }
  if(m.op==='new'){
   if(!valid(m.name)||!folder||read(p).length>=100)fail();
   item={id:crypto.randomUUID(),name:m.name.trim(),folder,interval,allowed:trusted(p),state:'draft'};
   save(p,item);
  }
  if(m.op==='accept'){
   if(item?.state!=='incoming'||!folder)fail();
   save(p,{...item,folder,interval,allowed:trusted(p),state:'linked',attempted:Date.now()});
  }
  if(m.op==='reject'&&item?.state==='incoming')save(p,{id:item.id,name:item.name,state:'rejected'});
  if(m.op==='remove'&&item){
   if(item.folder)db.setSetting(baseKey(item),[]);
   write(p,read(p).filter(r=>r.id!==item.id));
   if(item.state!=='draft')await send(p,{id:item.id,op:'unlink'}).catch(()=>{});
  }
  if((m.op==='invite'||(m.op==='new'&&m.invite))&&['draft','pending'].includes(item?.state)){
   item.state='pending';item.invitedAt=Date.now();save(p,item);
   try{
    const reply=await send(p,{id:item.id,name:item.name,root:item.folder.root,op:'invite'});
    if(find(p,item.id)?.state==='pending')save(p,{...item,state:'sent'});
   }catch{}
  }
  if(m.op==='list'||m.op==='invite'){
   for(const r of read(p).filter(r=>!r.paused&&(r.state==='sent'||r.state==='pending'||r.state==='linked'))){
    try{
     const reply=await send(p,{id:r.id,op:'status'});
     const live=find(p,r.id);if(live?.state!==r.state||live.paused)continue;
     if(reply.state==='missing'&&r.state==='linked'){write(p,read(p).filter(i=>i.id!==r.id));continue}
     if(reply.paused){if(!live.remotePaused)save(p,{...live,remotePaused:true});continue}
     if(reply.state==='linked'&&live.state!=='linked')notify(p,'accept',live);
     if(reply.state==='rejected')notify(p,'reject',live);
     if(reply.state==='linked'&&valid(reply.root)&&(live.other!==reply.root||live.remotePaused||live.state!=='linked'))save(p,{...live,state:'linked',remotePaused:false,other:reply.root,attempted:Date.now()});
     if(reply.state==='rejected')save(p,{...r,state:'declined'});
    }catch{break}
   }
  }
  if(m.op==='scope'){
   if(!item||!active(p,item))fail();
   const parent=m.name||'';
   if(parent)transfer.parts(parent);
   if(parent&&exclusion(item.excluded,item.otherExcluded)(parent))fail();
   const reply=await send(p,{id:item.id,op:'directories',parent,excluded:item.excluded||[]}).catch(()=>null);
   const skip=exclusion(item.excluded,reply?.excluded||item.otherExcluded);
   const mine=parent&&skip(parent)?[]:await P.dirs(item.folder,parent,skip).catch(e=>{if(e.code==='ENOENT')return [];throw e});
   const names=reply?.names||[];
   if(!Array.isArray(names)||names.some(n=>!valid(n)||n.includes('/')))fail();
   return {mine,names,available:!!reply,remote:reply&&P.policy(reply),otherExcluded:rules(reply?.excluded||item.otherExcluded||[])};
  }
  if(m.op==='policy'){
   ensure(p,item);
   const next=P.policy(m.value);
   save(p,{...item,...next,revision:crypto.randomUUID(),synced:false,auto:false,checkedAt:null,count:null});
  }
  if(m.op==='purge'){
   if(item?.state!=='linked')fail();
   return versions.prune(archive,item.folder,m.value);
  }
  if(m.op==='estimate'){
   ensure(p,item);
   if(!item.excluded?.length)return [];
   // Only compare locally ignored paths against the peer's normally visible manifest.
   // Do not override the peer's access policy, disclose local file data or delete anything.
   const remote=await manifest(p,item,{excluded:[],only:item.excluded,mode:'both'});
   if(!remote.allowed||remote.protocol!==17||remote.mode==='receive'||item.mode==='send')fail();
   const ignored=exclusion(item.excluded),index=new Map(remote.files.map(f=>[f.name,f.hash]));
   const mine=await scan(item.folder,(name,dir)=>!P.included(item,name,dir)||!ignored(name)&&!(dir&&item.excluded.some(n=>n.startsWith(name+'/'))));
   ensure(p,item);
   if(!(await send(p,{op:'check',id:item.id,guard:remote.revision}))?.ok)fail();
   ensure(p,item);
   return mine.filter(f=>index.get(f.name)===f.hash);
  }
  if(m.op==='text'||m.op==='both'){
   ensure(p,item);
   const row=(await local(p,{op:'compare',id:item.id})).find(r=>r.name===m.name);
   ensure(p,item);
   if(row?.kind!=='conflict'||!row.local||!row.remote||row.noDownload||
      row.remote.hash!==m.value?.remote?.hash||row.local.hash!==m.value?.local?.hash)fail();
   const guard=find(p,item.id).remoteRevision;
   if(m.op==='both'){
    const parsed=path.posix.parse(row.name);
    const name=path.posix.join(parsed.dir,parsed.name+' (peer '+crypto.randomUUID().slice(0,8)+')'+parsed.ext);
    if(filter(item)(name))fail();
    await take(p,item,{...row.remote,name},null,false,null,guard,row.name);
    return name;
   }
   if(!/\.(md|txt|json)$/i.test(row.name))fail();
   const msg={op:'read',id:item.id,name:row.name,offset:0};
   const mine=await P.text(row.local,()=>transfer.read(item.folder,msg,()=>ensure(p,item)));
   const peer=await P.text(row.remote,()=>send(p,{...msg,guard}));
   ensure(p,item);
   return {mine,peer};
  }
  if(m.op==='rules'){
   if(item?.state!=='linked')fail();
   return {excluded:item.excluded||[],otherExcluded:item.otherExcluded||[]};
  }
  if(m.op==='exclude'||m.op==='include'){
   if(item?.state!=='linked'||!valid(m.name))fail();
   if(m.op==='exclude')transfer.parts(m.name);
   const next=new Set(item.excluded||[]);
   if(m.op==='exclude')next.add(m.name);else next.delete(m.name);
   save(p,{...item,excluded:rules([...next]),revision:crypto.randomUUID(),
    checkedAt:null,count:null,attempted:0,failed:false});
  }
  if(m.op==='history'||m.op==='recover'){
   if(!item?.folder||item.state!=='linked')fail();
   if(m.op==='history')return versions.history(archive,item.folder);
   return versions.recover(archive,item.folder,m.value,()=>{
    if(find(p,item.id)?.folder?.id!==item.folder.id)fail();
   });
  }
  if(m.op==='auto'){
   if(item?.state!=='linked')fail();
   if(m.value===true){
    ensure(p,item);
    const changes=await local(p,{op:'compare',id:item.id});
    ensure(p,item);
    const current=find(p,item.id);
    if(!current.remoteRevision||!current.remoteAllowed||!current.otherId||changes.length)throw Error('请先完成双向同步并解决所有差异');
   }
   save(p,{...find(p,item.id),auto:m.value===true,synced:m.value===true||!!item.synced,revision:crypto.randomUUID()});
  }
  if(m.op==='stop'){
   if(syncing.has(p))stopped.add(m.id);
   if(scanning.has(p)){
    cancelled.add(m.id);
    await send(p,{op:'cancelScan',id:m.id,scanId:m.id}).catch(()=>{});
   }
   return true;
  }
  if(m.op==='resolve'){
   if(!Array.isArray(m.selected)||m.selected.length!==1)fail();
   return local(p,{...m,op:'sync',resolve:true});
  }
  if(m.op==='sync'){
   ensure(p,item);
   if(syncing.has(p))throw Error('同步进行中');
   syncing.add(p);stopped.delete(m.id);
   const run=crypto.randomUUID();
   let status='failed',mirrored=false;
   try{
    const rows=await local(p,{op:'compare',id:m.id});
    const live=find(p,item.id);
    if(!live.remoteRevision&&(item.only||item.mode&&item.mode!=='both'||item.excluded?.length))fail();
    if(!live.remoteAllowed)throw Error('请在对方电脑的文件夹设置中允许双向同步');
    ensure(p,item);
    if(m.automatic&&(!live.auto||!live.remoteAuto||live.otherId!==item.otherId))return {waiting:true};
    if(!m.selected&&!live.synced&&rows.length)return {preview:rows};
    const wanted=m.selected&&new Map(m.selected.map(r=>[r.name,r]));
    let plan=rows.filter(r=>r.kind!=='conflict'&&(!wanted||wanted.has(r.name)));
    // Each device pushes its own changes only; avoid competing pulls.
    if(m.automatic)plan=plan.filter(r=>r.kind==='upload'&&!/(^|\/)~\$|\.(tmp|part|crdownload)$/i.test(r.name));
    if(m.resolve){
     const row=rows.find(r=>r.name===m.name&&r.kind==='conflict');
     const choice=m.selected?.[0];
     if(!row||!['download','upload'].includes(choice?.kind)||!row[choice.kind==='upload'?'local':'remote'])fail();
     if(!P.permits(item,live.remotePolicy,choice.kind))fail();
     plan=[{...row,kind:choice.kind}];
    }
    if(wanted&&(wanted.size!==plan.length||plan.some(r=>{
     const w=wanted.get(r.name);return w.kind!==r.kind||w.local?.hash!==r.local?.hash||w.remote?.hash!==r.remote?.hash;
    })))throw Error('文件已变化，请刷新差异后重试');
    let done=0,completed=0;
    const bytesTotal=plan.reduce((n,r)=>n+(r.kind==='upload'?r.local:r.remote).size,0);
    const started=Date.now();
    for(const row of plan){
     ensure(p,item);if(stopped.has(m.id))break;
     const size=(row.kind==='upload'?row.local:row.remote).size;
     mirrored=!!live.mirror;
     meters.set(p,{id:m.id,peerId:p,folder:item.name,run,direction:row.kind,done,total:plan.length,name:row.name,size,bytesTotal,started,completed,tick:0});
     report(p,m.id,row.name,0);
     if(row.kind==='upload'){
      const result=await send(p,{id:m.id,op:'receive',guard:live.remoteRevision,sourceRevision:revision(item),task:taskInfo(p),...(m.automatic?{auto:true,from:item.folder.id}:{}),to:live.otherId,file:{name:row.name,...row.local},expected:row.remote?.hash||null});
      if(!result?.ok)fail();
      remember(item,row.name,row.local.hash);
     }else await take(p,item,{name:row.name,...row.remote},row.local?.hash||null,true,null,live.remoteRevision);
     done++;completed+=size;
     const currentMeter=meters.get(p);
     currentMeter.done=done;currentMeter.completed=completed;
    }
    ensure(p,item);
    const conflicts=rows.filter(r=>r.kind==='conflict').length-(m.resolve?done:0);
    const conflictKey=crypto.createHash('sha256').update(JSON.stringify(rows.filter(r=>r.kind==='conflict').map(r=>[r.name,r.local?.hash,r.remote?.hash]))).digest('hex');
    if(m.automatic&&conflicts&&live.conflictKey!==conflictKey)notify(p,'conflicts',item);
    save(p,{...find(p,item.id),conflictKey,autoConflicts:conflicts,synced:!!live.synced||done>0||!rows.length,lastSync:done||(!m.automatic&&!rows.length)?Date.now():live.lastSync,count:rows.length-done});
    status=stopped.has(m.id)?'stopped':'completed';
    return {done,completed,conflicts,remaining:rows.length-done,stopped:stopped.has(m.id)};
   }catch(error){
    const meter=meters.get(p);
    if(meter){
     meter.issue=P.issue(error);
     if(meter.issue==='offline')status='unconfirmed';
    }
    throw error;
   }finally{
    const meter=meters.get(p);
    meters.delete(p);syncing.delete(p);stopped.delete(m.id);
    if(meter){
     progress({...meter,status,bytes:status==='completed'?meter.bytesTotal:meter.completed,done:status==='completed'?meter.total:meter.done});
     if(mirrored)await send(p,{op:'finished',id:m.id,run,status}).catch(()=>{});
    }
   }
  }
  if(m.op==='compare'){
   if(!item||!active(p,item))fail();
   if(scanning.has(p))throw Error('正在比对，请稍后刷新');
   scanning.add(p);cancelled.delete(item.id);
   try{
    // Exchange rules before walking the local tree: excluded portfolios may
    // exceed the manifest limit or be much larger than the entire shared set.
    const theirs=await manifest(p,item,item);
    const modern=theirs.protocol===17;
    const remotePolicy=P.policy(theirs);
    if(modern&&(!theirs.folderId||typeof theirs.revision!=='string'))fail();
    const excluded=filter(item,{...remotePolicy,excluded:theirs.excluded});
    const mine=await scan(item.folder,excluded,cache(item.folder),()=>cancelled.has(item.id));
    if(cancelled.has(item.id))fail();
    const remoteFiles=theirs.files.filter(f=>!excluded(f.name));
    if(!active(p,item)||find(p,item.id).revision!==item.revision)fail();
    const reset=item.otherId&&item.otherId!==theirs.folderId;
    const base=new Map(reset?[]:db.getSetting(baseKey(item),[]));
    const rows=P.classify(compare(mine,remoteFiles,base),base,item,remotePolicy),now=Date.now();
    const remoteHashes=new Map(remoteFiles.map(f=>[f.name,f.hash]));
    for(const f of mine)if(f.hash===remoteHashes.get(f.name))base.set(f.name,f.hash);
    db.setSetting(baseKey(item),[...base]);
    save(p,{...find(p,item.id),auto:!reset&&!!find(p,item.id).auto,remotePolicy,remoteRevision:modern?theirs.revision:undefined,otherExcluded:theirs.excluded||[],mirror:theirs.mirror===true,remoteAuto:modern&&!!theirs.auto,synced:reset?false:!!find(p,item.id).synced,otherId:theirs.folderId,remoteAllowed:!!theirs.allowed,other:valid(theirs.root)?theirs.root:item.other,remotePaused:false,checkedAt:now,attempted:now,failed:false,count:rows.length});
    return rows;
   }catch(error){
    if(active(p,item))save(p,{...find(p,item.id),attempted:Date.now(),failed:true,issue:P.issue(error)});
    throw error;
   }finally{scanning.delete(p);cancelled.delete(item.id)}
  }
  return read(p).filter(i=>i.state!=='rejected').map(({folder,...r})=>({...r,root:folder?.root}));
 }
 async function automatic(p,id){
  const item=find(p,id);
  if(!item?.auto||!active(p,item)||!item.allowed||syncing.has(p)||scanning.has(p)||receiving.has(p))return;
  try{
   await local(p,{op:'sync',id,automatic:true});
  }catch(error){
   const current=find(p,id);
   if(current?.auto&&active(p,item))save(p,{...current,failed:true,issue:P.issue(error),attempted:Date.now()});
  }
 }
 async function checkDue(p){
  watchers.reconcile(p,read(p));
  for(const r of read(p)){
   if(r.state==='pending'&&Date.now()-(r.invitedAt||0)>60000){
    await local(p,{op:'invite',id:r.id}).catch(()=>{});
    continue;
   }
   if(r.auto){
    if(Date.now()-(r.attempted||0)>=60000)await automatic(p,r.id);
    continue;
   }
   if(!r.interval||r.paused||r.state!=='linked'||scanning.has(p))continue;
   if(Date.now()-(r.attempted||0)<r.interval*60000)continue;
   await local(p,{op:'compare',id:r.id}).catch(()=>{});
  }
 }
 return {remote,local,checkDue,revoke:p=>{watchers.reconcile(p,[]);snapshots.delete(p);inbound.delete(p)},close:watchers.close};
}
module.exports={create,compare,scan};
