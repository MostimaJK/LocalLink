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
  await expect(page.getByRole('menuitem').first()).toHaveText('转发');
  await page.keyboard.press('ArrowDown');
  await expect(page.getByRole('menuitem',{name:'添加到我的收藏'})).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(page.getByRole('menuitem').nth(2)).toBeFocused();
  await page.locator('[data-forward-menu]').click();
  await page.getByRole('radio',{name:/我的收藏/}).check();
  await page.locator('[data-forward]').click();
  await expect.poll(()=>page.evaluate(async()=>(await window.orbitAPI.invoke('ll-favorites',{op:'list'})).total)).toBe(1);
  await page.locator('[data-transfer-id=f1] .ll-bubble').click({button:'right'});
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

test('chat text can be copied, forwarded locally and copied intact from Favorites',async()=>{
 const {app,page}=await launchApp(tmpUserDataDir('forward-text'),[],{keepBootState:true});
 const text='项目笔记 / 備忘 📎\n'.repeat(100);
 try{
  await app.evaluate(({clipboard})=>{clipboard.writeText=async value=>{global.copiedText=value;};});
  await page.evaluate(text=>{
   window.I18n.set('zh-Hans');
   const peer={userId:'localsend:studio',username:'Studio',usertag:'LocalLink',status:'online'};
   window.LocalLinkDevices.observe(peer);
   window.orbitAPI.dbSetSetting('locallink.transfers',[{id:'note',name:'Message',direction:'incoming',kind:'text',text,peerId:peer.userId,status:'received',startedAt:Date.now()}]);
   window.store.setState({activeChatId:peer.userId});
   window.LocalSendPanel.render(peer,window.ChatPanel.container);
  },text);
  const open=()=>page.locator('[data-transfer-id=note] .ll-bubble').click({button:'right'});
  await open();
  await expect(page.locator('[data-copy-path]')).toHaveCount(0);
  await page.getByRole('menuitem',{name:'复制文字'}).click();
  await expect.poll(()=>app.evaluate(()=>global.copiedText)).toBe(text);
  await app.evaluate(()=>{global.copiedText='';});
  await open();
  await page.locator('[data-forward-menu]').click();
  await page.getByRole('radio',{name:/我的收藏/}).check();
  await page.locator('[data-forward]').click();
  await expect.poll(()=>page.evaluate(async()=>(await window.orbitAPI.invoke('ll-favorites',{op:'list'})).total)).toBe(1);
  await page.locator('.fv-entry').click();
  await page.locator('.fv article').click({button:'right'});
  await expect(page.getByRole('menuitem').first()).toHaveText('转发');
  await page.getByRole('menuitem',{name:'复制文字'}).click();
  await expect.poll(()=>app.evaluate(()=>global.copiedText)).toBe(text);
 }finally{await app.close();}
});

test('favorite attachment copies keep the original filename and image pixels',async()=>{
 test.skip(process.platform!=='win32','Windows file drop');
 const dir=tmpUserDataDir('copy-attachment');
 const {app,page}=await launchApp(dir,[],{keepBootState:true});
 try{
  const file=path.join(dir,"图像 & '1'.png");
  const bytes=await page.locator('.fv-entry').screenshot();
  fs.writeFileSync(file,bytes);
  await app.evaluate(({clipboard})=>{
   // Capture the final writes without touching the user's clipboard.
   clipboard.write=async items=>{global.imageBytes=(await items[0].getType('image/png')).size;};
   const cp=process.getBuiltinModule('child_process'),run=cp.execFile;
   cp.execFile=(exe,args,...rest)=>{
    if(!Array.isArray(args)||!args.at(-1)?.includes('SetFileDropList'))return run(exe,args,...rest);
    args[args.length-1]=args.at(-1).replace('[Windows.Forms.Clipboard]::SetFileDropList($files)',
     '$data=New-Object Windows.Forms.DataObject; $data.SetFileDropList($files); if($data.GetFileDropList().Count -ne 1){throw "Invalid drop"}');
    const cb=rest.pop();
    const child=run(exe,args,...rest,error=>{global.fileDrop=error?error.message:JSON.parse(input);cb(error)});
    const end=child.stdin.end.bind(child.stdin);
    let input;
    child.stdin.end=value=>{input=value;return end(value)};
    return child;
   };
  });
  await page.evaluate(file=>window.orbitAPI.invoke('ll-favorites',{op:'add',paths:[file]}),file);
  fs.unlinkSync(file);
  await page.locator('.fv-entry').click();
  const open=()=>page.locator('.fv article').click({button:'right'});
  await open();
  await page.locator('.fv-menu [data-do=copy-file]').click();
  await expect.poll(()=>app.evaluate(()=>global.fileDrop)).toEqual([expect.stringContaining(path.basename(file))]);
  const [copy]=await app.evaluate(()=>global.fileDrop);
  expect(fs.readFileSync(copy).equals(bytes)).toBe(true);
  await open();
  await page.locator('.fv-menu [data-do=copy-image]').click();
  await expect.poll(()=>app.evaluate(()=>global.imageBytes)).toBeGreaterThan(0);
 }finally{await app.close();}
});
