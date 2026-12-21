const {test,expect}=require('@playwright/test');
const {launchApp,tmpUserDataDir}=require('./helpers');
const path=require('node:path');

test('neutral bubbles, localized type and message groups',async()=>{
 test.setTimeout(60000);
 const dir=tmpUserDataDir('classic');
 let {app,page}=await launchApp(dir,[],{keepBootState:true});
 const errors=[];page.on('pageerror',e=>errors.push(e.message));
 const shot=async name=>{await page.waitForTimeout(240);await page.screenshot({path:path.resolve('../artifacts/ui-preview/neutral',name+'.png')});};
 try{
  await expect(page.locator('html')).toHaveAttribute('data-theme','dark');
  expect(await page.evaluate(()=>getComputedStyle(document.body).fontFamily)).toContain(process.platform==='darwin'?'-apple-system':'LocalLink HK');
  await page.evaluate(()=>{
   window.I18n.set('zh-Hans');
   const peer={userId:'localsend:sample',username:'Studio Laptop',usertag:'LocalLink',status:'online'};
   window.LocalLinkDevices.observe(peer);
   window.store.setState({activeChatId:peer.userId});
   const base=new Date().setHours(10,36,0,0);
   const files=['设计说明.pdf','LocalLink-1.0.0-Portable.exe','Project-Backup.zip','演示视频.mp4','产品摄影.png','Report.xlsx'];
   const rows=files.map((name,i)=>({id:'item'+i,batchId:'batch'+i,batchCount:1,peerId:peer.userId,name,status:[0,4,5].includes(i)?'received':'delivered',size:[1024000,249500000,21800345,33000000,5400000,980000][i],startedAt:base+[0,1,2,10,11,12][i]*60000,time:base+[0,1,2,10,11,12][i]*60000,path:'C:/Sample/'+name}));
   window.orbitAPI.dbSetSetting('locallink.transfers',rows);
   window.LocalSendPanel.render(peer,window.ChatPanel.container);
  });
  expect(await page.evaluate(()=>getComputedStyle(document.body).fontFamily)).toContain(process.platform==='darwin'?'-apple-system':'LocalLink SC');
  await expect(page.locator('.ll-joined-below')).toHaveCount(2);
  await expect(page.locator('.ll-joined-above')).toHaveCount(2);
  await expect(page.locator('[data-transfer-id=item1] .ll-file-icon svg')).toHaveCount(1);
  await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].setSize(1080,900));
  const sent=page.locator('.ll-outgoing .ll-bubble').first();
  await expect(sent).toHaveCSS('background-color','rgb(37, 37, 40)');
  await expect(sent).toHaveCSS('background-image','none');
  await page.locator('.ll-timeline').evaluate(el=>el.scrollTop=0);
  await shot('dark');
  await sent.screenshot({path:path.resolve('../artifacts/ui-preview/neutral/file.png')});
  await page.keyboard.press('Control+f');await page.locator('#ll-search-files').fill('.');
  await expect(page.locator('.ll-joined-below')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(page.locator('.ll-joined-below')).toHaveCount(2);
  await page.evaluate(()=>window.SettingsModal.open('appearance'));
  await page.locator('input[name=theme][value=light]').check();
  await expect(page.locator('html')).toHaveAttribute('data-theme','light');
  await expect(page.locator('.ll-palettes')).toHaveCount(0);
  await page.locator('#btn-close-settings').click();
  await expect(sent).toHaveCSS('background-color','rgb(237, 237, 240)');
  await page.locator('.ll-timeline').evaluate(el=>el.scrollTop=0);
  await shot('light');
  expect(errors).toEqual([]);
 }finally{await app.close();}
});
