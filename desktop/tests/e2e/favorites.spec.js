const {test,expect}=require('@playwright/test');
const {launchApp,tmpUserDataDir}=require('./helpers');
const path=require('path'),fs=require('fs');
const execFile=require('node:util').promisify(require('node:child_process').execFile);
const {LocalSend}=require('../../src/js/network/localsend');
test('My Favorites saves, searches, jumps, trashes, restores, and keeps separate agent permissions',async()=>{
 const dir=tmpUserDataDir('favorites');
 const {app,page}=await launchApp(dir,[],{keepBootState:true});
 try{
   await page.locator('.fv-entry').click();
   const act=name=>page.locator('[data-do="'+name+'"]').first().click();
   await page.fill('#fv-draft','自動同步 #靈感');
   await page.keyboard.press('Enter');
   await expect(page.locator('.fv article')).toHaveCount(1);
   await page.locator('.fv article').click({button:'right'});
   const menu=page.locator('.fv-menu [role=menuitem]');
   expect((await menu.nth(1).boundingBox()).y).toBeGreaterThan((await menu.first().boundingBox()).y);
   await page.keyboard.press('Escape');
   await page.keyboard.press('Control+f');
   await page.fill('#fv-query','自动同步');await page.locator('.fv-result').click();
   await page.keyboard.press('Control+g');
   await page.locator('.fv-cal button:enabled').click();
   await act('multi');await act('all');await act('remove');
   await expect(page.locator('.fv article')).toHaveCount(0);
   await act('trash');await act('multi');await act('all');await act('restore');
   await act('trash');await expect(page.locator('.fv article')).toHaveCount(1);
   const cfg=await page.evaluate(async()=>{
     return (await window.orbitAPI.invoke('locallink-mcp-config')).mcpServers['locallink-inbox'];
   });
   const agent=async(name,args={})=>{
     const msg={jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:args}};
     const out=execFile(process.execPath,cfg.args,{encoding:'utf8',timeout:10000});
     out.child.stdin.end(JSON.stringify(msg)+'\n');return JSON.parse((await out).stdout).result;
   };
   const [saved]=JSON.parse((await agent('list_favorites')).content[0].text);
   const matches=await agent('search_favorites',{query:'同步 after:'+saved.day+' before:'+saved.day});
   expect(JSON.parse(matches.content[0].text)[0].excerpt).toContain('同步');
   await page.evaluate(()=>window.orbitAPI.invoke('ll-favorites',{op:'configure',allowSearch:false}));
   expect((await agent('list_favorites')).isError).toBe(true);
   await page.evaluate(()=>window.orbitAPI.invoke('ll-favorites',{op:'configure',allowSearch:true,allowSuggest:true}));
   const [item]=JSON.parse((await agent('list_favorites')).content[0].text);
   expect(item.excerpt).toBeUndefined();
   expect((await agent('read_favorite',{uid:item.uid})).isError).toBe(true);
   expect((await agent('suggest_favorite_tags',{uid:item.uid,tags:'Project'})).isError).toBeFalsy();
   await act('organize');await expect(page.locator('.fv-suggestions')).toContainText('Project');await act('apply');
   await expect(page.locator('.fv article')).toContainText('Project');
   const source=path.join(dir,'move.txt');fs.writeFileSync(source,'saved');
   await page.evaluate(file=>window.orbitAPI.invoke('ll-favorites',{op:'add',paths:[file]}),source);
   const move=tmpUserDataDir('favorites-move');
   await app.evaluate(({dialog},dest)=>{dialog.showOpenDialog=async()=>({filePaths:[dest]})},move);
   await page.locator('[data-do=settings]').first().click();
   await page.locator('[data-do=pick-root]').click();
   const suggested=path.join(move,'LocalLink - One Piece');
   await expect(page.locator('#fv-root')).toHaveValue(suggested);
   fs.mkdirSync(suggested);
   await app.evaluate(({dialog},dest)=>{dialog.showOpenDialog=async()=>({filePaths:[dest]})},suggested);
   await page.fill('#fv-root','');
   await page.locator('[data-do=pick-root]').click();
   await expect(page.locator('#fv-root')).toHaveValue(suggested);
   fs.writeFileSync(path.join(move,'existing.txt'),'keep');
   await page.fill('#fv-root',move);
   await page.locator('.fv-dialog [data-do=apply]').click();
   await expect(page.locator('.fv-move-status')).toHaveText(/empty folder|空文件夹|空資料夾/);
   expect(fs.readFileSync(path.join(move,'existing.txt'),'utf8')).toBe('keep');
   fs.mkdirSync(path.join(move,'LocalLink - Notes'));
   await page.fill('#fv-root',path.join(move,'LocalLink - Notes'));
   await page.locator('.fv-dialog [data-do=apply]').click();
   await expect(page.locator('#fv-root')).toHaveCount(0);
   expect((await page.evaluate(()=>window.orbitAPI.invoke('ll-favorites',{op:'list'}))).total).toBe(2);
   const objects=path.join(move,'LocalLink - Notes','objects');
   expect(fs.readFileSync(path.join(objects,fs.readdirSync(objects)[0]),'utf8')).toBe('saved');
 }finally{await app.close()}
});
test('forward saved originals to two LocalSend receivers',async()=>{
 const dir=tmpUserDataDir('favorites-send'),receivers=['a','b'].map(id=>{
   const dataDir=tmpUserDataDir('favorite-'+id),receiveDir=path.join(dataDir,'files');
   return {receiveDir,service:new LocalSend({dataDir,receiveDir,alias:()=>id,port:0,discovery:false,accept:async()=>true})};
 });
 const {app,page}=await launchApp(dir,[],{keepBootState:true});
 try{
   const peers=[];
   for(const {service} of receivers){
     await service.start();
     peers.push(await page.evaluate(async address=>(await window.orbitAPI.invoke('locallink-discover',address)).peer.id,'127.0.0.1:'+service.port));
   }
   const file=path.join(dir,'Note.txt');fs.writeFileSync(file,'original');
   const call=(op,args)=>page.evaluate(payload=>window.orbitAPI.invoke('ll-favorites',payload),{op,...args});
   const rows=await call('add',{paths:[file]});fs.unlinkSync(file);
   const failed=await call('forward',{ids:rows.map(r=>r.uid),peers});
   expect(failed).toEqual([]);
   for(const {receiveDir} of receivers)expect(fs.readFileSync(path.join(receiveDir,'Note.txt'),'utf8')).toBe('original');
 }finally{for(const {service} of receivers)service.stop();await app.close()}
});
