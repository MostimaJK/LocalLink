'use strict';
window.SharedFolders={
 async open(peer,device){
  const t=window.LocalSendPanel.text,esc=window.Sanitize.escapeHtml;
  const dlg=document.createElement('dialog');
  dlg.className='ll-folders';
  dlg.setAttribute('aria-labelledby','shared-title');
  const request=(action,data={})=>window.orbitAPI.invoke('ll-workspace',{id:peer.userId,action,...data});
  const icon=name=>'<i data-lucide="'+name+'"></i>';
  const btn=(id,label,symbol='',cls='')=>'<button type="button" data-act="'+id+'" class="'+cls+'" title="'+esc(label)+'" aria-label="'+esc(label)+'">'+(symbol?icon(symbol):'')+(cls==='square'?'':label)+'</button>';
  const add=t('新增資料夾','添加文件夹','Add folder'),local=t('本機目錄','本机目录','Local folder');
  const read=t('唯讀共享','只读共享','Read-only sharing');
  const help=t('對方可搜尋並下載此目錄及子目錄內的檔案。','对方可搜索并下载此目录及子目录内的文件。','The peer can search and download files in this folder and its subfolders.');
  let items=[],token,current,busy=false,links=[];
  const link=(op,data={})=>window.orbitAPI.invoke('ll-folder-links',{peerId:peer.userId,op,...data});
  function discard(){
   if(token)request('cancel',{token}).catch(()=>{});
   token=null;
  }
  function render(title,body,back=false){
   dlg.classList.remove('is-diff');dlg.selection=null;
   dlg.innerHTML=`<header>${back?btn('back',t('返回','返回','Back'),'arrow-left','square'):''}<h2 id="shared-title">${title}</h2>${btn('close',t('關閉','关闭','Close'),'x','square')}</header>
    <main>${body}<div role="alert"></div></main><footer>${icon('info')}${help}</footer>`;
   window.lucide.createIcons({root:dlg});
   dlg.querySelector('main').scrollTop=0;
   dlg.querySelector('footer').innerHTML=icon('info')+'双方允许后才能同步。停用关联会停止共享，已有文件不受影响。';
  }
  function home(){
   discard();
   render(t('共享資料夾','共享文件夹','Shared folders'),`<div class="ws-line">${icon('monitor')}<strong>${esc(device)}</strong>${links.filter(r=>r.state==='linked'&&!r.paused&&!r.remotePaused).length>1?btn('syncAll','全部同步','refresh-cw'):''}${btn('add',add,'plus')}</div>
    ${window.FolderLinks.cards(links,btn,icon,esc)}
    ${items.map((f,i)=>`<section data-index="${i}">
      <div class="ws-line"><b>${icon('folder')}${esc(f.name)}</b>${btn('edit',t('資料夾設定','文件夹设置','Folder settings'),'settings-2','square')}</div>
      <div class="ws-path"><span>${local}</span><span>${esc(f.root)}</span></div>
      <div class="ws-line ws-bottom">${icon('lock')}${read}${btn('remove',t('撤銷授權','撤销授权','Revoke access'),'unlink')}</div>
    </section>`).join('')||links.length&&' '||`<section class="empty">${icon('folder')}<p>${t('尚未共享資料夾','尚未共享文件夹','No folders shared yet')}</p></section>`}`);
  }
  function edit(folder,incoming){
   const existing=folder||incoming?.root&&incoming;
   current=folder;
   render(existing?t('資料夾設定','文件夹设置','Folder settings'):add,`<div class="ws-line">${icon('monitor')}<strong>${esc(device)}</strong></div>
    <section><label for="shared-name">${t('共享名稱','共享名称','Share name')}</label>
    <input id="shared-name" maxlength="128" placeholder="${t('預設使用資料夾名稱','默认使用文件夹名称','Defaults to the folder name')}">
    <label for="shared-path">${local}</label>
    <div class="ws-picker"><input type="text" id="shared-path" autocomplete="off" spellcheck="false" placeholder="${t('選擇資料夾','输入路径或选择文件夹','Type a path or choose a folder')}">${btn('pick',t('選擇資料夾','选择文件夹','Choose folder'),'folder-open','square')}</div>
    ${folder?'<div class="ws-line ws-bottom">'+icon('lock')+read+'</div>':window.FolderLinks.form(incoming,btn,esc)}</section>
    <div class="ws-line">${btn('back',t('取消','取消','Cancel'))}${btn('save',t('儲存','保存','Save'),'','primary')}</div>`,true);
   const path=dlg.querySelector('#shared-path'),name=dlg.querySelector('#shared-name');
   if(!folder)window.FolderLinks.bind(dlg,link,incoming);
   path.value=path.title=existing?.root||'';name.value=folder?.name||'';
   if(incoming){name.value=incoming.name;name.readOnly=!incoming.root}
   let custom=!!incoming||!!folder&&name.value!==path.value.split(/[\\/]/).pop();
   const sync=()=>dlg.querySelector('[data-act=save]').disabled=!path.value||!name.value.trim();
   name.oninput=()=>{custom=!!name.value.trim();sync()};sync();
   path.oninput=()=>{
    discard();
    path.title=path.value;
    if(!custom)name.value=path.value.trim().replace(/^"|"$/g,'').split(/[\\/]/).filter(Boolean).pop()||'';
    sync();
   };
   path.onkeydown=e=>{if(e.key==='Enter'){e.preventDefault();name.focus()}};
   path.dataset.original=path.value;
   dlg.querySelector('[data-act=pick]').onclick=()=>run(async()=>{
    const picked=await request('pick');
    if(!picked)return;
    token=picked.token;path.title=path.value=picked.root;path.scrollLeft=path.scrollWidth;
    if(!custom)name.value=picked.name;
    sync();requestAnimationFrame(()=>{name.focus();name.select()});
   });
  }
  async function run(fn){
   if(busy)return;
   busy=true;dlg.inert=true;
   try{await fn()}catch(err){dlg.querySelector('[role=alert]').textContent=err.message;}
   finally{busy=false;dlg.inert=false}
  }
  function hint(message,undo){
   dlg.querySelector('.ll-sync-toast')?.remove();
   const toast=document.createElement('div');toast.className='ll-sync-toast';toast.popover='manual';toast.setAttribute('role','status');
   const text=document.createElement('span');text.textContent=message;toast.append(text);
   if(undo){
    const b=document.createElement('button');b.textContent='撤销';b.onclick=()=>{toast.remove();run(undo)};toast.append(b);
   }
   dlg.append(toast);toast.showPopover();setTimeout(()=>toast.remove(),5000);
  }
  async function sync(item,index,selected){
   if(!item.allowed){
    const next=await link('allow',{id:item.id,value:true});
    if(!next)return;
    item.allowed=true;
   }
   const progress=document.createElement('div');progress.dataset.progress=item.id;
   progress.innerHTML='<p>正在校验双方文件…</p><progress></progress><button>暂停同步</button>';
   progress.querySelector('button').onclick=async e=>{e.target.disabled=true;e.target.textContent='当前文件完成后暂停';await link('stop',{id:item.id})};
   dlg.inert=false;
   for(const node of dlg.children)node.inert=true;
   dlg.append(progress);
   try{
    const result=await link('sync',{id:item.id,selected});
    if(result.preview){
     window.FolderLinks.diff(dlg,item,result.preview,render,esc,icon,index);
     hint(result.preview.length?'首次同步，请确认要传输的文件':'两端内容一致');
     return;
    }
    links=await link('list');home();
    hint((result.stopped?'已暂停':'同步完成')+' · '+result.done+' 个文件，剩余 '+result.remaining+' 项');
    return !result.stopped;
   }finally{progress.remove();for(const node of dlg.children)node.inert=false}
  }
  dlg.onclick=e=>{
   const b=e.target.closest('[data-act]');if(!b)return;
   const folder=items[b.closest('[data-index]')?.dataset.index];
   switch(b.dataset.act){
    case 'config':case 'accept':edit(null,{...links[Number(b.dataset.link)],index:Number(b.dataset.link)});break;
    case 'rescan':case 'reload':case 'diff':run(async()=>{
     const item=links[Number(b.dataset.link)];
     const rows=await link('compare',{id:item.id});
     item.count=rows.length;item.checkedAt=Date.now();item.failed=false;
     if(b.dataset.act==='rescan'){links=await link('list');home();return}
     window.FolderLinks.diff(dlg,item,rows,render,esc,icon,Number(b.dataset.link));
    });break;
    case 'syncAll':run(async()=>{
     const ids=links.filter(r=>r.state==='linked'&&!r.paused&&!r.remotePaused).map(r=>r.id);
     for(const id of ids){
      const index=links.findIndex(r=>r.id===id);
      if(index<0||links[index].paused||links[index].remotePaused)continue;
      if(!await sync(links[index],index))return;
     }
     hint('已检查所有启用的关联，冲突项已跳过');
    });break;
    case 'sync':case 'selected':run(()=>sync(links[+b.dataset.link],+b.dataset.link,b.dataset.act==='selected'?dlg.selection():undefined));break;
    case 'authorize':run(async()=>{
     const item=links[+b.dataset.link];
     const next=await link('allow',{id:item.id,value:!item.allowed});
     if(next){links=next;home()}
    });break;
    case 'pause':run(async()=>{
     const item=links[+b.dataset.link];
     links=await link('pause',{id:item.id,value:!item.paused});home();
     if(!item.paused)hint('已停用 '+item.name+' 的共享关联',async()=>{
      links=await link('pause',{id:item.id,value:false});home();hint('已恢复关联');
     });else hint('已恢复本机关联');
    });break;
    case 'invite':case 'reject':case 'removeLink':case 'refresh':
     run(async()=>{
      const item=links[Number(b.dataset.link)];
      const op={removeLink:'remove',refresh:'list'}[b.dataset.act]||b.dataset.act;
      if(op==='remove'&&!window.confirm('删除「'+item.name+'」的共享关联？双方本地文件都会保留。'))return;
      links=await link(op,{id:item.id});home();
     });break;
    case 'close':dlg.close();break;
    case 'back':home();break;
    case 'edit':case 'add':edit(folder);break;
    case 'remove':run(async()=>{items=await request('remove',{folderId:folder.id});home()});break;
    case 'save':run(async()=>{
     const path=dlg.querySelector('#shared-path');
     if(!token&&path.value!==path.dataset.original){
      const picked=await request('resolve',{location:path.value.trim().replace(/^"|"$/g,'')});
      token=picked.token;path.title=path.value=picked.root;
     }
     const mode=dlg.querySelector('#link-direction');
     if(mode&&mode.value!=='read'){
      const id=mode.dataset.id;
      links=await link(mode.dataset.edit?'edit':id?'accept':'new',{id,token,interval:Number(dlg.querySelector('#link-interval').value),name:dlg.querySelector('#shared-name').value,invite:!!dlg.querySelector('#link-invite')?.checked});
      token=null;home();return;
     }
     const result=await request('save',{token,folderId:current?.id,name:dlg.querySelector('#shared-name').value});
     if(result){token=null;items=result;home()}
    });break;
   }
  };
  dlg.oncancel=e=>{if(busy)e.preventDefault()};
  let polling=false;
  const timer=setInterval(async()=>{
   if(polling||busy||!dlg.open||!dlg.querySelector('[data-act=add]'))return;
   polling=true;
   const snapshot=links;
   try{
    const next=await link('list');
    if(!busy&&links===snapshot&&dlg.open&&dlg.querySelector('[data-act=add]')&&JSON.stringify(next)!==JSON.stringify(links)){links=next;home()}
   }catch{}finally{polling=false}
  },5000);
  dlg.onclose=()=>{clearInterval(timer);discard();dlg.remove()};
  document.body.append(dlg);
  render(t('共享資料夾','共享文件夹','Shared folders'),'');
  dlg.showModal();
  await run(async()=>{items=await request('state');links=await link('list');home()});
 }
};
