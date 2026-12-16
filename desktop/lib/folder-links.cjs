'use strict';
const fs=require('node:fs/promises'),path=require('node:path'),crypto=require('node:crypto');
const {grant}=require('./workspace.cjs');
const {statIdentity}=require('./transfer-staging');
const transfer=require('./folder-transfer.cjs'),{ignore}=transfer;
const fail=()=>{throw Error('目录关联无效或授权已失效')};
const valid=s=>typeof s==='string'&&s.length<=512&&s.trim()&&!/[\x00-\x1f]/.test(s);
async function scan(folder){
 const check=async()=>{if((await grant(folder.root)).identity!==folder.identity)fail()};
 await check();
 const rows=[],dirs=[folder.root];
 let count=0,bytes=0;
 while(dirs.length){
  const dir=dirs.pop();
  if(await fs.realpath(dir)!==dir)fail();
  for await(const e of await fs.opendir(dir)){
   if(++count>20000)throw Error('目录条目过多，请缩小范围');
   if(ignore.test(e.name)||e.isSymbolicLink())continue;
   const file=path.join(dir,e.name);
   if(e.isDirectory()){dirs.push(file);continue}
   if(!e.isFile())continue;
   const stat=await fs.lstat(file,{bigint:true}),identity=statIdentity(stat,true);
   if(!identity||await fs.realpath(file)!==file)continue;
   const handle=await fs.open(file,'r');
   try{
    if(statIdentity(await handle.stat({bigint:true}),true)!==identity)fail();
    const hash=crypto.createHash('sha256');
    for await(const chunk of handle.createReadStream({autoClose:false}))hash.update(chunk);
    if(statIdentity(await handle.stat({bigint:true}),true)!==identity)throw Error('比对时文件已改变，请重试');
    const row={name:path.relative(folder.root,file).split(path.sep).join('/'),size:Number(stat.size),mtime:Number(stat.mtimeMs),hash:hash.digest('hex')};
    bytes+=Buffer.byteLength(JSON.stringify(row))+1;
    if(bytes>900000)throw Error('文件清单过大，请选择较小的目录');
    rows.push(row);
   }finally{await handle.close()}
  }
 }
 await check();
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
function create(db,send,notify=()=>{},archive,progress=()=>{}){
 const key=p=>'ll.links.'+p;
 const read=p=>{if(!db.getSetting('locallink.trust.'+p,{}).paired)fail();return db.getSetting(key(p),[])};
 const write=(p,rows)=>db.setSetting(key(p),rows);
 const find=(p,id)=>read(p).find(r=>r.id===id);
 const save=(p,item)=>write(p,[item,...read(p).filter(i=>i.id!==item.id)]);
 const trusted=p=>db.getSetting('ll.syncTrust.'+p,false)===true;
 const meters=new Map();
 function report(p,id,name,offset){
  const meter=meters.get(p);
  if(!meter||meter.id!==id||meter.name!==name)return;
  const now=Date.now();
  if(offset&&now-meter.tick<120)return;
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
 async function take(p,item,file,expected){
  ensure(p,item);
  if(receiving.has(p))throw Error('接收端正忙');
  receiving.add(p);
  try{
   await transfer.receive(item.folder,file,expected,async msg=>{const result=await send(p,{...msg,id:item.id});if(msg.op==='read')report(p,item.id,msg.name,msg.offset);return result},()=>ensure(p,item),archive);
   remember(item,file.name,file.hash);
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
  if(m.op==='check'){ensure(p,item);return {ok:true}}
  if(m.op==='read'){ensure(p,item);report(p,item.id,m.name,m.offset);return transfer.read(item.folder,m,()=>ensure(p,item))}
  if(m.op==='receive'){if(m.to!==item.folder?.id)fail();return take(p,item,m.file,m.expected)}
  if(m.op==='invite'||m.op==='status')return {state:item.state,allowed:!!item.allowed,paused:!!item.paused,root:item.state==='linked'&&!item.paused?item.folder.root:null};
  if(m.op!=='manifest'||!active(p,item)||busy.has(p))fail();
  busy.add(p);
  try{
   const files=await scan(item.folder);
   if(!active(p,item))fail();
   return {files,root:item.folder.root,allowed:!!item.allowed,folderId:item.folder.id};
  }finally{busy.delete(p)}
 }
 async function local(p,m,folder){
  let item=find(p,m.id);
  if(m.op==='trustState'||m.op==='trust'){
   if(m.op==='trust'){
    db.setSetting('ll.syncTrust.'+p,m.value===true);
    write(p,read(p).map(r=>r.folder?{...r,allowed:m.value===true,revision:crypto.randomUUID()}:r));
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
   save(p,{...item,allowed:m.value===true,revision:crypto.randomUUID()});
  }
  if(m.op==='pause'){
   if(item?.state!=='linked')fail();
   save(p,{...item,paused:m.value??!item.paused,revision:crypto.randomUUID()});
  }
  if(m.op==='edit'){
   if(!item?.folder||!valid(m.name))fail();
   const next={...item,name:m.name.trim(),interval,folder:folder||item.folder};
   if(folder){next.allowed=trusted(p);next.synced=false;delete next.count;delete next.checkedAt;delete next.failed}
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
  if(m.op==='stop'){if(syncing.has(p))stopped.add(m.id);return true}
  if(m.op==='sync'){
   ensure(p,item);
   if(syncing.has(p))throw Error('同步进行中');
   syncing.add(p);stopped.delete(m.id);
   try{
    const rows=await local(p,{op:'compare',id:m.id});
    const live=find(p,item.id);
    if(!live.remoteAllowed)throw Error('请在对方电脑的文件夹设置中允许双向同步');
    if(!m.selected&&!live.synced&&rows.length)return {preview:rows};
    const wanted=m.selected&&new Map(m.selected.map(r=>[r.name,r]));
    const plan=rows.filter(r=>r.kind!=='conflict'&&(!wanted||wanted.has(r.name)));
    if(wanted&&(wanted.size!==plan.length||plan.some(r=>{
     const w=wanted.get(r.name);return w.kind!==r.kind||w.local?.hash!==r.local?.hash||w.remote?.hash!==r.remote?.hash;
    })))throw Error('文件已变化，请刷新差异后重试');
    let done=0,completed=0;
    const bytesTotal=plan.reduce((n,r)=>n+(r.kind==='upload'?r.local:r.remote).size,0);
    const started=Date.now();
    for(const row of plan){
     ensure(p,item);if(stopped.has(m.id))break;
     const size=(row.kind==='upload'?row.local:row.remote).size;
     meters.set(p,{id:m.id,done,total:plan.length,name:row.name,size,bytesTotal,started,completed,tick:0});
     report(p,m.id,row.name,0);
     if(row.kind==='upload'){
      const result=await send(p,{id:m.id,op:'receive',to:live.otherId,file:{name:row.name,...row.local},expected:row.remote?.hash||null});
      if(!result?.ok)fail();
      remember(item,row.name,row.local.hash);
     }else await take(p,item,{name:row.name,...row.remote},row.local?.hash||null);
     done++;completed+=size;
    }
    ensure(p,item);
    save(p,{...find(p,item.id),synced:!!live.synced||done>0||!rows.length,lastSync:done||!rows.length?Date.now():live.lastSync,count:rows.length-done});
    return {done,completed,conflicts:rows.filter(r=>r.kind==='conflict').length,remaining:rows.length-done,stopped:stopped.has(m.id)};
   }finally{meters.delete(p);syncing.delete(p);stopped.delete(m.id)}
  }
  if(m.op==='compare'){
   if(!item||!active(p,item))fail();
   if(scanning.has(p))throw Error('正在比对，请稍后刷新');
   scanning.add(p);
   try{
    const [mine,theirs]=await Promise.all([scan(item.folder),send(p,{id:item.id,op:'manifest'})]);
    if(!active(p,item))fail();
    const reset=item.otherId&&item.otherId!==theirs.folderId;
    const base=new Map(reset?[]:db.getSetting(baseKey(item),[]));
    const rows=compare(mine,theirs.files,base),now=Date.now();
    const remoteHashes=new Map(theirs.files.map(f=>[f.name,f.hash]));
    for(const f of mine)if(f.hash===remoteHashes.get(f.name))base.set(f.name,f.hash);
    db.setSetting(baseKey(item),[...base]);
    save(p,{...find(p,item.id),synced:reset?false:!!item.synced,otherId:theirs.folderId,remoteAllowed:!!theirs.allowed,other:valid(theirs.root)?theirs.root:item.other,remotePaused:false,checkedAt:now,attempted:now,failed:false,count:rows.length});
    return rows;
   }catch(error){
    if(active(p,item))save(p,{...find(p,item.id),attempted:Date.now(),failed:true});
    throw error;
   }finally{scanning.delete(p)}
  }
  return read(p).filter(i=>i.state!=='rejected').map(({folder,...r})=>({...r,root:folder?.root}));
 }
 async function checkDue(p){
  for(const r of read(p)){
   if(r.state==='pending'&&Date.now()-(r.invitedAt||0)>60000){
    await local(p,{op:'invite',id:r.id}).catch(()=>{});
    continue;
   }
   if(!r.interval||r.paused||r.state!=='linked'||scanning.has(p))continue;
   if(Date.now()-(r.attempted||0)<r.interval*60000)continue;
   await local(p,{op:'compare',id:r.id}).catch(()=>{});
  }
 }
 return {remote,local,checkDue};
}
module.exports={create,compare,scan};
