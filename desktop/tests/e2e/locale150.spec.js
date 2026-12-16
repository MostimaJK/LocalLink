const {test,expect}=require('@playwright/test');
const {launchApp,tmpUserDataDir}=require('./helpers');
test('shared folders, sync preview and notifications follow the app locale',async()=>{
 const {app,page}=await launchApp(tmpUserDataDir('locale150'),[],{keepBootState:true});
 try{
  for(const [locale,notices,folders,trust,preview] of [
   ['en','Notifications','Shared folders','Sync trust','Sync preview'],
   ['zh-Hant','通知中心','共享資料夾','同步信任','同步預覽'],
   ['zh-Hans','通知中心','共享文件夹','同步信任','同步预览']
  ]){
   await page.evaluate(locale=>{
    window.I18n.set(locale);window.SettingsModal.close();
    window.TransferCenter.open('notices');
   },locale);
   await expect(page.locator('#notice-view h2')).toHaveText(notices);
   await page.evaluate(async()=>{
    const id='localsend:'+'b'.repeat(64);
    window.orbitAPI.dbSetSetting('locallink.trust.'+id,{paired:true});
    window.orbitAPI.dbSetSetting('ll.links.'+id,[{id:'abc',state:'linked',name:'Docs',folder:{root:'Local'},other:'Remote'}]);
    await window.SharedFolders.open({userId:id},'Laptop');
   });
   const d=page.locator('.ll-folders');
   const check=async()=>{if(locale==='en'){
    expect(await d.evaluate(el=>[el.innerText,...[...el.querySelectorAll('[placeholder],[title],[aria-label]')].map(n=>n.placeholder||n.title||n.ariaLabel)].join(' '))).not.toMatch(/[一-龥]/);
   }};
   await expect(d.locator('h2')).toHaveText(folders);await check();
   for(const action of ['trust','add','config']){
    await d.locator('[data-act='+action+']').first().click();
    if(action==='trust')await expect(d.locator('h2')).toHaveText(trust);
    await check();await d.locator('[data-act=back]').first().click();
   }
   await d.evaluate(d=>window.FolderLinks.diff(d,{name:'Docs'},[{name:'a.txt',kind:'upload',local:{size:32,mtime:Date.now()}}],(title,html)=>{d.querySelector('h2').textContent=title;d.querySelector('main').innerHTML=html},window.Sanitize.escapeHtml,()=>'',0));
   await expect(d.locator('h2')).toHaveText(preview);await check();
   await d.locator('[data-act=close]').click();
  }
 }finally{await app.close()}
});
