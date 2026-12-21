window.LocalSendPanel = {
 cleanupMessage(incoming,name){
  const t=this.text;
  return (incoming?t('圖片已清理','图片已清理','Image cleared'):t('傳送快取已清理','发送缓存已清理','Sent image cache cleared'))+' · '+name;
 },
 iconMarkup:new Map(),
 conversationIcon(name){
  if(!this.iconMarkup.has(name)){
   const root=document.createElement('span'),placeholder=document.createElement('i');
   placeholder.dataset.lucide=name;
   placeholder.setAttribute('aria-hidden','true');
   root.append(placeholder);
   window.lucide.createIcons({root});
   this.iconMarkup.set(name,root.innerHTML);
  }
  return this.iconMarkup.get(name);
 },
 batchCaption(batch,total){
  return this.text('批次傳輸','批量传输','Batch transfer')+' · '+(batch?batch.finished+' / ':'')+total;
 },
 batchCounts(batch,incoming){
  if(!batch)return '';
  return ' · '+this.statusLabel(incoming?'received':'delivered')+' '+(batch.finished-batch.failed-batch.cancelled-(batch.paused||0))+
   (batch.paused?' · '+this.statusLabel('paused')+' '+batch.paused:'')+
   (batch.failed?' · '+this.statusLabel('failed')+' '+batch.failed:'')+
   (batch.cancelled?' · '+this.statusLabel('cancelled')+' '+batch.cancelled:'');
 },
 updateCollapsedBatch(host,batch){
  if(batch.finished===batch.total || this.expandedBatches.has(batch.id))return false;
  const timeline=host?.querySelector('.ll-timeline');
  if(timeline?.dataset.peerId!==batch.peerId || timeline.dataset.query || this.offsets.get(batch.peerId))return false;
  const card=timeline.querySelector('[data-show-batch="'+CSS.escape(batch.id)+'"]')?.closest('article');
  if(!card || Boolean(batch.failed)!==Boolean(card.querySelector('[data-failed-batch]')))return false;
  card.querySelector('[data-batch-caption]').textContent=this.batchCaption(batch,batch.total);
  card.querySelector('[data-batch-counts]').textContent=this.batchCounts(batch,card.classList.contains('ll-incoming'));
  return true;
 },
 batches:new Map(),
 expandedBatches:new Set(),
 cleaningImages:new Set(),
 imageCleanupErrors:new Map(),
 preparations:new Map(),
 droppedFiles:new Map(),
 skippedFolders:new Map(),
 updatePreparation(host, peerId){
  const row=host.querySelector('.ll-preparation');
  if(!row)return;
  const state=this.preparations.get(peerId);
  row.hidden=!state;
  if(!state)return;
  const t=this.text.bind(this);
  const scanning=state.phase==='scan';
  row.querySelector('span').textContent=state.name+' · '+(scanning
    ? t('正在掃描','正在扫描','Scanning')+' · '+state.count
    : t('正在打包','正在打包','Packing')+' · '+this.size(state.bytes)+' / '+this.size(state.total));
  const bar=row.querySelector('progress');
  if(scanning||!state.total)bar.removeAttribute('value');
  else {bar.max=state.total;bar.value=Math.min(state.bytes,state.total);}
  row.querySelector('button').onclick=()=>window.orbitAPI.invoke('locallink-cancel-preparation',peerId);
 },
 busy: new Set(),
 feedback: new Map(),
 setFeedback(peerId,message,temporary=false){
  const entry={message,temporary};
  this.feedback.set(peerId,entry);
  const update=entry=>{
   const timeline=window.ChatPanel.container?.querySelector('.ll-timeline');
   if(window.store.getState().activeChatId!==peerId||timeline?.dataset.peerId!==peerId)return;
   const notice=window.ChatPanel.container.querySelector('#localsend-feedback');
   const atEnd=timeline.scrollHeight-timeline.clientHeight-timeline.scrollTop<=3;
   notice.textContent=entry?.message||'';
   notice.classList.toggle('ll-feedback-neutral',Boolean(entry?.temporary));
   if(atEnd)timeline.scrollTop=timeline.scrollHeight;
  };
  update(entry);
  if(temporary)setTimeout(()=>{
   if(this.feedback.get(peerId)!==entry)return;
   this.feedback.delete(peerId);
   update();
  },3000);
 },
 queries:new Map(),
 offsets:new Map(),
 deferHidden(id){
  if(!document.hidden)return false;
  this.hiddenPeer=id;
  return true;
 },
 summaries:new WeakMap(),
 summarize(paths){
  if(paths[0]?.clipboardImage)return Promise.resolve({count:1,bytes:paths[0].clipboardImage.size});
  if(!this.summaries.has(paths))this.summaries.set(paths,window.orbitAPI.invoke('locallink-selection-summary',paths).catch(error=>({error:error.message})));
  return this.summaries.get(paths);
 },
 drafts:new Map(),
 previews:new window.PreviewCache(id=>window.orbitAPI.invoke('locallink-preview-transfer',id)),
 text(tw,cn,en){return window.I18n.locale==='en'?en:window.I18n.locale==='zh-Hans'?cn:tw;},
 statusLabel(status){
  const labels={paused:['已暫停','已暂停','Paused'],queued:['排隊中','排队中','Queued'],receiving:['接收中','接收中','Receiving'],verifying:['正在校驗','正在校验','Verifying'],confirming:['等待送達確認','等待送达确认','Awaiting delivery confirmation'],cancelled:['已取消','已取消','Cancelled'],preparing:['正在準備檔案','正在准备文件','Preparing file'],awaiting:['等待對方接收','等待对方接收','Awaiting acceptance'],transferring:['傳輸中','传输中','Transferring'],delivered:['已送達','已送达','Delivered'],received:['已接收','已接收','Received'],failed:['傳輸失敗','传输失败','Failed']};
  return this.text(...(labels[status]||['狀態未知','状态未知','Unknown status']));
 },
 errorLabel(error){
  const labels={
   'File size changed while preparing folder':['準備期間檔案大小已變更，請重新傳送資料夾','准备期间文件大小已更改，请重新发送文件夹','A file changed size. Send the folder again.'],
   'Queued file changed or device identity unavailable':['排隊檔案已變更或裝置身分無法驗證，請重新選取','排队文件已变更或设备身份无法验证，请重新选择','Queued file changed or device identity unavailable. Select files again.'],
   'Paused by sender':['傳送端已暫停','发送端已暂停','Paused by sender'],
   'Device is no longer nearby':['裝置已離線，請重新搜尋','设备已离线，请重新搜索','Device is offline. Discover it again.'],
   'Device identity changed':['裝置身分已變更，請重新連接','设备身份已改变，请重新连接','Device identity changed. Connect to the device again.'],
   'Device certificate changed; rediscover the device':['裝置憑證已變更，請重新連接','设备证书已更改，请重新连接','Device certificate changed. Connect to the device again.'],
   'Cache cleanup in progress':['檔案正在清理，請重新選取','文件正在清理，请重新选择','File cleanup is in progress. Select the file again.'],
   'Only empty folders selected':['所選資料夾僅含空目錄，沒有可傳送的檔案','所选文件夹仅含空目录，没有可发送的文件','The selected folders contain no files to send'],
   'File list too large':['檔案清單過大，請按子資料夾分批傳送','文件清单过大，请按子目录分批发送','File list too large. Send subfolders separately.'],
   'Transfer interrupted':['上次傳輸已中斷，可重新傳送','上次传输已中断，可重新发送','Transfer was interrupted. You can retry.'],
   'Transfer timed out':['連線逾時，請檢查對方裝置','连接超时，请检查对方设备','Connection timed out. Check the other device.'],
   'Not enough space for temporary ZIP':['暫存 ZIP 的磁碟空間不足','临时 ZIP 所在磁盘空间不足','Not enough disk space for the temporary ZIP'],
   'Not enough disk space':['接收磁碟空間不足','接收磁盘空间不足','Not enough disk space'],
   'File integrity check failed':['檔案校驗失敗，請重試','文件校验失败，请重试','File integrity check failed. Retry the transfer.'],
   'Receiver did not accept this file':['對方未接收此檔案','对方未接收此文件','The receiver did not accept this file'],
   'File selection exceeds transfer limit or has an unsupported name':['檔案大小無效或名稱不受支援','文件大小无效或名称不受支持','Invalid file size or unsupported name'],
   'Enter an IP address with an optional port':['請輸入 IP 位址，可附加連接埠','请输入 IP 地址，可附加端口','Enter an IP address with an optional port']
  };
  if(error?.includes('HTTP 401'))return this.text('對方需要 PIN，按重試輸入','对方需要 PIN，按重试输入','The receiver requires a PIN. Choose Retry.');
  if(error?.includes('HTTP 403')||error==='Receiver declined the transfer')return this.text('對方已拒絕接收','对方已拒绝接收','The receiver declined the transfer');
  if(error?.includes('HTTP 507'))return this.text(...labels['Not enough disk space']);
  if(error?.includes('HTTP 409'))return this.text('對方正在處理其他傳輸','对方正在处理其他传输','The receiver is busy');
  return labels[error]?this.text(...labels[error]):error;
 },
 size(bytes){if(!Number.isFinite(bytes))return '';const units=['B','KB','MB','GB'];let u=0;while(bytes>=1000&&u<3){bytes/=1000;u++;}return (u?bytes.toFixed(1):bytes)+' '+units[u];},
 browsers:new Map(),
 searchPositions:new Map(),
 progressMetrics(record){
  const size=Number(record.size)||0, bytes=Math.max(0,Math.min(Number(record.bytes)||0,size));
  const rate=Number(record.rate);
  const percent=size?Math.floor(bytes*100/size):0;
  const seconds=rate>0?Math.ceil((size-bytes)/rate):0;
  const eta=seconds>0&&seconds<3600?this.text('剩餘 ','剩余 ','')+(seconds<60?seconds+'s':Math.ceil(seconds/60)+' min')+this.text('','',' left'):'';
  return [record.resumedBytes?this.text('已續傳','已续传','Resumed'):'',this.size(bytes)+' / '+this.size(size),rate>0?this.size(rate)+'/s':'',eta,size?percent+'%':''].filter(Boolean).join(' · ');
 },

 askPin(){
  const t=this.text.bind(this);
  return new Promise(resolve=>{
   const dialog=document.createElement('dialog');dialog.className='ll-connect-dialog';let pin=null;
   dialog.innerHTML=`<form><button type="button" class="ll-dialog-close" aria-label="${t('關閉','关闭','Close')}">×</button><h2>${t('輸入對方的 PIN','输入对方的 PIN','Enter the receiver’s PIN')}</h2><input type="password" inputmode="numeric" maxlength="32" aria-label="PIN" required autocomplete="off"><button class="ll-send">${t('重試','重试','Retry')}</button></form>`;
   dialog.querySelector('form').onsubmit=e=>{e.preventDefault();pin=dialog.querySelector('input').value;dialog.close();};
   dialog.querySelector('.ll-dialog-close').onclick=()=>dialog.close();dialog.onclose=()=>{dialog.remove();resolve(pin);};
   document.body.appendChild(dialog);dialog.showModal();dialog.querySelector('input[type=search],input').focus();
  });
 },
 browserLabel(){return this.text('瀏覽器互傳','浏览器互传','Browser sharing');},
 stageExplorer(peerId,paths){
    const t=this.text.bind(this);
    const previous=this.droppedFiles.get(peerId)||[];
    if(previous.some(f=>f.clipboardImage)){
     window.Toast?.show('LocalLink',t('請先處理剪貼簿圖片','请先处理剪贴板图片','Finish the clipboard image first'),'info');return;
    }
    this.droppedFiles.set(peerId,[...new Set([...previous,...paths])]);
    const current=window.store.getState().activeChatId;
    window.store.setState({activeTab:'dms',activeView:'friends',activeChatId:peerId});
    if(current===peerId)this.render(window.store.getState().friends.find(p=>p.userId===peerId),window.ChatPanel.container);
    return;
 },
 forwardFile(record,paths){
  const t=this.text.bind(this);
  const modal=document.createElement('dialog');
  modal.className='ll-history-dialog ll-forward-dialog';
  const devices=window.LocalLinkDevices;
  modal.setAttribute('aria-labelledby','ll-forward-heading');
  modal.innerHTML='<h2 id="ll-forward-heading"></h2><div class="ll-forward-source"><strong></strong><span></span></div>'+
   '<label class="ll-forward-search">'+this.conversationIcon('search')+'<input type="search" autofocus></label>'+
   '<div class="ll-forward-list" role="radiogroup"></div><footer><button type="button"></button><button type="button"></button></footer>';
  modal.querySelector('h2').textContent=paths?t('選擇接收裝置','选择接收设备','Choose recipient'):t('轉發','转发','Forward');
  const file=modal.querySelector('strong');
  file.textContent=record.kind==='text'?(record.text||'').slice(0,120):record.name;file.title=file.textContent;
  modal.querySelector('.ll-forward-source span').textContent=paths?String(paths.length)+t(' 個項目',' 个项目',' items'):this.size(record.size);
  if(paths)modal.appendSelection=more=>{
   paths=[...new Set([...paths,...more])];
   modal.querySelector('.ll-forward-source span').textContent=String(paths.length)+t(' 個項目',' 个项目',' items');
  };
  const search=modal.querySelector('input'),list=modal.querySelector('.ll-forward-list');
  search.placeholder=t('搜尋裝置名稱或 IP','搜索设备名称或 IP','Search by device name or IP');
  search.setAttribute('aria-label',search.placeholder);
  list.setAttribute('aria-labelledby','ll-forward-heading');
  const [close,forward]=modal.querySelectorAll('footer button');
  forward.textContent=paths?t('下一步','下一步','Next'):t('轉發','转发','Forward');forward.disabled=true;forward.dataset.forward=record.id;
  let selected='',entries=[];
  const render=()=>{
   const q=search.value.trim().toLowerCase();
   const visible=entries.filter(entry=>entry.match.includes(q));
   if(!visible.some(entry=>entry.id===selected))selected='';
   forward.disabled=!selected;
   const focus=list.contains(document.activeElement);
   const rows=document.createDocumentFragment();
   for(const {id,name,ip,icon} of visible){
    const row=document.createElement('label');
    row.innerHTML=this.conversationIcon(icon)+'<span><strong></strong><small></small></span><input type="radio" name="forward-device" class="ll-device-check">';
    row.querySelector('strong').textContent=name;
    row.querySelector('small').textContent=ip;
    const radio=row.querySelector('input');
    radio.value=id;radio.checked=id===selected;
    radio.onchange=()=>{selected=id;forward.disabled=false;};
    rows.append(row);
   }
   if(!visible.length){
    const empty=document.createElement('p');empty.setAttribute('role','status');
    empty.textContent=entries.length?t('沒有符合的裝置','没有匹配的设备','No matching devices'):t('沒有可用裝置','没有可用设备','No available devices');
    rows.append(empty);
   }
   list.replaceChildren(rows);
   if(focus)(list.querySelector(':checked')||search).focus({preventScroll:true});
  };
  const refresh=()=>{
   const order=window.orbitAPI.dbGetSetting(devices.key('favorite-order'),[]);
   const rank=new Map(order.map((id,index)=>[id,index]));
   const priority=p=>devices.isFavorite(p)?(rank.get(p.userId)??rank.size):Infinity;
   entries=window.store.getState().friends.filter(p=>p.userId.startsWith('localsend:')&&(devices.isNearby(p)||p.manualEndpoint||(paths&&/^localsend:[0-9a-f]{64}$/.test(p.userId)))).sort((a,b)=>priority(a)-priority(b)).map(p=>{
    const name=devices.name(p),ip=paths&&!devices.isNearby(p)&&!p.manualEndpoint?t('離線 · 上線後傳送','离线 · 上线后发送','Offline · queue for later'):p.ip||'';
    return {id:p.userId,name,ip,icon:devices.icon(p),match:[name,p.username,ip].join(' ').toLowerCase()};
   });
   if(!paths)entries.unshift({id:'favorites',name:t('我的收藏','我的收藏','My Favorites'),ip:t('儲存在本機','保存在本机','Save locally'),icon:'gallery-vertical-end',match:'我的收藏 my favorites'});
   render();
  };
  search.oninput=render;
  refresh();
  forward.onclick=async()=>{
   const peerId=selected;
   if(!peerId)return;
   modal.close();
   if(paths)return this.stageExplorer(peerId,paths);
   if(peerId==='favorites')return window.Favorites.transfer(record);
   try{
    const result=await window.orbitAPI.invoke('locallink-forward-file',{id:record.id,peerId});
    if(!result.ok||result.remaining?.length)throw Error(this.errorLabel(result.error||'Transfer incomplete'));
    window.Toast?.show('LocalLink',t('已轉發','已转发','Forwarded'),'success');
   }catch(error){window.Toast?.show('LocalLink',error.message,'error');}
  };
  close.textContent=t('取消','取消','Cancel');close.onclick=()=>modal.close();
  document.body.append(modal);
  const unsubscribe=window.store.subscribe((state,change)=>{if(change?.friends)refresh();});
  modal.onclose=()=>{unsubscribe();modal.remove();};
  modal.showModal();
 },
 async temporaryLink(record){
  const t=this.text.bind(this),modal=document.createElement('dialog');
  modal.className='ll-history-dialog ll-forward-dialog ll-temp-link';
  modal.innerHTML='<h2></h2><strong></strong><section></section><p role="status"></p><footer></footer>';
  modal.querySelector('h2').textContent=t('臨時分享連結','临时分享链接','Temporary link');
  modal.querySelector('strong').textContent=record.name;
  const body=modal.querySelector('section'),foot=modal.querySelector('footer'),message=modal.querySelector('p');
  const call=(action,opts)=>window.orbitAPI.invoke('ll-temp-link',{action,id:record.id,...opts});
  function button(text,run){
   const b=document.createElement('button');b.textContent=text;foot.append(b);
   b.onclick=async()=>{b.disabled=true;try{await run();}catch(e){message.textContent=e.message;}finally{b.disabled=false;}};
   return b;
  }
  function field(label,values){
   const row=document.createElement('label'),input=document.createElement(values?'select':'input');
   row.append(label,input);body.append(row);
   if(values)for(const [value,text] of values)input.add(new Option(text,value));
   else input.type='checkbox';
   return input;
  }
  function show(link){
   body.replaceChildren();foot.replaceChildren();
   const qr=window.qrcode(0,'M');qr.addData(link.url);qr.make();
   const img=new Image();img.src=qr.createDataURL(5);img.alt='QR';
   const url=document.createElement('p');url.textContent=link.url;
   body.append(img,url);
   const describe=link=>(link.code?'PIN '+link.code+' · ':'')+t('剩餘','剩余','Remaining')+' '+link.remaining+' · '+t('到期','到期','Expires')+' '+new Date(link.expires).toLocaleString();
   message.textContent=describe(link);
   const timer=setInterval(async()=>{
    try{
     const {link:current}=await call('state');
     if(!modal.open)return;
     if(current?.url===link.url){message.textContent=describe(current);return;}
     clearInterval(timer);
     body.replaceChildren();foot.replaceChildren();
     message.textContent=t('此連結已失效','此链接已失效','Link expired or used');
     button(t('關閉','关闭','Close'),()=>modal.close());
    }catch{clearInterval(timer);}
   },2000);
   modal.addEventListener('close',()=>clearInterval(timer),{once:true});
   button(t('停止分享','停止分享','Revoke'),async()=>{await call('stop');modal.close();});
   button(t('關閉','关闭','Close'),()=>modal.close());
   button(t('複製連結','复制链接','Copy link'),()=>{
    const ok=window.orbitAPI.writeClipboard(link.url);
    window.Toast?.show('LocalLink',ok?t('連結已複製','链接已复制','Link copied'):t('複製失敗','复制失败','Copy failed'),ok?'success':'error');
   });
  }
  document.body.append(modal);modal.showModal();
  modal.onclose=()=>modal.remove();
  try{
   const {addresses,tls,link}=await call('state');
   if(link)return show(link);
   const address=field(t('網路','网络','Network'),addresses.map(a=>[a.address,a.address]));
   const minutes=field(t('有效期','有效期','Lifetime'),[[5,'5 min'],[15,'15 min'],[60,'1 h'],[1440,'24 h']]);minutes.value='15';
   const limit=field(t('下載次數','下载次数','Downloads'),[1,3,10].map(n=>[n,n]));
   const pin=field(t('六位存取碼','六位访问码','Require PIN'));pin.checked=true;
   const allow=tls?null:field(t('允許未加密 HTTP','允许未加密 HTTP','Allow unencrypted HTTP'));
   message.textContent=t('僅限可信任區域網路，開始下載即計次。','仅限可信局域网，开始下载即计次。','Trusted LAN only. Each download start counts.');
   button(t('取消','取消','Cancel'),()=>modal.close());
   const create=button(t('產生連結','生成链接','Create link'),async()=>{
    const result=await call('create',{address:address.value,minutes:+minutes.value,limit:+limit.value,pin:pin.checked,allowHttp:!!allow?.checked});
    if(result.link)show(result.link);
   });
   const sync=()=>{create.disabled=!address.value||!!(allow&&!allow.checked);};
   if(allow)allow.onchange=sync;
   sync();
  }catch(e){message.textContent=e.message;button(t('關閉','关闭','Close'),()=>modal.close());}
 },
 showFileMenu(row,record,x,y){
  const t=this.text.bind(this);
  document.querySelector('.ll-file-menu')?.remove();
  const menu=document.createElement('div');
  menu.popover='auto';
  menu.className='ll-file-menu';
  menu.setAttribute('aria-label',record.name);
  const item=(label,icon,action)=>{
   const button=document.createElement('button');
   button.innerHTML=this.conversationIcon(icon);
   button.append(label);
   button.onclick=()=>{menu.hidePopover();action();};
   menu.append(button);
   return button;
  };
  item(t('轉發','转发','Forward'),'forward',()=>this.forwardFile(record)).dataset.forwardMenu=record.id;
  item(window.Favorites.label(),'gallery-vertical-end',()=>window.Favorites.transfer(record));
  const copy=(label,action,icon='copy')=>item(label,icon,async()=>{
   let ok=false;
   try{ok=await action();}catch{}
   window.Toast?.show('LocalLink',ok?t('已複製','已复制','Copied'):t('複製失敗','复制失败','Copy failed'),ok?'success':'error');
  });
  const api=window.orbitAPI;
  if(record.kind==='text'){
   copy(t('複製文字','复制文字','Copy text'),()=>api.writeClipboard(record.text)).classList.add('group-start');
  }else{
   if(/\.(png|jpe?g|webp|gif)$/i.test(record.name))
    copy(t('複製圖片','复制图片','Copy image'),async()=> (await api.invoke('locallink-copy-image',record.id)).ok,'image');
   if(api.platform==='win32')copy(t('複製檔案','复制文件','Copy file'),async()=> (await api.invoke('locallink-copy-file',record.id)).ok);
   copy(t('複製路徑','复制路径','Copy path'),()=>api.writeClipboard(record.path),'link').dataset.copyPath=record.id;
   menu.children[2].classList.add('group-start');
   if(record.integrity?.digest)copy(t('複製校驗值','复制校验值','Copy checksum')+' · '+record.integrity.algorithm,()=>api.writeClipboard(record.integrity.digest),'shield-check');
   const open=async folder=>{
    const result=await api.invoke('locallink-open-transfer',{id:record.id,folder});
    if(!result.ok)window.Toast?.show('LocalLink',this.errorLabel(result.error),'error');
   };
   item(t('開啟','打开','Open'),'file',()=>open(false)).classList.add('group-start');
   item(t('開啟資料夾','打开文件夹','Show in folder'),'folder-open',()=>open(true));
   item(t('臨時分享連結','临时分享链接','Temporary link'),'link',()=>this.temporaryLink(record)).dataset.tempLink=record.id;
  }
  if(row.openGrant&&window.orbitAPI.dbGetSetting('agent.enabled',false)){
   item(t('MCP 授權','MCP 授权','MCP access'),'shield',row.openGrant);
  }
  this.presentMenu(menu,x,y,row.closest('dialog')||document.body);
 },
 presentMenu(menu,x,y,parent=document.body){
  menu.setAttribute('role','menu');
  menu.querySelectorAll('button').forEach(el=>el.setAttribute('role','menuitem'));
  menu.onkeydown=e=>{
   if(e.key==='Tab'){menu.hidePopover();return;}
   if(!['ArrowUp','ArrowDown','Home','End'].includes(e.key))return;
   e.preventDefault();e.stopPropagation();
   const first=menu.firstElementChild,last=menu.lastElementChild;
   (e.key==='ArrowUp'?e.target.previousElementSibling||last:e.key==='ArrowDown'?e.target.nextElementSibling||first:e.key==='Home'?first:last).focus();
  };
  menu.ontoggle=()=>{if(!menu.matches(':popover-open'))menu.remove();};
  // Keep the popover inside the active modal when opened from history.
  parent.append(menu);
  menu.showPopover();
  menu.style.left=Math.max(6,Math.min(x,innerWidth-menu.offsetWidth-6))+'px';
  menu.style.top=Math.max(6,Math.min(y,innerHeight-menu.offsetHeight-6))+'px';
  menu.firstElementChild.focus({preventScroll:true});
 },
 bindFileActions(container,records){
  for(const row of container.querySelectorAll('.ll-history-row,.ll-transfer[data-transfer-id]')){
   const record=records.get(row.dataset.transferId||row.dataset.historyId);
   if(!record||(!record.path&&record.kind!=='text')||!['received','delivered'].includes(record.status))continue;
   const target=row.querySelector('.ll-bubble')||row;
   target.oncontextmenu=event=>{
    const selection=window.getSelection();
    if(selection?.toString()&&target.contains(selection.anchorNode))return;
    event.preventDefault();event.stopPropagation();
    this.showFileMenu(row,record,event.clientX,event.clientY);
   };
   target.onkeydown=event=>{
    if(event.key!=='ContextMenu'&&!(event.shiftKey&&event.key==='F10'))return;
    event.preventDefault();event.stopPropagation();
    const rect=event.target.getBoundingClientRect();
    this.showFileMenu(row,record,rect.left,rect.bottom);
   };
   if(record.kind==='text')continue;
   const handle=row.querySelector('.ll-file-main,[data-history-peer]');
   if(handle){
    handle.draggable=true;
    handle.ondragstart=event=>{
     event.preventDefault();event.stopPropagation();
     window.orbitAPI.send('locallink-drag-file',record.id);
    };
   }
  }
 },
 history(initialPeer, batchId){
  if(document.getElementById('ll-history-dialog'))return;
  const t=this.text.bind(this),esc=window.Sanitize.escapeHtml;
  const dialog=document.createElement('dialog');dialog.id='ll-history-dialog';dialog.className='ll-history-dialog';
  dialog.innerHTML=`<button class="ll-dialog-close" aria-label="${t('關閉','关闭','Close')}">×</button><h2>${t('傳輸記錄','传输记录','Transfer history')}</h2><div class="ll-history-filters"><input type="search" placeholder="${t('搜尋檔名','搜索文件名','Search file names')}" aria-label="${t('搜尋檔名','搜索文件名','Search file names')}"><select aria-label="${t('方向','方向','Direction')}"><option value="">${t('全部','全部','All')}</option><option value="incoming">${t('接收','接收','Received')}</option><option value="outgoing">${t('傳送','发送','Sent')}</option></select></div><div class="ll-history-rows"></div><button id="ll-history-newer">${t('上一頁','上一页','Previous page')}</button><button id="ll-history-more">${t('載入更多','加载更多','Load more')}</button>`;
  const filters=document.createElement('div');filters.className='ll-history-filters';filters.innerHTML=`<select id="ll-history-status" aria-label="${t('狀態','状态','Status')}"><option value="">${t('所有狀態','所有状态','All statuses')}</option>${['received','delivered','failed','cancelled'].map(s=>'<option value="'+s+'">'+this.statusLabel(s)+'</option>').join('')}</select><select id="ll-history-kind" aria-label="${t('檔案類型','文件类型','File type')}"><option value="">${t('所有類型','所有类型','All types')}</option><option value="image">${t('圖片','图片','Images')}</option><option value="text">${t('文字','文字','Text')}</option><option value="archive">ZIP / 7z / RAR</option></select><label class="ll-history-date">${t('開始日期','开始日期','From date')}<input id="ll-history-from" type="date" aria-label="${t('開始日期','开始日期','From date')}"></label><label class="ll-history-date">${t('結束日期','结束日期','To date')}<input id="ll-history-to" type="date" aria-label="${t('結束日期','结束日期','To date')}"></label>`;
  const device=document.createElement('select');device.id='ll-history-device';device.setAttribute('aria-label',t('裝置','设备','Device'));device.innerHTML='<option value="">'+t('所有裝置','所有设备','All devices')+'</option>'+window.store.getState().friends.filter(p=>p.userId.startsWith('localsend:')).map(p=>'<option value="'+esc(p.userId)+'">'+esc(window.LocalLinkDevices.name(p))+'</option>').join('');device.add(new Option(this.browserLabel(),'web:browser'));if(initialPeer)device.value=initialPeer;filters.appendChild(device);
  dialog.querySelector('.ll-history-rows').before(filters);
  const cleanup=document.createElement('button');cleanup.disabled=true;cleanup.className='ll-load-more';cleanup.textContent=t('清理選中的檔案','清理选中的文件','Clean up selected files');dialog.querySelector('.ll-history-rows').after(cleanup);
  cleanup.onclick=async()=>{const ids=[...dialog.querySelectorAll('[data-cleanup-id]:checked')].map(input=>input.dataset.cleanupId);if(!ids.length)return;const result=await window.orbitAPI.invoke('locallink-storage-cleanup',ids);if(result.error)window.Toast?.show('LocalLink',result.error,'error');render();};
  if(batchId){dialog.querySelector('#ll-history-status').value='failed';device.disabled=true;}
  const limit=100;let offset=0;
  const render=()=>{
   const peers=new Map(window.store.getState().friends.map(peer=>[peer.userId,peer]));
   const rows=window.orbitAPI.sendSync('locallink-list-transfers',{batchId,peerId:dialog.querySelector('#ll-history-device').value||undefined,query:dialog.querySelector('input').value,direction:dialog.querySelector('select').value,status:dialog.querySelector('#ll-history-status').value,kind:dialog.querySelector('#ll-history-kind').value,from:dialog.querySelector('#ll-history-from').value?new Date(dialog.querySelector('#ll-history-from').value+'T00:00:00').getTime():undefined,to:dialog.querySelector('#ll-history-to').value?new Date(dialog.querySelector('#ll-history-to').value+'T23:59:59.999').getTime()+1:undefined,limit,offset});
   dialog.querySelector('.ll-history-rows').innerHTML=rows.map(r=>{
    const peer=peers.get(r.peerId);
    return '<div class="ll-history-row" data-history-id="'+esc(r.id)+'">'+(r.direction==='incoming'&&r.status==='received'&&r.path?'<input type="checkbox" data-cleanup-id="'+esc(r.id)+'" aria-label="'+esc(t('選取 ','选择 ','Select ')+r.name)+'">':'')+'<button data-history-peer="'+esc(r.peerId)+'"><strong>'+esc(r.name)+'</strong><span>'+esc(r.peerId==='web:browser'?this.browserLabel():peer?window.LocalLinkDevices.name(peer):r.peerId)+' · '+esc(this.statusLabel(r.status)+(r.routeLabel?' · '+r.routeLabel:''))+' · '+new Date(r.startedAt||r.time).toLocaleString()+'</span></button>'+(['delivered','received','failed','cancelled'].includes(r.status)?'<button data-remove-record="'+esc(r.id)+'">'+t('移除記錄','移除记录','Remove record')+'</button>':'')+(r.direction==='incoming'&&r.status==='received'&&r.path?'<button data-trash-file="'+esc(r.id)+'">'+t('清理檔案','清理文件','Clean up file')+'</button>':'')+'</div>';
   }).join('')||'<p>'+t('沒有符合的記錄','没有匹配的记录','No matching records')+'</p>';
   this.bindFileActions(dialog,new Map(rows.map(row=>[row.id,row])));
   cleanup.disabled=true;
   dialog.querySelectorAll('[data-cleanup-id]').forEach(input=>input.onchange=()=>{cleanup.disabled=!dialog.querySelector('[data-cleanup-id]:checked');});
   dialog.querySelector('#ll-history-newer').hidden=offset===0;
   dialog.querySelector('#ll-history-more').hidden=rows.length<limit;
   dialog.querySelectorAll('[data-history-peer]').forEach(button=>button.onclick=()=>{const id=button.dataset.historyPeer;if(id==='web:browser'){device.value=id;offset=0;render();window.LocalLinkSelect.enhance(dialog);return;}dialog.close();if(!window.store.getState().friends.some(p=>p.userId===id))window.store.addOrUpdatePeer({userId:id,username:id.slice(0,24),usertag:'LocalSend',status:'offline'});window.store.setState({activeChatId:id});});
   dialog.querySelectorAll('[data-trash-file]').forEach(button=>button.onclick=async()=>{const result=await window.orbitAPI.invoke('locallink-storage-cleanup',[button.dataset.trashFile]);if(result.error)window.Toast?.show('LocalLink',result.error,'error');render();});
   dialog.querySelectorAll('[data-remove-record]').forEach(button=>button.onclick=async()=>{await window.orbitAPI.invoke('locallink-delete-record',button.dataset.removeRecord);render();});
  };
  dialog.querySelector('.ll-dialog-close').onclick=()=>dialog.close();
  dialog.querySelector('input[type=search]').oninput=()=>{offset=0;render();};dialog.querySelector('select').onchange=()=>{offset=0;render();};
  filters.querySelectorAll('select,input').forEach(input=>input.onchange=()=>{offset=0;render();});
  dialog.querySelector('#ll-history-newer').onclick=()=>{offset=Math.max(0,offset-limit);render();};
  dialog.querySelector('#ll-history-more').onclick=()=>{offset+=100;render();};
  dialog.onclose=()=>{window.LocalLinkSelect.close();dialog.remove();};
  document.body.appendChild(dialog);render();window.LocalLinkSelect.enhance(dialog);dialog.showModal();dialog.querySelector('input[type=search],input').focus();
 },
 skippedFiles(count){
  return count ? this.text('未加入的項目','未加入的项目','Items skipped')+' · '+count+' ('+this.text('重複、非一般檔案或已達上限','重复、非普通文件或已达上限','duplicates, unavailable files or limit reached')+')' : '';
 },
 bindFileDrop(surface,canDrop,onFiles){
  surface.ondragover=event=>{
   if(!event.dataTransfer.types.includes('Files'))return;
   event.preventDefault();event.stopPropagation();
   const enabled=canDrop();
   event.dataTransfer.dropEffect=enabled?'copy':'none';
   surface.classList.toggle('ll-drop-ready',enabled);
  };
  surface.ondragleave=event=>{
   if(!surface.contains(event.relatedTarget))surface.classList.remove('ll-drop-ready');
  };
  surface.ondrop=event=>{
   if(!event.dataTransfer.types.includes('Files'))return;
   event.preventDefault();event.stopPropagation();surface.classList.remove('ll-drop-ready');
   if(canDrop())onFiles([...event.dataTransfer.files].map(file=>window.orbitAPI.getPathForFile(file)).filter(Boolean));
  };
 },
 render(peer,host){
  const t=this.text.bind(this), esc=window.Sanitize.escapeHtml;
  const old=host.querySelector('.ll-timeline');
  const hadDraft=old?.dataset.peerId===peer.userId&&!!host.querySelector('.ll-draft-row');
  const same=old?.dataset.peerId===peer.userId;
  const top=old?.scrollTop||0;
  const gap=same?Math.max(0,old.scrollHeight-old.clientHeight-top):0;
  const nearEnd=gap<=2||(top>0&&gap<=Math.min(180,old.clientHeight*.3));
  const activeElement=document.activeElement;
  const focused=host.contains(activeElement)?activeElement.id:null;
  const selection=focused&&activeElement.selectionStart;
  const nearby=window.LocalLinkDevices.isNearby(peer), busy=this.busy.has(peer.userId);
  const canSend=nearby||peer.manualEndpoint===true;
  const queueable=!canSend&&/^localsend:[0-9a-f]{64}$/.test(peer.userId);
  const name=window.LocalLinkDevices.name(peer);
  const query=this.queries.get(peer.userId)||'',limit=100,offset=this.offsets.get(peer.userId)||0;
  const browser=window.ConversationBrowser;
  if(!this.browsers.has(peer.userId))this.browsers.set(peer.userId,{mode:'',kind:'',day:'',month:browser.dayKey(new Date()).slice(0,7)});
  const browse=this.browsers.get(peer.userId);
  const filter={peerId:peer.userId,query,conversation:true,chatKind:browse.kind,...browser.bounds(browse.day)};
  const filterKey=browse.kind||browse.day?JSON.stringify([query,browse.kind,browse.day]):query;
  const records=window.orbitAPI.sendSync('locallink-list-transfers',{...filter,limit,offset}).reverse();
  const latest=offset?window.orbitAPI.sendSync('locallink-list-transfers',{...filter,limit:1})[0]:records.at(-1);
  const latestId=String(latest?.id||'');
  const changed=same&&old.dataset.query===filterKey&&latestId&&old.dataset.latest!==latestId;
  const appended=changed&&(!old.dataset.latest||recordsByIdIncludesPrevious());
  function recordsByIdIncludesPrevious(){return records.slice(0,-1).some(r=>r.id===old.dataset.latest)}
  const incoming=changed&&(latest.direction==='incoming'||latest.status==='received');
  if(incoming&&offset){
   this.offsets.delete(peer.userId);
   this.render(peer,host);return;
  }
  const follow=!same||old.dataset.query!==filterKey||incoming||(!offset&&(gap<=2||(changed&&nearEnd)));
  const pendingSent=!follow&&same&&(changed||old.dataset.pendingSent==='true')&&old.dataset.query===filterKey;
  const icon=type=>this.conversationIcon(type);
  const locale=window.I18n.locale==='en'?'en':window.I18n.locale==='zh-Hans'?'zh-CN':'zh-TW';
  const dayFormat=new Intl.DateTimeFormat(locale,{year:'numeric',month:'long',day:'numeric'});
  const timeFormat=new Intl.DateTimeFormat(locale,{hour:'2-digit',minute:'2-digit',hour12:false});
  const recordsById=new Map(records.map(record=>[record.id,record]));
  let lastDate='', feed='';
  const previousCards=same?old._fileCards:null;
  let finishes=0;
  const fileCards=new Map();
  const fileMarkup=new Map();
  function addFileCard(id,html){
   fileMarkup.set(id,html);
   const existing=previousCards?.get(id);
   if(existing && existing._markup===html){
    fileCards.set(id,existing);
    feed+='<template data-reuse="'+esc(id)+'"></template>';
   }else feed+=html;
  }
  const visibleBatches=new Set();
  const folders=new Map();
  const folderKey=r=>JSON.stringify([r.batchId,r.name.split('/')[0]]);
  if(!query)for(const row of records){
   if(!row.batchId||!row.name?.includes('/')||row.kind==='text')continue;
   const key=folderKey(row);
   if(!folders.has(key))folders.set(key,[]);
   folders.get(key).push(row);
  }
  for(const r of records){
   const date=new Date(r.startedAt||r.time), day=dayFormat.format(date);
   if(day!==lastDate){feed+='<div class="ll-date"><span>'+esc(day)+'</span></div>';lastDate=day;}
   const incoming=r.direction==='incoming'||r.status==='received';
   const group=!filterKey&&r.name?.includes('/')&&folders.get(folderKey(r));
   if(group){
    const key=folderKey(r),expanded=this.expandedBatches.has(key);
    if(!visibleBatches.has(key)){
     visibleBatches.add(key);
     const ready=group.filter(x=>['received','delivered'].includes(x.status));
     const title=r.name.split('/')[0];
     const total=group.reduce((sum,x)=>sum+(x.size||0),0);
     const stats=r.batchCount>limit?window.orbitAPI.sendSync('locallink-folder-summary',{batchId:r.batchId,root:title}):null;
     const file=stats?.file||ready.find(x=>x.path)?.id;
     const pageLabel=stats?.total>group.length?' · '+t('本頁','本页','On page')+' '+group.length:'';
     feed+='<article class="ll-transfer '+(incoming?'ll-incoming':'ll-outgoing')+'"><div class="ll-bubble"><div class="ll-file-main"><span class="ll-file-icon">'+icon('folder')+'</span><div class="ll-file-copy"><strong>'+esc(title)+'</strong><span>'+(stats?.ready??ready.length)+' / '+(stats?.total??group.length)+' '+t('個檔案','个文件','files')+' · '+this.size(stats?.bytes??total)+pageLabel+'</span></div></div>'+
      '<div class="ll-file-actions">'+(file?'<button data-root="'+esc(file)+'">'+icon('folder-open')+t('開啟資料夾','打开文件夹','Open folder')+'</button>':'')+
      '<button data-show-batch="'+esc(key)+'" aria-expanded="'+expanded+'">'+icon(expanded?'chevron-up':'chevron-down')+(expanded?t('收合','收起','Collapse'):t('展開','展开','Expand'))+'</button></div></div></article>';
    }
    if(!expanded&&!['failed','cancelled','transferring','receiving'].includes(r.status))continue;
   }else if(r.batchCount>8 && !filterKey){
    if(!visibleBatches.has(r.batchId)){
     visibleBatches.add(r.batchId);
     const batch=this.batches.get(r.batchId)||window.orbitAPI.sendSync('locallink-batch-summary',r.batchId);
     feed+='<article class="ll-transfer '+(incoming?'ll-incoming':'ll-outgoing')+'"><div class="ll-bubble"><strong data-batch-caption>'+this.batchCaption(batch,batch?.total??r.batchCount)+'</strong><span data-batch-counts>'+this.batchCounts(batch,incoming)+'</span>'+
      '<div class="ll-file-actions"><button data-show-batch="'+esc(r.batchId)+'" aria-expanded="'+this.expandedBatches.has(r.batchId)+'">'+icon('files')+t('檔案明細','文件明细','File details')+'</button>'+
       (batch?.failed?'<button data-failed-batch="'+esc(r.batchId)+'">'+icon('circle-alert')+t('查看失敗項目','查看失败项目','View failed files')+'</button>':'')+'</div></div></article>';
    }
    if(!this.expandedBatches.has(r.batchId))continue;
   }
   const done=['delivered','received'].includes(r.status), failed=r.status==='failed';
   const active=['queued','preparing','awaiting','transferring','receiving','verifying','confirming'].includes(r.status);
   const progress=Number.isFinite(r.bytes)&&['transferring','receiving','confirming','verifying'].includes(r.status);
   const ext=(r.name.split('.').pop()||'').toLowerCase();
   const appIcons={exe:'app-window',msi:'package',apk:'smartphone',dmg:'hard-drive',pkg:'package',deb:'package',appimage:'package'};
   const fileIcon=Object.hasOwn(appIcons,ext)?appIcons[ext]:['png','jpg','jpeg','webp','gif'].includes(ext)?'file-image':['mp4','mov','mkv'].includes(ext)?'file-video':['zip','7z','rar'].includes(ext)?'file-archive':'file-text';
   const imageCard=fileIcon==='file-image'&&r.kind!=='text';
   if(done&&imageCard&&r.fileRemoved&&!r.path){
    addFileCard(r.id,'<article class="ll-transfer '+(incoming?'ll-incoming':'ll-outgoing')+'" data-transfer-id="'+esc(r.id)+'" data-status="'+esc(r.status)+'"><p class="ll-cleanup-result" role="status">'+esc(this.cleanupMessage(incoming,r.name))+'</p></article>');
    continue;
   }
   const canClean=imageCard&&r.path&&(incoming||r.hasSendCache);
   const trashLabel=canClean?
    (incoming?t('將這張圖片移到資源回收筒','将这张图片移到回收站','Move this image to the Recycle Bin'):t('清理這張圖片的快取','清理这张图片的缓存','Clear this cached image')):
    t('原始檔案沒有快取','原始文件没有缓存','Original file has no cached copy');
   const status='<div class="ll-file-state '+(failed?'ll-error':'')+'">'+(done||progress?LinkMotion.statusRing(r.bytes,r.size,done):icon(failed?'circle-alert':'clock-3'))+'<span>'+esc(this.statusLabel(r.status))+'</span></div>';
   const cancelLabel=t('取消本批次','取消本批次','Cancel batch');
   const retry=!incoming&&(failed||r.status==='cancelled');
   addFileCard(r.id,'<article class="ll-transfer '+(group?'ll-folder-entry ':'')+(incoming?'ll-incoming':'ll-outgoing')+'" data-transfer-id="'+esc(r.id)+'" data-status="'+esc(r.status)+'">'+
    '<div class="ll-bubble'+(active?' ll-active-transfer':'')+'">'+(r.kind==='text'?'<p class="ll-text-content selectable">'+esc(r.text||'')+'</p>':((done&&r.path&&imageCard?'<img class="ll-image-preview" data-preview="'+esc(r.id)+'" alt="'+esc(r.name)+'" hidden>':'')+'<div class="ll-file-main"><span class="ll-file-icon">'+icon(fileIcon)+'</span><div class="ll-file-copy"><strong class="selectable">'+esc(group?r.name.slice(r.name.indexOf('/')+1):r.name)+'</strong>'+(!active?'<span>'+this.size(r.size)+'</span>':'')+'</div></div>'))+
    (done||retry?'<div class="ll-message-footer">':'')+
    (active?'<button class="ll-icon-button ll-transfer-cancel" data-cancel="'+esc(r.id)+'" title="'+cancelLabel+'" aria-label="'+cancelLabel+'">'+icon('x')+'</button>'+
     '<div class="ll-active-transfer-details">'+status+(progress?'<span class="ll-progress-metrics">'+this.progressMetrics(r)+'</span>':r.size?'<span>'+this.size(r.size)+'</span>':'')+'</div>'+
     (progress?'<div class="ll-progress"><progress max="'+Math.max(1,r.size)+'" value="'+Math.min(r.bytes,r.size)+'" aria-label="'+esc(this.statusLabel(r.status))+'"></progress></div>':''):status)+
    (retry?'<div class="ll-file-actions"><button data-retry="'+esc(r.id)+'" '+(!canSend||busy?'disabled':'')+'>'+icon('rotate-ccw')+(failed&&r.resumeId?t('繼續傳送','继续发送','Resume'):t('重試','重试','Retry'))+'</button></div>':'')+
    (done&&(r.path||r.kind==='text')?'<div class="ll-file-actions">'+
     (r.path?'<button data-open="'+esc(r.id)+'">'+icon('file')+t('開啟','打开','Open')+'</button><button data-folder="'+esc(r.id)+'">'+icon('folder-open')+t('所在資料夾','所在目录','Show in folder')+'</button>':'')+
     (r.path&&fileIcon==='file-image'?'<button data-copy-image="'+esc(r.id)+'" title="'+t('複製圖片','复制图片','Copy image')+'" aria-label="'+t('複製圖片','复制图片','Copy image')+'">'+icon('copy')+'</button>':'')+
     (imageCard?'<button data-trash-image="'+esc(r.id)+'" title="'+trashLabel+'" aria-label="'+trashLabel+'" '+(canClean&&!this.cleaningImages.has(r.id)?'':'disabled')+'>'+icon('trash-2')+'</button>':'')+
     (r.kind==='text'?'<button data-copy="'+esc(r.id)+'">'+icon('copy')+t('複製','复制','Copy')+'</button>':'')+'</div>':'')+
    (done||retry?'</div>':'')+
    (failed?'<p class="ll-error-detail selectable">'+esc(this.errorLabel(r.error)||t('請重新選擇檔案再試一次','请重新选择文件再试一次','Choose the file to try again'))+'</p>':'')+
    (imageCard&&this.cleaningImages.has(r.id)?'<p role="status">'+t('正在清理…','正在清理…','Clearing…')+'</p>':'')+
    (imageCard&&r.path&&this.imageCleanupErrors.has(r.id)?'<p role="alert" class="ll-error-detail selectable">'+esc(this.imageCleanupErrors.get(r.id))+'</p>':'')+'</div>'+
    '<div class="ll-message-meta">'+esc(incoming?name:t('本裝置','本设备','This device'))+' · <time datetime="'+date.toISOString()+'">'+timeFormat.format(date)+'</time></div></article>');
  }
  host.style.display='flex';host.style.flexDirection='column';
  const shell=document.createElement('template');
  const feedback=this.feedback.get(peer.userId);
  // Starting a send returns the right side of the timeline to outgoing file actions.
  if(busy||(!hadDraft&&this.droppedFiles.get(peer.userId)?.length)){
   browse.mode='';this.searchPositions.delete(peer.userId);
  }
  const searching=!!browse.mode;
  const searchLabel=t('搜尋記錄','搜索记录','Search history');
  const calendarLabel=t('按日期查找','按日期查找','Jump to date');
  const prevLabel=t('上一個結果','上一个结果','Previous result');
  const nextLabel=t('下一個結果','下一个结果','Next result');
  const closeLabel=t('關閉搜尋','关闭搜索','Close search');
  shell.innerHTML='<section class="ll-conversation">'+
   '<header class="chat-header ll-chat-header"><span class="ll-device-icon">'+icon(window.LocalLinkDevices.icon(peer))+'</span><div class="ll-peer-heading"><h2>'+esc(name)+'</h2><p><span class="ll-presence '+(nearby?'online':'')+'"></span>'+t(nearby?'附近的裝置':'裝置離線',nearby?'附近的设备':'设备离线',nearby?'Nearby device':'Device offline')+'<span class="ll-protocol"> · '+esc(window.LocalLinkDevices.clientLabel(peer))+'</span></p></div><span class="ll-header-route"><select id="device-transfer-route" aria-label="'+t('傳輸路線','传输线路','Transfer route')+'"><option>'+t('自動','自动','Auto')+'</option></select></span><button type="button" class="ll-icon-button" id="ll-find" aria-label="'+searchLabel+'" title="'+searchLabel+' (Ctrl / ⌘ + F)" aria-expanded="'+(browse.mode==='search')+'" aria-controls="ll-find-popup">'+icon('search')+'</button><button type="button" class="ll-icon-button" id="ll-date-find" title="'+calendarLabel+' (Ctrl / ⌘ + G)" aria-label="'+calendarLabel+'" aria-controls="ll-find-popup" aria-expanded="'+(browse.mode==='calendar')+'">'+icon('calendar-days')+'</button><button id="ll-open-receive-folder" class="ll-header-folder" title="'+t('開啟接收資料夾','打开接收文件夹','Open receive folder')+'">'+icon('folder-open')+'<span>'+t('開啟資料夾','打开文件夹','Open folder')+'</span></button><button id="btn-device-details" class="ll-icon-button" title="'+t('裝置詳情','设备详情','Device details')+'" aria-label="'+t('裝置詳情','设备详情','Device details')+'">'+icon('info')+'</button></header>'+
   '<div class="ll-browse-types"></div>'+
   '<aside class="ll-browse-popup" id="ll-find-popup" '+(searching?'':'hidden')+'><div class="fv-row"><h3></h3><button type="button" class="ll-icon-button" id="ll-end-find" title="'+closeLabel+'" aria-label="'+closeLabel+'">'+icon('x')+'</button></div>'+
   '<div class="ll-conversation-tools" id="ll-find-bar">'+icon('search')+'<input id="ll-search-files" type="search" value="'+esc(query)+'" placeholder="'+t('搜尋訊息或檔名','搜索消息或文件名','Messages or filenames')+'" aria-label="'+searchLabel+'"><span role="status">'+(query?records.length+(records.length===limit?'+':''):'')+'</span><button class="ll-icon-button" id="ll-prev-find" title="'+prevLabel+'" aria-label="'+prevLabel+'" '+(!query||records.length<2?'disabled':'')+'>'+icon('chevron-up')+'</button><button class="ll-icon-button" id="ll-next-find" title="'+nextLabel+'" aria-label="'+nextLabel+'" '+(!query||records.length<2?'disabled':'')+'>'+icon('chevron-down')+'</button></div>'+
   '<div class="ll-date-grid"></div><div class="ll-matches"></div></aside>'+
   '<div class="ll-timeline" role="region" aria-label="'+t('檔案會話','文件会话','File conversation')+'" tabindex="0" data-peer-id="'+esc(peer.userId)+'">'+(offset?'<button id="ll-newer-records" class="ll-load-more">'+t('較新記錄','较新记录','Newer records')+'</button>':'')+(records.length===limit?'<button id="ll-more-records" class="ll-load-more">'+t('載入更早記錄','加载更早记录','Load earlier records')+'</button>':'')+(feed||(filterKey?'<p class="ll-conversation-empty">'+t('沒有符合的檔案','没有匹配的文件','No matching files')+'</p>':'<div class="ll-conversation-empty"><span class="ll-empty-icon">'+icon('files')+'</span><h3>'+t('與此裝置分享檔案','与此设备分享文件','Share files with this device')+'</h3><p>'+t('傳送和接收的檔案會依時間顯示在這裡','发送和接收的文件会按时间显示在这里','Sent and received files appear here in order')+'</p></div>'))+'</div>'+
   '<footer class="ll-composer"><p id="localsend-feedback" role="status"'+(feedback?.temporary?' class="ll-feedback-neutral"':'')+'>'+esc(feedback?.message||'')+'</p><div class="ll-compose-wrapper ll-capsule"><button id="localsend-send" class="ll-icon-button" title="'+t('選擇檔案','选择文件','Choose files')+'" aria-label="'+t('選擇檔案','选择文件','Choose files')+'" '+(busy||(!canSend&&!queueable)?'disabled':'')+'>'+icon('file')+'</button><textarea id="ll-message-input" rows="1" maxlength="65000" placeholder="'+t(canSend?'輸入文字、連結，或拖入檔案':'裝置離線，仍可查看記錄',canSend?'输入文字、链接，或拖入文件':'设备离线，仍可查看记录',canSend?'Write text, a link, or drop files':'Offline — saved history is available')+'" aria-label="'+t('文字或連結','文字或链接','Text or link')+'">'+esc(this.drafts.get(peer.userId)||'')+'</textarea><button id="ll-send-text" class="ll-send" '+(busy||!canSend||!this.drafts.get(peer.userId)?.trim()?'disabled':'')+'>'+icon('send')+'</button></div></footer></section>';
  const next=shell.content.firstElementChild;
  const nextTimeline=next.querySelector('.ll-timeline');
  if(same && fileCards.size){
   // Keep unchanged cards mounted: updating the composer must not lay out every file again.
   const retained=new Set(fileCards.values());
   for(const child of Array.from(old.children))if(!retained.has(child))child.remove();
   let cursor=old.firstElementChild;
   for(const child of Array.from(nextTimeline.children)){
    const node=fileCards.get(child.dataset.reuse)||child;
    if(node!==cursor)old.insertBefore(node,cursor);
    cursor=node.nextElementSibling;
   }
   const conversation=old.parentElement;
   for(const child of Array.from(conversation.children))if(child!==old)child.remove();
   for(const child of Array.from(next.children)){
    if(child===nextTimeline)continue;
    if(child.matches('.ll-composer'))old.after(child);else old.before(child);
   }
  }else host.replaceChildren(next);
  const timeline=host.querySelector('.ll-timeline');
  // Recompute after DOM reuse so insertion, deletion and status changes split runs.
  let previous=null;
  for(const card of timeline.querySelectorAll('article[data-transfer-id]')){
   const id=card.dataset.transferId;
   const record=recordsById.get(id);
   if(previousCards&&finishes<4&&['received','delivered'].includes(record?.status)&&!(record.batchCount>8)){
     const prior=previousCards.get(id);
     if(prior&&prior!==card&&prior.querySelector('progress')){
       const arc=prior.querySelector('.ll-arc');
       if(arc){LinkMotion.finish(card,arc);finishes++}
     }
   }
   const timestamp=Number(record?.startedAt||record?.time);
   const eligible=!query && ['delivered','received'].includes(record?.status)
    && card.querySelector('.ll-message-meta') && Number.isFinite(timestamp);
   const batch=record?.batchCount>8?record.batchId:null;
   const joins=!!(eligible && previous && card.previousElementSibling===previous.card
    && previous.incoming===card.classList.contains('ll-incoming')
    && previous.batch===batch && timestamp>=previous.timestamp && timestamp-previous.timestamp<=300000);
   card.classList.toggle('ll-joined-above',joins);
   if(previous)previous.card.classList.toggle('ll-joined-below',joins);
   if(!eligible)card.classList.remove('ll-joined-below');
   previous=eligible?{card,timestamp,batch,incoming:card.classList.contains('ll-incoming')}:null;
   if(!same||old.dataset.query!==filterKey)card.classList.remove('ll-find-hit');
   card._markup=fileMarkup.get(id);
   fileCards.set(id,card);
  }
  previous?.card.classList.remove('ll-joined-below');
  timeline._fileCards=fileCards;
  const preparation=document.createElement('div');
  preparation.className='ll-preparation';
  preparation.innerHTML='<span role="status"></span><progress aria-label="'+t('打包進度','打包进度','Packing progress')+'"></progress><button type="button">'+t('取消準備','取消准备','Cancel preparation')+'</button>';
  host.querySelector('.ll-compose-wrapper').before(preparation);
  this.updatePreparation(host,peer.userId);
  const omitted=this.skippedFolders.get(peer.userId);
  if(omitted?.length){
   const details=document.createElement('details'),summary=document.createElement('summary');
   details.className='ll-skipped-folders';
   summary.textContent=t('已略過空目錄','已跳过空目录','Skipped empty folders')+' · '+omitted.length;
   details.append(summary);
   const more=document.createElement('button');
   more.textContent=t('顯示更多','显示更多','Show more');details.append(more);
   let shown=0;
   const showFolders=()=>{
    for(const name of omitted.slice(shown,shown+50)){
     const row=document.createElement('div');row.textContent=name;more.before(row);shown++;
    }
    more.hidden=shown===omitted.length;
   };
   more.onclick=showFolders;
   showFolders();
   host.querySelector('.ll-compose-wrapper').before(details);
  }
  timeline.dataset.latest=latestId;
  timeline.dataset.query=filterKey;
  timeline.dataset.pendingSent=String(Boolean(pendingSent));
  const jump=document.createElement('button');
  jump.className='ll-jump-latest';
  const tip=t('回到最新位置','回到最新位置','Jump to latest');
  jump.title=tip;
  const jumpText=document.createElement('span');
  jump.innerHTML=icon('arrow-down');
  jump.prepend(jumpText);
  host.querySelector('.ll-composer').prepend(jump);
  window.lucide.createIcons({root:jump});
  const updateJump=()=>{
   jump.hidden=!offset&&timeline.scrollHeight-timeline.clientHeight-timeline.scrollTop<=3;
   if(jump.hidden)timeline.dataset.pendingSent='false';
   jumpText.hidden=timeline.dataset.pendingSent!=='true';
   jumpText.textContent=t('新傳送訊息','新发送消息','New sent message');
   jump.setAttribute('aria-label',jumpText.hidden?tip:jumpText.textContent+' · '+tip);
  };
  jump.onclick=()=>{
   if(offset){this.offsets.delete(peer.userId);this.render(peer,host);}
   const current=host.querySelector('.ll-timeline');
   current.scrollTop=current.scrollHeight;current.focus({preventScroll:true});
   current.dispatchEvent(new Event('scroll'));
  };
  timeline.onscroll=updateJump;
  if(focused){const el=host.querySelector('#'+focused);el?.focus({preventScroll:true});if(typeof selection==='number'&&el?.setSelectionRange)el.setSelectionRange(selection,selection);}
  const stillActive=()=>window.store.getState().activeChatId===peer.userId&&host.isConnected;
  const run=async(channel,payload)=>{
   if(!stillActive()||this.busy.has(peer.userId))return;
   this.busy.add(peer.userId);this.feedback.delete(peer.userId);this.skippedFolders.delete(peer.userId);this.render(peer,host);
   try{
    const result=await window.orbitAPI.invoke(channel,payload);
    if(result.queued)this.setFeedback(peer.userId,t('已加入傳輸佇列','已加入传输队列','Queued for delivery'),true);
    else if(result.selection)this.droppedFiles.set(peer.userId,mergeSelection([...(this.droppedFiles.get(peer.userId)||[]),...result.selection]));
    else if(result.preparationCancelled)this.setFeedback(peer.userId,t('已取消準備','已取消准备','Preparation cancelled'),true);
    else if(result.cancelled&&result.ok===false)this.setFeedback(peer.userId,this.statusLabel('cancelled'),true);
    else if(!result.ok&&!result.cancelled)this.setFeedback(peer.userId,this.errorLabel(result.error));
    else if(result.emptyFolders?.length)this.skippedFolders.set(peer.userId,result.emptyFolders);
    else if(result.ok&&channel==='locallink-send-content'&&payload.text===this.drafts.get(peer.userId))this.drafts.delete(peer.userId);
    return result;
   }
   catch(error){this.setFeedback(peer.userId,error.message);}
   finally{this.busy.delete(peer.userId);if(stillActive())this.render(peer,host);}
  };
  const trust=document.createElement('button');trust.className='ll-icon-button';trust.id='ll-trust-shield';trust.dataset.trustShield=peer.userId;trust.innerHTML=icon('shield-check');trust.onclick=()=>window.LocalLinkDevices.edit(peer);host.querySelector('#localsend-send').before(trust);window.lucide.createIcons({root:trust});window.LocalLinkDevices.refreshTrust();
  const routeSelect=host.querySelector('#device-transfer-route');
  routeSelect.dataset.peer=peer.userId;
  window.LocalLinkDevices.fillRoutes(routeSelect,peer.userId,window.orbitAPI.dbGetSetting('route.'+peer.userId,'')).catch(()=>{routeSelect.disabled=true;});
  routeSelect.onchange=()=>{
   window.orbitAPI.dbSetSetting('route.'+peer.userId,routeSelect.value);
   routeSelect.parentElement.title=routeSelect.value?routeSelect.selectedOptions[0]?.textContent||'':routeSelect.dataset.autoLabel||'';
  };
  host.querySelector('#ll-open-receive-folder').onclick=async()=>{
   try{const result=await window.orbitAPI.invoke('locallink-open-directory');if(!result.ok)throw new Error(result.error||t('無法開啟資料夾','无法打开文件夹','Could not open folder'));}
   catch(error){this.setFeedback(peer.userId,error.message);}
  };
  host.querySelector('#localsend-send').onclick=()=>run('locallink-send-selected',peer.userId);
  const folder=document.createElement('button');folder.className='ll-icon-button';folder.id='ll-send-folder';folder.title=t('傳送資料夾','发送文件夹','Send folder');folder.setAttribute('aria-label',folder.title);folder.innerHTML=icon('folder-plus');folder.disabled=busy||(!canSend&&!queueable);folder.onclick=()=>run('locallink-send-folder',peer.userId);host.querySelector('#localsend-send').after(folder);window.lucide.createIcons({root:folder});
  const message=host.querySelector('#ll-message-input');
  const capsule=message.parentElement;
  const submit=host.querySelector('#ll-send-text');
  const sendLabel=t('傳送','发送','Send');
  submit.title=sendLabel;
  submit.setAttribute('aria-label',sendLabel);
  const fitMessage=()=>{
   if(message.hidden||!message.isConnected)return;
   const atEnd=timeline.scrollHeight-timeline.scrollTop-timeline.clientHeight<3;
   // Measure at the single-line width so a wrapped line cannot oscillate
   // between the full-width editor and the inline layout.
   const scroll=message.scrollTop;
   capsule.classList.remove('ll-multiline');
   if(message.value.includes('\n')||message.scrollHeight>message.clientHeight||message.clientHeight>26){
    capsule.classList.add('ll-multiline');
   }
   if(scroll)message.scrollTop=scroll;
   if(atEnd)timeline.scrollTop=timeline.scrollHeight;
  };
  message.oninput=()=>{
   if(message.value)this.drafts.set(peer.userId,message.value);else this.drafts.delete(peer.userId);
   if(staged.length)return;
   submit.disabled=busy||!canSend||!message.value.trim();
   fitMessage();
  };
  const sendText=()=>{if(canSend&&!this.busy.has(peer.userId)&&message.value.trim())run('locallink-send-content',{peerId:peer.userId,text:message.value});};
  host.querySelector('#ll-send-text').onclick=sendText;
  message.onkeydown=event=>{if(event.key==='Enter'&&!event.shiftKey&&!event.isComposing&&event.keyCode!==229){event.preventDefault();if(!event.repeat)submit.click();}};
  host.onpaste=async event=>{
   if(!canSend||this.busy.has(peer.userId))return;
   const files=[...(event.clipboardData?.files||[])];if(!files.length)return;
   event.preventDefault();
   const paths=files.map(file=>window.orbitAPI.getPathForFile(file)).filter(Boolean);
   if(paths.length===files.length){this.droppedFiles.set(peer.userId,mergeSelection([...staged,...paths]));this.render(peer,host);return;}
   const file=files[0];if(!file.type.startsWith('image/')||file.size>32*1024*1024){this.setFeedback(peer.userId,t('請選擇約 33.55 MB 以內的圖片','请选择约 33.55 MB 以内的图片','Choose an image up to about 33.55 MB'));return;}
   if(staged.length){this.setFeedback(peer.userId,t('請先傳送或清除待傳送檔案','请先发送或清除待发送文件','Send or clear pending files first'),true);return;}
   this.droppedFiles.set(peer.userId,[{path:file.name||'Clipboard.png',clipboardImage:file}]);
   this.render(peer,host);
  };
  host.querySelectorAll('[data-failed-batch]').forEach(button=>button.onclick=()=>this.history(peer.userId,button.dataset.failedBatch));
  host.querySelectorAll('[data-show-batch]').forEach(button=>button.onclick=()=>{
   const id=button.dataset.showBatch;
   if(this.expandedBatches.has(id))this.expandedBatches.delete(id);else {
    this.expandedBatches.add(id);
    if(this.expandedBatches.size>128)this.expandedBatches.delete(this.expandedBatches.values().next().value);
   }
   this.render(peer,host);
  });
  host.querySelectorAll('[data-trash-image]:enabled').forEach(button=>button.onclick=async()=>{
   const id=button.dataset.trashImage;
   const row=recordsById.get(id);
   if(this.cleaningImages.has(id))return;
   button.disabled=true;
   this.cleaningImages.add(id);
   this.imageCleanupErrors.delete(id);
   try{
    button.closest('article').querySelector('[role=alert]')?.remove();
    const result=await window.orbitAPI.invoke(row.direction==='incoming'?'locallink-storage-cleanup':'locallink-clean-sent-cache',id);
    if(!result?.ok||result.count!==1)throw Error(result?.error||t('檔案狀態已變更，請重試','文件状态已变更，请重试','File state changed. Please retry.'));
   }catch(error){
    this.imageCleanupErrors.set(id,t('清理失敗：','清理失败：','Cleanup failed: ')+error.message);
   }finally{
    this.cleaningImages.delete(id);
    if(stillActive()){
      const current=host.querySelector('[data-trash-image="'+CSS.escape(id)+'"]');
      if(current){
       current.disabled=false;
       const bubble=current.closest('.ll-bubble');
       bubble.querySelector('[role=status]')?.remove();
       const error=this.imageCleanupErrors.get(id);
       if(error){
        const line=document.createElement('p');line.className='ll-error-detail selectable';line.setAttribute('role','alert');line.textContent=error;bubble.append(line);
       }
      }
    }
   }
  });
  host.querySelectorAll('[data-copy-image]').forEach(button=>button.onclick=async()=>{
   const id=button.dataset.copyImage;
   const request=this.copyRequest=(this.copyRequest||0)+1;
   let result;
   try{result=await window.orbitAPI.invoke('locallink-copy-image',id);}
   catch{result={error:t('無法複製圖片','无法复制图片','Could not copy image')};}
   if(request!==this.copyRequest||result.superseded||!stillActive())return;
   const current=host.querySelector('[data-copy-image="'+CSS.escape(id)+'"]');
   if(!current)return;
   const bubble=current.closest('.ll-bubble');
   host.querySelector('.ll-copy-notice')?.remove();
   const notice=document.createElement('span');
   notice.className='ll-copy-notice';notice.setAttribute('role','status');
   notice.textContent=result.ok?t('已複製','已复制','Copied'):result.error;
   if(!result.ok)notice.classList.add('ll-error');
   bubble.append(notice);
   const bounds=notice.getBoundingClientRect(),viewport=timeline.getBoundingClientRect();
   if(bounds.right>viewport.right-6||bounds.left<viewport.left+6)notice.classList.add('ll-copy-inside');
   setTimeout(()=>notice.remove(),result.ok?3000:5000);
  });
  host.querySelectorAll('[data-transfer-id]').forEach(card=>{
   const r=recordsById.get(card.dataset.transferId);
   if(!r||r.direction!=='incoming'||r.status!=='received')return;
   card.openGrant=()=>{
    const key='agent.item.'+r.id,allowed=window.orbitAPI.dbGetSetting(key,false);
    const dlg=document.createElement('dialog'),btn=document.createElement('button');
    btn.textContent=allowed?t('撤銷此項 MCP 授權','撤销此项 MCP 授权','Revoke this item’s MCP grant'):t('允許 MCP 讀取此項','允许 MCP 读取此项','Allow MCP to read this item');
    btn.onclick=()=>{window.orbitAPI.dbSetSetting(key,!allowed);dlg.close();};
    dlg.append(btn);document.body.append(dlg);dlg.onclose=()=>dlg.remove();dlg.onclick=e=>{if(e.target===dlg)dlg.close();};dlg.showModal();btn.focus();
   };
  });
  host.querySelectorAll('[data-copy]').forEach(button=>button.onclick=()=>window.orbitAPI.send('write-clipboard',recordsById.get(button.dataset.copy)?.text||''));
  host.querySelectorAll('[data-preview]').forEach(async img=>{
   const id=img.dataset.preview;
   LinkMotion.transferPreview(img,id);
   const src=await this.previews.get(id,()=>img.isConnected);if(src&&img.isConnected){const follow=timeline.scrollHeight-timeline.clientHeight-timeline.scrollTop<60;const before=timeline.scrollTop;img.onload=()=>{if(follow&&Math.abs(timeline.scrollTop-before)<2)timeline.scrollTop=timeline.scrollHeight;};img.src=src;img.hidden=false;}
  });

  browser.bind({panel:this,host,peer,records,timeline,filter,offset,limit,locale,folderKey});
  host.querySelector('#ll-more-records')?.addEventListener('click',()=>{this.offsets.set(peer.userId,offset+limit);this.render(peer,host);});
  host.querySelector('#ll-newer-records')?.addEventListener('click',()=>{this.offsets.set(peer.userId,Math.max(0,offset-limit));this.render(peer,host);});
  host.querySelectorAll('[data-retry]').forEach(button=>button.onclick=async()=>{const r=recordsById.get(button.dataset.retry);let pin;if(r?.error?.includes('HTTP 401')){pin=await this.askPin();if(pin===null)return;}run('locallink-retry-transfer',{id:button.dataset.retry,pin});});
  host.querySelectorAll('[data-cancel]').forEach(button=>button.onclick=async()=>{button.disabled=true;await window.orbitAPI.invoke('locallink-cancel-transfer',button.dataset.cancel);});
  const mergeSelection=items=>{
   const image=items.find(item=>item.clipboardImage);
   if(image&&items.length>1){
    this.setFeedback(peer.userId,t('請先傳送或清除待傳送圖片','请先发送或清除待发送图片','Send or clear the pending image first'),true);
    return [image];
   }
   return [...new Map(items.map(item=>[typeof item==='string'?item:item.path,item])).values()];
  };
  const searchButton=document.createElement('button');
  searchButton.className='ll-icon-button';searchButton.title=t('搜尋本機檔案','搜索本机文件','Search local files');
  searchButton.setAttribute('aria-label',searchButton.title);searchButton.innerHTML=icon('search');folder.after(searchButton);
  window.lucide.createIcons({root:searchButton});
  searchButton.disabled=busy||!canSend;
  searchButton.onclick=async()=>{
    if(!stillActive())return;
    const dialog=document.createElement('dialog');dialog.className='ll-local-search';dialog.setAttribute('aria-label',searchButton.title);
    dialog.innerHTML=`<header>${icon('search')}<input type="search" maxlength="180"><button class="ll-search-clear" type="button" hidden>${icon('x')}</button></header><div class="ll-search-body"><p role="status"></p><section></section></div><footer><span aria-live="polite"></span><button type="button"></button><button class="ll-primary-button" type="button"></button></footer>`;
    const query=dialog.querySelector('input'),list=dialog.querySelector('section'),status=dialog.querySelector('p'),count=dialog.querySelector('footer span');
    const [cancel,send]=dialog.querySelectorAll('footer button'),selected=new Set();
    const clear=dialog.querySelector('.ll-search-clear');
    clear.title=t('清除搜尋','清除搜索','Clear search');
    clear.setAttribute('aria-label',clear.title);
    clear.onclick=()=>{query.value='';schedule();query.focus();};
    query.placeholder=searchButton.title;query.setAttribute('aria-label',query.placeholder);
    cancel.textContent=t('取消','取消','Cancel');cancel.onclick=()=>dialog.close();
    send.textContent=t('加入待傳送','加入待发送','Add to draft');
    function update(){
      count.textContent=t('已選擇 '+selected.size+' 項','已选择 '+selected.size+' 项',selected.size+' selected');
      send.disabled=!selected.size;
    }
    send.onclick=async()=>{
      if(!selected.size||!stillActive())return;
      const paths=[...selected];dialog.close();
      this.droppedFiles.set(peer.userId,mergeSelection([...(this.droppedFiles.get(peer.userId)||[]),...paths]));
      this.render(peer,host);
    };
    let timer,revision=0;
    function schedule(){
      clearTimeout(timer);const current=++revision,term=query.value.trim();list.replaceChildren();
      clear.hidden=!query.value;
      status.textContent='';
      list.setAttribute('aria-busy',String(Boolean(term)));
      if(!term){list.replaceChildren();status.textContent='';return;}
      timer=setTimeout(async()=>{
        status.textContent=t('搜尋中…','搜索中…','Searching…');
        try{
          const reply=await window.orbitAPI.invoke('locallink-search-local',term);
          if(!dialog.open||current!==revision)return;
          list.setAttribute('aria-busy','false');
          status.textContent=reply.results.length===0&&!reply.partial?t('未找到相符項目','未找到匹配项','No matches found'):reply.engine+' · '+reply.results.length+' '+t('項結果','项结果','results')+(reply.partial?' · '+t('部分結果','部分结果','Partial results'):'');
          for(const file of reply.results){
            const row=document.createElement('label'),ext=file.name.split('.').pop().toLowerCase();
            const type=file.kind==='folder'?'folder':/^(png|jpe?g|webp|gif|svg|bmp|avif|tiff?)$/.test(ext)?'image':/^(mp4|mov|mkv|webm)$/.test(ext)?'film':/^(mp3|flac|wav|aac)$/.test(ext)?'music':/^(xlsx?|csv|ods)$/.test(ext)?'table':/^(exe|msi|app)$/.test(ext)?'app-window':/^(zip|rar|7z)$/.test(ext)?'archive':'file-text';
            row.innerHTML=icon(type)+'<span><strong></strong><small></small></span><input type="checkbox">';
            row.querySelector('strong').textContent=file.name;row.querySelector('small').textContent=file.path;row.title=file.path;
            const check=row.querySelector('input');check.checked=selected.has(file.path);
            check.onchange=()=>{if(check.checked)selected.add(file.path);else selected.delete(file.path);update();};
            const item=document.createElement('div'),reveal=document.createElement('button');
            item.className='ll-search-result';reveal.className='ll-icon-button';reveal.type='button';
            reveal.title=t('開啟所在資料夾','打开所在文件夹','Show in folder');
            reveal.setAttribute('aria-label',reveal.title+' · '+file.name);reveal.innerHTML=icon('folder-open');
            reveal.onclick=async()=>{
              const ok=await window.orbitAPI.invoke('locallink-reveal-search-file',file.path).catch(()=>false);
              if(!ok && current===revision)status.textContent=t('無法定位檔案','无法定位文件','Could not locate file');
            };
            item.append(row,reveal);list.append(item);
          }
          window.lucide.createIcons({root:list});
        }catch(error){
          if(current!==revision)return;
          list.setAttribute('aria-busy','false');status.textContent=error.message;
        }
      },220);
    }
    query.addEventListener('input',schedule);
    query.addEventListener('compositionend',schedule);
    dialog.onclose=()=>{clearTimeout(timer);revision++;dialog.remove();};update();document.body.append(dialog);
    window.lucide.createIcons({root:dialog});dialog.showModal();query.focus();
  };
  const staged=this.droppedFiles.get(peer.userId)||[];
  this.composerObserver?.disconnect();
  if(!staged.length){
   fitMessage();
   let width=capsule.clientWidth;
   this.composerObserver=new ResizeObserver(()=>{
    if(width!==capsule.clientWidth){width=capsule.clientWidth;fitMessage();}
   });
   this.composerObserver.observe(capsule);
  }else{
   // Attachments and text are separate sends. Keep an existing text draft intact.
   message.placeholder=t('Enter 傳送附件，文字保留為草稿','Enter 发送附件，文字保留为草稿','Enter sends attachments and keeps the text draft');
   if(!hadDraft&&!document.querySelector('dialog[open]')&&!searching)message.focus({preventScroll:true});
   capsule.classList.add('ll-draft-row');
   const strip=document.createElement('div');
   strip.className='ll-draft-bubble'+(hadDraft?'':' ll-enter');
   const list=document.createElement('ul');
   strip.append(list);
   const details=document.createElement('div');details.className='ll-draft-details';
   const label=document.createElement('strong');label.setAttribute('role','status');
   label.textContent=t('正在統計…','正在统计…','Counting…');
   details.append(label);
   const hint=document.createElement('small');
   hint.textContent=t('先傳送附件，文字保留為草稿','先发送附件，文字保留为草稿','Attachments first · text kept as draft');
   details.append(hint);
   const cancelLabel=t('取消待傳送','取消待发送','Cancel pending files');
   const remove=(index)=>{
    const left=staged.filter((_,i)=>i!==index);
    if(index!==null&&left.length)this.droppedFiles.set(peer.userId,left);
    else this.droppedFiles.delete(peer.userId);
    this.render(peer,host);
    const remaining=host.querySelectorAll('.ll-chip-remove');
    (remaining[Math.min(index,remaining.length-1)]||host.querySelector('#ll-message-input')).focus({preventScroll:true});
   };
   const removeButton=(name,index)=>{
    const button=document.createElement('button');
    button.className='ll-icon-button '+(index===null||staged.length===1?'ll-draft-cancel ':'')+(index===null?'':'ll-chip-remove');
    button.title=index===null||staged.length===1?cancelLabel:t('移除 ','移除 ','Remove ')+name;
    button.setAttribute('aria-label',button.title);
    button.innerHTML=icon('x');
    button.onclick=()=>remove(index);
    return button;
   };
   if(staged.length>1)strip.append(removeButton('',null));
   let shown=0,items=[];
   const more=document.createElement('button');
   more.className='ll-chip-more';
   const paint=(row,index)=>{
    const item=items[index];
    const kind=item?.directory?'folder':staged[index].clipboardImage?'image':'file';
    row.querySelector('.ll-chip-icon').innerHTML=icon(kind);
    row.querySelector('small').textContent=item?
     (item.directory?item.count+' '+t('個檔案','个文件',item.count===1?'file':'files')+' · ':'')+this.size(item.bytes):'';
   };
   const appendPage=()=>{
    more.remove();
    const end=Math.min(staged.length,shown+40);
    for(;shown<end;shown++){
     const item=staged[shown],path=typeof item==='string'?item:item.path;
     const name=path.split(/[\\/]/).filter(Boolean).pop()||path;
     const row=document.createElement('li');row.title=path;
     row.innerHTML='<span class="ll-chip-icon"></span><div><span></span><small></small></div>';
     row.querySelector('div span').textContent=name;
     row.append(removeButton(name,shown));paint(row,shown);list.append(row);
    }
    if(shown<staged.length){more.textContent='+ '+(staged.length-shown);list.append(more);}
   };
   more.onclick=()=>{const next=shown;appendPage();list.children[next]?.scrollIntoView({block:'nearest',inline:'start'});};
   appendPage();
   capsule.prepend(strip);message.after(details);
   const send=submit;send.classList.add('ll-draft-confirm');send.disabled=true;
   this.summarize(staged).then(result=>{
    if(!label.isConnected)return;
    items=result.items||[result];
    list.querySelectorAll('li').forEach(paint);
    label.textContent=result.error||!result.count?this.errorLabel(result.error||'Only empty folders selected'):(queueable?t('上線後傳送','上线后发送','Send when online'):t('待傳送','待发送','Ready to send'))+' · '+result.count+' '+t('個檔案','个文件',result.count===1?'file':'files')+' · '+this.size(result.bytes);
    send.disabled=busy||(!canSend&&!queueable)||!result.count;
   });
   send.title=queueable?t('上線後傳送','上线后发送','Send when online'):t('確認傳送','确认发送','Confirm send');
   if(queueable)send.setAttribute('aria-label',send.title);
   send.onclick=async()=>{
    send.disabled=true;
    const image=staged[0]?.clipboardImage;
    let bytes;
    try{if(image)bytes=new Uint8Array(await image.arrayBuffer());}
    catch(error){send.disabled=false;this.setFeedback(peer.userId,error.message);return;}
    if(!stillActive()||this.droppedFiles.get(peer.userId)!==staged)return;
    this.droppedFiles.delete(peer.userId);
    const result=image?await run('locallink-send-content',{peerId:peer.userId,type:image.type,bytes}):await run(queueable?'ll-queue':'locallink-send-paths',{action:'add',peerId:peer.userId,paths:staged});
    const retry=result?.cancelled?[]:(result?.remaining??(result?.ok?[]:staged));
    if(retry.length){
     this.droppedFiles.set(peer.userId,mergeSelection([...(this.droppedFiles.get(peer.userId)||[]),...retry]));
     if(stillActive())this.render(peer,host);
    }
   };
  }
  timeline.scrollTop=follow?timeline.scrollHeight:top;
  if(appended&&follow&&!filterKey&&!offset&&!(latest.batchCount>1)){
   LinkMotion.arrival(fileCards.get(latest.id));
  }
  updateJump();
  host.querySelector('.ll-conversation').dataset.dropLabel=t('放開以準備傳送給 ','松开以准备发送给 ','Drop to prepare files for ')+name;
  this.bindFileDrop(host.querySelector('.ll-conversation'),()=>canSend||queueable,paths=>{
   this.droppedFiles.set(peer.userId,mergeSelection([...paths,...staged]));this.render(peer,host);
  });
  this.bindFileActions(host,recordsById);
  host.querySelectorAll('[data-open],[data-folder],[data-root]').forEach(button=>button.onclick=async()=>{
   try{const result=await window.orbitAPI.invoke('locallink-open-transfer',{id:button.dataset.open||button.dataset.folder||button.dataset.root,root:!!button.dataset.root,folder:!!button.dataset.folder});if(!result.ok)throw new Error(result.error);}
   catch(error){this.setFeedback(peer.userId,error.message);}
  });
 }
};
document.addEventListener('visibilitychange',()=>{
 const panel=window.LocalSendPanel;
 if(document.hidden||!panel.hiddenPeer)return;
 const id=panel.hiddenPeer;panel.hiddenPeer=null;
 const state=window.store.getState(),peer=state.friends.find(p=>p.userId===id);
 if(peer&&state.activeChatId===id&&window.ChatPanel.container?.querySelector('.ll-conversation'))panel.render(peer,window.ChatPanel.container);
});
window.orbitAPI.on('ll-shell-files',({paths,peer})=>{
 if(!paths?.length)return;
 const panel=window.LocalSendPanel,devices=window.LocalLinkDevices;
 const target=window.store.getState().friends.find(p=>p.userId===peer);
 // A shortcut is a hint, never an authorization or permission to transmit.
 if(target&&/^localsend:[0-9a-f]{64}$/.test(peer)&&devices.isFavorite(target)&&
    window.orbitAPI.dbGetSetting('locallink.sendToFavorites',false)){
  panel.stageExplorer(peer,paths);
  return;
 }
 const open=document.querySelector('dialog[open] [data-forward=explorer]')?.closest('dialog');
 if(open?.appendSelection){open.appendSelection(paths);return;}
 const name=paths[0].split(/[\\/]/).pop();
 panel.forwardFile({id:'explorer',name},paths);
});
if(document.readyState==='complete')window.orbitAPI.send('ll-shell-ready');
else window.addEventListener('load',()=>window.orbitAPI.send('ll-shell-ready'),{once:true});
window.orbitAPI.on('locallink-file-error',message=>window.Toast?.show('LocalLink',message,'error'));
window.orbitAPI.on('locallink-transfer-result',record=>{
 const state=window.store.getState();
 if(state.activeChatId===record.peerId&&!window.LocalSendPanel.deferHidden(record.peerId)){
  const panel=window.LocalSendPanel,host=window.ChatPanel.container;
  const card=host.querySelector('[data-transfer-id="'+CSS.escape(record.id)+'"]');
  if(card?.dataset.status===record.status&&['transferring','receiving','confirming','verifying'].includes(record.status)&&card.querySelector('progress')){
   card.querySelector('progress').value=Math.min(record.bytes||0,record.size);
   card.querySelector('.ll-arc')?.setAttribute('stroke-dashoffset',1-LinkMotion.fraction(record.bytes,record.size));
   card.querySelector('.ll-progress-metrics').textContent=panel.progressMetrics(record);
  }else{const peer=state.friends.find(p=>p.userId===record.peerId);if(peer)panel.render(peer,host);}
 }
 if(['delivered','received','failed'].includes(record.status))window.Toast?.show('LocalLink',record.name+' — '+window.LocalSendPanel.statusLabel(record.status),record.status==='failed'?'error':'success',4000,true);
});
window.orbitAPI.on('locallink-batch-progress',batch=>{
 const panel=window.LocalSendPanel,state=window.store.getState();
 // Live counters describe the transfer; finished history reflects the rows still stored.
 if(batch.finished===batch.total)panel.batches.delete(batch.id);
 else panel.batches.set(batch.id,batch);
 if(panel.batches.size>128){
  panel.batches.delete(panel.batches.keys().next().value);
 }
 if(state.activeChatId===batch.peerId&&!panel.deferHidden(batch.peerId)){
  const peer=state.friends.find(p=>p.userId===batch.peerId);
  if(peer && !panel.updateCollapsedBatch(window.ChatPanel.container,batch))panel.render(peer,window.ChatPanel.container);
 }
 if(batch.finished===batch.total&&!batch.paused){
  const message=panel.text('批次傳輸','批量传输','Batch transfer')+' · '+(batch.total-batch.failed-batch.cancelled)+' / '+batch.total;
  window.Toast?.show('LocalLink',message,batch.failed?'error':'info',4000,true);
 }
});
window.orbitAPI.on('locallink-transport-status',status=>{window.localSendStatus=status;if(!status.ok)window.Toast?.show('LocalSend',status.error,'error');});
window.orbitAPI.on('locallink-transfer-error',error=>window.Toast?.show('LocalSend',error,'error'));

