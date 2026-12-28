'use strict';
const fs=require('node:fs/promises'),path=require('node:path'),crypto=require('node:crypto');
const {grant}=require('./workspace.cjs');
const {statIdentity}=require('./transfer-staging');
const chunkSize=384*1024;
const ignore=/^(?:\.|node_modules$|dist$|build$|target$|__pycache__$|desktop\.ini$)|\.(?:key|pem|pfx|p12|kdbx)$/i;
const changed=()=>{throw Error('目录、权限或文件已变化，请刷新后重试')};
function parts(name){
 if(typeof name!=='string'||!name||name.length>512)changed();
 const names=name.split('/');
 for(const n of names){
  if(!n||ignore.test(n)||/[<>:"\\|?*\x00-\x1f]|[. ]$/.test(n)||/^(con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i.test(n))changed();
 }
 return names;
}
async function locate(folder,name,create=false){
 const names=parts(name),leaf=names.pop();
 if((await grant(folder.root)).identity!==folder.identity)changed();
 let parent=folder.root;
 for(const n of names){
  parent=path.join(parent,n);
  if(create)await fs.mkdir(parent).catch(e=>{if(e.code!=='EEXIST')throw e});
  const s=await fs.lstat(parent);
  if(!s.isDirectory()||s.isSymbolicLink()||await fs.realpath(parent)!==parent)changed();
 }
 return path.join(parent,leaf);
}
async function identity(file){
 const s=await fs.lstat(file,{bigint:true}).catch(e=>{if(e.code!=='ENOENT')throw e});
 if(!s)return null;
 const key=statIdentity(s,true);
 if(!key||await fs.realpath(file)!==file)changed();
 return key;
}
async function digest(file){
 const hash=crypto.createHash('sha256');
 for await(const data of require('node:fs').createReadStream(file))hash.update(data);
 return hash.digest('hex');
}
async function read(folder,m,check){
 if(!Number.isSafeInteger(m.offset)||m.offset<0)changed();
 const file=await locate(folder,m.name),id=await identity(file);
 if(!id||m.key&&m.key!==id)changed();
 const handle=await fs.open(file,'r');
 try{
  if(statIdentity(await handle.stat({bigint:true}),true)!==id)changed();
  const buf=Buffer.allocUnsafe(chunkSize);
  const {bytesRead}=await handle.read(buf,0,chunkSize,m.offset);
  check();
  return {key:id,data:buf.subarray(0,bytesRead).toString('base64')};
 }finally{await handle.close()}
}
const writing=new Set();
async function receive(folder,src,expected,get,check,archive){
 if(!src||!Number.isSafeInteger(src.size)||src.size<0||!Number.isFinite(src.mtime)||!/^[a-f0-9]{64}$/.test(src.hash))changed();
 check();
 const dest=await locate(folder,src.name,true);
 if(writing.has(dest))throw Error('该文件正在同步');
 writing.add(dest);
 const tmp=path.join(path.dirname(dest),'.ll-'+crypto.randomUUID());
 const partial=archive&&src.size>=1024*1024?path.join(archive,'partials',folder.id,
  crypto.createHash('sha256').update(JSON.stringify([src.name,src.size,src.hash,expected])).digest('hex')):null;
 let handle,created=false,interrupted=false,offset=0,key;
 const hash=crypto.createHash('sha256');
 try{
  const prev=await identity(dest);
  if(prev?(await digest(dest))!==expected:expected!==null)changed();
  const space=await fs.statfs(path.dirname(dest));
  if(space.bavail*space.bsize<src.size)throw Error('目标磁盘空间不足');
  handle=await fs.open(tmp,'wx',0o600);created=true;
  if(partial){
   const info=await fs.readFile(partial+'.json','utf8').then(JSON.parse).catch(()=>null);
   if(info&&info.size>0&&info.size<src.size&&await identity(partial)&&await digest(partial)===info.digest){
    for await(const chunk of require('node:fs').createReadStream(partial)){
     check();await handle.writeFile(chunk);hash.update(chunk);offset+=chunk.length;
    }
    if(offset!==info.size)changed();
   }
  }
  do{
   check();
   let reply;
   try{reply=await get({op:'read',name:src.name,offset,key})}
   catch(error){interrupted=true;throw error}
   const buf=Buffer.from(reply.data,'base64');
   if((key&&reply.key!==key)||(!buf.length&&offset<src.size)||offset+buf.length>src.size)changed();
   key=reply.key;
   if(buf.length)await handle.writeFile(buf);
   hash.update(buf);offset+=buf.length;
  }while(offset<src.size);
  if(hash.digest('hex')!==src.hash)changed();
  if(partial){
   await fs.unlink(partial+'.json').catch(()=>{});
   await fs.unlink(partial).catch(()=>{});
  }
  await handle.sync();await handle.close();handle=null;
  await fs.utimes(tmp,new Date(),new Date(src.mtime));
  if(await locate(folder,src.name)!==dest||await identity(dest)!==prev)changed();
  if(!(await get({op:'check'}))?.ok)changed();
  check();
  if(prev){
   const dir=path.join(archive,folder.id);
   await fs.mkdir(dir,{recursive:true});
   const backup=path.join(dir,Date.now()+'-'+crypto.randomUUID());
   await fs.copyFile(dest,backup,fs.constants.COPYFILE_EXCL);
   if(await digest(backup)!==expected)changed();
   await fs.writeFile(backup+'.json',JSON.stringify({name:src.name,hash:expected}));
   if(!(await get({op:'check'}))?.ok||await identity(dest)!==prev)changed();
   check();await fs.rename(tmp,dest);created=false;
  }else{
   check();await fs.link(tmp,dest);
  }
 }finally{
  if(handle)await handle.close().catch(()=>{});
  if(interrupted&&created&&partial&&offset){
   try{
    check();
    await fs.mkdir(path.dirname(partial),{recursive:true});
    await fs.copyFile(tmp,partial);
    await fs.writeFile(partial+'.json',JSON.stringify({size:offset,digest:hash.digest('hex')}));
   }catch{/* Resume is optional. Never replace the original on failure. */}
  }
  if(created)await fs.unlink(tmp).catch(()=>{});
  writing.delete(dest);
 }
}
module.exports={read,receive,ignore,parts,locate,identity,digest};
