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

test('switching peers reserves image space before the preview arrives',async()=>{
 const {app,page}=await launchApp(tmpUserDataDir('stable-chat'),[],{keepBootState:true});
 try{
  const png=await page.locator('.fv-entry').screenshot();
  const before=await page.evaluate(()=>{
   const peers=['Studio','Office'].map(username=>({userId:'localsend:'+username,username,status:'online'}));
   for(const p of peers){LocalLinkDevices.observe(p);store.addOrUpdatePeer(p)}
   orbitAPI.dbSetSetting('locallink.transfers',Array.from({length:12},(_,i)=>({
    id:'item'+i,peerId:peers[1].userId,name:i===10?'preview.png':'notes.md',path:'fixture',size:100,status:'received',direction:'incoming',startedAt:Date.now()+i
   })));
   LocalSendPanel.previews.get=()=>new Promise(resolve=>{window.resolvePreview=resolve});
   for(const peer of peers)store.setState({activeChatId:peer.userId});
   const feed=document.querySelector('.ll-timeline');
   window.positions=()=>[feed.scrollHeight,feed.scrollTop,feed.querySelector('[data-transfer-id=item10]').getBoundingClientRect().top];
   return positions();
  });
  await page.evaluate(src=>resolvePreview(src),'data:image/png;base64,'+png.toString('base64'));
  await page.locator('.ll-image-preview').evaluate(img=>img.decode());
  expect(await page.evaluate(()=>positions())).toEqual(before);
 }finally{await app.close()}
});

test('clicking chat whitespace focuses only the current composer without jumping or stealing selections',async()=>{
 const {app,page}=await launchApp(tmpUserDataDir('composer-focus'),[],{keepBootState:true});
 try{
  await page.locator('.fv-entry').click();
  await page.locator('.fv-empty h3').click();
  const draft=page.locator('#fv-draft');
  await expect(draft).toBeFocused();
  await page.keyboard.insertText('Note for later');
  await page.keyboard.press('Enter');
  await page.locator('.fv-text').click();
  await expect(draft).not.toBeFocused();
  await page.locator('.fv-feed article').click({position:{x:500,y:8}});
  await expect(draft).toBeFocused();
  await page.keyboard.insertText('Keep this draft');
  await page.evaluate(()=>{
   const peer={userId:'localsend:focus',username:'Studio',status:'online',manualEndpoint:true};
   LocalLinkDevices.observe(peer);store.addOrUpdatePeer(peer);
   orbitAPI.dbSetSetting('locallink.transfers',Array.from({length:18},(_,i)=>({
     id:'note'+i,peerId:peer.userId,kind:'text',text:'Message '+i,name:'Message',status:'received',direction:'incoming',startedAt:Date.now()+i
   })));
   store.setState({activeChatId:peer.userId});
  });
  const feed=page.locator('.ll-timeline'),message=page.locator('#ll-message-input');
  await feed.evaluate(el=>el.scrollTop=0);
  await feed.locator('.ll-text-content').first().dblclick();
  await expect(message).not.toBeFocused();
  await feed.click({position:{x:5,y:20}});
  await expect(message).toBeFocused();
  await page.keyboard.insertText('Device draft');
  await expect(message).toHaveValue('Device draft');
  expect(await feed.evaluate(el=>el.scrollTop)).toBe(0);
  await page.locator('.fv-entry').click();
  await page.locator('.fv-feed').click({position:{x:4,y:4}});
  await expect(draft).toBeFocused();await expect(draft).toHaveValue('Keep this draft');
 }finally{await app.close()}
});
