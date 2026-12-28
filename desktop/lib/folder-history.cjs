'use strict';
const path=require('node:path'),fs=require('node:fs/promises'),crypto=require('node:crypto');
const {grant}=require('./workspace.cjs');
const transfer=require('./folder-transfer.cjs');
async function history(archive,folder) {
 const dir=path.join(archive,folder.id);
 const files=await fs.readdir(dir).catch(e=>{if(e.code==='ENOENT')return [];throw e});
 const rows=[];
 for(const entry of files.sort().reverse()){
  if(!/^\d{13}-[a-f0-9-]{36}\.json$/.test(entry))continue;
  const id=entry.slice(0,-5);
  try {
   const {name,hash}=JSON.parse(await fs.readFile(path.join(dir,entry),'utf8'));
   if(typeof name!=='string'||!/^[a-f0-9]{64}$/.test(hash))continue;
   const stat=await fs.lstat(path.join(dir,id));
   if(stat.isFile())rows.push({id,name,hash,size:stat.size,time:Number(id.slice(0,13))});
  }catch{ /* ignore incomplete backups */ }
 }
 return rows;
}
async function recover(archive,folder,id,check){
 const version=(await history(archive,folder)).find(v=>v.id===id);
 if(!version)throw Error('目录关联无效或授权已失效');
 const source=await grant(path.join(archive,folder.id));
 const {dir,name,ext}=path.posix.parse(version.name);
 const copy=path.posix.join(dir,name+' (restored '+crypto.randomUUID().slice(0,8)+')'+ext);
 // Never overwrite the live file. Reuse staged writes and verify the archived content.
 await transfer.receive(folder,{...version,name:copy,mtime:Date.now()},null,
  msg=>msg.op==='check'?{ok:true}:transfer.read(source,{...msg,name:id},check),check,archive);
 return copy;
}
async function prune(archive,folder,ids){
 const dir=path.join(archive,folder.id);
 if(!Array.isArray(ids)||!ids.length||await fs.realpath(dir)!==dir)throw Error('Invalid archive');
 const rows=await history(archive,folder),wanted=new Set(ids);
 const selected=rows.filter(r=>wanted.has(r.id));
 if(selected.length!==wanted.size)throw Error('Archive changed');
 for(const row of selected){
  await fs.unlink(path.join(dir,row.id));
  await fs.unlink(path.join(dir,row.id+'.json'));
 }
 return selected.length;
}
module.exports={history,recover,prune};
