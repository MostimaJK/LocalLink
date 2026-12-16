'use strict';
const path=require('node:path');
const fs=require('node:fs');
const marker='LocalLink.SendTo.v1';
const validPeer=/^localsend:[0-9a-f]{64}$/;
function selection(argv){
 const files=[];
 let peer='',collect=false;
 for(const arg of argv){
  if(arg.startsWith('--locallink-sendto=')){
   collect=true;
   const id=arg.slice('--locallink-sendto='.length);
   peer=validPeer.test(id)?id:'';
   continue;
  }
  const file=arg.startsWith('--locallink-share=')?arg.slice('--locallink-share='.length):collect?arg:null;
  if(file&&/^[a-z]:[\\/]/i.test(file))files.push(file);
 }
 return {files:[...new Set(files)],peer};
}
function sync({dir,shell,exe,appPath,peers,enabled,other}){
 const wanted=new Map();
 if(enabled){
  fs.mkdirSync(dir,{recursive:true});
  for(const {id,name} of [...peers,{id:'choose',name:other}]){
   if(id!=='choose'&&!validPeer.test(id))continue;
   const clean=String(name).replace(/[<>:"/\\|?*\x00-\x1f\u202a-\u202e\u2066-\u2069]/g,' ').trim().slice(0,52)||'Device';
   const label='LocalLink - '+clean+(id==='choose'?'':' ('+id.slice(-8)+')')+'.lnk';
   const args=(appPath?'"'+appPath+'" ':'')+'--locallink-sendto='+id;
   wanted.set(label,{target:exe,args,description:marker,icon:exe,iconIndex:0});
  }
 }
 if(!fs.existsSync(dir))return;
 const stale=[];
 for(const name of fs.readdirSync(dir)){
  if(!/^LocalLink - .*\.lnk$/i.test(name))continue;
  const file=path.join(dir,name);
  if(!fs.lstatSync(file).isFile())continue;
  let item;try{item=shell.readShortcutLink(file);}catch{continue;}
  if(item.description!==marker)continue;
  const next=wanted.get(name);
  if(!next)stale.push(file);
  else{
   if((item.target!==exe||item.args!==next.args)&&!shell.writeShortcutLink(file,'update',next))throw Error('Shortcut update failed');
   wanted.delete(name);
  }
 }
 for(const [name,item] of wanted){
  const file=path.join(dir,name);
  if(fs.existsSync(file)||!shell.writeShortcutLink(file,'create',item))throw Error('Shortcut unavailable: '+name);
 }
 for(const file of stale)fs.unlinkSync(file);
}
module.exports={sync,selection};
