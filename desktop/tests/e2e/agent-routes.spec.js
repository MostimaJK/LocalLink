const {test,expect}=require('@playwright/test');
const {tmpUserDataDir,launchApp}=require('./helpers');
const {LocalSend}=require('../../src/js/network/localsend');
const fs=require('node:fs'),path=require('node:path');
const execFile=require('node:util').promisify(require('node:child_process').execFile);
test('agent access and device route controls',async()=>{
 const {app,page}=await launchApp(tmpUserDataDir('agent-routes'));
 try{
  await page.evaluate(()=>window.SettingsModal.open('agent'));
  const grant=page.locator('#ll-mcp-enabled');
  await page.evaluate(()=>{window.I18n.set('zh-Hans');window.SettingsModal.open('agent');});
  await expect(grant).toBeChecked();
  await expect(page.locator('#ll-search-grant')).toHaveValue('off');
  await grant.uncheck();
  await expect(page.locator('#ll-agent-options')).toBeHidden();
  await grant.check();
  await expect(page.locator('#ll-agent-options')).toBeVisible();
  await page.locator('.ll-settings-window').screenshot({path:path.resolve('../artifacts/ui-preview/ai-access140.png')});
  await app.evaluate(({dialog})=>{dialog.showOpenDialog=async()=>({canceled:true});});
  const scope=page.locator('#ll-search-grant');
  await scope.evaluate(el=>{el.value='off';return el.onchange();});
  await scope.evaluate(el=>{el.value='folder';return el.onchange();});
  await expect(scope).toHaveValue('off');
  expect(await page.evaluate(()=>window.orbitAPI.dbGetSetting('agent.search',true))).toBe(false);
  expect(await page.evaluate(()=>window.orbitAPI.dbGetSetting('agent.enabled',false))).toBe(true);
  await page.evaluate(()=>{
    window.SettingsModal.close();
    window.LocalLinkDevices.edit({userId:'localsend:test-route',username:'Test',status:'offline'});
  });
  await expect(page.locator('#device-details-dialog #device-transfer-route')).toHaveCount(0);
  await page.locator('#device-details-dialog input[type=checkbox]').last().check();
  await page.locator('#device-save').click();
  expect(await page.evaluate(()=>window.orbitAPI.dbGetSetting('agent.peer.localsend:test-route',false))).toBe(true);
 }finally{await app.close();}
});

test('route picker is styled before discovery completes and diagnostics show results first',async()=>{
 const {app,page}=await launchApp(tmpUserDataDir('route-startup'));
 try{
  await app.evaluate(({ipcMain})=>{
   ipcMain.removeHandler('locallink-routes');
   ipcMain.handle('locallink-routes',()=>new Promise(resolve=>{global.finishRouteLookup=()=>resolve([{key:'ethernet',label:'Ethernet',ip:'192.0.2.1'}]);}));
   ipcMain.removeHandler('locallink-speed-test');
   ipcMain.handle('locallink-speed-test',(_,payload)=>payload?{routeLabel:'Ethernet',upload:640,download:720}:[{alias:'Desktop',id:'test',ip:'192.0.2.1'}]);
  });
  await page.evaluate(()=>{
   const box=document.createElement('div');box.innerHTML='<select id="startup-route" data-peer="test"><option>Auto</option></select>';document.body.append(box);
   window.LocalLinkDevices.fillRoutes(box.firstChild,'test');
  });
  await expect(page.locator('#startup-route')).toBeHidden();
  await expect(page.locator('#startup-route-trigger')).toBeVisible();
  await app.evaluate(()=>global.finishRouteLookup());
  await expect(page.locator('#startup-route-trigger')).toContainText('Ethernet');
  await page.evaluate(()=>window.SettingsModal.open('advanced'));
  const card=page.locator('.ll-settings-card').filter({has:page.locator('.ll-speed-metrics')});
  const run=card.locator('.ll-file-actions button').last();
  await expect(card.locator('select').first().locator('option')).toContainText('Desktop');
  await app.evaluate(()=>global.finishRouteLookup());
  await run.click();
  await expect(card.locator('.ll-speed-metrics strong')).toHaveText(['80.0','90.0']);
  expect(await card.evaluate(el=>el.querySelector('.ll-speed-metrics').getBoundingClientRect().bottom<=el.querySelector('label').getBoundingClientRect().top)).toBe(true);
 }finally{await app.close();}
});

test('MCP sends without a dialog only within its scope and to a paired device',async()=>{
 const target=tmpUserDataDir('mcp-receiver');
 const receiveDir=path.join(target,'received');
 const receiver=new LocalSend({dataDir:target,receiveDir,alias:()=> 'MCP receiver',port:0,discovery:false,accept:async()=>true});
 const {app,page}=await launchApp(tmpUserDataDir('sender-search'));
 try{
  await receiver.start();
  await app.evaluate(({dialog})=>{
   globalThis.mcpPrompts=0;
   dialog.showMessageBox=async()=>{globalThis.mcpPrompts++;return {response:0};};
  });
  const config=await page.evaluate(async root=>{
    for(const [key,value] of Object.entries({'agent.enabled':true,'agent.search':true,'search.folder':root}))window.orbitAPI.dbSetSetting(key,value);
    return (await window.orbitAPI.invoke('locallink-mcp-config')).mcpServers['locallink-inbox'];
  },path.resolve(__dirname,'../../lib'));
  async function call(name,args){
    const msg={jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:args}};
    const output=execFile(process.execPath,config.args,{encoding:'utf8',timeout:18000});
    output.child.stdin.end(JSON.stringify(msg)+'\n');
    return JSON.parse((await output).stdout).result;
  }
  const files=JSON.parse((await call('search_local_files',{query:'inbox-mcp'})).content[0].text).results;
  const file=files.find(f=>f.name==='inbox-mcp.cjs');
  expect(file).toBeTruthy();
  expect((await call('send_local_file',{path:file.path,peerId:'offline-test'})).isError).toBe(true);
  const peerId=await page.evaluate(async address=>(await window.orbitAPI.invoke('locallink-discover',address)).peer.id,'127.0.0.1:'+receiver.port);
  const send=source=>call('send_local_file',{path:source,peerId});
  expect((await send(file.path)).isError).toBe(true);
  await page.evaluate(id=>window.orbitAPI.dbSetSetting('locallink.trust.'+id,{paired:true}),peerId);
  expect((await send(__filename)).isError).toBe(true);
  const result=JSON.parse((await send(file.path)).content[0].text);
  expect(result.ok).toBe(true);
  expect(fs.readFileSync(path.join(receiveDir,file.name))).toEqual(fs.readFileSync(file.path));
  expect(await app.evaluate(()=>globalThis.mcpPrompts)).toBe(0);
  await page.evaluate(()=>window.orbitAPI.dbSetSetting('agent.search',false));
  expect((await send(file.path)).isError).toBe(true);
  expect((await call('search_local_files',{query:'inbox'})).isError).toBe(true);
 }finally{receiver.stop();await app.close();}
});
