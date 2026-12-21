const {test,expect}=require('@playwright/test');
const {launchApp,tmpUserDataDir}=require('./helpers');
const fs=require('node:fs'),path=require('node:path');

test('favorites chooses offline Chinese fonts and preserves mixed-language draft',async()=>{
 test.skip(process.platform==='darwin','macOS uses its own system font');
 const {app,page}=await launchApp(tmpUserDataDir('favorites-fonts'),[],{keepBootState:true});
 try{
   await page.locator('.fv-entry').click();
   const draft='设备余额 / 設備餘額 / Available balance HK$ 1,234,567.89';
   await page.fill('#fv-draft',draft);
   const cdp=await page.context().newCDPSession(page);
   await cdp.send('DOM.enable');await cdp.send('CSS.enable');
   for(const [locale,face] of [['zh-Hans','Noto Sans SC'],['zh-Hant','Noto Sans HK'],['en','Google Sans']]){
     await page.evaluate(async lang=>{
       window.I18n.set(lang);
       await new Promise(resolve=>requestAnimationFrame(resolve));await document.fonts.ready;
     },locale);
     await expect(page.locator('#fv-draft')).toHaveValue(draft);
     const {root}=await cdp.send('DOM.getDocument');
     const {nodeId}=await cdp.send('DOM.querySelector',{nodeId:root.nodeId,selector:'.fv h2'});
     const {fonts}=await cdp.send('CSS.getPlatformFontsForNode',{nodeId});
     expect(fonts.some(f=>f.isCustomFont&&f.familyName.startsWith(face))).toBe(true);
   }
 }finally{await app.close()}
});

test('Windows OCR indexes a local copy and can be searched in traditional Chinese',async()=>{
 test.skip(process.platform!=='win32'||process.env.LL_TEST_ZH_OCR!=='1','Requires Windows Chinese OCR');
 const dir=tmpUserDataDir('favorites-ocr'),file=path.join(dir,'capture.png');
 await require('sharp')(Buffer.from('<svg width="800" height="180"><rect width="100%" height="100%" fill="white"/><text x="20" y="68" font-size="46" font-family="Microsoft YaHei">共享文件夹 自动同步</text><text x="20" y="141" font-size="42" font-family="Arial">LocalLink Favorites 2026</text></svg>')).png().toFile(file);
 const {app,page}=await launchApp(dir,[],{keepBootState:true});
 try{
   await page.locator('.fv-entry').click();
   await page.locator('.fv [data-do=settings]').click();
   await page.check('#fv-ocr');await page.click('.fv-dialog [data-do=apply]');
   await expect(page.locator('#fv-ocr')).toHaveCount(0);
   await page.evaluate(f=>window.orbitAPI.invoke('ll-favorites',{op:'add',paths:[f]}),file);
   fs.unlinkSync(file);
   await page.locator('[data-do=recognized]').click({timeout:25000});
   await expect(page.locator('.fv-detail')).toContainText('共享文件夹');
   await expect(page.locator('.fv-detail')).toContainText('LocalLink Favorites');
   await page.keyboard.press('Escape');
   await page.keyboard.press('Control+f');await page.fill('#fv-query','共享文件夾');
   await expect(page.locator('.fv-result')).toContainText('capture.png');
 }finally{await app.close()}
});
