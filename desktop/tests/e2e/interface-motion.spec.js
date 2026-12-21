const {test,expect}=require('@playwright/test');
const {launchApp,tmpUserDataDir,chooseSetting}=require('./helpers');
test('motion respects system and manual overrides without replaying history',async()=>{
 const {app,page}=await launchApp(tmpUserDataDir('motion'),[],{keepBootState:true});
 const errors=[];page.on('pageerror',e=>errors.push(e.message));
 try{
   await page.emulateMedia({reducedMotion:'reduce'});
   const root=page.locator('html');
   await expect(root).toHaveAttribute('data-ll-motion','reduced');
   await page.evaluate(()=>window.SettingsModal.open('appearance'));
   await chooseSetting(page,'ll-motion','on');
   await expect(root).toHaveAttribute('data-ll-motion','on');
   await page.locator('#btn-close-settings').click();
   await page.locator('.fv-entry').click();
   await page.evaluate(()=>{
     window.played=[];
     const animate=Element.prototype.animate;
     Element.prototype.animate=function(...args){
       window.played.push(this.className+' '+(this.dataset.do||'')+' '+(this.dataset.uid||''));
       return animate.apply(this,args);
     };
   });
   await page.locator('[data-do=calendar]').click();
   await page.locator('[data-do=type-image]').click();
   await expect.poll(()=>page.evaluate(()=>played.join(';'))).toContain('ll-motion-highlight');
   expect(await page.evaluate(()=>played.join(';'))).toContain('ll-browse-popup');
   await page.locator('[data-do=type-]').click();
   await page.keyboard.press('Escape');
   await page.fill('#fv-draft','Test note');await page.keyboard.press('Enter');
   const item=page.locator('.fv-feed article');
   await expect(item).toHaveCount(1);
   const uid=await item.getAttribute('data-uid');
   await page.locator('[data-do=type-text]').click();
   expect(await page.evaluate(id=>played.filter(x=>x.includes(id)).length,uid)).toBe(1);
   await page.evaluate(()=>window.SettingsModal.open('appearance'));
   await chooseSetting(page,'ll-motion','off');
   await expect(root).toHaveAttribute('data-ll-motion','off');
   await page.locator('#btn-close-settings').click();
   await page.evaluate(()=>window.played=[]);
   await page.locator('[data-do=search]').click();
   expect(await page.evaluate(()=>LinkMotion.enabled())).toBe(false);
   expect(await page.evaluate(()=>played)).toEqual([]);
   expect(errors).toEqual([]);
 }finally{await app.close()}
});

test('preview zoom, device reflow and confirmed progress are tied to the original rows',async()=>{
 const dir=tmpUserDataDir('motion-transfer');
 const image=require('node:path').join(dir,'landscape.png');
 await require('sharp')({create:{width:1024,height:680,channels:3,background:'#317fee'}}).png().toFile(image);
 const {app,page}=await launchApp(dir,[],{keepBootState:true});
 const errors=[];page.on('pageerror',e=>errors.push(e.message));
 try{
  await page.emulateMedia({reducedMotion:'no-preference'});
  await page.evaluate(file=>{
    const a={userId:'localsend:alpha',username:'Alpha'},b={userId:'localsend:beta',username:'Beta'};
    LocalLinkDevices.observe(a);LocalLinkDevices.observe(b);
    window.track=[];
    const play=Element.prototype.animate;
    Element.prototype.animate=function(...args){
      track.push([this.getAttribute('class'),this.tagName,args[0][0]]);
      return play.apply(this,args);
    };
    const first=store.getState().friends.find(f=>f.userId.startsWith('localsend:'));
    LocalLinkDevices.nearby.delete(LocalLinkDevices.key(first.userId));
    SidebarMiddle.renderList(store.getState());
    store.setState({activeChatId:b.userId});
    const base={peerId:b.userId,direction:'incoming',size:100,startedAt:Date.now()};
    window.draw=(status,bytes)=>{
      orbitAPI.dbSetSetting('locallink.transfers',[
       {...base,id:'image',name:'landscape.png',path:file,status:'received'},
       {...base,id:'file',name:'Design.pdf',status,bytes}
      ]);
      LocalSendPanel.render(b,ChatPanel.container);
    };
    draw('receiving',30);
  },image);
  expect(await page.evaluate(()=>track.some(([c,,f])=>c?.includes('ll-device-row')&&f.translate))).toBe(true);
  const row=page.locator('[data-transfer-id=file]');
  await expect(row.locator('.ll-arc')).toHaveAttribute('stroke-dashoffset','0.7');
  await page.evaluate(()=>draw('confirming',100));
  await expect(row.locator('.ll-status-ring path')).toHaveCount(0);
  await page.evaluate(()=>draw('failed',100));
  await expect(row.locator('.ll-status-ring')).toHaveCount(0);
  await page.evaluate(()=>{draw('receiving',85);draw('verifying',100);draw('received',100);draw('received',100)});
  await expect(row.locator('.ll-status-ring path')).toHaveCount(1);
  expect(await page.evaluate(()=>track.filter(([,tag,f])=>tag==='path'&&f.strokeDashoffset).length)).toBe(1);
  await page.locator('.ll-image-preview').click();
  const viewer=page.locator('.ll-photo-viewer');
  await expect(viewer).toBeVisible();
  await expect.poll(()=>viewer.locator('img').evaluate(img=>img.naturalWidth)).toBe(1024);
  await page.keyboard.press('Escape');
  await expect(viewer).toHaveCount(0);
  expect(await page.evaluate(()=>track.filter(([c])=>c?.includes('ll-photo-viewer')).length)).toBe(2);
  expect(errors).toEqual([]);
 }finally{await app.close()}
});
