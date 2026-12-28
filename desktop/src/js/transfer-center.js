// Device-wide views over the existing indexed transfer store.
window.TransferCenter={
 folderRuns:new Map(window.orbitAPI.dbGetSetting('ll.syncHistory.v17',[]).slice().reverse().map(d=>[d.peerId+'/'+d.id+'/'+(d.remote?'remote':'local')+'/'+d.run,d])),
 folderRows(o,peers,t,esc,panel){
  if(o.offset)return '';
  const results=[];
  for(const d of [...this.folderRuns.values()].reverse()){
   const status=!d.status?'active':d.status==='completed'?'completed':'failed';
   if(status!==o.filter||(!d.remote&&!d.status&&this.host.querySelector('.ll-sync-job[data-job-id="'+d.id+'"]')))continue;
   const peer=peers.get(d.peerId),device=peer?window.LocalLinkDevices.name(peer):d.peerId;
   if(!(d.folder+' '+device+' '+d.name).toLowerCase().includes(o.query.toLowerCase()))continue;
   const direction=d.direction==='upload'?t('傳送','发送','Sending'):t('接收','接收','Receiving');
   const label=d.status==='unconfirmed'?t('結果未確認','结果未确认','Unconfirmed'):d.status==='completed'?t('同步完成','同步完成','Synced'):d.status==='stopped'?t('已暫停','已暂停','Paused'):d.status?t('同步未完成','同步未完成','Incomplete'):direction;
   const bar=d.status?'':'<progress max="'+(d.bytesTotal||d.total)+'" value="'+(d.bytesTotal?d.bytes:d.done)+'"></progress>';
   const review=status==='failed'?'<div class="ll-file-actions"><button data-folder-review="'+esc(d.id)+'" data-peer="'+esc(d.peerId)+'">'+t('重新比對','重新比对','Review changes')+'</button></div>':'';
   results.push('<article class="ll-center-card ll-folder-run"><div class="ll-center-content"><div class="ll-center-description"><strong>'+esc(d.folder)+' · '+label+'</strong><p>'+esc(device)+' · '+new Date(d.started).toLocaleString()+' · '+esc(d.name)+'</p>'+(d.issue?'<p>'+window.FolderTools.issue(d.issue)+'</p>':'')+bar+'<p>'+d.done+' / '+d.total+' · '+panel.size(d.bytes)+' / '+panel.size(d.bytesTotal)+'</p></div>'+review+'</div></article>');
  }
  return results.join('');
 },
 active:['queued','preparing','awaiting','transferring','confirming','receiving','verifying'],
 options:{tasks:{query:'',filter:'active',offset:0},received:{query:'',filter:'',offset:0}},
 open(mode){window.store.setState({activeTab:'dms',activeView:'friends',activeChatId:'locallink-view:'+mode});},
 badge(){
  const button=document.getElementById('btn-nav-gallery');if(!button||window.orbitAPI.dbGetSetting('locallink.transport','localsend')!=='localsend')return;
  const count=window.orbitAPI.sendSync('locallink-active-count')+[...this.folderRuns.values()].filter(r=>!r.status).length;
  let badge=button.querySelector('.ll-task-badge');if(!badge){badge=document.createElement('span');badge.className='ll-task-badge';button.append(badge);}badge.textContent=count>=1000?'999+':String(count);badge.hidden=!count;
 },
 render(host,mode){
  if(mode==='notices')return window.Notices.render(host);
  if(!['tasks','received'].includes(mode))return;
  host.style.display='flex';this.host=host;this.mode=mode;
  const t=window.LocalSendPanel.text.bind(window.LocalSendPanel),esc=window.Sanitize.escapeHtml,o=this.options[mode];
  const choices=mode==='tasks'?[['active',t('進行中','进行中','In progress')],['failed',t('失敗與取消','失败与取消','Failed and cancelled')],['completed',t('已完成','已完成','Completed')]]:[['',t('全部類型','全部类型','All types')],['image',t('圖片','图片','Images')],['text',t('文字檔','文本文件','Text files')],['archive',t('壓縮檔','压缩文件','Archives')]];
  host.innerHTML=`<section class="ll-center" data-mode="${mode}"><header><h2>${mode==='tasks'?t('傳輸任務','传输任务','Transfers'):t('已接收檔案','已接收文件','Received files')}</h2><div class="ll-file-actions">${mode==='tasks'?'<button id="ll-workspace-list">'+t("共享資料夾","共享文件夹","Shared folders")+'</button>':""}<button id="ll-center-folder">${window.LocalSendPanel.conversationIcon("folder-open")}${t('開啟資料夾','打开文件夹','Open folder')}</button></div></header><div class="ll-center-toolbar"><input type="search" id="ll-center-search" aria-label="${t('搜尋檔名','搜索文件名','Search file names')}" placeholder="${t('搜尋檔名','搜索文件名','Search file names')}" value="${esc(o.query)}"><select id="ll-center-filter" aria-label="${t('篩選','筛选','Filter')}">${choices.map(([v,l])=>'<option value="'+v+'">'+l+'</option>').join('')}</select>${mode==='received'?'<button id="ll-multi" aria-pressed="false">'+t('多選','多选','Select multiple')+'</button><button hidden class="ll-primary-button" id="ll-center-clean" disabled>'+t('清理選中檔案','清理选中文件','Clean selected files')+'</button>':''}</div><p id="ll-center-feedback" role="status"></p><div class="ll-center-rows"></div><footer class="ll-file-actions"><button id="ll-center-prev">${t('上一頁','上一页','Previous')}</button><button id="ll-center-next">${t('下一頁','下一页','Next')}</button></footer></section>`;
  if(mode==='tasks')window.Notices.tasks();
  const filter=host.querySelector('#ll-center-filter');filter.value=o.filter;
  filter.onchange=()=>{o.filter=filter.value;o.offset=0;this.rows();};
  host.querySelector('#ll-center-search').oninput=e=>{o.query=e.target.value;o.offset=0;this.rows();};
  host.querySelector('#ll-center-prev').onclick=()=>{o.offset=Math.max(0,o.offset-100);this.rows();};host.querySelector('#ll-center-next').onclick=()=>{o.offset+=100;this.rows();};
  host.querySelector('#ll-workspace-list')?.addEventListener('click',()=>window.LocalLinkDevices.workspaceList());
  host.querySelector('#ll-center-folder').onclick=()=>this.action('locallink-open-directory');
  const multi=host.querySelector('#ll-multi');
  if(multi)multi.onclick=()=>{
    const active=multi.getAttribute('aria-pressed')!=='true';
    multi.setAttribute('aria-pressed',String(active));
    multi.textContent=active?t('取消多選','取消多选','Cancel selection'):t('多選','多选','Select multiple');
    host.querySelector('#ll-center-clean').hidden=!active;
    this.rows();
  };
  host.querySelector('#ll-center-clean')?.addEventListener('click',()=>this.action('locallink-storage-cleanup',[...host.querySelectorAll('[data-clean]:checked')].map(e=>e.dataset.clean)));
  window.LocalLinkSelect.enhance(host);this.rows();this.badge();
 },
 async action(channel,args){
  const feedback=this.host?.querySelector('#ll-center-feedback');
  try{const result=await window.orbitAPI.invoke(channel,args);if(result?.error)throw new Error(result.error);if(feedback?.isConnected)feedback.textContent='';}
  catch(error){if(feedback?.isConnected)feedback.textContent=window.LocalSendPanel.errorLabel(error.message);}
  if(window.store.getState().activeChatId==='locallink-view:'+this.mode)this.rows();
 },
 receivedActions(row,t,esc){
  const action=(key,icon,label,visible=false)=>{
   const id=key==='device'?row.peerId:row.id;
   return '<button type="button" data-'+key+'="'+esc(id)+'" title="'+esc(label)+'" aria-label="'+esc(label)+'">'+window.LocalSendPanel.conversationIcon(icon)+(visible?esc(label):'')+'</button>';
  };
  const web=row.peerId==='web:browser';
  const device=action('device',web?'history':'monitor-smartphone',web?t('查看記錄','查看记录','View history'):t('查看裝置','查看设备','View device'));
  if(!row.path)return device;
  const image=/\.(png|jpe?g|webp|gif)$/i.test(row.name);
  return action('folder','folder-open',t('開啟資料夾','打开文件夹','Open folder'),true)+
   action('open','file',t('開啟','打开','Open'))+
   (image?action('preview','eye',t('預覽','预览','Preview')):'')+
   (image?action('copy-image','copy',t('複製圖片','复制图片','Copy image')):action('copy-path','link',t('複製路徑','复制路径','Copy path')))+
   action('save-favorite','bookmark',window.Favorites.label())+device+action('trash-file','trash-2',t('移到資源回收筒','移到回收站','Move to Recycle Bin'));
 },
 rows(){
  const host=this.host,mode=this.mode;if(!host?.querySelector('.ll-center-rows')||window.store.getState().activeChatId!=='locallink-view:'+mode)return;
  const panel=window.LocalSendPanel,t=panel.text.bind(panel),esc=window.Sanitize.escapeHtml,o=this.options[mode];
  const statuses=o.filter==='active'?this.active:o.filter==='failed'?['failed','cancelled']:['received','delivered'];
  const rows=window.orbitAPI.sendSync('locallink-list-transfers',{query:o.query,offset:o.offset,limit:100,...(mode==='tasks'?{statuses}:{direction:'incoming',status:'received',filesOnly:true,kind:o.filter})});
  const selected=new Set([...host.querySelectorAll('[data-clean]:checked')].map(e=>e.dataset.clean));const list=host.querySelector('.ll-center-rows'),scroll=list.scrollTop;
  const peers=new Map(window.store.getState().friends.map(peer=>[peer.userId,peer]));
  const queue=mode==='tasks'&&o.filter==='active'&&!o.offset?window.orbitAPI.sendSync('ll-queue-list'):null;
  const jobs=queue?.jobs.filter(j=>j.state!=='sending'&&(j.name+' '+(peers.get(j.peerId)?.username||'')).toLowerCase().includes(o.query.toLowerCase()))||[];
  const control=(action,label,id='all')=>'<button data-queue="'+action+'" data-job="'+esc(id)+'">'+label+'</button>';
  let waiting='';
  if(jobs.length){
   waiting='<div class="ll-file-actions ll-queue-controls">'+t('離線佇列 · 並行裝置','离线队列 · 并发设备','Offline queue · concurrency')+
    '<select id="ll-queue-limit">'+[1,2,3,4].map(n=>'<option '+(n===queue.limit?'selected':'')+'>'+n+'</option>').join('')+'</select>'+
    control('pause',t('全部暫停','全部暂停','Pause all'))+control('resume',t('全部繼續','全部继续','Resume all'))+'</div>';
   for(const j of jobs){
    const peer=peers.get(j.peerId),paused=j.state==='paused';
    waiting+='<article class="ll-center-card"><div class="ll-center-content"><div class="ll-center-description"><strong>'+esc(j.name)+(j.count>1?' +'+(j.count-1):'')+'</strong><p>'+esc(peer?window.LocalLinkDevices.name(peer):j.peerId)+' · '+panel.size(j.size)+' · '+(paused?t('已暫停','已暂停','Paused'):t('等待上線','等待上线','Waiting for device'))+'</p>'+(paused&&j.error?'<p>'+esc(j.error)+'</p>':'')+'</div><div class="ll-file-actions">'+
     (paused?control('resume',t('繼續','继续','Resume'),j.id):control('pause',t('暫停','暂停','Pause'),j.id))+control('cancel',t('取消','取消','Cancel'),j.id)+'</div></div></article>';
   }
  }
  if(mode==='tasks'&&o.filter==='active'&&rows.length>1)waiting+='<div class="ll-file-actions ll-queue-controls"><button data-stop-page>'+t('取消此頁傳輸','取消本页传输','Cancel transfers on page')+'</button></div>';
  if(mode==='tasks')waiting+=this.folderRows(o,peers,t,esc,panel);
  list.innerHTML=waiting+rows.map(r=>{
   const peer=peers.get(r.peerId),name=r.peerId==='web:browser'?panel.browserLabel():peer?window.LocalLinkDevices.name(peer):r.peerId;
   const running=this.active.includes(r.status),retry=r.direction==='outgoing'&&['failed','cancelled'].includes(r.status),available=!!r.path;
   return `<article class="ll-center-card" data-record-id="${esc(r.id)}">${mode==='received'&&host.querySelector('#ll-multi')?.getAttribute('aria-pressed')==='true'&&available?'<input type="checkbox" data-clean="'+esc(r.id)+'" aria-label="'+esc(t('選取 ','选择 ','Select ')+r.name)+'" '+(selected.has(r.id)?'checked':'')+'>':''}<div class="ll-center-content"><div class="ll-center-description"><strong title="${esc(r.name)}">${esc(r.name)}</strong><p>${esc(name)} · ${esc(panel.statusLabel(r.status))} · ${new Date(r.startedAt||r.time).toLocaleString()}</p>${r.text?'<p class="selectable">'+esc(r.text)+'</p>':''}${running?'<progress max="'+Math.max(1,r.size||0)+'" value="'+Math.min(r.bytes||0,r.size||0)+'"></progress><p>'+panel.size(r.bytes||0)+' / '+panel.size(r.size)+(r.rate>0?' · '+panel.size(r.rate)+'/s · '+Math.ceil(Math.max(0,r.size-r.bytes)/r.rate)+' s':'')+'</p>':''}${r.error?'<p class="ll-center-error">'+esc(panel.errorLabel(r.error))+'</p>':''}${mode==='received'&&!available?'<p>'+t('檔案已清理','文件已清理','File cleaned up')+'</p>':''}</div><div class="ll-file-actions">${mode==='received'?this.receivedActions(r,t,esc):`<button data-device="${esc(r.peerId)}">${(r.peerId==='web:browser'?t('查看記錄','查看记录','View history'):t('查看裝置','查看设备','View device'))}</button>${r.status==='transferring'&&r.resumeId&&r.direction==='outgoing'?control('hold',t('暫停此批','暂停此批','Pause batch'),r.id):''}${running?'<button data-cancel="'+esc(r.id)+'">'+t('取消','取消','Cancel')+'</button>':''}${retry?'<button data-retry="'+esc(r.id)+'">'+t('重試','重试','Retry')+'</button>':''}${available&&!running?'<button data-open="'+esc(r.id)+'">'+t('開啟','打开','Open')+'</button><button data-folder="'+esc(r.id)+'">'+t('所在資料夾','所在文件夹','Show in folder')+'</button>':''}`}</div><img class="ll-center-preview" alt="${esc(r.name)}" hidden></div></article>`;
  }).join('')||'<div class="ll-center-empty">'+t('沒有符合的項目','没有匹配的项目','No matching items')+'</div>';list.scrollTop=scroll;
  list.querySelectorAll('[data-save-favorite]').forEach(b=>b.onclick=()=>window.Favorites.transfer(rows.find(r=>r.id===b.dataset.saveFavorite)));
  const cancelPage=list.querySelector('[data-stop-page]');
  if(cancelPage)cancelPage.onclick=async()=>{
   if(!confirm(t('確定取消此頁的傳輸批次？','确定取消本页的传输批次？','Cancel transfer batches shown here?')))return;
   for(const r of rows)await window.orbitAPI.invoke('locallink-cancel-transfer',r.id);
   this.rows();
  };
  list.querySelectorAll('[data-folder-review]').forEach(b=>b.onclick=()=>{
   const peer=peers.get(b.dataset.peer)||{userId:b.dataset.peer};
   window.SharedFolders.open(peer,peer.username||peer.userId,b.dataset.folderReview);
  });
  list.querySelectorAll('[data-queue]').forEach(b=>b.onclick=()=>this.action('ll-queue',{action:b.dataset.queue,id:b.dataset.job}));
  const limit=list.querySelector('#ll-queue-limit');
  if(limit)limit.onchange=()=>this.action('ll-queue',{action:'limit',id:Number(limit.value)});
  host.querySelector('#ll-center-prev').disabled=o.offset===0;host.querySelector('#ll-center-next').disabled=rows.length<100;
  const clean=host.querySelector('#ll-center-clean'),sync=()=>{if(clean)clean.disabled=!host.querySelector('[data-clean]:checked');};sync();host.querySelectorAll('[data-clean]').forEach(e=>e.onchange=sync);
  host.querySelectorAll('[data-device]').forEach(e=>e.onclick=()=>{const id=e.dataset.device;if(id==='web:browser'){panel.history(id);return;}if(!window.store.getState().friends.some(p=>p.userId===id))window.store.addOrUpdatePeer({userId:id,username:id,status:'offline',usertag:'LocalSend'});window.store.setState({activeChatId:id});});
  host.querySelectorAll('[data-cancel]').forEach(e=>e.onclick=()=>this.action('locallink-cancel-transfer',e.dataset.cancel));
  host.querySelectorAll('[data-retry]').forEach(e=>e.onclick=async()=>{const r=rows.find(r=>r.id===e.dataset.retry);let pin;if(r.error?.includes('HTTP 401')){pin=await panel.askPin();if(pin===null)return;}e.disabled=true;await this.action('locallink-retry-transfer',{id:r.id,pin});});
  host.querySelectorAll('[data-open],[data-folder]').forEach(e=>e.onclick=()=>this.action('locallink-open-transfer',{id:e.dataset.open||e.dataset.folder,folder:!!e.dataset.folder}));
  list.querySelectorAll('[data-trash-file]').forEach(b=>b.onclick=()=>this.action('locallink-storage-cleanup',[b.dataset.trashFile]));
  list.querySelectorAll('[data-copy-image],[data-copy-path]').forEach(b=>b.onclick=async()=>{
   const image=b.hasAttribute('data-copy-image');
   const row=rows.find(r=>r.id===(b.dataset.copyImage||b.dataset.copyPath));
   if(!row?.path)return;
   b.disabled=true;
   try{
    const result=image?await window.orbitAPI.invoke('locallink-copy-image',row.id):{ok:window.orbitAPI.writeClipboard(row.path)};
    if(result.superseded)return;
    if(!result.ok)throw Error(result.error||t('複製失敗','复制失败','Copy failed'));
    window.Toast.show('LocalLink',image?t('已複製圖片','已复制图片','Image copied'):t('已複製路徑','已复制路径','Path copied'),'success');
   }catch(e){window.Toast.show('LocalLink',e.message,'error');}
   finally{b.disabled=false;}
  });
  host.querySelectorAll('[data-preview]').forEach(e=>e.onclick=async()=>{const img=e.closest('article').querySelector('img');const src=await window.LocalSendPanel.previews.get(e.dataset.preview,()=>img.isConnected);if(src&&img.isConnected){img.src=src;img.hidden=!img.hidden;LinkMotion.transferPreview(img,e.dataset.preview);e.setAttribute('aria-expanded',String(!img.hidden));}else if(!src)host.querySelector('#ll-center-feedback').textContent=t('無法預覽此圖片','无法预览此图片','Preview unavailable');});
 }
};
const refreshTransferCenter=()=>{if(window.TransferCenter.timer)return;window.TransferCenter.timer=setTimeout(()=>{window.TransferCenter.timer=null;window.TransferCenter.badge();window.TransferCenter.rows();},200);};
window.orbitAPI.on('ll-sync-progress',d=>{
 if(!d.run)return;
 const runs=window.TransferCenter.folderRuns;
 const key=d.peerId+'/'+d.id+'/'+(d.remote?'remote':'local')+'/'+d.run;
 runs.set(key,d);
 if(runs.size>100)for(const [id,row] of runs){if(row.status)runs.delete(id);if(runs.size<=100)break}
 refreshTransferCenter();
});
window.orbitAPI.on('ll-queue-change',refreshTransferCenter);
window.orbitAPI.on('locallink-batch-progress',refreshTransferCenter);
window.orbitAPI.on('locallink-transfer-result',refreshTransferCenter);
window.orbitAPI.on('locallink-history-changed',change=>{
 if(change?.peerId)for(const options of Object.values(window.TransferCenter.options))options.offset=0;
 refreshTransferCenter();
});
window.addEventListener('locallink-language-change',()=>{const mode=window.store.getState().activeChatId?.split(':')[1];if(window.store.getState().activeChatId?.startsWith('locallink-view:'))window.TransferCenter.render(window.ChatPanel.container,mode);});
