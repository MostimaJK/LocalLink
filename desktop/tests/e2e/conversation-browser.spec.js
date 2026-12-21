const {test,expect}=require('@playwright/test');
const {launchApp,tmpUserDataDir}=require('./helpers');

test('device browsing filters the entire peer history and keeps the composer clear',async()=>{
 const {app,page}=await launchApp(tmpUserDataDir('conversation-browser'),[],{keepBootState:true});
 const errors=[];
 page.on('pageerror',e=>errors.push(e.message));
 try{
  const day=await page.evaluate(()=>{
   const peer={userId:'localsend:browser',username:'Studio',usertag:'LocalLink',status:'online'};
   window.LocalLinkDevices.observe(peer);
   const date=new Date();date.setDate(1);date.setHours(12,0,0,0);
   const start=+date;
   const rows=['A.JPEG','A.MOV','A.m4a','Notes.txt','Message','Message','Message'].map((name,i)=>({
    id:'r'+i,peerId:peer.userId,name,startedAt:start+i,size:23,status:'received',
    ...(i>=4?{kind:'text',text:['年度计划 100%','https://example.org/','```js\nalert()\n```'][i-4]}:{})
   }));
   rows.push({...rows[0],id:'other',peerId:'localsend:other'});
   for(let i=0;i<105;i++)rows.push({...rows[3],id:'recent'+i,startedAt:start+86400000+i});
   window.orbitAPI.dbSetSetting('locallink.transfers',rows);
   window.store.setState({activeChatId:peer.userId});
   window.LocalSendPanel.render(peer,window.ChatPanel.container);
   return window.ConversationBrowser.dayKey(date);
  });
  const fits=async(selector,footer)=>{
   const box=await page.locator(selector).boundingBox(),composer=await page.locator(footer).boundingBox();
   expect(box.height).toBeGreaterThan(100);
   expect(box.y+box.height).toBeLessThanOrEqual(composer.y);
   expect(await page.locator(selector).evaluate(el=>getComputedStyle(el).scrollbarWidth)).toBe('none');
  };
  const kind=k=>page.locator('.ll-browse-types [data-kind="'+k+'"]').click();
  const cards=page.locator('.ll-timeline [data-transfer-id]');
  for(const [i,k] of ['image','video','audio','file','text','link','code'].entries()){
   await kind(k);
   await expect(cards).toHaveCount(k==='file'?100:1);
   if(k!=='file')await expect(cards).toHaveAttribute('data-transfer-id','r'+i);
  }
  await kind('');
  await page.keyboard.press('Control+g');
  await expect(page.locator('#ll-find-popup .fv-cal button:enabled')).toHaveCount(2);
  await page.locator('#ll-find-popup [data-day="'+day+'"]').click();
  await expect(cards).toHaveCount(7);
  await page.keyboard.press('Control+f');
  await page.fill('#ll-search-files','计划 100%');
  await expect(cards).toHaveCount(1);
  await expect(cards).toHaveAttribute('data-transfer-id','r4');
  await page.locator('.ll-matches [data-match]').click();
  await expect(page.locator('#ll-find-popup')).toBeHidden();
  await expect(page.locator('.ll-find-hit')).toHaveCount(1);
  await page.locator('[data-clear=query]').click();
  await page.locator('[data-clear=day]').click();
  await page.keyboard.press('Control+f');
  await fits('#ll-find-popup','.ll-composer');
  await page.locator('#ll-find-popup').evaluate(el=>el.scrollTop=180);
  expect(await page.locator('#ll-find-popup').evaluate(el=>el.scrollTop)).toBeGreaterThan(0);
  await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].setSize(920,640));
  await page.fill('#ll-message-input','one\ntwo\nthree');
  await page.keyboard.press('Control+g');
  await fits('#ll-find-popup','.ll-composer');
  await page.keyboard.press('Escape');
  await expect(page.locator('#ll-message-input')).toHaveValue('one\ntwo\nthree');
  const initial=await page.evaluate(()=>new Promise(resolve=>{
   const observer=new MutationObserver(()=>{
    const button=document.querySelector('.fv-input [data-do=save]');
    if(!button)return;
    observer.disconnect();
    resolve({disabled:button.disabled,animating:button.getAnimations().some(a=>a.transitionProperty==='background-color')});
   });
   observer.observe(document.body,{childList:true,subtree:true});
   document.querySelector('.fv-entry').click();
  }));
  expect(initial).toEqual({disabled:true,animating:false});
  const save=page.locator('.fv-input [data-do=save]');
  await expect(save.locator('svg[data-lucide=send]')).toHaveCount(1);
  await expect(save).toHaveText('');
  await page.fill('#fv-draft','one\ntwo\nthree');
  for(const op of ['calendar','search','library','overview']){
   await page.locator('.fv header [data-do='+op+']').click();
   await fits(op==='overview'?'.fv-stats':'.fv aside','.fv footer');
  }
  await expect(page.locator('#fv-draft')).toHaveValue('one\ntwo\nthree');
  expect(errors).toEqual([]);
 }finally{await app.close()}
});
