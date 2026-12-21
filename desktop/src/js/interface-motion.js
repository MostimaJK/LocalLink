'use strict';
// Short, interruptible animations with no permanent render loop.
window.LinkMotion=(()=>{
 const system=matchMedia('(prefers-reduced-motion: reduce)');
 const html=document.documentElement, running=new Map();
 let preference='system';
 function apply(value){
   preference=value;
   const mode=value==='system'?(system.matches?'reduced':'on'):value;
   html.dataset.llMotion=mode;
   if(mode!=='on')stop();
 }
 function stop(){for(const animation of running.values())animation.cancel();running.clear()}
 system.addEventListener('change',()=>apply(preference));
 document.addEventListener('visibilitychange',()=>{if(document.hidden)stop()});
 const enabled=()=>!document.hidden&&!window._performanceMode&&html.dataset.llMotion==='on';
 const spring='cubic-bezier(.2,.85,.26,1.08)';
 function play(el,frames,duration=200,easing=spring){
   if(!enabled()||!el?.isConnected)return;
   running.get(el)?.cancel();
   const a=el.animate(frames,{duration,easing});
   running.set(el,a);
   a.onfinish=a.oncancel=()=>{if(running.get(el)===a)running.delete(el)};
   return a;
 }
 function popup(el,swap=false){
   play(el,swap?[{opacity:.74},{opacity:1}]:[{opacity:0,transform:'translateY(-6px) scale(.965)'},{opacity:1,transform:'none'}],swap?120:220);
 }
 async function leave(el){
   const a=play(el,[{opacity:1,transform:'none'},{opacity:0,transform:'translateY(-4px) scale(.975)'}],130,'ease-in');
   if(!a)return true;
   try{await a.finished;return true}catch{return !enabled()}
 }
 function positions(nodes,key=el=>el){
   if(!enabled()||nodes.length>40)return new Map();
   return new Map(Array.from(nodes,el=>[key(el),el.getBoundingClientRect()]));
 }
 function settle(before,nodes,key=el=>el){
   if(!before.size||!enabled())return;
   for(const el of nodes){
     const prev=before.get(key(el));if(!prev)continue;
     const now=el.getBoundingClientRect(),x=prev.left-now.left,y=prev.top-now.top;
     if((x||y)&&Math.abs(y)<innerHeight)play(el,[{translate:x+'px '+y+'px'},{translate:'0px 0px'}],235);
   }
 }
 let last=0;
 function arrival(row){
   const now=performance.now();
   if(!row||now-last<160||!enabled())return;
   last=now;
   play(row,[{opacity:0,translate:'0px 9px',scale:'.985'},{opacity:1,translate:'0px 0px',scale:'1'}],210);
 }
 function chart(body){
   if(!enabled())return;
   const counter=body.querySelector('.fs-ring strong,.fs-progress strong');
   if(counter){
     const final=counter.textContent,value=Number(final.replace(/[,%]/g,''));
     if(Number.isFinite(value)&&value>0){
       const started=performance.now();
       const tick=now=>{
         if(!counter.isConnected)return;
         const p=Math.min(1,Math.max(0,(now-started)/310));
         if(p===1||!enabled()||body.closest('[hidden]')){counter.textContent=final;return}
         counter.textContent=Math.floor(value*(1-(1-p)**3)).toLocaleString(window.I18n.locale)+(final.endsWith('%')?'%':'');
         requestAnimationFrame(tick);
       };
       requestAnimationFrame(tick);
     }
   }
   for(const bar of body.querySelectorAll('.fs-bar em,.fs-meter')){
     play(bar,[{scale:'0 1'},{scale:'1 1'}],290,'ease-out');
   }
   for(const arc of body.querySelectorAll('circle[data-kind]')){
     play(arc,[{strokeDasharray:'0 100'},{strokeDasharray:arc.getAttribute('stroke-dasharray')}],360,'ease-out');
   }
   for(const block of body.querySelectorAll('.fs-half,.fs-progress,.fs-ring strong,.fs-number')){
     play(block,[{opacity:0,translate:'0px 4px'},{opacity:1,translate:'0px 0px'}],220);
   }
 }
 const groups=[
   ['.sidebar-top .icon-btn','.active'],['.fv-types button[data-do^="type-"]','.active'],
   ['.ll-browse-types [data-kind]','.active'],['.ll-scopes button','[aria-pressed=true]'],
   ['.settings-tab','.active'],['#friends-list-container .ll-side-row','.is-selected']
 ];
 document.addEventListener('click',event=>{
   if(!enabled())return;
   for(const [selector,active] of groups){
     const clicked=event.target.closest(selector);
     if(!clicked)continue;
     const old=document.querySelector(selector+active);
     if(!old||clicked===old)return;
     const from=old.getBoundingClientRect();
     requestAnimationFrame(()=>{
       const next=document.querySelector(selector+active);
       if(!enabled()||!next||!next.offsetWidth)return;
       const to=next.getBoundingClientRect(),x=from.left-to.left,y=from.top-to.top;
       if((!x&&!y)||Math.abs(y)>innerHeight*.65)return;
       const bg=document.createElement('i');
       bg.className='ll-motion-highlight';
       bg.style.backgroundColor=getComputedStyle(next).backgroundColor;
       next.classList.add('ll-motion-track');next.append(bg);
       const a=play(bg,[{transform:'translate('+x+'px,'+y+'px) scale('+from.width/to.width+','+from.height/to.height+')'},{transform:'none'}],190);
       const clean=()=>{bg.remove();next.classList.remove('ll-motion-track')};
       if(a)a.finished.then(clean,clean);else clean();
     });
     return;
   }
 },true);
 // Use the live thumbnail on close: the grid can reflow while the viewer is open.
 function zoomPhoto(dialog,image){
   const viewport=document.createElement('div');
   viewport.className='ll-photo-stage';
   image.before(viewport);viewport.append(image);image.draggable=false;
   let scale=1,x=0,y=0,drag=null;
   function draw(){
     const w=viewport.clientWidth,h=viewport.clientHeight;
     if(!w||!h||!image.naturalWidth)return;
     const fit=Math.min(w/image.naturalWidth,h/image.naturalHeight);
     const clamp=(value,limit)=>Math.max(-limit,Math.min(limit,value));
     x=clamp(x,Math.max(0,(image.naturalWidth*fit*scale-w)/2));
     y=clamp(y,Math.max(0,(image.naturalHeight*fit*scale-h)/2));
     image.style.transform='translate('+x+'px,'+y+'px) scale('+scale+')';
     viewport.classList.toggle('zoomed',scale>1);
   }
   function zoom(next,px,py){
     const bounds=viewport.getBoundingClientRect();
     const factor=next/scale;
     x=x*factor+(px-bounds.left-bounds.width/2)*(1-factor);
     y=y*factor+(py-bounds.top-bounds.height/2)*(1-factor);
     scale=next;draw();
   }
   viewport.addEventListener('wheel',e=>{
     e.preventDefault();
     const delta=e.deltaY*(e.deltaMode===1?16:e.deltaMode===2?viewport.clientHeight:1);
     zoom(Math.max(1,Math.min(8,scale*Math.exp(-delta*.0018))),e.clientX,e.clientY);
   },{passive:false});
   viewport.onpointerdown=e=>{
     if(scale<=1||e.button!==0||drag)return;
     drag={id:e.pointerId,x:e.clientX-x,y:e.clientY-y};
     viewport.setPointerCapture(e.pointerId);
   };
   viewport.onpointermove=e=>{
     if(drag?.id!==e.pointerId)return;
     x=e.clientX-drag.x;y=e.clientY-drag.y;draw();
   };
   viewport.onlostpointercapture=()=>{drag=null};
   viewport.onclick=e=>{if(scale>1)e.stopPropagation()};
   viewport.ondblclick=()=>{scale=1;x=y=0;draw()};
   image.addEventListener('load',draw);
   const resize=new ResizeObserver(draw);resize.observe(viewport);
   dialog.addEventListener('close',()=>resize.disconnect(),{once:true});
 }
 function photo(dialog,image,source){
   zoomPhoto(dialog,image);
   let closing=false;
   function frames(){
     const thumb=source();
     if(!thumb?.isConnected||!thumb.naturalWidth||!image.naturalWidth)return;
     const from=thumb.getBoundingClientRect(),to=image.getBoundingClientRect();
     const clip=thumb.closest('.fv-feed,.ll-timeline,.ll-center')?.getBoundingClientRect();
     if(!from.width||!to.width||!to.height||clip&&(from.bottom<clip.top||from.top>clip.bottom))return;
     const box=dialog.getBoundingClientRect();
     const scale=Math.min(from.width/to.width,from.height/to.height);
     const x=from.left+from.width/2-box.left-box.width/2-(to.left+to.width/2-box.left-box.width/2)*scale;
     const y=from.top+from.height/2-box.top-box.height/2-(to.top+to.height/2-box.top-box.height/2)*scale;
     return [{opacity:.35,transform:'translate('+x+'px,'+y+'px) scale('+scale+')'},{opacity:1,transform:'none'}];
   }
   const enter=()=>{
     if(!dialog.open||closing||!enabled())return;
     const path=frames();
     if(path)play(dialog,path,255,'cubic-bezier(.2,.78,.22,1)');
   };
   if(image.complete&&image.naturalWidth)enter();else image.addEventListener('load',enter,{once:true});
   async function close(){
     if(closing)return;
     closing=true;
     running.get(dialog)?.cancel();
     const path=enabled()&&frames();
     if(path)await play(dialog,path.reverse(),175,'ease-in-out')?.finished.catch(()=>{});
     if(dialog.open)dialog.close();
   }
   dialog.oncancel=e=>{e.preventDefault();close()};
   dialog.querySelector('[data-do=close]').onclick=close;
   dialog.onclick=e=>{
     if(e.target===image){close();return}
     if(e.target!==dialog)return;
     const box=dialog.getBoundingClientRect();
     if(e.clientX<box.left||e.clientX>box.right||e.clientY<box.top||e.clientY>box.bottom)close();
   };
 }
 function bindCopy(button,write){
   const {text:t}=window.LocalSendPanel;
   const title=button.title,markup=button.innerHTML;
   let timer;
   button.onclick=async()=>{
     clearTimeout(timer);
     button.disabled=true;
     let ok=false;
     try{ok=await write()}catch{}
     button.disabled=false;
     button.title=ok?t('已複製','已复制','Copied'):t('複製失敗','复制失败','Copy failed');
     button.innerHTML=window.LocalSendPanel.conversationIcon(ok?'check':'circle-alert');
     timer=setTimeout(()=>{button.innerHTML=markup;button.title=title},1600);
   };
 }
 function transferPreview(thumb,id){
   thumb.tabIndex=0;thumb.draggable=false;
   thumb.setAttribute('role','button');
   thumb.onclick=()=>{
     if(document.querySelector('.ll-photo-viewer[open]')||!thumb.src)return;
     const dialog=document.createElement('dialog');
     dialog.className='fv-dialog ll-photo-viewer';
     const t=window.LocalSendPanel.text;
     const name=thumb.alt||t('預覽','预览','Preview');
     dialog.setAttribute('aria-label',name);
     // Reserve the final aspect ratio before decoding the large image.
     const ratio=thumb.naturalWidth/thumb.naturalHeight;
     dialog.style.width='min(92vw, '+Math.max(260,Math.min(1600,(innerHeight*.90-84)*ratio)+30)+'px)';
     dialog.innerHTML='<div class="fv-row"><h3></h3><button data-do="close">'+window.LocalSendPanel.conversationIcon('x')+'</button></div><img>';
     dialog.querySelector('h3').textContent=name;
     const closeButton=dialog.querySelector('[data-do=close]');
     closeButton.ariaLabel=t('關閉','关闭','Close');
     const copy=document.createElement('button');
     copy.dataset.do='copy-image';
     copy.ariaLabel=copy.title=t('複製圖片','复制图片','Copy image');
     copy.innerHTML=window.LocalSendPanel.conversationIcon('copy');
     bindCopy(copy,async()=>(await window.orbitAPI.invoke('locallink-copy-image',id)).ok);
     closeButton.before(copy);
     const image=dialog.querySelector('img');image.alt=name;image.src=thumb.src;
     image.style.width='100%';image.style.aspectRatio=String(ratio);
     dialog.onclose=()=>dialog.remove();
     document.body.append(dialog);dialog.showModal();
     photo(dialog,image,()=>thumb);
     window.orbitAPI.invoke('locallink-preview-transfer',{id,large:true}).then(src=>{
       if(src&&dialog.open)image.src=src;
     }).catch(()=>{}); // Keep the thumbnail if the original was removed.
   };
   thumb.onkeydown=e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();thumb.click()}};
 }
 function fraction(bytes,size){
   return size>0&&Number.isFinite(bytes)?Math.max(0,Math.min(1,bytes/size)):0;
 }
 function statusRing(bytes,size,done){
   return '<svg class="ll-status-ring" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">'+
    '<circle cx="10" cy="10" r="8" opacity=".22"/><circle class="ll-arc" cx="10" cy="10" r="8" pathLength="1" transform="rotate(-90 10 10)" stroke-dasharray="1" stroke-dashoffset="'+(done?0:1-fraction(bytes,size))+'"/>'+
    (done?'<path d="M6 10l3 3 5-6" stroke-linecap="round" stroke-linejoin="round" pathLength="1" stroke-dasharray="1"/>':'')+'</svg>';
 }
 function finish(card,previous){
   if(!enabled())return;
   const arc=card.querySelector('.ll-arc'),check=card.querySelector('.ll-status-ring path');
   if(!check||!arc)return;
   const value=previous.getAttribute('stroke-dashoffset');
   play(arc,[{strokeDashoffset:value,color:'var(--ll-key)'},{strokeDashoffset:'0',color:'var(--accent-success)'}],170,'ease-out');
   play(check,[{strokeDashoffset:'1'},{strokeDashoffset:'1',offset:.4},{strokeDashoffset:'0'}],330,'ease-out');
 }
 return {apply,play,popup,leave,positions,settle,arrival,chart,enabled,photo,bindCopy,transferPreview,statusRing,fraction,finish};
})();
