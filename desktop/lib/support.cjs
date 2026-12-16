'use strict';
const path=require('node:path'),fs=require('node:fs');
module.exports=function registerSupport({app,ipcMain,shell},window){
 const config=require('../sponsor.json');
 const profile=/^[a-z0-9_]{1,60}$/i.test(config.koFi)?config.koFi:'';
 const qr=kind=>config[kind]===true&&fs.existsSync(path.join(__dirname,'../src/sponsor',kind+'.jpg'));
 ipcMain.on('ll-support-options',event=>{
  event.returnValue={koFi:!!profile,wechat:qr('wechat'),alipay:qr('alipay'),alipayhk:qr('alipayhk'),preview:!app.isPackaged};
 });
 ipcMain.handle('ll-open-kofi',async event=>{
  if(!profile||event.sender!==window()?.webContents||event.senderFrame!==event.sender.mainFrame)return false;
  await shell.openExternal('https://ko-fi.com/'+profile);
  return true;
 });
};
