const {test,expect}=require('@playwright/test');
const {launchApp,tmpUserDataDir}=require('./helpers');

test('saved and device rows share shape, alignment and neutral selection',async()=>{
  const {app,page}=await launchApp(tmpUserDataDir('sidebar-style'),[],{keepBootState:true});
  try{
    await page.evaluate(()=>{
      window.LocalLinkDevices.observe({userId:'localsend:'+'d'.repeat(64),username:'Studio Desktop',deviceType:'desktop',localLinkClient:true,status:'online'});
    });
    const saved=page.locator('.fv-entry'),peer=page.locator('.ll-device-row').first();
    const metrics=row=>row.evaluate(el=>{
      const box=el.getBoundingClientRect(),css=getComputedStyle(el);
      const x=selector=>el.querySelector(selector).getBoundingClientRect().x;
      const right=el.querySelector('.fv-pin,[data-favorite-id]').getBoundingClientRect();
      const avatar=getComputedStyle(el.querySelector('.avatar'));
      return {width:box.width,height:box.height,curve:css.cornerShape,radius:css.borderRadius,
        avatar:x('.avatar'),text:x('.list-row-title'),trailing:right.x+right.width/2,
        iconBackground:avatar.backgroundColor,iconColor:avatar.color};
    });
    async function pressWithoutBounce(row){
      const before=await row.boundingBox();
      await row.hover();
      await page.mouse.down();
      try{
        const styles=await row.evaluate(el=>{
          const css=getComputedStyle(el);
          return [css.transform,css.scale];
        });
        expect(styles).toEqual(['none','none']);
        expect(await row.boundingBox()).toEqual(before);
      }finally{await page.mouse.up()}
      expect(await row.boundingBox()).toEqual(before);
    }
    for(const theme of ['dark','light']){
      await page.evaluate(value=>document.documentElement.dataset.theme=value,theme);
      await pressWithoutBounce(saved);
      await expect(saved).toHaveAttribute('aria-current','true');
      expect(await metrics(saved)).toEqual(await metrics(peer));
      await pressWithoutBounce(peer.locator('.list-row'));
      await expect(saved).toHaveAttribute('aria-current','false');
      await expect(peer).toHaveClass(/is-selected/);
      expect(await metrics(saved)).toEqual(await metrics(peer));
    }
  }finally{await app.close()}
});
