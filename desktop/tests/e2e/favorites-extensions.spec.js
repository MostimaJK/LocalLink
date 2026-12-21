const {test,expect}=require('@playwright/test');
const {launchApp,tmpUserDataDir}=require('./helpers');
const path=require('node:path'),fs=require('node:fs');
async function setup(){
 const dir=tmpUserDataDir('reader');
 const {app,page}=await launchApp(dir,[],{keepBootState:true});
 await page.locator('.fv-entry').click();
 const call=(op,args)=>page.evaluate(payload=>window.orbitAPI.invoke('ll-favorites',payload),{op,...args});
 const act=name=>page.locator('[data-do="'+name+'"]').first().click();
 return {app,page,dir,act,call};
}
test('render markdown locally, escape HTML, preserve source, highlight matches beyond the excerpt',async()=>{
 const {app,page,act}=await setup();
 try{
  const payload=['# Title','**strong**','- [x] Done','','|a|b|','|-|-|','|C|D|','','<img src=x onerror=alert(1)>','![private](https://example.org/tracking)','[external](https://example.org)','```js','const foo = "bar";','```','A'.repeat(1400)+'跨设备测试'].join('\n');
  await page.fill('#fv-draft',payload);await page.keyboard.press('Enter');
  await expect(page.locator('.fv-md h1')).toHaveText('Title');
  await expect(page.locator('.fv-md strong')).toHaveText('strong');
  await expect(page.locator('.fv-md table td')).toHaveCount(2);
  await expect(page.locator('.fv-md img,.fv-md a,.fv-md [onerror]')).toHaveCount(0);
  await page.keyboard.press('Control+f');await page.fill('#fv-query','跨設備');
  await expect(page.locator('.fv-result mark')).toHaveText('跨设备');
  await page.locator('.fv-result').first().click();
  await expect(page.locator('.fv-detail mark')).toHaveText('跨设备');
  await act('raw');await expect(page.locator('.fv-detail .fv-md')).toHaveText(payload);
  await act('raw');await expect(page.locator('.fv-detail code')).toContainText('const foo');
  await page.keyboard.press('Escape');
 }finally{await app.close()}
});
test('order mixed paste and disk images, remove, save, navigate gallery, switch to timeline and multi-select',async()=>{
 const {app,page,dir,act,call}=await setup();
 try{
  const png=await require('sharp')({create:{width:120,height:84,channels:3,background:'#367bad'}}).png().toBuffer();
  const f=path.join(dir,'one.png');fs.writeFileSync(f,png);
  await app.evaluate(({dialog},file)=>{dialog.showOpenDialog=async()=>({filePaths:[file]})},f);
  await act('file');
  await page.evaluate(b=>{
   const data=new DataTransfer();
   for(let i=0;i<2;i++)data.items.add(new File([new Uint8Array(b)],'paste-'+i+'.png',{type:'image/png'}));
   document.querySelector('#fv-draft').dispatchEvent(new ClipboardEvent('paste',{clipboardData:data,bubbles:true,cancelable:true}));
  },[...png]);
  const cards=page.locator('.fv-attachment');await expect(cards).toHaveCount(3);
  await expect(page.locator('.fv-input .ll-draft-bubble li')).toHaveCount(3);
  await expect(page.locator('.fv-input .ll-chip-icon:not(:has(svg)) img')).toHaveCount(3);
  await expect(page.locator('.fv-input .ll-draft-details strong')).toContainText('3');
  await cards.first().dragTo(cards.nth(1));await expect(cards.nth(1)).toHaveAttribute('title','one.png');
  await act('unstage-2');await expect(cards).toHaveCount(2);
  await page.locator('#fv-draft').press('Enter');
  await expect(page.locator('.fv-feed article')).toHaveCount(2);
  const recent=await call('list');
  expect(recent.items[0].name).toBe('one.png');expect(recent.items[1].name).toMatch(/^Image-/);
  await act('type-image');await expect(page.locator('.fv-tile img[src]')).toHaveCount(2);
  await page.locator('.fv-thumb').first().click();await page.keyboard.press('ArrowRight');
  await expect(page.locator('.fv-dialog[open] h3')).toHaveText('one.png');
  await page.keyboard.press('Escape');await act('multi');await page.locator('.fv-tile').first().click();
  await expect(page.locator('.fv-tile.chosen')).toHaveCount(1);await act('gallery');
  await expect(page.locator('.fv-tile')).toHaveCount(0);await expect(page.locator('.fv-feed article.chosen')).toHaveCount(1);
 }finally{await app.close()}
});
test('scheduled backup remains private and runs from the settings dialog',async()=>{
 const {app,page,dir,act,call}=await setup();
 try{
   const file=path.join(dir,'data.txt');fs.writeFileSync(file,'A'.repeat(500));
   await call('add',{paths:[file,file]});
   await app.evaluate(({dialog},root)=>{dialog.showOpenDialog=async()=>({filePaths:[root]})},dir);
   await act('settings');await act('storage');await expect(page.locator('.fv-meter')).toBeVisible();
   await expect(page.locator('#fv-auto-backup')).not.toBeChecked();
   await page.check('#fv-auto-backup');
   await expect.poll(async()=>!!(await call('backupStatus')).last).toBe(true);
   const backup=await call('backupStatus');expect(fs.existsSync(path.join(backup.last,'favorites-v1.jsonl'))).toBe(true);
   await page.uncheck('#fv-auto-backup');await expect.poll(async()=>(await call('backupStatus')).days).toBe(0);
 }finally{await app.close()}
});

