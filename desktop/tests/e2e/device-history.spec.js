const {test,expect}=require('@playwright/test');
const {tmpUserDataDir,launchApp,chooseSetting}=require('./helpers');
const {LocalSend}=require('../../src/js/network/localsend');
const fs=require('node:fs'),path=require('node:path');
const {spawnSync}=require('node:child_process');

test('discovers client types and deletes scoped local history across desktop and MCP views',async({},testInfo)=>{
 const root=tmpUserDataDir('device-history');
 const make=name=>new LocalSend({dataDir:tmpUserDataDir(name),alias:()=>name,port:0,discovery:false});
 const native=make('Jackie M16'),compatible=make('Phone');
 const info=compatible.info.bind(compatible);
 compatible.info=()=>{const {locallink,...standard}=info();return standard;};
 await native.start();await compatible.start();
 let app;
 try{
  const launch=await launchApp(root,[],{keepBootState:true});
  app=launch.app;
  const {page}=launch;
  const [peerId,otherId]=await page.evaluate(async ports=>{
   const ids=[];
   for(const port of ports)ids.push((await window.orbitAPI.invoke('locallink-discover','127.0.0.1:'+port)).peer.id);
   window.store.setState({activeChatId:ids[0]});
   return ids;
  },[native.port,compatible.port]);
  const details=page.locator('#device-details-dialog');
  const open=()=>page.locator('#btn-device-details').click();
  const selectPeer=id=>page.evaluate(id=>window.store.setState({activeChatId:id}),id);
  await expect(page.locator('.ll-device-row').filter({hasText:'Jackie M16'})).toContainText('LocalLink');
  await expect(page.locator('.ll-device-row').filter({hasText:'Phone'})).toContainText('相容 LocalSend');
  await expect(page.locator('.ll-protocol')).toHaveText('· LocalLink');
  await selectPeer(otherId);
  await expect(page.locator('.ll-protocol')).toHaveText('· 相容 LocalSend');
  await open();
  await expect(details.locator('#device-reported-name')).toContainText('相容 LocalSend');
  await expect(details.locator('[data-delete-device-history]')).toBeVisible();
  await details.locator('[data-device-cancel]').click();
  const file=path.join(root,'retained.txt');
  fs.writeFileSync(file,'keep this file');
  const {date,config}=await page.evaluate(async({peerId,otherId,file})=>{
   const now=new Date();now.setHours(0,0,0,0);
   const yesterday=new Date(now);yesterday.setDate(now.getDate()-1);
   const weekStart=new Date(now);weekStart.setDate(now.getDate()-6);
   const rows=[
    {id:'previous',startedAt:+yesterday-1,status:'failed',direction:'outgoing'},
    {id:'start',startedAt:+yesterday,status:'delivered',direction:'outgoing'},
    {id:'end',startedAt:+now-1,status:'received',direction:'incoming',path:file},
    {id:'next',startedAt:+now,status:'received',direction:'incoming',path:file},
    {id:'old',startedAt:+weekStart-1,status:'cancelled',direction:'outgoing'},
    {id:'active',startedAt:+yesterday,status:'transferring',direction:'outgoing'},
    {id:'other',startedAt:+yesterday,status:'received',direction:'incoming',path:file,peerId:otherId},
   ].map(row=>({peerId,name:row.id+'.txt',size:12,...row}));
   window.orbitAPI.dbSetSetting('locallink.transfers',rows);
   window.orbitAPI.dbSetSetting('locallink.trust.'+peerId,{paired:true});
   window.orbitAPI.dbSetSetting('agent.enabled',true);
   for(const id of ['end','next','other'])window.orbitAPI.dbSetSetting('agent.item.'+id,true);
   const config=(await window.orbitAPI.invoke('locallink-mcp-config')).mcpServers['locallink-inbox'];
   const date=[yesterday.getFullYear(),yesterday.getMonth()+1,yesterday.getDate()].map(n=>String(n).padStart(2,'0')).join('-');
   return {date,config};
  },{peerId,otherId,file});
  function inbox(){
   const msg={jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'list_received_items',arguments:{}}};
   const result=spawnSync(process.execPath,config.args,{input:JSON.stringify(msg)+'\n',encoding:'utf8',timeout:5000});
   expect(result.status).toBe(0);
   return JSON.parse(JSON.parse(result.stdout).result.content[0].text).map(row=>row.id).sort();
  }
  expect(inbox()).toEqual(['end','next','other']);
  await selectPeer(peerId);
  await expect(page.locator('[data-transfer-id="end"]')).toBeVisible();
  await open();
  await expect(details.locator('#device-reported-name')).toHaveText('Jackie M16 · LocalLink');
  await details.screenshot({path:testInfo.outputPath('device-details.png')});
  const deleteButton=details.locator('[data-delete-device-history]');
  const dialog=page.locator('#ll-delete-history'),confirm=dialog.locator('[type=submit]'),counts=dialog.getByRole('status');
  const choose=value=>chooseSetting(page,'ll-delete-history-range',value);
  await deleteButton.click();
  await expect(dialog.getByRole('heading')).toContainText('Jackie M16');
  await expect(counts).toHaveText('將刪除本機 1 筆記錄（傳送 0 筆、接收 1 筆）');
  await choose('week');
  await expect(counts).toContainText('4 筆記錄');
  await choose('custom');
  await expect(confirm).toBeDisabled();
  await dialog.getByLabel('開始日期').fill(date);
  await dialog.getByLabel('結束日期').fill(date);
  await expect(counts).toHaveText('將刪除本機 2 筆記錄（傳送 1 筆、接收 1 筆）');
  await dialog.screenshot({path:testInfo.outputPath('delete-transfer-history.png')});
  await confirm.click();
  await expect(dialog).toHaveCount(0);
  await expect(details.getByText('已刪除本機 2 筆記錄')).toBeVisible();
  await details.locator('[data-device-cancel]').click();
  for(const id of ['start','end'])await expect(page.locator(`[data-transfer-id="${id}"]`)).toHaveCount(0);
  for(const id of ['previous','next','old','active'])await expect(page.locator(`[data-transfer-id="${id}"]`)).toBeVisible();
  expect(inbox()).toEqual(['next','other']);
  await page.locator('#btn-nav-storage').click();
  await expect(page.locator('[data-record-id="next"]')).toBeVisible();
  await expect(page.locator('[data-record-id="end"]')).toHaveCount(0);
  await page.evaluate(id=>window.LocalLinkDevices.edit(window.store.getState().friends.find(peer=>peer.userId===id)),peerId);
  await deleteButton.click();
  await choose('all');
  await expect(confirm).toHaveText('刪除全部 3 筆記錄');
  await confirm.click();
  await expect(dialog).toHaveCount(0);
  await deleteButton.click();
  await expect(counts).toContainText('0 筆記錄');
  await expect(confirm).toBeDisabled();
  await dialog.locator('[data-device-cancel]').click();
  await details.locator('[data-device-cancel]').click();
  await expect(page.locator('[data-record-id="next"]')).toHaveCount(0);
  await expect(page.locator('[data-record-id="other"]')).toBeVisible();
  expect(inbox()).toEqual(['other']);
  expect(fs.readFileSync(file,'utf8')).toBe('keep this file');
  expect(await page.evaluate(id=>window.orbitAPI.dbGetSetting('locallink.trust.'+id).paired,peerId)).toBe(true);
  const remaining=await page.evaluate(()=>window.orbitAPI.sendSync('locallink-list-transfers',{}).map(row=>row.id).sort());
  expect(remaining).toEqual(['active','other']);
 }finally{if(app)await app.close();native.stop();compatible.stop();}
});
