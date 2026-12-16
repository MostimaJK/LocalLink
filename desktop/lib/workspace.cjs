'use strict';
const fs=require('node:fs/promises'),path=require('node:path');
const {statIdentity}=require('./transfer-staging');
const {randomUUID}=require('node:crypto');
const skip=/^(?:\.|node_modules$|target$|__pycache__$|desktop\.ini$)|\.(?:key|pem|pfx|p12|kdbx)$/i;
const deny=()=>{throw Error('Workspace unavailable or permission expired');};
async function check(file,directory){
 const stat=await fs.lstat(file,{bigint:true});
 if(stat.isSymbolicLink()||(directory?!stat.isDirectory():!stat.isFile()||stat.nlink!==1n)||await fs.realpath(file)!==file)deny();
 const identity=statIdentity(stat,!directory);
 if(!identity)deny();
 return {identity,size:Number(stat.size)};
}
async function grant(folder){
 const root=await fs.realpath(folder);
 if(root===path.parse(root).root||root.startsWith('\\\\'))deny();
 return {root,identity:(await check(root,true)).identity,id:randomUUID()};
}
function service(permission,send){
 const sessions=new Map(),busy=new Set();
 return async(peer,body)=>{
  const access=permission(peer);
  if(!access||busy.has(peer))deny();
  busy.add(peer);
  try{
   const {id}=access,folders=access.folders||[access];
   if(body.action==='pull'){
    const session=sessions.get(peer),file=session?.files.get(body.ticket);
    if(!file||session.id!==id||session.until<Date.now())deny();
    session.files.delete(body.ticket);
    const folder=folders.find(f=>f.id===file.folderId);
    if(!folder||(await check(folder.root,true)).identity!==folder.identity)deny();
    if((await check(file.path,false)).identity!==file.identity||permission(peer)?.id!==id)deny();
    const result=await send(peer,file);
    if(!result.ok)deny();
    return {delivered:true,name:file.name};
   }
   if(body.action!=='search'||typeof body.query!=='string'||body.query.length>160)deny();
   const q=body.query.toLowerCase(),files=new Map(),items=[];
   let visited=0;
   for(const folder of folders){
    const {root}=folder;
    if((await check(root,true).catch(()=>null))?.identity!==folder.identity)continue;
    const dirs=[root];
    while(dirs.length){
     const dir=dirs.pop();
     await check(dir,true);
     for await(const entry of await fs.opendir(dir)){
      if(++visited>20000||items.length>=100)break;
      if(skip.test(entry.name)||entry.isSymbolicLink())continue;
      const full=path.join(dir,entry.name),name=(access.folders?folder.name+'/':'')+path.relative(root,full).split(path.sep).join('/');
      if(entry.isDirectory()){dirs.push(full);continue;}
      if(!entry.isFile()||!name.toLowerCase().includes(q))continue;
      const meta=await check(full,false).catch(()=>null);if(!meta)continue;
      const ticket=randomUUID();
      files.set(ticket,{folderId:folder.id,path:full,name,identity:meta.identity});
      items.push({name,size:meta.size,ticket});
     }
     if(visited>20000||items.length>=100)break;
    }
    if(visited>20000||items.length>=100)break;
   }
   if(permission(peer)?.id!==id)deny();
   sessions.set(peer,{id,files,until:Date.now()+300000});
   return {items,truncated:visited>20000||items.length>=100};
  }finally{busy.delete(peer);}
 };
}
module.exports={service,grant};
