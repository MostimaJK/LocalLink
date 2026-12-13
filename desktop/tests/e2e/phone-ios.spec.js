const {test,expect,webkit}=require('@playwright/test');
const {startShare}=require('../../lib/browser-share');
const path=require('node:path');

test('iPhone WebKit: QR pairing and group retain styles without external CSS',async()=>{
 const browser=await webkit.launch();
 const room=await startShare({address:'127.0.0.1',allowHttp:true,multiple:true});
 try{
  const page=await browser.newPage({locale:'zh-TW',viewport:{width:428,height:730},isMobile:true,hasTouch:true,colorScheme:'dark'});
  await page.route('**/*.css',route=>route.abort());
  await page.goto(room.url);
  const snap=name=>page.screenshot({path:path.resolve('../artifacts/ui-preview/ios-'+name+'.png')});
  await expect(page.locator('html')).toHaveAttribute('lang','zh-Hant');
  await expect(page.locator('header')).toHaveCSS('display','flex');
  await expect(page.locator('h1')).toHaveCSS('font-size','18px');
  await expect(page.locator('html')).toHaveCSS('background-color','rgb(12, 12, 14)');
  await snap('pair');
  await page.fill('#pin',room.code);
  await page.click('#confirm');
  await expect(page.locator('#retry')).toBeHidden();
  await expect(page.locator('#compose')).toHaveCSS('border-radius','28px');
  await expect(page.locator('#attach svg')).toBeVisible();
  await expect(page.locator('#draft')).toBeInViewport();
  await snap('group');
  await page.emulateMedia({colorScheme:'light'});
  await expect(page.locator('html')).toHaveCSS('background-color','rgb(245, 245, 247)');
  await snap('light');
 }finally{await browser.close();await room.stop();}
});
