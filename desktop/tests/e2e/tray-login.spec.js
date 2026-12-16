const {test,expect}=require('@playwright/test');
const {launchApp,tmpUserDataDir}=require('./helpers');
test('Windows sign-in hides the window and manual launch reveals it',async()=>{
 test.skip(process.platform!=='win32');
 const {app,page}=await launchApp(tmpUserDataDir('tray-login'),['--locallink-start-in-tray'],{keepBootState:true});
 try{
  expect(await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].isVisible())).toBe(false);
  await app.evaluate(({app})=>{
   app.emit('second-instance',{},[],process.cwd());
   let registered;
   app.setLoginItemSettings=opts=>{registered=opts;};
   app.getLoginItemSettings=()=>({openAtLogin:false,launchItems:registered?.openAtLogin?[{...registered,scope:'user',enabled:true}]:[]});
  });
  expect(await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].isVisible())).toBe(true);
  for(const change of [{login:true,tray:true},{login:true,tray:false},{login:false,tray:false}]){
   expect(await page.evaluate(value=>window.orbitAPI.invoke('ll-login-start',value),change)).toEqual(change);
  }
 }finally{await app.close();}
});
test('Explorer hands off a file for review without sending it',async()=>{
 test.skip(process.platform!=='win32');
 const {app,page}=await launchApp(tmpUserDataDir('explorer'),[],{keepBootState:true});
 try{
  await page.evaluate(()=>window.LocalLinkDevices.observe({userId:'localsend:device',username:'My Desktop',ip:'192.0.2.1',status:'online'}));
  await app.evaluate(({app},file)=>app.emit('second-instance',{},[],process.cwd(),{file}),__filename);
  await page.locator('.ll-forward-list label').first().click();
  await page.locator('[data-forward=explorer]').click();
  await expect(page.locator('.ll-draft-bubble')).toContainText('tray-login.spec.js');
  await expect(page.locator('.ll-draft-confirm')).toBeEnabled();
 }finally{await app.close();}
});
test('native SendTo favorites use real shortcuts, recheck identity and stage multi-select',async()=>{
 test.skip(process.platform!=='win32');
 const dir=tmpUserDataDir('sendto'),{app,page}=await launchApp(dir,[],{keepBootState:true});
 try{
  const peer='localsend:'+'a'.repeat(64);
  const folder=await app.evaluate(({app},dir)=>{
   const require=process.getBuiltinModule('module').createRequire(app.getAppPath()+'/main.js');
   const path=require('node:path'),fs=require('node:fs');
   const api=require(path.join(app.getAppPath(),'lib/sendto.cjs'));
   const sync=api.sync,folder=path.join(dir,'Fake SendTo');
   fs.mkdirSync(folder);
   fs.writeFileSync(path.join(folder,'keep.txt'),'keep');
   api.sync=opts=>sync({...opts,dir:folder});
   return folder;
  },dir);
  await page.evaluate(id=>{
   const p={userId:id,username:'Laptop / Studio',status:'online',ip:'192.0.2.1'};
   window.LocalLinkDevices.observe(p);
   window.LocalLinkDevices.toggleFavorite(p);
   window.SettingsModal.open('account');
  },peer);
  await page.locator('#ll-native-sendto').check();
  const fs=require('node:fs'),path=require('node:path');
  const links=()=>fs.readdirSync(folder).filter(f=>f.endsWith('.lnk'));
  await expect.poll(()=>links().length).toBe(2);
  const shortcut=path.join(folder,links().find(f=>f.includes('aaaaaaaa')));
  const args=await app.evaluate(({shell},file)=>shell.readShortcutLink(file).args,shortcut);
  expect(args).toContain('--locallink-sendto='+peer);
  await page.keyboard.press('Escape');
  const files=[__filename,path.join(folder,'keep.txt')];
  const open=()=>app.evaluate(({app},{files,peer})=>{
   const require=process.getBuiltinModule('module').createRequire(app.getAppPath()+'/main.js');
   const api=require(require('node:path').join(app.getAppPath(),'lib/sendto.cjs'));
   app.emit('second-instance',{},[],process.cwd(),api.selection(['--locallink-sendto='+peer,...files,...files]));
  },{files,peer});
  await open();
  await expect(page.locator('.ll-draft-bubble li')).toHaveCount(2);
  await page.evaluate(id=>window.LocalLinkDevices.toggleFavorite({userId:id}),peer);
  await expect.poll(()=>links().length).toBe(1);
  await open();
  await expect(page.locator('[data-forward=explorer]')).toBeDisabled();
  await page.evaluate(()=>window.LocalLinkDevices.syncSendTo(false));
  expect(fs.readdirSync(folder)).toEqual(['keep.txt']);
 }finally{await app.close();}
});
test('Windows Ctrl side persists and filters the clipboard accelerator',async()=>{
 test.skip(process.platform!=='win32');
 const {app,page}=await launchApp(tmpUserDataDir('ctrl-side'),[],{keepBootState:true});
 try{
  await page.evaluate(()=>window.SettingsModal.open('clipboard'));
  await expect(page.locator('#ll-ctrl-side')).toHaveCount(0);
  const input=page.locator('.ll-clip-shortcut input');
  await input.press('ControlRight+0');
  await expect(input).toHaveValue(/Right Ctrl\+0|右 Ctrl\+0/);
  await page.evaluate(()=>window.SettingsModal.open('clipboard'));
  await expect(input).toHaveValue(/Right Ctrl\+0|右 Ctrl\+0/);
  await input.press('ControlLeft+0');
  await expect(input).toHaveValue(/Left Ctrl\+0|左 Ctrl\+0/);
  await input.press('ControlLeft+ControlRight+0');
  await expect(input).toHaveValue('Ctrl+0');
  expect(await page.evaluate(()=>window.CallManager===undefined)).toBe(true);
 }finally{await app.close();}
});
