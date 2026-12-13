const {test,expect}=require('@playwright/test');
const {launchApp,tmpUserDataDir}=require('./helpers');
const fs=require('node:fs'),path=require('node:path');
test('device composer grows, keeps drafts and removes individual files',async()=>{
 const dir=tmpUserDataDir('capsule');
 const {app,page}=await launchApp(dir,[],{keepBootState:true});
 try{
  await page.evaluate(()=>window.I18n.set('zh-Hans'));
  await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].webContents.send('locallink-lan-seen',{userId:'localsend:sample',username:'Studio Laptop',status:'online',ip:'192.0.2.2'}));
  await page.locator('.list-row[data-id="localsend:sample"]').click();
  const box=page.locator('.ll-capsule'),input=page.locator('#ll-message-input');
  const snap=async name=>{
   await page.mouse.move(0,0);
   await page.waitForTimeout(300);
   await page.locator('.ll-composer').screenshot({path:path.resolve('../artifacts/ui-preview/capsule/'+name+'.png')});
  };
  await snap('idle');
  await expect(box).not.toHaveClass(/ll-multiline/);
  await input.fill('这是本周的设计稿，请查收。');
  await snap('text');
  await input.press('Shift+Enter');
  await input.pressSequentially('LocalLink');
  await expect(box).toHaveClass(/ll-multiline/);
  await snap('multi');
  await input.fill('A\n'.repeat(9));
  expect((await input.boundingBox()).height).toBeLessThanOrEqual(132);
  await input.fill('保留的文字');
  await expect(box).not.toHaveClass(/ll-multiline/);
  const files=[path.join(dir,'设计说明.pdf'),path.join(dir,'项目资料')];
  fs.writeFileSync(files[0],'');fs.truncateSync(files[0],12600000);
  fs.mkdirSync(files[1]);
  for(let i=0;i<3;i++)fs.writeFileSync(path.join(files[1],i+'.txt'),'hello');
  await app.evaluate(({dialog},files)=>{dialog.showOpenDialog=async()=>({canceled:false,filePaths:files})},files);
  await page.locator('#localsend-send').click();
  await expect(page.locator('.ll-draft-confirm')).toBeEnabled();
  await expect(box).toContainText('4 个文件');
  await snap('files');
  await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].setSize(900,640));
  await snap('compact');
  expect(await box.evaluate(el=>el.scrollWidth<=el.clientWidth+1)).toBe(true);
  await page.locator('.ll-chip-remove').first().click();
  await expect(box).toContainText('3 个文件');
  await expect(box).toContainText('15 B');
  await page.locator('.ll-chip-remove').click();
  await expect(input).toHaveValue('保留的文字');
  await expect(input).toBeFocused();
 }finally{await app.close();}
});
