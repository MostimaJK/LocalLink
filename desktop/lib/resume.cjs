'use strict';
const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');
const age=24*3600*1000;
const active=new Set();
const cacheDir=root=>path.join(root,'.locallink-partials');
function validDir(dir){
 const stat=fs.lstatSync(dir);
 if(stat.isSymbolicLink()||!stat.isDirectory())throw Error('Invalid temporary directory');
}
function inspect(root,peer,f){
 if(!peer||!f.streamDigest||typeof f.resumeId!=='string'||!/^[a-f0-9-]{36}$/.test(f.resumeId))return;
 const key=crypto.createHash('sha256').update(JSON.stringify([peer,f.resumeId,f.fileName,f.size])).digest('hex');
 const dir=cacheDir(root),file=path.join(dir,'resume-'+key);
 let offset=0;
 try{
  validDir(dir);
  const stat=fs.lstatSync(file);
  if(!stat.isFile()||stat.nlink!==1)throw Error('Invalid partial file');
  if(stat.size>0&&stat.size<f.size&&Date.now()-stat.mtimeMs<age)offset=stat.size;
 }catch(e){if(e.code!=='ENOENT')throw e;}
 return {file,offset};
}
function claim(slot,partial){
 if(!slot)return;
 if(active.has(slot.file))throw Error('Transfer already active');
 if(slot.offset){
  validDir(path.dirname(slot.file));
  const stat=fs.lstatSync(slot.file);
  if(!stat.isFile()||stat.nlink!==1||stat.size!==slot.offset)throw Error('Partial file changed');
  fs.renameSync(slot.file,partial);
 }
 active.add(slot.file);
 slot.claimed=true;
}
function release(slot,partial,keep,size){
 if(!slot?.claimed)return;
 active.delete(slot.file);
 if(!keep)return;
 try{
  const stat=fs.lstatSync(partial);
  if(stat.isFile()&&stat.nlink===1&&stat.size>0&&stat.size<size){
   validDir(path.dirname(slot.file));
   fs.renameSync(partial,slot.file);
  }
 }catch{} // Caller removes any bytes that could not be retained.
}
async function prune(root){
 const dir=cacheDir(root);
 try{
  validDir(dir);
  for(const name of await fs.promises.readdir(dir)){
   if(!/^resume-[a-f0-9]{64}$/.test(name))continue;
   const file=path.join(dir,name);
   const stat=await fs.promises.lstat(file).catch(()=>null);
   if(stat?.isFile()&&!active.has(file)&&Date.now()-stat.mtimeMs>=age)await fs.promises.unlink(file).catch(()=>{});
  }
 }catch{}
}
module.exports={inspect,claim,release,prune};
