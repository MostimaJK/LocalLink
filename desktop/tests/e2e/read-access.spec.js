const {test,expect}=require('@playwright/test');
const {launchApp,tmpUserDataDir}=require('./helpers');
test('read-only sharing lists only paired peers and opens actual access state',async()=>{
 const {app,page}=await launchApp(tmpUserDataDir('sharing'),[],{keepBootState:true});
 try{
  await page.evaluate(()=>{window.I18n.set('zh-Hans');window.TransferCenter.open('tasks')});
  const open=page.locator('#ll-workspace-list');
  await open.click();
  await expect(page.locator('.ll-read-access')).toContainText('请先配对一台电脑');
  await page.keyboard.press('Escape');
  await page.evaluate(()=>window.orbitAPI.dbSetSetting('locallink.trust.localsend:'+'b'.repeat(64),{paired:true,alias:'Test laptop'}));
  await open.click();
  const peers=page.locator('.ll-access-list button');
  await expect(peers).toHaveCount(1);
  await peers.click();
  await expect(page.locator('.ll-read-access').last()).toContainText('尚未授权');
  await expect(page.locator('.ll-read-access .ll-primary-button')).toHaveText('选择共享文件夹');
 }finally{await app.close()}
});
