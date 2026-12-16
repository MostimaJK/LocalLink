'use strict';
window.orbitAPI.on('ll-folder-invite',()=>window.Toast?.show('共享文件夹','收到目录邀请，请在传输任务中查看','info'));
window.orbitAPI.on('ll-sync-progress',data=>{
 const panel=document.querySelector('.ll-folders [data-progress]');
 if(panel?.dataset.progress!==data.id)return;
 panel.querySelector('progress').max=data.total;
 panel.querySelector('progress').value=data.done;
 panel.querySelector('p').textContent=data.done+' / '+data.total+' · '+data.name;
});
window.FolderLinks={
 cards(items,btn,icon,esc){
  return items.map((r,i)=>{
   const action=(...args)=>btn(...args).replace('<button','<button data-link="'+i+'"');
   const disabled=r.paused||r.remotePaused;
   const control=(...args)=>action(...args).replace('<button',disabled?'<button disabled':'<button');
   const state={draft:'本机草稿',pending:'等待发送',incoming:'待接受',sent:'等待对方确认',linked:'已关联',declined:'邀请被拒绝'}[r.state];
   return `<section><div class="ws-line"><b>${icon('folder')}${esc(r.name)}</b><small>${r.paused?'已停用':r.remotePaused?'对方已停用':state}</small>${r.root?action('config','文件夹设置','settings-2','square'):''}</div>
    <div class="ws-path"><span>本机</span><span>${esc(r.root||'尚未选择')}</span><span>对方</span><span>${esc(r.other||'等待对方选择目录')}</span></div>
    <p class="ll-sync-summary">${r.allowed?'双向同步':'双向比对'} · ${r.interval?'每 '+r.interval+' 分钟检查':'手动'} ${r.lastSync?' · 上次同步 '+new Date(r.lastSync).toLocaleString():''}</p>
    <div class="ws-line ws-bottom">${r.state==='linked'?
     action('pause',r.paused?'恢复关联':'停用关联',r.paused?'unlink':'link-2','square')+
     action(disabled?'refresh':'rescan','刷新状态','refresh-cw','square')+'<span class="ll-sync-space"></span>'+
     control('diff','查看差异','list-filter')+control('sync','立即同步','arrow-left-right','primary'):
     r.state==='incoming'?action('reject','拒绝')+action('accept','接受邀请','check','primary'):
     (r.root?'':action('removeLink','移除','unlink'))+(r.state==='sent'?action('refresh','刷新状态','refresh-cw'):r.state==='declined'?'':action('invite','发送邀请','send','primary'))}</div>
    ${r.failed?'<p>上次检查失败，请确认对方在线并已恢复关联</p>':r.checkedAt?'<p>上次检查 '+new Date(r.checkedAt).toLocaleString()+' · '+r.count+' 项差异</p>':''}</section>`
  }).join('');
 },
 form(item,btn,esc){
  return `<label for="link-other">对方目录</label><div class="ws-line"><textarea id="link-other" rows="1" readonly placeholder="由对方接受邀请时选择">${esc(item?.other||'')}</textarea>${btn('ping','测试连接','wifi')}</div>
   <p role="status"></p></section><section class="link-options">
   <label class="ws-line">共享方式<select id="link-direction" data-id="${item?.id||''}" data-edit="${item?.root?1:''}"><option value="both">双向比对</option>${item?'':'<option value="read">只读共享</option>'}</select></label>
   <label class="ws-line link-only">自动检查差异<select id="link-interval">${[0,5,15,30,60,120,360,720,1440].map(n=>'<option value="'+n+'" '+(item?.interval===n?'selected':'')+'>'+(n===0?'仅手动':n<60?'每 '+n+' 分钟':'每 '+n/60+' 小时')+'</option>').join('')}</select></label>
   ${item?.root?'<div class="ws-line">'+(item.state==='linked'?btn('authorize',item.allowed?'关闭双向同步':'允许双向同步','shield-check').replace('<button','<button data-link="'+item.index+'"'):'')+btn('removeLink','删除关联','trash-2').replace('<button','<button data-link="'+item.index+'"')+'</div>':''}
   ${item?'':'<label class="ws-line link-only">保存后邀请对方关联<input id="link-invite" class="ll-switch" type="checkbox" checked></label>'}`;
 },
 bind(dlg,link,item){
  const mode=dlg.querySelector('#link-direction');
  mode.onchange=()=>dlg.querySelectorAll('.link-only').forEach(e=>e.hidden=mode.value==='read');
  if(mode.dataset.id){
   mode.hidden=true;mode.dataset.llSelect='true';
   const text=document.createElement('span');text.textContent=item?.allowed?'双向同步':'双向比对';mode.after(text);
  }
  window.LocalLinkSelect.enhance(dlg);
  dlg.querySelector('[data-act=ping]').onclick=async e=>{
   const b=e.currentTarget,msg=dlg.querySelector('[role=status]');
   b.disabled=true;msg.textContent='正在连接…';
   try{msg.textContent='设备已连接 · '+await link('ping')+' ms'}catch{msg.textContent='连接失败，请检查设备是否在线并已配对'}finally{b.disabled=false}
  };
 },
 diff(dlg,item,rows,render,esc,icon,index){
  render('同步预览',`<div class="ws-line"><b>${icon('folder')}${esc(item.name)}</b><button data-act="reload" data-link="${index}" title="重新扫描两端目录">${icon('refresh-cw')}刷新</button></div>
   <div class="ws-line diff-bar"><div class="link-tabs filters"></div><div class="link-tabs views"><button data-view="list">${icon('list')}列表</button><button data-view="tree">${icon('folder-tree')}树形</button></div></div>
   <input type="search" placeholder="搜索文件或路径" aria-label="搜索文件或路径">
   <section class="diff-grid"><div class="diff-row diff-head"><input type="checkbox" aria-label="选择可见文件"><span>文件名称</span><span>本机修改时间</span><span>对方修改时间</span><span>操作</span></div><div class="diff-files"></div></section>
   <div class="ws-line"><output></output><button data-act="back">返回</button><button class="primary" data-act="selected" data-link="${index}">同步所选文件</button></div>`,true);
  dlg.classList.add('is-diff');
  dlg.querySelector('footer').textContent='只传输勾选的文件。冲突项保留双方原件，不同步删除。';
  const $=s=>dlg.querySelector(s),labels={all:'全部',upload:'上传',download:'下载',conflict:'冲突'};
  const selected=new Set(rows.filter(r=>r.kind!=='conflict')),collapsed=new Set();
  dlg.selection=()=>[...selected];
  let view=window.orbitAPI.dbGetSetting('ll.diffView','list'),kind='all';
  const size=n=>n<1024?n+' B':n<1048576?(n/1024).toFixed(1)+' KB':(n/1048576).toFixed(1)+' MB';
  const date=(f,other)=>{
   if(!f)return '<span>—</span>';
   const d=new Date(f.mtime),today=new Date(),yesterday=new Date();
   yesterday.setDate(today.getDate()-1);
   const day=d.toDateString()===today.toDateString()?'今天':d.toDateString()===yesterday.toDateString()?'昨天':d.toLocaleDateString('zh-CN');
   const time=day+' '+d.toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit'});
   return '<span title="'+d.toLocaleString()+'" class="'+(other&&other.mtime<f.mtime?'newer':'')+'">'+time+'</span>';
  };
  const all=$('.diff-head input'),container=$('.diff-files');
  for(const [key,label] of Object.entries(labels)){
   const b=document.createElement('button');b.dataset.kind=key;b.textContent=label+' '+rows.filter(r=>key==='all'||r.kind===key).length;
   b.onclick=()=>{kind=key;paint()};$('.filters').append(b);
  }
  function paint(){
   dlg.querySelectorAll('[data-kind],[data-view]').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.view===view||b.dataset.kind===kind)));
   const query=$('[type=search]').value.trim().toLowerCase();
   const visible=rows.filter(r=>(kind==='all'||r.kind===kind)&&r.name.toLowerCase().includes(query));
   const bind=(box,group)=>{
    const active=group.filter(r=>r.kind!=='conflict'),n=active.filter(r=>selected.has(r)).length;
    box.disabled=!active.length;box.checked=n>0&&n===active.length;box.indeterminate=n>0&&!box.checked;
    box.onchange=()=>{active.forEach(r=>box.checked?selected.add(r):selected.delete(r));paint()};
   };
   bind(all,visible);container.replaceChildren();
   function draw(group,base='',level=0){
    const dirs=new Map();
    for(const r of group){
     const rest=r.name.slice(base.length),slash=rest.indexOf('/');
     if(view==='tree'&&slash>=0&&level<64){
      const key=rest.slice(0,slash+1);if(!dirs.has(key))dirs.set(key,[]);
      dirs.get(key).push(r);continue;
     }
     const line=document.createElement('label');line.className='diff-row';
     const split=r.name.lastIndexOf('/')+1;
     line.innerHTML=`<input type="checkbox"><div style="padding-left:${Math.min(level,5)*12}px" title="${esc(r.name)}"><strong>${esc(r.name.slice(split))}</strong><small>${view==='list'?esc(r.name.slice(0,split))+' ':''}${size((r.local||r.remote).size)}</small></div>${date(r.local,r.remote)}${date(r.remote,r.local)}<span class="${r.kind}">${r.kind!=='conflict'&&r.local&&r.remote?(r.kind==='upload'?'↑ 更新':'↓ 更新'):{upload:'↑ 新增',download:'↓ 新增',conflict:'⚠ 冲突'}[r.kind]}</span>`;
     bind(line.firstChild,[r]);container.append(line);
    }
    for(const [dir,children] of dirs){
     const path=base+dir,groupRow=document.createElement('div');groupRow.className='ws-line diff-dir';
     groupRow.innerHTML='<input type="checkbox" aria-label="'+esc(dir)+'"><button style="margin-left:'+Math.min(level,5)*12+'px">'+(collapsed.has(path)?'▸ ':'▾ ')+esc(dir)+' · '+children.length+'</button>';
     bind(groupRow.firstChild,children);
     groupRow.lastChild.onclick=()=>{if(collapsed.has(path))collapsed.delete(path);else collapsed.add(path);paint()};
     container.append(groupRow);
     if(!collapsed.has(path))draw(children,path,level+1);
    }
   }
   draw(visible);
   if(!visible.length)container.textContent=rows.length?'没有匹配的文件':'未发现差异';
   $('[data-act=selected]').disabled=!selected.size;
   $('output').textContent='已选择 '+selected.size+' 个文件 · '+size([...selected].reduce((n,r)=>n+(r.local||r.remote).size,0));
  }
  dlg.querySelectorAll('[data-view]').forEach(b=>b.onclick=()=>{view=b.dataset.view;window.orbitAPI.dbSetSetting('ll.diffView',view);paint()});
  $('[type=search]').oninput=paint;paint();
 }
};
