'use strict';
const assert=require('node:assert/strict');
const vm=require('node:vm'),fs=require('node:fs');
let hotkey,handle,side=0,opened=0;
const sender={};
let sample,files=false,seq=1,reads=0,writes=0,current;
const sent=[],id='localsend:desktop';
const peer={deviceType:'desktop',protocol:'https',locallink:{clipboard:1}};
const transport={peers:new Map([[id,peer]]),request:async(p,action,body)=>sent.push(body)};
const store={
 db:{exec(){},prepare(){return {run(){}};}},
 getSetting:key=>key==='locallink.clipboard'?{peer:id,enabled:false}:{paired:true},
 setSetting(){}
};
function copy(content,types=['text/plain']){
 seq++;
 current={types,getType:async()=>new Blob([content])};
}
const electron={app:{once(){}},ipcMain:{handle(_,fn){handle=fn;}},
 globalShortcut:{register(_,fn){hotkey=fn;return true;},unregister(){}},
 screen:{getCursorScreenPoint(){},getDisplayNearestPoint(){return {workArea:{x:0,y:0,width:800,height:600}};}},
 BrowserWindow:class{constructor(){opened++;}focus(){opened++;}on(){}once(){}loadFile(){}},
 clipboard:{
 async read(){reads++;return [current];},
 async write(){writes++;}
},ClipboardItem:class{}};
const sandbox={__dirname,module:{},setInterval(fn){sample=fn;},clearInterval(){},Buffer,Blob,AbortSignal,console,
 process:{platform:'win32',arch:'x64'},
 require(name){
  if(name==='electron')return electron;
  if(name.includes('sequence.node'))return ()=>seq;
  if(name.includes('transfer-win32'))return {clipboardHasFiles:()=>files,clipboardCtrlSide:()=>side};
  return require(name);
 }};
(async()=>{
 copy('existing clipboard');
 vm.runInNewContext(fs.readFileSync(require.resolve('../lib/clipboard-manager'),'utf8'),sandbox);
 const manager=sandbox.module.exports(store,()=>({webContents:sender}),()=>transport);
 await new Promise(r=>setImmediate(r));
 assert.equal(sent.length,0);
 await sample();assert.equal(reads,1);
 files=true;copy('Explorer file or folder');await sample();assert.equal(reads,1);
 files=false;copy('path',['text/plain','text/uri-list']);await sample();
 copy('oversize');current.getType=async()=>({size:100*1024**2,arrayBuffer(){assert.fail('read oversized body');}});await sample();
 copy('hello');await sample();copy('hello');await sample();
 assert.equal(sent.length,1);
 assert.equal(Buffer.from(sent[0].data,'base64').toString(),'hello');
 peer.deviceType='phone';copy('no sync');await sample();
 assert.equal(await manager.receive(id,sent[0]),false);
 peer.deviceType='laptop';copy(Buffer.alloc(8*1024**2));await sample();
 assert.equal(sent.length,2);
 assert.equal(await manager.receive(id,sent[0]),true);
 copy('hello');await sample();assert.equal(sent.length,2);
 assert.equal(await manager.receive(id,{type:'image/png',data:'AAAA'}),false);
 assert.equal(writes,1);
 await handle({sender},{action:'enable',value:true});
 for(const value of [1,2,0]){
  await handle({sender},{action:'ctrlSide',value});
  for(side of [1,2,3]){
   const before=opened;hotkey();
   assert.equal(opened-before,Number(!value||value===side));
  }
 }
 console.log('PASS Ctrl left, right, either and both pressed');
 console.log('PASS baseline, sequence, Explorer, URI list, size limits, desktop-only, duplicate and echo suppression');
})().catch(e=>{console.error(e);process.exitCode=1;});
