const {test,expect}=require('@playwright/test');
const {tmpUserDataDir,launchApp}=require('./helpers');
const {LocalSend}=require('../../src/js/network/localsend');
const fs=require('fs'),path=require('path');
test('cancel and PIN retry work from the conversation without losing a draft',async({},testInfo)=>{
 const dir=tmpUserDataDir('controls'),target=tmpUserDataDir('controls-target');let accept;
 const receiver=new LocalSend({dataDir:target,receiveDir:path.join(target,'received'),alias:()=> 'Receiver',maxBytes:1e7,port:0,discovery:false,accept:()=>new Promise(resolve=>{accept=resolve;})});
 await receiver.start();let app;
 try{
  const launched=await launchApp(dir,[],{keepBootState:true});app=launched.app;const page=launched.page;
  await page.evaluate(async address=>{const r=await window.orbitAPI.invoke('locallink-discover',address);window.store.setState({activeChatId:r.peer.id});},'127.0.0.1:'+receiver.port);
  const file=path.join(dir,'cancel-and-retry.txt');fs.writeFileSync(file,'original');
  await app.evaluate(({dialog},file)=>{dialog.showOpenDialog=async()=>({canceled:false,filePaths:[file]});},file);
  await page.locator('#ll-message-input').fill('保留我的草稿');await page.locator('#localsend-send').click();await page.locator('.ll-draft-confirm').click();
  await expect(page.locator('[data-status="awaiting"]')).toHaveCount(1);
  await page.locator('[data-cancel]').click();accept?.(false);
  await expect(page.locator('[data-status="cancelled"]')).toHaveCount(1);
  const feedback=page.locator('#localsend-feedback');
  await expect(feedback).toHaveText('已取消');
  await expect(feedback).toBeEmpty({timeout:4500});
  await expect(page.locator('#ll-message-input')).toHaveValue('保留我的草稿');
  receiver.opts.accept=async()=>true;const route=receiver.route.bind(receiver);
  receiver.route=async(req,res)=>{if(req.url.includes('prepare-upload')&&!req.url.includes('pin=123456')){req.resume();res.writeHead(401);res.end();return;}return route(req,res);};
  await page.locator('[data-retry]').click();await expect(page.locator('[data-status="failed"]')).toHaveCount(1);
  await page.locator('[data-status="failed"] [data-retry]').click();
  await page.getByRole('textbox',{name:'PIN'}).fill('123456');
  await page.locator('dialog form .ll-send').click();
  await expect(page.locator('[data-status="delivered"]')).toHaveCount(1);
  await expect(page.locator('#ll-message-input')).toHaveValue('保留我的草稿');
  receiver.route=route;
  const video=path.join(dir,'Gift-Bear-Christmas-H3-30s-Vertical.mp4');
  fs.writeFileSync(video,Buffer.alloc(8600000));
  await page.evaluate(()=>window.orbitAPI.dbSetSetting('locallink.bandwidth',{upload:0.1}));
  await page.evaluate(()=>{
   const input=document.createElement('input');
   input.type='file';input.id='drop-fixture';input.hidden=true;document.body.append(input);
  });
  await page.locator('#drop-fixture').setInputFiles(video);
  const drop=()=>page.evaluate(()=>{
   const dataTransfer=new DataTransfer();
   dataTransfer.items.add(document.querySelector('#drop-fixture').files[0]);
   document.querySelector('.ll-timeline').dispatchEvent(new DragEvent('drop',{bubbles:true,cancelable:true,dataTransfer}));
  });
  const pending=page.locator('.ll-draft-row');
  await drop();
  await expect(pending.locator('li div span')).toHaveText(path.basename(video));
  await pending.getByRole('button',{name:'取消待傳送'}).click();
  await expect(pending).toHaveCount(0);
  await expect(page.locator('#ll-message-input')).toBeFocused();
  await drop();
  const confirm=pending.getByRole('button',{name:'傳送',exact:true});
  const discard=pending.getByRole('button',{name:'取消待傳送'});
  await expect(confirm).toHaveAccessibleName('傳送');
  await expect(confirm.locator('svg')).toHaveAttribute('data-lucide','send');
  await expect(discard.locator('svg')).toHaveAttribute('data-lucide','x');
  await expect(discard).toHaveCSS('width','28px');
  await expect(discard).toHaveCSS('border-radius','50%');
  await expect(confirm).toHaveCSS('height','38px');
  await expect.poll(()=>pending.evaluate(el=>{
   const cancel=el.querySelector('.ll-draft-cancel').getBoundingClientRect();
   const bubble=el.querySelector('.ll-draft-bubble').getBoundingClientRect();
   return cancel.left>=bubble.left&&cancel.right<=bubble.right;
  })).toBe(true);
  await page.mouse.move(0,0);
  // A peer refresh can replace the pending row while Playwright waits for fonts.
  await expect(async()=>{
    await pending.screenshot({path:testInfo.outputPath('pending-transfer.png'),animations:'disabled',timeout:1500});
  }).toPass({timeout:5000});
  await confirm.press('Enter');
  await expect(pending).toHaveCount(0);
  const card=page.locator('[data-status="transferring"] .ll-bubble');
  const cancel=card.locator('[data-cancel]');
  await expect(card.locator('.ll-progress-metrics')).toContainText('/s');
  await expect(cancel).toHaveAccessibleName(/取消本批次|Cancel batch/);
  const layout=await card.evaluate(el=>{
   const bounds=selector=>el.querySelector(selector).getBoundingClientRect();
   const name=bounds('.ll-file-main'),cancel=bounds('[data-cancel]'),details=bounds('.ll-active-transfer-details'),progress=bounds('progress');
   return {cancelBesideName:cancel.left>=name.right&&cancel.top<name.bottom,
    progressBelowDetails:progress.top>=details.bottom};
  });
  expect(layout).toEqual({cancelBesideName:true,progressBelowDetails:true});
  await card.screenshot({path:testInfo.outputPath('active-transfer.png')});
  await cancel.focus();
  await page.keyboard.press('Enter');
  const cancelled=page.locator('[data-status="cancelled"]').filter({hasText:path.basename(video)});
  await expect(cancelled.locator('[data-retry]')).toBeEnabled();
  const retryRow=cancelled.locator('.ll-message-footer');
  await expect(retryRow.locator('.ll-file-actions')).toHaveCSS('border-top-width','0px');
  expect(await retryRow.evaluate(el=>{
   const status=el.querySelector('.ll-file-state').getBoundingClientRect();
   const retry=el.querySelector('[data-retry]').getBoundingClientRect();
   return retry.left>=status.right&&retry.top<status.bottom&&retry.bottom>status.top;
  })).toBe(true);
  const jump=page.locator('.ll-jump-latest');
  if(await jump.isVisible())await jump.click();
  await cancelled.locator('.ll-bubble').screenshot({path:testInfo.outputPath('retry-transfer.png')});
 }finally{if(app)await app.close();receiver.stop();}
});
