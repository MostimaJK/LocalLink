const {test,expect}=require('@playwright/test');
const {launchApp,tmpUserDataDir}=require('./helpers');
const path=require('node:path');
test('title actions and About share three scannable sponsorship codes',async()=>{
 const {app,page}=await launchApp(tmpUserDataDir('support'),[],{keepBootState:true});
 try{
  await app.evaluate(({shell})=>{shell.openExternal=async url=>{global.opened=url;}});
  await page.evaluate(()=>{window.I18n.set('zh-Hans');window.UpdateNotice.checkManual=async()=>{window.checked=true;};});
  const bar=page.locator('#ll-project-bar'),menu=page.locator('#ll-support-menu');
  await expect(bar.locator('.ll-update-pill')).toHaveCount(0);
  await page.evaluate(()=>window.UpdateNotice.showVersion('9.9.9'));
  await expect(bar.locator('.ll-update-pill svg')).toBeVisible();
  const github=await bar.locator('.ll-github').boundingBox();
  expect(github.width).toBe(github.height);
  await bar.locator('.ll-update-pill').click();
  expect(await page.evaluate(()=>window.checked)).toBe(true);
  await bar.locator('[aria-label=GitHub]').click();
  expect(await app.evaluate(()=>global.opened)).toBe('https://github.com/MostimaJK/LocalLink');
  await bar.locator('.ll-sponsor-button').click();
  await expect(menu).toBeVisible();
  await expect(menu.locator('button:enabled')).toHaveCount(3);
  const width=page.viewportSize()?.width||await page.evaluate(()=>innerWidth);
  await page.screenshot({path:path.resolve('../artifacts/ui-preview/support-menu.png'),clip:{x:width-520,y:0,width:520,height:245}});
  const sharp=require('sharp'),jsQR=require('jsqr');
  async function decode(input){
   const {data,info}=await sharp(input).ensureAlpha().raw().toBuffer({resolveWithObject:true});
   return jsQR(new Uint8ClampedArray(data),info.width,info.height)?.data;
  }
  for(const [key,label] of [['wechat','微信支付'],['alipay','支付宝'],['alipayhk','AlipayHK']]){
   if(!await menu.isVisible())await bar.locator('.ll-sponsor-button').click();
   await menu.getByRole('button',{name:label,exact:true}).click();
   const dlg=page.locator('.ll-support-qr');
   await expect(dlg.locator('h2')).toHaveText(label);
   await dlg.locator('img').evaluate(img=>img.decode());
   await page.mouse.move(0,0);
   await dlg.screenshot({path:path.resolve('../artifacts/ui-preview/support-'+key+'.png')});
   const actual=await decode(await dlg.locator('img').screenshot());
   const source=await decode(path.join(__dirname,'../../src/sponsor',key+'.jpg'));
   expect(Boolean(source),key+' original QR readable').toBe(true);
   expect(actual===source,key+' displayed QR matches original').toBe(true);
   await dlg.getByRole('button').click();
  }
  await page.evaluate(()=>window.SettingsModal.open('appearance'));
  await expect(page.locator('.settings-tab[data-tab=appearance] svg')).toBeVisible();
  await page.evaluate(()=>window.UpdateNotice.showVersion(''));
  await expect(bar.locator('.ll-update-pill')).toHaveCount(0);
  await expect(bar.locator('.ll-sponsor-button')).toBeVisible();
  await page.locator('#ll-hide-sponsor').check();
  await expect(bar.locator('.ll-sponsor-button')).toHaveCount(0);
  await page.mouse.move(0,0);
  await page.locator('.ll-settings-window').screenshot({path:path.resolve('../artifacts/ui-preview/appearance140.png')});
  await page.evaluate(()=>window.SettingsModal.open('about'));
  await expect(page.locator('#settings-btn-check-update svg')).toBeVisible();
  await page.locator('#settings-btn-check-update').click();
  await expect(page.locator('#settings-btn-check-update svg')).toBeVisible();
  await page.locator('#settings-content .ll-sponsor-button').click();
  await expect(menu).toBeVisible();
  await page.screenshot({path:path.resolve('../artifacts/ui-preview/support-about.png')});
 }finally{await app.close();}
});