window.orbitAPI.on('locallink-history-changed',change=>{
 if(change?.imageId){
  const panel=window.LocalSendPanel;
  panel.previews.forget(change.imageId);
  const card=window.ChatPanel.container?.querySelector('.ll-transfer[data-transfer-id="'+CSS.escape(change.imageId)+'"]');
  const name=card?.querySelector('.ll-file-copy strong')?.textContent;
  if(name){
   const line=document.createElement('p');line.className='ll-cleanup-result';line.setAttribute('role','status');
   line.textContent=panel.cleanupMessage(card.classList.contains('ll-incoming'),name);
   card.replaceChildren(line);
  }
  return;
 }
 window.LocalSendPanel.previews.clear();const state=window.store.getState();
 if(change?.peerId){
  window.LocalSendPanel.offsets.delete(change.peerId);
  window.LocalSendPanel.batches.clear();
 }
 const peer=state.friends.find(p=>p.userId===state.activeChatId);
 if(peer?.userId.startsWith('localsend:'))window.LocalSendPanel.render(peer,window.ChatPanel.container);
});

window.orbitAPI.on('locallink-folder-progress', state=>{
 const panel=window.LocalSendPanel;
 if(state.phase==='done')panel.preparations.delete(state.peerId);
 else panel.preparations.set(state.peerId,state);
 const timeline=document.querySelector('.ll-timeline');
 if(timeline?.dataset.peerId===state.peerId)panel.updatePreparation(timeline.parentElement,state.peerId);
});

document.addEventListener('keydown',event=>{
 if(event.isComposing||event.defaultPrevented||window.LocalLinkSelect?.active||document.querySelector('dialog[open]'))return;
 const find=document.getElementById('ll-find');
 if(!find?.getClientRects().length||document.querySelector('#settings-overlay')?.getClientRects().length)return;
 if((event.ctrlKey||event.metaKey)&&!event.altKey&&!event.shiftKey&&event.key.toLowerCase()==='f'){
  event.preventDefault();
  if(find.getAttribute('aria-expanded')==='false')find.click();
  else { const input=document.getElementById('ll-search-files');input?.focus();input?.select(); }
 }else if((event.ctrlKey||event.metaKey)&&!event.altKey&&!event.shiftKey&&event.key.toLowerCase()==='g'){
  event.preventDefault();const calendar=document.getElementById('ll-date-find');
  if(calendar?.getAttribute('aria-expanded')==='false')calendar.click();
 }else if(event.key==='Escape'&&document.querySelector('#ll-find-popup:not([hidden])')){
  event.preventDefault();document.getElementById('ll-end-find')?.click();
 }
});
