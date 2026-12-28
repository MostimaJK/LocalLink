'use strict';
const fs=require('node:fs/promises'),path=require('node:path'),crypto=require('node:crypto');
const transfer=require('./folder-transfer.cjs');
const inside=(n,root)=>n===root||n.startsWith(root+'/');
function policy(options={}){
 const {mode='both',only=null}=options;
 if(!['both','send','receive'].includes(mode))throw Error('Invalid mode');
 if(only!==null){
  if(!Array.isArray(only)||only.length>100||Buffer.byteLength(JSON.stringify(only))>16384)throw Error('Invalid scope');
  for(const dir of only)transfer.parts(dir);
 }
 return {mode,only};
}
function included(options,name,dir=false){
 const {only}=options;
 if(!only)return true;
 // A whitelist must not widen on a case-sensitive filesystem.
 return only.some(root=>name.startsWith(root+'/')||dir&&inside(root,name));
}
function permits(a,b,kind){
 return kind==='upload'?a.mode!=='receive'&&b.mode!=='send':a.mode!=='send'&&b.mode!=='receive';
}
async function dirs(folder,parent,skip){
 const probe=await transfer.locate(folder,parent?parent+'/probe':'probe');
 const result=[];
 for await(const d of await fs.opendir(path.dirname(probe))){
  if(!d.isDirectory()||d.isSymbolicLink()||transfer.ignore.test(d.name))continue;
  const name=parent?parent+'/'+d.name:d.name;
  if(skip(name))continue;
  if(result.length>=2000)throw Error('目录条目过多，请缩小范围');
  result.push(d.name);
 }
 return result.sort();
}
function classify(rows,base,a,b){
 const byHash=new Map();
 for(const [name,hash] of base)byHash.set(hash,byHash.has(hash)?null:name);
 const sources=new Map(rows.filter(r=>r.kind==='conflict').map(r=>[r.name,r]));
 const counts=new Map();
 for(const row of rows){
  if(row.kind==='conflict')continue;
  const hash=(row.kind==='upload'?row.local:row.remote).hash;
  counts.set(hash,(counts.get(hash)||0)+1);
 }
 for(const row of rows){
  if(row.kind!=='conflict'&&!permits(a,b,row.kind))row.kind='conflict';
  if(row.kind==='conflict'){
   row.noUpload=!permits(a,b,'upload');
   row.noDownload=!permits(a,b,'download');
   continue;
  }
  if(base.has(row.name))continue;
  const src=row.kind==='upload'?'local':'remote',dst=src==='local'?'remote':'local';
  const hash=row[src].hash,old=sources.get(byHash.get(hash));
  if(old&&!old[src]&&old[dst]?.hash===hash&&counts.get(hash)===1)row.possibleMove=old.name;
 }
 return rows;
}
function split(files){
 const pages=[[]];let bytes=0;
 for(const row of files){
  const size=Buffer.byteLength(JSON.stringify(row))+1;
  if(bytes+size>500000){pages.push([]);bytes=0}
  pages.at(-1).push(row);bytes+=size;
 }
 return pages;
}
function issue(e){
 const msg=String(e?.message||e);
 if(/ENOSPC|空间不足/.test(msg))return 'space';
 if(/EPERM|EBUSY|EACCES|占用/.test(msg))return 'busy';
 if(/权限|授权|permission|expired/i.test(msg))return 'access';
 if(/offline|ECONN|timed? ?out|离线|離線|断开|EHOST/i.test(msg))return 'offline';
 return 'retry';
}
async function text(row,read){
 if(!row||row.size>128*1024)return null;
 const data=Buffer.from((await read()).data,'base64');
 if(data.includes(0)||crypto.createHash('sha256').update(data).digest('hex')!==row.hash)return null;
 try{return new TextDecoder('utf-8',{fatal:true}).decode(data)}catch{return null}
}
module.exports={policy,included,permits,dirs,classify,split,issue,text};
