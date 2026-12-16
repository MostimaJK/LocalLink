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
  const dlg=page.locator('.ll-folders');
  const click=action=>dlg.locator('[data-act='+action+']').first().click();
  const addRead=async()=>{await click('add');await dlg.locator('#link-direction').evaluate(el=>{el.value='read';el.dispatchEvent(new Event('change'))})};
  const name=dlg.locator('#shared-name');
  const shot=async key=>{await page.mouse.move(0,0);await dlg.screenshot({path:'../artifacts/ui-preview/shared-'+key+'.png'})};
  await expect(dlg).toContainText('尚未共享文件夹');
  const path=require('node:path'),fs=require('node:fs');
  const base=fs.mkdtempSync(path.resolve('../artifacts/share-test-'));
  const dirs=['设计素材','项目文档'].map(label=>path.join(base,label));
  dirs.forEach(dir=>fs.mkdirSync(dir));
  await app.evaluate(({dialog},paths)=>{
   const picks=[null,paths[0],paths[1],paths[0],paths[1]];
   dialog.showOpenDialog=async()=>{const file=picks.shift();return file?{filePaths:[file]}:{canceled:true}};
   dialog.showMessageBox=async()=>({response:1});
  },dirs);
  await addRead();await click('pick');await expect(name).toHaveValue('');
  await click('pick');await expect(name).toHaveValue('设计素材');
  await expect(dlg.locator('#shared-path')).toHaveValue(dirs[0]);
  await shot('add');
  await name.fill('素材库');await click('pick');await expect(name).toHaveValue('素材库');
  await click('pick');await click('save');
  await addRead();await click('pick');await click('save');
  await expect(dlg.locator('section')).toHaveCount(2);
  await click('edit');await name.fill('设计资源');await click('save');
  await click('close');await peers.click();
  await expect(dlg).toContainText('设计资源');await shot('list');
  await click('remove');await expect(dlg.locator('section')).toHaveCount(1);
  await expect(dlg).toContainText('项目文档');
 }finally{await app.close()}
});
