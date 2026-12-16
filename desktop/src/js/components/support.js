'use strict';
(()=>{
 const opts=window.orbitAPI.sendSync('ll-support-options');
 const t=(...labels)=>window.LocalSendPanel.text(...labels);
 const bar=document.createElement('div');bar.id='ll-project-bar';
 document.querySelector('#titlebar .controls').before(bar);
 const menu=document.createElement('div');menu.id='ll-support-menu';menu.popover='auto';
 document.body.append(menu);
 const github='<svg viewBox="0 0 16 16" width="17" height="17" fill="currentColor" aria-hidden="true"><path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38v-1.49c-2.23.49-2.69-1.07-2.69-1.07-.36-.93-.89-1.17-.89-1.17-.73-.5.05-.49.05-.49.8.06 1.22.83 1.22.83.72 1.22 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.22 2.2.82A7.5 7.5 0 0 1 8 3.74c.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.28.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.55.74.55 1.49v2.31c0 .21.14.46.55.38A8 8 0 0 0 8 0Z"/></svg>';
 function button(parent,label,icon,fn){
  const b=document.createElement('button');b.type='button';b.title=label;b.setAttribute('aria-label',label);
  if(icon==='github')b.innerHTML=github;
  else{
   if(icon)b.innerHTML='<i data-lucide="'+icon+'"></i>';
   b.append(label);
  }
  b.onclick=fn;parent.append(b);return b;
 }
 function paint(){
  menu.hidePopover();bar.replaceChildren();menu.replaceChildren();
  if(window.UpdateNotice?.available){
   const update=button(bar,t('更新','更新','Update'),'refresh-cw',async()=>{
    update.disabled=true;try{await window.UpdateNotice.checkManual();}finally{update.disabled=false;}
   });
   update.className='ll-update-pill';
   update.title=t('檢查更新','检查更新','Check for updates');
  }
  const methods=[['koFi','Ko-fi','coffee'],['wechat',t('微信支付','微信支付','WeChat Pay'),'message-circle'],['alipay',t('支付寶','支付宝','Alipay'),'wallet'],['alipayhk','AlipayHK','wallet-cards']];
  const active=methods.filter(([key])=>opts[key]);
  function support(parent){
   if(!active.length&&!opts.preview)return;
   const b=button(parent,t('贊助','赞助','Sponsor'),'coffee',()=>{
    const r=b.getBoundingClientRect();
    menu.togglePopover();
    if(!menu.matches(':popover-open'))return;
    menu.style.right=Math.max(10,innerWidth-r.right)+'px';
    menu.style.top=(r.bottom+menu.offsetHeight+10<innerHeight?r.bottom+6:Math.max(8,r.top-menu.offsetHeight-6))+'px';
   });
   b.classList.add('ll-sponsor-button');b.setAttribute('aria-controls',menu.id);
  }
  if(!window.orbitAPI.dbGetSetting('locallink.hideSponsor',false))support(bar);
  button(bar,'GitHub','github',()=>window.orbitAPI.openExternal('https://github.com/MostimaJK/LocalLink')).className='ll-github';
  for(const [key,label,icon] of active.length?active:methods){
   const b=button(menu,label,icon,async()=>{
    menu.hidePopover();
    if(key==='koFi'){await window.orbitAPI.invoke('ll-open-kofi');return;}
    const dlg=document.createElement('dialog');dlg.className='ll-support-qr';
    const title=document.createElement('h2'),hint=document.createElement('p');
    title.id='ll-payment-title';title.textContent=label;dlg.setAttribute('aria-labelledby',title.id);
    const scanner=key==='wechat'?t('微信','微信','WeChat'):label;
    hint.textContent=t('開啟'+scanner+'，掃一掃','打开'+scanner+'，扫一扫','Scan with '+scanner);
    const img=new Image();img.alt=label+' QR';
    img.onerror=()=>{img.hidden=true;hint.textContent=t('收款碼載入失敗','收款码加载失败','QR code unavailable');};
    img.src='sponsor/'+key+'.jpg';
    dlg.append(title,img,hint);button(dlg,t('關閉','关闭','Close'),null,()=>dlg.close());
    dlg.onclick=e=>{if(e.target===dlg){const r=dlg.getBoundingClientRect();if(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom)dlg.close();}};
    dlg.onclose=()=>dlg.remove();document.body.append(dlg);dlg.showModal();
   });
   b.disabled=!opts[key];
  }
  if(!active.length){
   const hint=document.createElement('small');hint.textContent=t('預覽 · 尚未設定收款方式','预览 · 尚未配置收款方式','Preview · No payment methods configured');menu.append(hint);
  }
  window.LocalLinkSupport={support,paint};
  for(const root of [bar,menu])window.lucide.createIcons({root});
 }
 window.addEventListener('locallink-language-change',paint);
 window.addEventListener('resize',()=>menu.hidePopover());
 paint();
})();
