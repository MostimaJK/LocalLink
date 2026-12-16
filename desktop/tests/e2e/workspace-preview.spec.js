const {test,expect}=require('@playwright/test');
const {launchApp,tmpUserDataDir}=require('./helpers');
test('shared folder demo keeps skipped changes',async()=>{
 const {app,page}=await launchApp(tmpUserDataDir('ws-demo'),[],{keepBootState:true});
 try{
  await page.evaluate(()=>{window.I18n.set('zh-Hans');window.TransferCenter.open('tasks')});
  await page.locator('#ll-workspace-preview').click();
  const d=page.locator('.ws-demo');
  const click=a=>d.locator('[data-act='+a+']').first().click();
  const shot=async name=>{await page.mouse.move(0,0);await d.screenshot({path:'../artifacts/ui-preview/workspace-'+name+'.png'})};
  await shot('home');await click('settings');await shot('settings');
  await d.locator('input[value=定时]').check();
  await expect(d.locator('#ws-time')).toBeVisible();
  await click('home');await click('diff');await shot('diff');
  await click('run');await expect(d).toContainText('2 项待处理');
 }finally{await app.close()}
});
