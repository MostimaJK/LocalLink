const {chooseSetting}=require('./helpers');
const {test,expect}=require('@playwright/test');
const {tmpUserDataDir,launchApp}=require('./helpers');
const path=require('path');
test('language defaults to English, switches and survives restart', async()=>{
 const dir=tmpUserDataDir('language');let {app,page}=await launchApp(dir,[],{keepBootState:true,fixtureLocale:false});
 try{
  await expect(page.locator('html')).toHaveAttribute('lang','en');
  await page.evaluate(()=>window.I18n.set('zh-Hant'));
  await page.locator('#btn-nav-settings').click();
  await expect(page.locator('#settings-content')).toContainText('裝置名稱');
  await page.locator('#input-username').fill('未保存的设备名');
  await chooseSetting(page,'interface-language','en');
  await expect(page.locator('#settings-content')).toContainText('Device name');
  await expect(page.locator('#input-username')).toHaveValue('未保存的设备名');
  await chooseSetting(page,'interface-language','zh-Hans');
  await expect(page.locator('#settings-content')).toContainText('设备名称');
  await chooseSetting(page,'interface-language','zh-Hant');
  await page.screenshot({path:path.resolve('../artifacts/language-settings.png')});
  await chooseSetting(page,'interface-language','en');
  await app.close();({app,page}=await launchApp(dir,[],{keepBootState:true,fixtureLocale:false}));
  await page.locator('#btn-nav-settings').click();
  await expect(page.locator('#interface-language')).toHaveValue('en');
  await expect(page.locator('#settings-content')).toContainText('Device name');
 }finally{await app.close();}
});
test('appearance and general settings translate without changing preference values',async()=>{
 const {app,page}=await launchApp(tmpUserDataDir('settings-translations'),[],{keepBootState:true});
 try{
  await page.evaluate(()=>window.SettingsModal.open('appearance'));
  await expect(page.locator('#settings-content')).toContainText('文字大小');
  await chooseSetting(page,'ll-font','Large');
  expect(await page.evaluate(()=>window.orbitAPI.dbGetSetting('settings').fontSize)).toBe('Large');
  await page.screenshot({path:path.resolve('../artifacts/appearance-round3.png')});
  for(const locale of ['zh-Hant','zh-Hans','en']){
   await page.evaluate(locale=>{window.I18n.set(locale);window.SettingsModal.open('account');},locale);
   await expect(page.locator('#transport-mode')).toHaveCount(0);
   await expect(page.locator('#ll-login-start')).toHaveCount(process.platform==='win32'?1:0);
   await expect(page.locator('#settings-content')).not.toContainText("' + t(");
  }
 }finally{await app.close();}
});
