const {test,expect}=require('@playwright/test');
const {launchApp,tmpUserDataDir}=require('./helpers');
const {LocalSend}=require('../../src/js/network/localsend');
const fs=require('node:fs'),path=require('node:path');

test('favorites reorder, queue offline folder, restart and deliver to same identity',async()=>{
 const dir=tmpUserDataDir('queue'),target=tmpUserDataDir('queue-receiver');
 const receiveDir=path.join(target,'received'),folder=path.join(dir,'Photos');
 fs.mkdirSync(folder);fs.writeFileSync(path.join(folder,'A.txt'),'snapshot');
 const receiver=new LocalSend({dataDir:target,receiveDir,port:0,discovery:false,alias:()=> 'Offline laptop',accept:async()=>true});
 await receiver.start();
 const id='localsend:'+receiver.fingerprint;
 let app,page;
 try{
  ({app,page}=await launchApp(dir,[],{keepBootState:true}));
  await page.evaluate(id=>{
   for(const key of [id,'localsend:other','localsend:third']){
    const peer={userId:key,username:key===id?'Offline laptop':key,status:'offline',usertag:'LocalSend',deviceType:'desktop'};
    window.store.addOrUpdatePeer(peer);
    if(key!=='localsend:third')window.LocalLinkDevices.toggleFavorite(peer);
   }
  },id);
  await page.locator('[data-device-scope=history]').click();
  const rows=page.locator('.ll-device-row[draggable=true]');
  await expect(rows).toHaveCount(2);
  const first=await rows.first().locator('[data-favorite-id]').getAttribute('data-favorite-id');
  await rows.first().dragTo(rows.last());
  await expect(rows.last().locator('[data-favorite-id]')).toHaveAttribute('data-favorite-id',first);
  await page.evaluate(id=>window.store.setState({activeChatId:id}),id);
  await app.evaluate(({dialog},folder)=>{dialog.showOpenDialog=async()=>({canceled:false,filePaths:[folder]});},folder);
  await page.locator('#ll-send-folder').click();
  await page.locator('.ll-draft-confirm').click();
  await expect.poll(()=>page.evaluate(()=>window.orbitAPI.sendSync('ll-queue-list').jobs.length)).toBe(1);
  await page.locator('#btn-nav-gallery').click();
  await page.locator('[data-queue=pause]:not([data-job=all])').click();
  await expect(page.locator('[data-queue=resume]:not([data-job=all])')).toBeVisible();
  await app.close();
  fs.writeFileSync(path.join(folder,'Later.txt'),'not selected');
  ({app,page}=await launchApp(dir,[],{keepBootState:true}));
  await page.evaluate(async address=>{
   await window.orbitAPI.invoke('locallink-discover',address);
   window.TransferCenter.open('tasks');
  },'127.0.0.1:'+receiver.port);
  await page.locator('[data-queue=resume]:not([data-job=all])').click();
  await expect.poll(()=>fs.existsSync(path.join(receiveDir,'Photos','A.txt')),{timeout:12000}).toBe(true);
  expect(fs.readdirSync(path.join(receiveDir,'Photos'))).toEqual(['A.txt']);
  await expect.poll(()=>page.evaluate(()=>window.orbitAPI.sendSync('ll-queue-list').jobs.length)).toBe(0);
 }finally{receiver.stop();await app?.close();}
});
