const {test,expect}=require('@playwright/test');
const {tmpUserDataDir,launchApp}=require('./helpers');
const {LocalSend}=require('../../src/js/network/localsend');
const fs=require('node:fs'),path=require('node:path');

test('nested folder actions and history forwarding',async()=>{
 const dir=tmpUserDataDir('actions'),target=tmpUserDataDir('actions-target');
 const receiver=new LocalSend({dataDir:target,receiveDir:path.join(target,'received'),alias:()=> 'Receiver',maxBytes:1e7,port:0,discovery:false,accept:async()=>true});
 await receiver.start();
 const {app,page}=await launchApp(dir,[],{keepBootState:true});
 try{
  const root=path.join(dir,'Design'),file=path.join(root,'Layout','Cover.pdf');
  fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,'cover');
  await app.evaluate(({BrowserWindow,shell,clipboard})=>{
   global.probe={};
   shell.openPath=async p=>{global.probe.folder=p;return '';};
   clipboard.writeText=async p=>{global.probe.copy=p;};
   BrowserWindow.getAllWindows()[0].webContents.startDrag=({file})=>{global.probe.drag=file;};
  });
  const peer=await page.evaluate(async({address,file})=>{
   window.I18n.set('zh-Hans');
   const {peer}=await window.orbitAPI.invoke('locallink-discover',address);
   const rows=[{id:'f1',peerId:peer.id,name:'Design/Layout/Cover.pdf',path:file,batchId:'folder',batchCount:1,status:'received',direction:'incoming',size:5,startedAt:Date.now()}];
   window.orbitAPI.dbSetSetting('locallink.transfers',rows);
   window.store.setState({activeChatId:peer.id});
   return peer.id;
  },{address:'127.0.0.1:'+receiver.port,file});
  await page.locator('[data-root]').click();
  await expect.poll(()=>app.evaluate(()=>global.probe.folder)).toBe(root);
  await page.locator('[data-show-batch]').click();
  await page.locator('.ll-file-main[draggable=true]').dispatchEvent('dragstart');
  await expect.poll(()=>app.evaluate(()=>global.probe.drag)).toBe(file);
  await expect(page.locator('[data-file-actions]')).toHaveCount(0);
  await page.locator('[data-transfer-id=f1] .ll-bubble').click({button:'right'});
  await expect(page.getByRole('menuitem')).toHaveCount(3);
  await page.locator('.ll-file-menu').screenshot({path:path.resolve('../artifacts/ui-preview/file-menu.png')});
  await page.locator('[data-temp-link]').click();
  await expect(page.locator('.ll-temp-link select')).toHaveCount(3);
  await page.locator('.ll-temp-link input').last().check();
  await page.locator('.ll-temp-link footer button').last().click();
  await expect(page.locator('.ll-temp-link img')).toBeVisible();
  await page.locator('.ll-temp-link').screenshot({path:path.resolve('../artifacts/ui-preview/temporary-link.png')});
  await page.locator('.ll-temp-link footer button').first().click();
  await page.locator('[data-transfer-id=f1] .ll-bubble').click({button:'right'});
  await page.keyboard.press('Escape');
  await expect(page.locator('.ll-file-menu')).toBeHidden();
  await page.locator('[data-transfer-id=f1] [data-open]').press('Shift+F10');
  await page.locator('[data-copy-path]').click();
  await expect.poll(()=>app.evaluate(()=>global.probe.copy)).toBe(file);
  await page.locator('[data-show-batch]').click();
  await expect(page.locator('[data-transfer-id=f1]')).toHaveCount(0);
  await page.evaluate(()=>window.LocalSendPanel.history());
  await page.locator('.ll-history-row').click({button:'right'});
  await page.locator('[data-forward-menu]').click();
  const dialog=page.locator('.ll-forward-dialog');
  const search=dialog.getByRole('searchbox');
  await expect(search).toBeFocused();
  await expect(dialog.locator('[data-forward]')).toBeDisabled();
  await page.evaluate(()=>{
   for(const [username,deviceType,ip] of [['Studio MacBook','laptop','192.0.2.24'],['Pixel 9','phone','192.0.2.31']]){
    const p={username,deviceType,ip,userId:'localsend:'+ip,status:'online'};
    window.LocalLinkDevices.observe(p);
    window.store.addOrUpdatePeer(p);
   }
  });
  await search.fill('macbook');
  await expect(dialog.getByRole('radio')).toHaveCount(1);
  await dialog.getByText('Studio MacBook').click();
  await search.clear();
  await expect(dialog.getByRole('radio',{checked:true})).toHaveCount(1);
  await page.mouse.move(0,0);
  await page.waitForTimeout(250);
  await dialog.screenshot({path:path.resolve('../artifacts/ui-preview/forward-list.png')});
  await search.fill('no such device');
  await expect(dialog.getByRole('radio')).toHaveCount(0);
  await expect(dialog.locator('[data-forward]')).toBeDisabled();
  await search.fill('127.0.0.1');
  await dialog.locator('.ll-forward-list label').click();
  await expect(dialog.getByRole('radio',{checked:true})).toHaveValue(peer);
  await page.locator('[data-forward]').click();
  const dest=path.join(target,'received','Cover.pdf');
  await expect.poll(()=>fs.existsSync(dest)).toBe(true);
  expect(fs.readFileSync(dest,'utf8')).toBe('cover');
 }finally{await app.close();receiver.stop();}
});