test('overview floats above the feed and links all five views back to real favorites',async()=>{
 const {app,page,dir,act,call}=await setup();
 try{
   const stats=page.locator('.fv-stats'),tab=id=>page.locator('#fs-'+id).click();
   await act('overview');
   await expect(stats.locator('.fs-ring strong')).toHaveText('0');
   const file=path.join(dir,'one.png');
   await require('sharp')({create:{width:30,height:30,channels:3,background:'#267aec'}}).png().toFile(file);
   await call('add',{paths:[file,file],tags:['Project Alpha']});
   await call('add',{body:'Note'});
   await expect(stats.locator('.fs-ring strong')).toHaveText('3');
   const feed=await page.locator('.fv-feed').boundingBox(),box=await stats.boundingBox();
   expect(box.x).toBeGreaterThan(feed.x);
   expect(box.y+box.height).toBeLessThanOrEqual(feed.y+feed.height);
   await stats.locator('[data-stat=kind][data-value=text]').click();
   await expect(stats).toBeHidden();
   await expect(page.locator('.fv-feed article')).toHaveCount(1);
   await act('overview');await tab('storage');
   await expect(stats.locator('.fs-number')).toBeVisible();
   await stats.locator('[data-value=image]').click();
   await expect(page.locator('.fv-tile')).toHaveCount(2);
   await act('overview');await tab('tags');
   await stats.locator('.fs-bar').click();
   await expect(page.locator('.fv-result')).toHaveCount(2);
   await act('overview');await tab('organize');
   await expect(stats.locator('[data-value=unreadImages] b')).toHaveText('2');
   await stats.locator('[data-value=duplicates]').click();
   await expect(page.locator('.fv-feed article')).toHaveCount(2);
   await act('overview');await tab('organize');await page.keyboard.press('ArrowRight');
   await expect(stats.locator('[data-stat=date]')).toHaveCount(1);
   await stats.locator('[data-stat=prev]').click();
   await expect(stats.locator('[data-stat=date]')).toHaveCount(0);
   await stats.locator('[data-stat=next]').click();
   await stats.locator('[data-stat=date]').click();
   await expect(page.locator('.fv-cal')).toBeVisible();
   await expect(page.locator('.fv-result')).toHaveCount(3);
   await act('overview');
   await page.locator('.fv').evaluate(el=>{el.style.maxWidth='340px'});
   await expect(stats.locator('.fs-weeks')).toHaveCount(2);
   expect(await stats.evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true);
   await page.keyboard.press('Escape');
   await expect(stats).toBeHidden();
 }finally{await app.close()}
});
