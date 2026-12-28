'use strict';
(()=>{
 const trNotice=(...labels)=>window.LocalSendPanel.text(...labels);
 const api=window.orbitAPI,esc=s=>window.Sanitize.escapeHtml(String(s));
 const jobs=new Map(),key='ll.noticeHistory',day=86400000;
 const days=()=>api.dbGetSetting('ll.noticeDays',30);
 const read=()=>api.dbGetSetting(key,[]).filter(n=>Date.now()-n.time<day*days());
 const fmt=n=>n>=1048576?(n/1048576).toFixed(1)+' MB':n>=1024?(n/1024).toFixed(1)+' KB':n+' B';
 const icon=name=>'<i data-lucide="'+name+'"></i>';
 const open=({peerId,id})=>api.invoke('ll-folder-links',{peerId,id,op:'open'}).catch(e=>window.Toast.show('LocalLink',e.message,'error'));
 let filter=0;
 function save(items){
  api.dbSetSetting(key,items.slice(0,500));Notices.badge();
  const panel=document.querySelector('#notice-view');if(panel)Notices.render(panel.parentElement);
 }
 window.Notices={
  open,fmt,trim:()=>save(read()),
  badge(){
   const b=document.querySelector('#ll-notices');if(!b)return;
   b.querySelector('span')?.remove();
   if(!api.dbGetSetting('locallink.showBadge',false))return;
   const count=read().filter(n=>!n.seen).length;
   if(count){const s=document.createElement('span');s.textContent=count>99?'99+':count;b.append(s)}
  },
  add(title,message,category='sync',data={},popup=true){
   if(!api.dbGetSetting('locallink.notice.'+category,true))return false;
   const items=read();
   if(data.unique&&items.some(n=>n.unique===data.unique))return false;
   items.unshift({...data,title,message,category,time:Date.now(),seen:false});
   save(items);
   if(popup)window.Toast.show(title,message,data.error?'error':'success',4500,'recorded');
   return true;
  },
  resolve(peerId,id){
   const items=read();
   if(items.some(n=>n.peerId===peerId&&n.id===id&&n.pending)){
    for(const n of items)if(n.peerId===peerId&&n.id===id)n.pending=false;
    save(items);
   }
  },
  render(host){
   host.style.display='flex';
   const items=read(),groups=[items,items.filter(n=>!n.seen),items.filter(n=>n.pending)];
   host.innerHTML=`<section class="ll-center" id="notice-view"><header><h2>${trNotice("通知中心","通知中心","Notifications")}</h2><div class="ll-file-actions"><button id="notice-all">${trNotice("全部已讀","全部已读","Mark all read")}</button><button id="notice-settings">${trNotice("通知設定","通知设置","Notification settings")}</button></div></header>
   <div class="notice-filters">${[trNotice("全部","全部","All"),trNotice("未讀","未读","Unread"),trNotice("待處理","待处理","Needs attention")].map((n,i)=>'<button aria-pressed="'+(i===filter)+'">'+n+' '+groups[i].length+'</button>').join('')}</div>
   <div class="ll-center-rows"></div><small>${trNotice("保留最近","保留最近","Keep the last")} ${days()} ${trNotice("天的通知，最多","天的通知，最多","days, up to")} 500 ${trNotice("則","条","notifications")}</small></section>`;
   host.querySelector('#notice-all').onclick=()=>save(items.map(n=>({...n,seen:true})));
   host.querySelector('#notice-settings').onclick=()=>{window.SettingsModal.open('notices')};
   host.querySelectorAll('.notice-filters button').forEach((b,i)=>b.onclick=()=>{filter=i;this.render(host)});
   const list=host.querySelector('.ll-center-rows');let last='';
   if(!groups[filter].length)list.innerHTML=("<p>"+trNotice("暫無通知","暂无通知","No notifications")+"</p>");
   for(const n of groups[filter]){
    const date=new Date(n.time),label=date.toLocaleDateString();
    if(label!==last){const h=document.createElement('h4');h.textContent=label===new Date().toLocaleDateString()?trNotice("今天","今天","Today"):label;list.append(h);last=label}
    const row=document.createElement('article');row.className='notice-item'+(n.seen?'':' unread');
    row.innerHTML=`${icon(n.error?'alert-circle':n.category==='transfer'?'arrow-left-right':n.category==='update'?'refresh-cw':'folder')}<div><strong>${esc(n.title)}</strong><p>${esc(n.message)}</p></div><time>${date.toLocaleTimeString(window.I18n.locale,{hour:'2-digit',minute:'2-digit'})}</time><button>${n.folder?trNotice("開啟資料夾","打开文件夹","Open folder"):n.peerId?trNotice("檢視共享","查看共享","View shares"):n.category==='update'?trNotice("檢查更新","检查更新","Check for updates"):trNotice("檢視任務","查看任务","View transfers")}</button>`;
    row.onclick=e=>{
     n.seen=true;save(items);
     if(!e.target.closest('button'))return;
     if(n.folder)return open(n);
     if(n.peerId){const peer=window.store.getState().friends.find(p=>p.userId===n.peerId);return peer?window.LocalLinkDevices.workspaceAccess(peer):window.LocalLinkDevices.workspaceList()}
     if(n.category==='update')return window.UpdateNotice.checkManual();
     window.TransferCenter.open('tasks');
    };
    list.append(row);
   }
   window.lucide.createIcons({root:host});
  },
  start(id,name,stop){
   const panel=document.createElement('section');panel.className='ll-sync-job';panel.dataset.jobId=id;
   panel.innerHTML=`<div><b>${icon('folder')}${esc(name)}</b><button title="${trNotice("背景執行","后台运行","Run in background")}" class="hide-job">${icon('minimize-2')}${trNotice("背景執行","后台运行","Run in background")}</button></div><p>${trNotice("正在核對雙方檔案","正在核对双方文件","Comparing files")}…</p><progress></progress><div><small></small><button class="stop-job">${trNotice("暫停同步","暂停同步","Pause sync")}</button></div>`;
   window.lucide.createIcons({root:panel});
   panel.querySelector('.stop-job').onclick=e=>{e.currentTarget.disabled=true;e.currentTarget.textContent=trNotice("目前檔案完成後暫停","当前文件完成后暂停","Pausing after this file");stop()};
   jobs.set(id,panel);
   return panel;
  },
  finish(id){jobs.get(id)?.remove();jobs.delete(id)},
  tasks(){
   const center=document.querySelector('.ll-center[data-mode=tasks]');
   if(center)for(const panel of jobs.values())if(!panel.closest('dialog'))center.querySelector('header').after(panel);
  }
 };
 api.on('ll-folder-invite',({peerId,type,name,id})=>Notices.add({conflicts:trNotice('自動同步已略過衝突','自动同步已跳过冲突','Auto-sync skipped conflicts'),invite:trNotice("收到共享資料夾邀請","收到共享文件夹邀请","Shared folder invitation"),accept:trNotice("對方已接受邀請","对方已接受邀请","Invitation accepted"),reject:trNotice("對方已拒絕邀請","对方已拒绝邀请","Invitation declined")}[type],name,'sync',{peerId,id,pending:type==='invite'||type==='conflicts'}));
 api.on('ll-sync-progress',d=>{
  if(d.remote)return;
  const panel=jobs.get(d.id);if(!panel)return;
  const bar=panel.querySelector('progress'),speed=d.bytes*1000/Math.max(1,Date.now()-d.started);
  bar.max=d.bytesTotal||d.total;bar.value=d.bytesTotal?d.bytes:d.done;
  panel.querySelector('p').textContent=d.name+' · '+Math.floor(100*bar.position)+'%';
  panel.querySelector('small').textContent=d.done+' / '+d.total+(" "+trNotice("個檔案","个文件","files")+" · ")+fmt(d.bytes)+' / '+fmt(d.bytesTotal)+(speed?' · '+fmt(speed)+("/s · "+trNotice("約","约","about")+" ")+Math.ceil((d.bytesTotal-d.bytes)/speed)+(" "+trNotice("秒","秒","sec")):'');
 });
})();
