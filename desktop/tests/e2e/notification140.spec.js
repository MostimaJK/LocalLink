const {test,expect}=require('@playwright/test');
const {launchApp,tmpUserDataDir}=require('./helpers');
const path=require('node:path');
test('notifications float without resizing the window and respect user preferences',async()=>{
 const {app,page}=await launchApp(tmpUserDataDir('notifications'),[],{keepBootState:true});
 try{
  const area=page.locator('#middle-sidebar-container');
  const before=await area.boundingBox();
  await page.evaluate(()=>{window.I18n.set('zh-Hans');window.Toast.show('LocalLink','one-click.jpg — 已接收','success');});
  const toast=page.locator('#toast-container');
  await expect(toast).toBeVisible();
  expect(await toast.evaluate(el=>el.matches(':popover-open'))).toBe(false);
  const rect=await toast.boundingBox();
  expect(rect.x+rect.width).toBeGreaterThan(await page.evaluate(()=>innerWidth-25));
  expect(rect.y).toBe(52);
  expect(await area.boundingBox()).toEqual(before);
  await page.waitForTimeout(380);
  await page.screenshot({path:path.resolve('../artifacts/ui-preview/notification140.png')});
  await expect(toast).toBeHidden({timeout:5500});
  await page.evaluate(()=>window.SettingsModal.open('account'));
  await page.locator('#ll-transfer-notifications').uncheck();
  await page.locator('#ll-system-notifications').check();
  await page.evaluate(()=>{window.testSounds=0;window.NotificationSound.play=()=>window.testSounds++;});
  await page.locator('#ll-notification-sound').check();
  await page.evaluate(()=>window.Toast.show('LocalLink','test','info'));
  await expect(toast).toBeHidden();
  expect(await page.evaluate(()=>window.testSounds)).toBe(2);
  await page.locator('#ll-transfer-notifications').check();
  await page.evaluate(()=>window.Toast.show('LocalLink','test','info'));
  await page.locator('.toast-close').click();
  await expect(toast).toBeHidden();
 }finally{await app.close();}
});
