'use strict';
window.SharedFolders={
 async open(peer,device,reviewId){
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

   dlg.querySelector('main').scrollTop=0;
   dlg.querySelector('footer').innerHTML=icon('info')+t("雙方允許後才能同步。停用關聯會停止共享，現有檔案不受影響。","双方允许后才能同步。停用关联会停止共享，已有文件不受影响。","Both devices must allow syncing. Disabling a link keeps existing files.");
   window.lucide.createIcons({root:dlg});
  }
  let trust={mine:false,other:null};
  const trustLabel=()=>trust.other===null?(trust.mine?(t("本機已信任","本机已信任","Trusted locally")+" · "+t("對方狀態未知","对方状态未知","Peer status unknown")):t("對方狀態未知","对方状态未知","Peer status unknown")):trust.mine?(trust.other?t("雙方已信任","双方已信任","Mutually trusted"):t("等待對方信任","等待对方信任","Waiting for peer trust")):(trust.other?t("對方已信任","对方已信任","Trusted by peer"):t("未開啟互信","未开启互信","Trust off"));
  function trustPage(item){
   dlg.pendingItem=item;
   render(t("同步信任","同步信任","Sync trust"),`<b>${icon('shield-check')}${esc(device)}</b>
    <section><div class="ws-line">${t("本機","本机","Local")} · ${trust.mine?t("已信任","已信任","Trusted"):t("未信任","未信任","Not trusted")}</div><p>${t("對方","对方","Peer")} · ${trust.other===null?t("離線或版本不支援","离线或版本不支持","Offline or unsupported"):trust.other?t("已信任","已信任","Trusted"):t("未信任","未信任","Not trusted")}</p></section>
    <section>${t("開啟後，對方可讀取、新增及更新現有及日後由你確認關聯的資料夾中的檔案。關閉會撤銷此裝置的所有雙向同步授權，不影響獨立的唯讀共享。","开启后，对方可读取、新增和更新已关联及今后由你确认关联的目录中的文件。关闭会撤销该设备的所有双向同步授权，不影响独立的只读共享。","This peer can read, add and update files in existing and future folders you link. Turning trust off revokes all sync access for this peer. Read-only shares remain available.")}</section>
    <div class="ws-line">${btn('back',t("返回","返回","Back"))}${btn('trustSet',trust.mine?t("撤銷裝置信任","撤销设备信任","Revoke trust"):t("信任此裝置","信任此设备","Trust device"),'shield-check','primary')}</div>
    ${item?'<section><b>'+esc(item.name)+'</b><p>'+esc(item.root)+'</p>'+btn('permission',item.allowed?t("關閉此資料夾讀寫","关闭此目录读写","Disable access"):t("僅允許此資料夾讀寫","仅允许此目录读写","Allow this folder only"),'folder')+'</section>':''}`,true);
  }
  function home(){
   discard();
   render(t('共享資料夾','共享文件夹','Shared folders'),`<div class="ws-line sync-peer">${icon('monitor')}<strong>${esc(device)}</strong>${btn('trust',trustLabel(),trust.mine&&trust.other?'shield-check':'shield')}${links.filter(r=>r.state==='linked'&&!r.paused&&!r.remotePaused).length>1?btn('syncAll',t("全部同步","全部同步","Sync all"),'refresh-cw'):''}${btn('add',add,'plus')}</div>
    ${window.FolderLinks.cards(links,btn,icon,esc)}
    ${items.map((f,i)=>`<section data-index="${i}">
      <div class="ws-line"><b>${icon('folder')}${esc(f.name)}</b>${btn('openRead',t("開啟資料夾","打开文件夹","Open folder"),'folder-open','square')}${btn('edit',t('資料夾設定','文件夹设置','Folder settings'),'settings-2','square')}</div>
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
   if(typeof undo==='object'){
    const b=document.createElement('button');b.textContent=t("開啟資料夾","打开文件夹","Open folder");b.onclick=()=>Notices.open(undo);toast.append(b);
   }else if(undo){
    const b=document.createElement('button');b.textContent=t("復原","撤销","Undo");b.onclick=()=>{toast.remove();run(undo)};toast.append(b);
   }
   dlg.append(toast);toast.showPopover();setTimeout(()=>toast.remove(),5000);
  }
  async function sync(item,index,selected){
   if(!item.allowed){if(dlg.open)trustPage(item);else Notices.add(t("等待本機授權","等待本机授权","Local approval needed"),item.name,'sync',{peerId:peer.userId,id:item.id,pending:true});return}
   const meta={id:item.id,peerId:peer.userId};
   const progress=Notices.start(item.id,item.name,()=>link('stop',{id:item.id}));
   const hide=()=>{progress.remove();dlg.close();Notices.tasks()};
   progress.querySelector('.hide-job').onclick=hide;
   dlg.inert=false;
   dlg.classList.add('sync-active');
   if(dlg.open)dlg.append(progress);else Notices.tasks();
   try{
    const result=await link('sync',{id:item.id,selected});
    dlg.classList.remove('sync-active');
    if(result.preview){
     if(!dlg.open){Notices.add(t("首次同步待確認","首次同步待确认","Review first sync"),item.name,'sync',{...meta,pending:true});return}
     Object.assign(item,await link('rules',{id:item.id}));
     window.FolderLinks.diff(dlg,item,result.preview,render,esc,icon,index);
     hint(t("首次同步，請確認要傳送的檔案","首次同步，请确认要传输的文件","Review files before the first sync"));
     return;
    }
    Notices.resolve(peer.userId,item.id);
    const msg=item.name+' · '+result.done+(" "+t("個檔案","个文件","files")+" · ")+Notices.fmt(result.completed);
    Notices.add(result.stopped?t("同步已暫停","同步已暂停","Sync paused"):t("資料夾同步完成","文件夹同步完成","Folder sync complete"),msg,'sync',{...meta,folder:true},!dlg.open);
    if(result.conflicts)Notices.add(t("發現檔案衝突","发现文件冲突","File conflicts found"),item.name+' · '+result.conflicts+(" "+t("項已略過","项已跳过","skipped")),'sync',{...meta,pending:true,error:true},!dlg.open);
    if(dlg.open){
     links=await link('list');home();
     if(window.orbitAPI.dbGetSetting('locallink.notice.sync',true)&&window.orbitAPI.dbGetSetting('locallink.transferNotifications',true)&&!window.store.getState().settings?.notifyDnd)hint((result.stopped?t("已暫停","已暂停","Paused"):t("同步完成","同步完成","Sync complete"))+' · '+msg+(" · "+t("剩餘","剩余","Remaining")+" ")+result.remaining+(" "+t("項","项","items")),meta);
    }
    return !result.stopped;
   }catch(error){
    Notices.add(t("同步未完成","同步未完成","Sync incomplete"),item.name+' · '+error.message,'sync',{...meta,pending:true,error:true},!dlg.open);
    throw error;
   }finally{Notices.finish(item.id);dlg.classList.remove('sync-active')}
  }
  function exclusions(item){
   dlg.excludedItem=item;
   const mine=item.excluded||[],other=item.otherExcluded||[];
   const entry=(name,i)=>'<section><div class="ws-line"><strong style="overflow-wrap:anywhere">'+esc(name)+'</strong>'+
    (i===undefined?'<small>'+t('對方設定','对方设置','Set by peer')+'</small>':btn('include',t('取消排除','取消排除','Remove rule')).replace('<button','<button data-rule="'+i+'"'))+'</div></section>';
   render(t('排除目錄','排除目录','Excluded folders'),'<b>'+esc(item.name)+'</b><p>'+
    t('雙端略過這些目錄及子目錄，已有檔案不會刪除。對方設定於下次比對更新。','两端跳过这些目录及子目录，不删除已有文件。对方设置在下次比对时更新。','Both sides skip these folders and their contents. Existing files stay in place. Peer rules refresh on comparison.')+
    '</p><div class="ws-picker"><input id="exclude-path" type="text" maxlength="512" placeholder="'+t('相對路徑，例如 作品集','相对路径，例如 作品集','Relative path, e.g. Portfolio')+'">'+btn('excludePath',t('排除','排除','Exclude'))+'</div>'+
    mine.map(entry).join('')+other.map(n=>entry(n)).join(''),true);
  }
  dlg.onclick=e=>{
   const b=e.target.closest('[data-act]');if(!b)return;
   const folder=items[b.closest('[data-index]')?.dataset.index];
   switch(b.dataset.act){
    case 'scope':run(()=>window.FolderTools.scope({icon,item:links[+b.dataset.link],link,render,esc,btn,run,refresh:next=>{links=next;home()}}));break;
    case 'exclusions':exclusions(links[+b.dataset.link]);break;
    case 'exclude':case 'restoreSync':case 'excludePath':case 'include':run(async()=>{
     const preview=['exclude','restoreSync'].includes(b.dataset.act),remove=['include','restoreSync'].includes(b.dataset.act);
     const item=preview?links[+b.dataset.link]:dlg.excludedItem;
     const name=preview?b.dataset.path:remove?item.excluded[+b.dataset.rule]:dlg.querySelector('#exclude-path').value.trim().replaceAll('\\','/').replace(/\/+$/,'');
     if(!name)return;
     const prompt=remove?t('取消排除後，目錄可能自動同步。','取消排除后，目录可能自动同步。','Removing this rule may automatically sync this folder.'):
      t('永久略過整個目錄及子目錄，直至取消排除。保留已有檔案。','持续跳过整个目录及子目录，直到取消排除。已有文件会保留。','Skip this entire folder and its contents until the rule is removed. Existing files are retained.');
     if(!window.confirm(name+'\n'+prompt))return;
     const selected=preview?dlg.selection():null;
     links=await link(remove?'include':'exclude',{id:item.id,name});
     const index=links.findIndex(r=>r.id===item.id);
     if(index<0){home();return}
     if(!preview){exclusions(links[index]);return}
     home();
     const rows=await link('compare',{id:item.id});
     Object.assign(links[index],await link('rules',{id:item.id}));
     if(remove)selected.push(...rows.filter(r=>r.name===name||r.name.startsWith(name+'/')));
     links[index].count=rows.length;links[index].checkedAt=Date.now();
     window.FolderLinks.diff(dlg,links[index],rows,render,esc,icon,index,selected);
    });break;
    case 'auto':run(async()=>{
     const item=links[+b.dataset.link];
     if(!item.auto&&!window.confirm(item.name+' — '+t(
      '雙方開啟後，新增或修改的檔案會自動傳送，現有檔案可能被更新。衝突及刪除會略過。只為信任的資料夾開啟。',
      '双方开启后，新增或修改的文件会自动传输，已有文件可能被更新。冲突和删除会跳过。仅为可信目录开启。',
      'When enabled on both devices, new and changed files transfer automatically, including updates to existing files. Conflicts and deletions are skipped. Enable only for a trusted folder.')))return;
     links=await link('auto',{id:item.id,value:!item.auto});home();
    });break;
    case 'history':run(async()=>{
     const item=links[+b.dataset.link],versions=await link('history',{id:item.id});
     dlg.archiveItem=item;
     const total=versions.reduce((sum,v)=>sum+v.size,0);
     const cutoff=Date.now()-30*86400000;
     const old=versions.filter(v=>v.time<cutoff);
     const summary='<section><b>'+Notices.fmt(total)+' · '+versions.length+'</b><p>'+t('預設永久保留。勾選後可手動清理。','默认永久保留。勾选后可手动清理。','Keep forever by default. Select backups for manual cleanup.')+'</p><div class="ws-line">'+btn('oldBackups',t('選取 30 天前','选中 30 天前','Select older than 30 days')+' · '+Notices.fmt(old.reduce((n,v)=>n+v.size,0)))+btn('purge',t('清理所選','清理所选','Clean selected'))+'</div></section>';
     render(t('本機版本記錄','本机版本记录','Local history'),
      '<b>'+esc(item.name)+'</b><p>'+t('還原會在原資料夾建立副本，副本也可同步。','恢复会在原目录创建副本，副本也可同步。','Restores create a separate copy in this folder which can also sync.')+'</p>'+
      summary+(versions.map(v=>'<section><input type="checkbox" aria-label="'+esc(v.name)+'" data-backup="'+esc(v.id)+'"><b style="overflow-wrap:anywhere">'+esc(v.name)+'</b><div class="ws-line">'+new Date(v.time).toLocaleString(window.I18n.locale)+' · '+Notices.fmt(v.size)+btn('recover',t('還原副本','恢复副本','Restore copy'),'history').replace('<button','<button data-version="'+esc(v.id)+'"')+'</div></section>').join('')||'<section>'+t('尚無覆蓋前的備份','暂无覆盖前的备份','No previous versions yet.')+'</section>'),true);
    });break;
    case 'oldBackups':
     for(const box of dlg.querySelectorAll('[data-backup]'))box.checked=Number(box.dataset.backup.slice(0,13))<Date.now()-30*86400000;
     break;
    case 'purge':run(async()=>{
     const boxes=[...dlg.querySelectorAll('[data-backup]:checked')];
     if(!boxes.length)return;
     const list=boxes.map(box=>box.getAttribute('aria-label')+' · '+new Date(Number(box.dataset.backup.slice(0,13))).toLocaleString()).join('\n');
     if(!confirm(t('永久刪除以下備份？','永久删除以下备份？','Delete these backups permanently?')+'\n'+list))return;
     await link('purge',{id:dlg.archiveItem.id,value:boxes.map(box=>box.dataset.backup)});home();
    });break;
    case 'recover':run(async()=>{
     const name=await link('recover',{id:dlg.archiveItem.id,value:b.dataset.version});
     home();hint(t('已建立副本','已创建副本','Copy created')+' · '+name);
    });break;
    case 'conflict':{
     const row=dlg.conflictRows[+b.dataset.row];
     dlg.resolution={row,item:links[+b.dataset.link]};
     const choice=(file,action,label)=>file?'<section><div class="ws-line">'+new Date(file.mtime).toLocaleString(window.I18n.locale)+' · '+Notices.fmt(file.size)+btn(action,label)+'</div><code>SHA-256 '+esc(file.hash.slice(0,16))+'…</code></section>':'';
     render(t('處理衝突','处理冲突','Resolve conflict'),'<b style="overflow-wrap:anywhere">'+esc(row.name)+'</b><p>'+t('選擇要同步至兩端的版本。返回可保留雙方原檔。','选择要同步至两端的版本。返回可保留双方原件。','Choose a version for both devices. Go back to keep both originals.')+'</p>'+
      choice(!row.noUpload&&row.local,'upload',t('採用本機版本','采用本机版本','Use local'))+
      choice(!row.noDownload&&row.remote,'download',t('採用對方版本','采用对方版本','Use peer'))+
      (row.local&&row.remote&&!row.noDownload?btn('both',t('另存對方副本','另存对方副本','Save peer copy')):'')+'<div id="sync-text"></div>',true);
     const area=dlg.querySelector('#sync-text');
     if(row.local&&row.remote&&!row.noDownload&&/\.(txt|md|json)$/i.test(row.name)){
      link('text',{id:dlg.resolution.item.id,name:row.name,value:row}).then(data=>{
       if(area.isConnected)window.FolderTools.text(area,data);
      }).catch(()=>{area.textContent=t('請重新整理差異','请刷新差异','Refresh differences')});
     }
     break;
    }
    case 'both':run(async()=>{
     const {row,item}=dlg.resolution;
     const copy=await link('both',{id:item.id,name:row.name,value:row});
     home();hint(t('已另存，原衝突保留','已另存，原冲突保留','Copy saved. Original conflict retained')+' · '+copy);
    });break;
    case 'upload':case 'download':run(async()=>{
     const {row,item}=dlg.resolution;
     if(!window.confirm(b.textContent+' · '+row.name+' — '+t('確認更新另一端？','确认更新另一端？','Update the other device?')))return;
     await link('resolve',{id:item.id,name:row.name,selected:[{...row,kind:b.dataset.act}]});
     links=await link('list');home();hint(t('已解決衝突','已解决冲突','Conflict resolved'));
    });break;
    case 'config':case 'accept':edit(null,{...links[Number(b.dataset.link)],index:Number(b.dataset.link)});break;
    case 'rescan':case 'reload':case 'diff':run(async()=>{
     const item=links[Number(b.dataset.link)];
     const progress=Notices.start(item.id,item.name,()=>link('stop',{id:item.id}));
     progress.querySelector('.hide-job').remove();
     progress.querySelector('.stop-job').textContent=t('取消比對','取消比对','Cancel comparison');
     dlg.inert=false;dlg.classList.add('sync-active');dlg.append(progress);
     let rows;
     try{rows=await link('compare',{id:item.id})}
     finally{Notices.finish(item.id);dlg.classList.remove('sync-active');dlg.inert=true}
     if(!dlg.open)return;
     Object.assign(item,await link('rules',{id:item.id}));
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
     if(dlg.open&&window.orbitAPI.dbGetSetting('locallink.transferNotifications',true))hint(t("已檢查所有啟用的關聯，已略過衝突項目","已检查所有启用的关联，冲突项已跳过","All active links checked. Conflicts skipped."));
    });break;
    case 'sync':case 'selected':run(()=>sync(links[+b.dataset.link],+b.dataset.link,b.dataset.act==='selected'?dlg.selection():undefined));break;
    case 'openRead':case 'open':Notices.open({peerId:peer.userId,id:(folder||links[+b.dataset.link]).id});break;
    case 'trust':trustPage();break;
    case 'authorize':trustPage(links[+b.dataset.link]);break;
    case 'trustSet':run(async()=>{
     trust=await link('trust',{value:!trust.mine});links=await link('list');home();hint(trustLabel());
    });break;
    case 'permission':run(async()=>{
     const item=dlg.pendingItem;
     const next=await link('allow',{id:item.id,value:!item.allowed});
     if(next){links=next;home()}
    });break;
    case 'pause':run(async()=>{
     const item=links[+b.dataset.link];
     links=await link('pause',{id:item.id,value:!item.paused});home();
     if(!item.paused)hint((t("已停用","已停用","Disabled")+" ")+item.name+(" "+t("的共享關聯","的共享关联","link")),async()=>{
      links=await link('pause',{id:item.id,value:false});home();hint(t("已恢復關聯","已恢复关联","Link enabled"));
     });else hint(t("已恢復本機關聯","已恢复本机关联","Link enabled locally"));
    });break;
    case 'invite':case 'reject':case 'removeLink':case 'refresh':
     run(async()=>{
      const item=links[Number(b.dataset.link)];
      const op={removeLink:'remove',refresh:'list'}[b.dataset.act]||b.dataset.act;
      if(op==='remove'&&!window.confirm((t("刪除","删除","Delete")+"「")+item.name+("」"+t("的共享關聯？雙方本機檔案都會保留。","的共享关联？双方本地文件都会保留。","? Both devices keep their files."))))return;
      links=await link(op,{id:item.id});Notices.resolve(peer.userId,item.id);home();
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
      if(id)Notices.resolve(peer.userId,id);token=null;home();return;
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
    const status=await link('trustState');
    const changed=JSON.stringify(status)!==JSON.stringify(trust);trust=status;
    if(!busy&&links===snapshot&&dlg.open&&dlg.querySelector('[data-act=add]')&&(changed||JSON.stringify(next)!==JSON.stringify(links))){links=next;home()}
   }catch{}finally{polling=false}
  },5000);
  dlg.onclose=()=>{clearInterval(timer);discard();dlg.remove()};
  document.body.append(dlg);
  render(t('共享資料夾','共享文件夹','Shared folders'),'');
  dlg.showModal();
  await run(async()=>{items=await request('state');links=await link('list');home();link('trustState').then(status=>{trust=status;if(dlg.open&&!busy&&dlg.querySelector('[data-act=add]'))home()}).catch(()=>{})});
  if(reviewId){
   const index=links.findIndex(i=>i.id===reviewId);
   dlg.querySelector('[data-act=diff][data-link="'+index+'"]')?.click();
  }
 }
};
