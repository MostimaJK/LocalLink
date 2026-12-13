const {test,expect}=require('@playwright/test');
const {launchApp,tmpUserDataDir}=require('./helpers');
const path=require('node:path');
test('desktop preview typography, search and transfer cards',async()=>{
 const {app,page}=await launchApp(tmpUserDataDir('desktop-preview'),[],{keepBootState:true});
 const errors=[];page.on('pageerror',e=>errors.push(e.message));
 const shot=async name=>{await page.waitForTimeout(400);await page.screenshot({path:path.resolve('../artifacts/ui-preview',name+'.png')});};
 try{
  await page.evaluate(()=>window.I18n.set('zh-Hans'));
  await expect.poll(()=>page.evaluate(()=>window.localSendStatus)).toEqual({ok:true});
  await app.evaluate(({BrowserWindow},p)=>BrowserWindow.getAllWindows()[0].webContents.send('locallink-lan-seen',p),{userId:'localsend:test',username:'Studio MacBook',usertag:'LocalSend',status:'online',ip:'192.0.2.2'});
  await page.locator('.list-row[data-id="localsend:test"]').click();
  await page.evaluate(()=>{
    const rows=[{name:'Project-Backup.zip',size:25165824,status:'delivered'},{name:'设计稿 · 会议记录.pdf',size:4300000,status:'received'},{name:'Studio — 4K.mov',size:2480000000,bytes:1620000000,rate:112400000,status:'transferring'}].map((r,i)=>({...r,id:'test'+i,startedAt:Date.now()-600000+i*60000,time:Date.now()-600000+i*60000,peerId:'localsend:test',path:'C:/Example/'+r.name}));
    window.orbitAPI.dbSetSetting('locallink.transfers',rows);
    window.LocalSendPanel.render(window.store.getState().friends.find(p=>p.userId==='localsend:test'),window.ChatPanel.container);
  });
  await expect(page.locator('.ll-transfer')).toHaveCount(3);
  for(const theme of ['dark','light']){
    await page.evaluate(theme=>document.documentElement.dataset.theme=theme,theme);
    await shot(theme);
  }
  expect(await page.evaluate(()=>Array.from(document.fonts).some(f=>f.family==='LocalLink Sans'&&f.status==='loaded'))).toBe(true);
  await expect(page.locator('.ll-progress-metrics')).toContainText('65%');
  await page.evaluate(()=>window.I18n.set('en'));
  await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].setSize(920,640));
  await shot('compact');
  await expect(page.locator('#device-transfer-route-trigger')).toContainText('Auto');
  await expect(page.locator('#middle-sidebar-container .search-input')).toHaveAttribute('placeholder','Search devices or files');
  expect(await page.locator('.ll-chat-header').evaluate(el=>el.scrollWidth<=el.clientWidth+1)).toBe(true);
  await page.evaluate(()=>window.I18n.set('zh-Hans'));
  const deviceSearch=page.locator('#middle-sidebar-container .search-input');
  await deviceSearch.focus();
  await expect(deviceSearch).toHaveCSS('box-shadow','none');
  await expect(page.locator('#middle-sidebar-container .search-input-wrapper').first()).toHaveCSS('box-shadow','none');
  await page.locator('#ll-message-input').focus();
  await page.keyboard.press('Control+f');
  await expect(page.locator('#ll-search-files')).toBeFocused();
  await expect(page.locator('#ll-find-bar')).toHaveCSS('box-shadow','none');
  await expect(page.locator('#ll-search-files')).toHaveCSS('box-shadow','none');
  await page.locator('#ll-search-files').fill('.');
  await page.keyboard.press('Enter');
  await expect(page.locator('.ll-find-hit')).toHaveCount(1);
  await page.locator('#ll-search-files').fill('会议');
  await expect(page.locator('.ll-transfer')).toHaveCount(1);
  await page.keyboard.press('Escape');
  await expect(page.locator('#ll-search-files')).toBeHidden();
  await expect(page.locator('.ll-transfer')).toHaveCount(3);
  await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].setSize(1200,800));
  await page.evaluate(()=>{
    const input=document.createElement('input');input.type='file';input.id='preview-file';input.hidden=true;document.body.append(input);
  });
  await page.locator('#preview-file').setInputFiles(path.resolve('package.json'));
  await page.evaluate(()=>{
    const dataTransfer=new DataTransfer();
    dataTransfer.items.add(document.querySelector('#preview-file').files[0]);
    document.querySelector('.ll-device-row').dispatchEvent(new DragEvent('drop',{bubbles:true,cancelable:true,dataTransfer}));
  });
  await expect(page.locator('.ll-draft-row li div span')).toHaveText('package.json');
  await page.locator('.ll-draft-cancel').click();
  await expect(page.locator('.ll-draft-row')).toHaveCount(0);
  await page.evaluate(()=>window.SettingsModal.open('general'));
  await shot('settings');
  await expect(page.locator('#ll-choose-directory')).toBeInViewport();
  expect(errors).toEqual([]);
 }finally{await app.close();}
});
