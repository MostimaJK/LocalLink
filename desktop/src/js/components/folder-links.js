'use strict';
const tr=(...labels)=>window.LocalSendPanel.text(...labels);
window.FolderLinks={
 cards(items,btn,icon,esc){
  return items.map((r,i)=>{
   const action=(...args)=>btn(...args).replace('<button','<button data-link="'+i+'"');
   const disabled=r.paused||r.remotePaused;
   const control=(...args)=>action(...args).replace('<button',disabled?'<button disabled':'<button');
   const state={draft:tr("本機草稿","本机草稿","Local draft"),pending:tr("等待傳送","等待发送","Queued"),incoming:tr("待接受","待接受","Invitation"),sent:tr("等待對方確認","等待对方确认","Awaiting approval"),linked:tr("已關聯","已关联","Linked"),declined:tr("邀請遭拒","邀请被拒绝","Invitation declined")}[r.state];
   return `<section><div class="ws-line"><b>${icon('folder')}${esc(r.name)}</b><small>${r.paused?tr("已停用","已停用","Disabled"):r.remotePaused?tr("對方已停用","对方已停用","Disabled by peer"):state}</small>${r.root?action('open',tr("開啟資料夾","打开文件夹","Open folder"),'folder-open','square')+action('config',tr("資料夾設定","文件夹设置","Folder settings"),'settings-2','square'):''}</div>
    <div class="ws-path"><span>${tr("本機","本机","Local")}</span><span>${esc(r.root||tr("尚未選擇","尚未选择","Not selected"))}</span><span>${tr("對方","对方","Peer")}</span><span>${esc(r.other||tr("等待對方選擇資料夾","等待对方选择目录","Waiting for peer to choose a folder"))}</span></div>
    <p class="ll-sync-summary">${r.allowed?tr("雙向同步","双向同步","Two-way sync"):tr("雙向比對","双向比对","Compare folders")} · ${r.interval?(tr("每","每","Every")+" ")+r.interval+(" "+tr("分鐘檢查","分钟检查","min")):tr("手動","手动","Manual")} ${r.lastSync?(" · "+tr("上次同步","上次同步","Last sync")+" ")+new Date(r.lastSync).toLocaleString(window.I18n.locale):''}</p>
    <div class="ws-line ws-bottom">${r.state==='linked'?
     action('pause',r.paused?tr("恢復關聯","恢复关联","Enable link"):tr("停用關聯","停用关联","Disable link"),r.paused?'unlink':'link-2','square')+
     action(disabled?'refresh':'rescan',tr("重新整理狀態","刷新状态","Refresh status"),'refresh-cw','square')+'<span class="ll-sync-space"></span>'+
     control('diff',tr("檢視差異","查看差异","Review changes"),'list-filter')+control('sync',tr("立即同步","立即同步","Sync now"),'arrow-left-right','primary'):
     r.state==='incoming'?action('reject',tr("拒絕","拒绝","Decline"))+action('accept',tr("接受邀請","接受邀请","Accept"),'check','primary'):
     (r.root?'':action('removeLink',tr("移除","移除","Remove"),'unlink'))+(r.state==='sent'?action('refresh',tr("重新整理狀態","刷新状态","Refresh status"),'refresh-cw'):r.state==='declined'?'':action('invite',tr("傳送邀請","发送邀请","Send invitation"),'send','primary'))}</div>
    ${r.failed?("<p>"+tr("上次檢查失敗，請確認對方已上線並恢復關聯","上次检查失败，请确认对方在线并已恢复关联","Check failed. Make sure the peer is online and the link is active.")+"</p>"):r.checkedAt?("<p>"+tr("上次檢查","上次检查","Last check")+" ")+new Date(r.checkedAt).toLocaleString(window.I18n.locale)+' · '+r.count+(" "+tr("項差異","项差异","changes")+"</p>"):''}</section>`
  }).join('');
 },
 form(item,btn,esc){
  return `<label for="link-other">${tr("對方資料夾","对方目录","Peer folder")}</label><div class="ws-line"><textarea id="link-other" rows="1" readonly placeholder="${tr("由對方接受邀請時選擇","由对方接受邀请时选择","Chosen by the peer on acceptance")}">${esc(item?.other||'')}</textarea>${btn('ping',tr("測試連線","测试连接","Test connection"),'wifi')}</div>
   <p role="status"></p></section><section class="link-options">
   <label class="ws-line">${tr("共享方式","共享方式","Sharing mode")}<select id="link-direction" data-id="${item?.id||''}" data-edit="${item?.root?1:''}"><option value="both">${tr("雙向比對","双向比对","Compare folders")}</option>${item?'':("<option value=\"read\">"+tr("唯讀共享","只读共享","Read-only")+"</option>")}</select></label>
   <label class="ws-line link-only">${tr("自動檢查差異","自动检查差异","Check for changes")}<select id="link-interval">${[0,5,15,30,60,120,360,720,1440].map(n=>'<option value="'+n+'" '+(item?.interval===n?'selected':'')+'>'+(n===0?tr("僅手動","仅手动","Manual only"):n<60?(tr("每","每","Every")+" ")+n+(" "+tr("分鐘","分钟","min")):(tr("每","每","Every")+" ")+n/60+(" "+tr("小時","小时","hr")))+'</option>').join('')}</select></label>
   ${item?.root?'<div class="ws-line">'+(item.state==='linked'?btn('authorize',item.allowed?tr("關閉此資料夾同步","关闭此目录同步","Disable folder sync"):tr("允許此資料夾同步","允许此目录同步","Enable folder sync"),'shield-check').replace('<button','<button data-link="'+item.index+'"'):'')+btn('removeLink',tr("刪除關聯","删除关联","Delete link"),'trash-2').replace('<button','<button data-link="'+item.index+'"')+'</div>':''}
   ${item?'':("<label class=\"ws-line link-only\">"+tr("儲存後邀請對方關聯","保存后邀请对方关联","Invite peer after saving")+"<input id=\"link-invite\" class=\"ll-switch\" type=\"checkbox\" checked></label>")}`;
 },
 bind(dlg,link,item){
  const mode=dlg.querySelector('#link-direction');
  mode.onchange=()=>dlg.querySelectorAll('.link-only').forEach(e=>e.hidden=mode.value==='read');
  if(mode.dataset.id){
   mode.hidden=true;mode.dataset.llSelect='true';
   const text=document.createElement('span');text.textContent=item?.allowed?tr("雙向同步","双向同步","Two-way sync"):tr("雙向比對","双向比对","Compare folders");mode.after(text);
  }
  window.LocalLinkSelect.enhance(dlg);
  dlg.querySelector('[data-act=ping]').onclick=async e=>{
   const b=e.currentTarget,msg=dlg.querySelector('[role=status]');
   b.disabled=true;msg.textContent=(tr("連線中","正在连接","Connecting")+"…");
   try{msg.textContent=(tr("裝置已連線","设备已连接","Connected")+" · ")+await link('ping')+' ms'}catch{msg.textContent=tr("連線失敗，請確認裝置已上線並配對","连接失败，请检查设备是否在线并已配对","Connection failed. Check pairing and availability.")}finally{b.disabled=false}
  };
 },
 diff(dlg,item,rows,render,esc,icon,index){
  render(tr("同步預覽","同步预览","Sync preview"),`<div class="ws-line"><b>${icon('folder')}${esc(item.name)}</b><button data-act="reload" data-link="${index}" title="${tr("重新掃描兩端資料夾","重新扫描两端目录","Rescan both folders")}">${icon('refresh-cw')}${tr("重新整理","刷新","Refresh")}</button></div>
   <div class="ws-line diff-bar"><div class="link-tabs filters"></div><div class="link-tabs views"><button data-view="list">${icon('list')}${tr("列表","列表","List")}</button><button data-view="tree">${icon('folder-tree')}${tr("樹狀","树形","Tree")}</button></div></div>
   <input type="search" placeholder="${tr("搜尋檔案或路徑","搜索文件或路径","Search files or paths")}" aria-label="${tr("搜尋檔案或路徑","搜索文件或路径","Search files or paths")}">
   <section class="diff-grid"><div class="diff-row diff-head"><input type="checkbox" aria-label="${tr("選取可見檔案","选择可见文件","Select visible files")}"><span>${tr("檔案名稱","文件名称","File name")}</span><span>${tr("本機修改時間","本机修改时间","Local modified")}</span><span>${tr("對方修改時間","对方修改时间","Peer modified")}</span><span>${tr("操作","操作","Action")}</span></div><div class="diff-files"></div></section>
   <div class="ws-line"><output></output><button data-act="back">${tr("返回","返回","Back")}</button><button class="primary" data-act="selected" data-link="${index}">${tr("同步選取的檔案","同步所选文件","Sync selected")}</button></div>`,true);
  dlg.classList.add('is-diff');
  dlg.querySelector('footer').textContent=tr("僅傳送勾選的檔案。衝突時保留雙方原檔，不會同步刪除。","只传输勾选的文件。冲突项保留双方原件，不同步删除。","Only selected files transfer. Conflicts keep both originals. Deletions are skipped.");
  const $=s=>dlg.querySelector(s),labels={all:tr("全部","全部","All"),upload:tr("上傳","上传","Upload"),download:tr("下載","下载","Download"),conflict:tr("衝突","冲突","Conflict")};
  const selected=new Set(rows.filter(r=>r.kind!=='conflict')),collapsed=new Set();
  dlg.selection=()=>[...selected];
  let view=window.orbitAPI.dbGetSetting('ll.diffView','list'),kind='all';
  const size=n=>n<1024?n+' B':n<1048576?(n/1024).toFixed(1)+' KB':(n/1048576).toFixed(1)+' MB';
  const date=(f,other)=>{
   if(!f)return '<span>—</span>';
   const d=new Date(f.mtime),today=new Date(),yesterday=new Date();
   yesterday.setDate(today.getDate()-1);
   const day=d.toDateString()===today.toDateString()?tr("今天","今天","Today"):d.toDateString()===yesterday.toDateString()?tr("昨天","昨天","Yesterday"):d.toLocaleDateString(window.I18n.locale);
   const time=day+' '+d.toLocaleTimeString(window.I18n.locale,{hour:'2-digit',minute:'2-digit'});
   return '<span title="'+d.toLocaleString(window.I18n.locale)+'" class="'+(other&&other.mtime<f.mtime?'newer':'')+'">'+time+'</span>';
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
     line.innerHTML=`<input type="checkbox"><div style="padding-left:${Math.min(level,5)*12}px" title="${esc(r.name)}"><strong>${esc(r.name.slice(split))}</strong><small>${view==='list'?esc(r.name.slice(0,split))+' ':''}${size((r.local||r.remote).size)}</small></div>${date(r.local,r.remote)}${date(r.remote,r.local)}<span class="${r.kind}">${r.kind!=='conflict'&&r.local&&r.remote?(r.kind==='upload'?("↑ "+tr("更新","更新","Update")):("↓ "+tr("更新","更新","Update"))):{upload:("↑ "+tr("新增","新增","New")),download:("↓ "+tr("新增","新增","New")),conflict:("⚠ "+tr("衝突","冲突","Conflict"))}[r.kind]}</span>`;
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
   if(!visible.length)container.textContent=rows.length?tr("沒有符合的檔案","没有匹配的文件","No matching files"):tr("未發現差異","未发现差异","No differences found");
   $('[data-act=selected]').disabled=!selected.size;
   $('output').textContent=(tr("已選取","已选择","Selected")+" ")+selected.size+(" "+tr("個檔案","个文件","files")+" · ")+size([...selected].reduce((n,r)=>n+(r.local||r.remote).size,0));
  }
  dlg.querySelectorAll('[data-view]').forEach(b=>b.onclick=()=>{view=b.dataset.view;window.orbitAPI.dbSetSetting('ll.diffView',view);paint()});
  $('[type=search]').oninput=paint;paint();
 }
};
