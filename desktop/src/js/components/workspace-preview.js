'use strict';
// Ephemeral UI prototype. No filesystem, transfer or permission operations.
window.WorkspacePreview=function(peer){
 const esc=window.Sanitize.escapeHtml;
 const dialog=document.createElement('dialog');
 dialog.className='ws-demo';
 dialog.setAttribute('aria-label','共享文件夹');
 document.body.append(dialog);
 dialog.onclose=()=>dialog.remove();
 const items=[
  {name:'Praemiva',local:'D:/Projects/Praemiva',remote:'E:/Code/Praemiva',mode:'手动',direction:'双向同步',changes:[
   ['新增','src/components/Header.tsx','12 KB'],['修改','src/main.rs','32 KB'],['下载','assets/logo.png','230 KB'],['删除','docs/draft.md','4 KB'],['冲突','package.json','2 KB']]},
  {name:'Documents',local:'D:/Documents',remote:'E:/Backup/Documents',mode:'自动',direction:'发送到对方',changes:[]}
 ];
 const icon=name=>'<i data-lucide="'+name+'"></i>';
 const button=(action,label,symbol='',cls='')=>'<button type="button" data-act="'+action+'" class="'+cls+'" aria-label="'+label+'" title="'+label+'">'+(symbol?icon(symbol):'')+(cls==='square'?'':label)+'</button>';
 const field=(label,key,value)=>'<label>'+label+'<input required name="'+key+'" value="'+esc(value)+'"></label>';
 function mount(title,body,back=false){
  dialog.innerHTML='<header>'+(back?button('home','返回','arrow-left','square'):'')+'<h2>'+title+'</h2><small>交互预览</small>'+button('close','关闭','x','square')+'</header><main>'+body+'</main><footer>'+icon('info')+'示例数据仅在此窗口内有效，不会传输或删除真实文件。</footer>';
  window.lucide.createIcons({root:dialog});
  dialog.querySelector('main').scrollTop=0;
 }
 const device=esc(peer?.username||'JACKY-DESKTOP');
 let current;
 function home(){
  mount('共享文件夹','<div class="ws-line">'+icon('monitor')+'<strong>'+device+'</strong>'+button('new','添加文件夹','plus')+'</div>'+items.map((p,i)=>`
   <section data-item="${i}">
    <div class="ws-line"><b>${icon('folder')}${esc(p.name)}</b>${button('settings','设置','settings-2','square')}</div>
    <div class="ws-path"><span>本机</span><span>${esc(p.local)}</span><span>对方</span><span>${esc(p.remote)}</span></div>
    <div class="ws-line ws-bottom">${icon('arrow-left-right')} ${p.direction} · ${p.mode==='定时'?'每 '+p.interval+' 分钟':p.mode}
    <span class="${p.changes.length?'pending':'done'}">${p.paused?'已暂停':p.changes.length?p.changes.length+' 项待处理':p.new?'已模拟关联':'已同步'}</span>
    ${p.paused?button('pause','恢复','play'):button('pause','暂停','pause','square')+button('diff',p.changes.length?'查看差异':'立即同步','refresh-cw',p.changes.length?'primary':'')}</div>
   </section>`).join('')+(items.length?'':'<p>还没有关联文件夹</p>'));
 }
 function settings(p){
  mount(p?'文件夹设置':'添加文件夹',`<form><section>
   ${field('共享名称','name',p?.name||'')}${field('本机目录','local',p?.local||'')}${field('对方目录（模拟对方选择）','remote',p?.remote||'')}
   <label>同步方向<select name="direction">${['双向同步','发送到对方','从对方接收'].map(d=>'<option '+(p?.direction===d?'selected':'')+'>'+d+'</option>').join('')}</select></label>
   <div class="ws-line">同步时机<div class="ws-segments">${['自动','定时','手动'].map(m=>'<label><input type="radio" name="mode" value="'+m+'" '+((p?.mode||'手动')===m?'checked':'')+'>'+m+'</label>').join('')}</div></div>
   <label id="ws-time">间隔（分钟）<select name="interval">${[5,15,30,60].map(n=>'<option '+(p?.interval==n?'selected':'')+'>'+n+'</option>').join('')}</select></label><p></p>
   </section><div class="ws-line">${p?button('remove','解除关联','unlink','danger'):''}<button class="primary">${p?'保存设置':'模拟关联'}</button></div></form>`,true);
  const f=dialog.querySelector('form');
  const update=()=>{const m=f.elements.mode.value;f.querySelector('#ws-time').hidden=m!=='定时';f.querySelector('p').textContent={手动:'仅在点击同步并确认后传输文件。',自动:'文件变更后自动同步。',定时:'按所选间隔检查并同步变更。'}[m]};
  f.onchange=update;update();window.LocalLinkSelect.enhance(f);
  f.onsubmit=e=>{e.preventDefault();const values=Object.fromEntries(new FormData(f));if(p)Object.assign(p,values);else items.push({...values,new:true,changes:[]});home()};
 }
 function diff(p){
  mount('同步预览',`<b>${esc(p.name)}</b><section>${p.changes.map(([type,file,size],i)=>`<label class="ws-file"><input type="checkbox" value="${i}" ${type==='冲突'?'disabled':type==='删除'?'':'checked'}><span class="${['冲突','删除'].includes(type)?'pending':''}">${type}</span>${file}<span>${size}</span></label>`).join('')||'没有待同步的文件。'}</section>
  <p>冲突文件保留双方版本，未勾选的变更留到下次处理。</p><div class="ws-line"><output></output>${button('run','模拟同步','refresh-cw','primary')}</div>`,true);
  const count=()=>{const n=dialog.querySelectorAll('input:checked').length;dialog.querySelector('output').textContent='已选择 '+n+' 项';dialog.querySelector('[data-act=run]').disabled=!n};
  dialog.querySelector('section').onchange=count;count();
 }
 dialog.onclick=e=>{
  const b=e.target.closest('[data-act]');if(!b)return;
  if(b.closest('[data-item]'))current=items[b.closest('[data-item]').dataset.item];
  switch(b.dataset.act){
   case 'close':dialog.close();break;
   case 'home':home();break;
   case 'new':settings();break;
   case 'settings':settings(current);break;
   case 'pause':current.paused=!current.paused;home();break;
   case 'diff':diff(current);break;
   case 'run':current.changes=current.changes.filter((_,i)=>!dialog.querySelector('input[value="'+i+'"]').checked);home();break;
   case 'remove':items.splice(items.indexOf(current),1);home();break;
  }
 };
 home();dialog.showModal();
};
