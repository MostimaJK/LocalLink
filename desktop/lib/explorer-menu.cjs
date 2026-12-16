'use strict';
const path=require('node:path');
const run=require('node:util').promisify(require('node:child_process').execFile);
module.exports=async function explorerMenu(app,enabled,label){
 const exe=process.env.PORTABLE_EXECUTABLE_FILE||process.execPath;
 const command='"'+exe+'" '+(app.isPackaged?'':'"'+app.getAppPath()+'" ')+'"--locallink-share=%1"';
 const reg=(...args)=>run(path.join(process.env.SystemRoot,'System32','reg.exe'),args,{windowsHide:true});
 const keys=['*','Directory'].map(kind=>'HKCU\\Software\\Classes\\'+kind+'\\shell\\LocalLink.Send');
 for(const key of keys){
  if(enabled===true){
   await reg('add',key,'/ve','/d',label,'/f');
   await reg('add',key,'/v','MultiSelectModel','/d','Player','/f');
   await reg('add',key,'/v','Icon','/d','"'+exe+'",0','/f');
   await reg('add',key+'\\command','/ve','/d',command,'/f');
  }else if(enabled===false){
   if(await reg('query',key).then(()=>true,()=>false))await reg('delete',key,'/f');
  }
 }
 return (await Promise.all(keys.map(key=>reg('query',key+'\\command','/ve').then(()=>true,()=>false)))).every(Boolean);
};
