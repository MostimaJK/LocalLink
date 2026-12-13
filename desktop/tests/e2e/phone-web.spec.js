const {test,expect,chromium}=require('@playwright/test');
const {startShare}=require('../../lib/browser-share');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
test('mobile web: pair, review folders, remove an attachment and send',async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'ll-phone-'));
 const folder=path.join(dir,'设计资料'),dest=path.join(dir,'inbox');
 fs.mkdirSync(folder);fs.mkdirSync(path.join(folder,'参考'));
 fs.writeFileSync(path.join(folder,'说明.txt'),'hello');
 fs.writeFileSync(path.join(folder,'参考','brief.txt'),'original');
 const room=await startShare({address:'127.0.0.1',receiveDir:()=>dest,record:()=>{},accept:async()=>true,allowHttp:true});
 const browser=await chromium.launch({channel:'msedge'});
 try{
  const page=await browser.newPage({locale:'zh-CN',viewport:{width:390,height:844},isMobile:true,hasTouch:true,colorScheme:'dark'});
  const errors=[];page.on('pageerror',e=>errors.push(e.message));
  const snap=async name=>page.screenshot({path:path.resolve('../artifacts/ui-preview/phone-'+name+'.png')});
  await page.goto(room.url);
  await page.locator('#pin').fill(room.code);await snap('pair');await page.locator('#confirm').click();
  await page.locator('#attach').click();await page.waitForTimeout(200);await snap('sheet');
  await page.keyboard.press('Escape');
  await page.locator('#folder').setInputFiles(folder);
  await page.locator('#pick').setInputFiles({name:'extra.bin',mimeType:'application/octet-stream',buffer:Buffer.from([1])});
  await expect(page.locator('#chips .chip')).toHaveCount(2);
  await page.locator('#chips button').last().click();
  await expect(page.locator('#send-files')).toContainText('2');
  await snap('draft');await page.locator('#send-files').click();
  await expect(page.locator('#status')).toContainText('已发送 · 2/2');
  expect(fs.readFileSync(path.join(dest,'设计资料','参考','brief.txt'),'utf8')).toBe('original');
  expect(fs.existsSync(path.join(dest,'extra.bin'))).toBe(false);
  await page.locator('#messages summary').first().click();
  await page.locator('#draft').fill('设计资料已经发给你了。');await page.locator('#send').click();
  await expect(page.locator('#messages')).toContainText('设计资料已经发给你了');
  await room.message('已收到，谢谢！');
  await expect(page.locator('#messages')).toContainText('已收到');
  await snap('conversation');
  await page.locator('#mode').click();await page.locator('#mode').click();
  await snap('light');
  for(const [width,height] of [[320,568],[844,390],[430,932]]){
   await page.setViewportSize({width,height});
   await expect(page.locator('#draft')).toBeInViewport();
   expect(await page.evaluate(()=>document.body.scrollWidth<=innerWidth)).toBe(true);
  }
  expect(errors).toEqual([]);
 }finally{await browser.close();await room.stop();fs.rmSync(dir,{recursive:true,force:true});}
});
