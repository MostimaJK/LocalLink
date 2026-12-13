'use strict';
const $=id=>document.getElementById(id);
const lang=navigator.language.toLowerCase();
const locale=lang.startsWith('zh')?(/tw|hk|mo|hant/.test(lang)?2:1):0;
const t=(en,cn,tw)=>[en,cn,tw||cn][locale];
document.documentElement.lang=['en','zh-Hans','zh-Hant'][locale];
const tabs=[t('Devices','设备','裝置'),t('Transfers','传输','傳輸'),t('Files','文件','檔案'),t('Settings','设置','設定')];
const labels={waiting:t('Awaiting approval','等待确认','等待確認'),sending:t('Sending','发送中','傳送中'),receiving:t('Receiving','接收中'),sent:t('Sent','已发送','已傳送'),received:t('Received','已接收'),paused:t('Paused','已暂停','已暫停'),failed:t('Interrupted','已中断','已中斷')};
let category=0;
let state={devices:[],drafts:[],history:[],offers:[]},tab=0,peer='',stream,timeout,offerId='',pageSize=80,loadingCamera=false;
const names=JSON.parse(localStorage.getItem('names')||'{}'),favorites=new Set(JSON.parse(localStorage.getItem('favorites')||'[]'));
const drafts=new Map();
const applyTheme=()=>document.documentElement.dataset.mode=localStorage.getItem('theme')||'auto';
applyTheme();
function call(action,id='',value='',other={}){
 if(!window.LocalLink)return;
 window.LocalLink.call(JSON.stringify({action,id,value,...other}));
}
function node(root,tag,text='',className=''){
 const el=document.createElement(tag);if(className)el.className=className;
 el.textContent=text;root.append(el);return el;
}
function icon(root,name){
 const i=node(root,'i');i.dataset.lucide=name;
}
function paint(){lucide.createIcons();}
function button(root,label,fn,cls='secondary'){
 const b=node(root,'button',label,cls);b.type='button';b.onclick=fn;return b;
}
function format(n){
 const u=Math.min(4,Math.floor(Math.log10(Math.max(n,1))/3));
 return +(n/1000**u).toFixed(2)+' '+['B','KB','MB','GB','TB'][u];
}
function notice(text){
 clearTimeout(timeout);$('toast').textContent=text;$('toast').hidden=false;
 timeout=setTimeout(()=>$('toast').hidden=true,3500);
}
function show(title){
 const sheet=$('sheet');sheet.replaceChildren();node(sheet,'h2',title);
 if(!sheet.open)sheet.showModal();
 return sheet;
}
function option(sheet,label,fn){
 return button(sheet,label,()=>{sheet.close();fn();});
}
function cancel(sheet){return option(sheet,t('Cancel','取消'),()=>{});}
function symbols(root,type,online=false){
 const el=node(root,'span','','symbol'+(online?' online':''));
 icon(el,type);
}
function device(id){return state.devices.find(d=>d.id===id);}
function name(id){return device(id)?.name||names[id]||id.slice(0,10);}
function go(index,id=''){
 tab=index;peer=id;pageSize=80;category=0;$('search').value='';
 $('draft').value=drafts.get(peer)||state.shared||'';
 $('draft').oninput();render(true);
}
function row(root,type,title,detail,fn,online=false){
 const el=fn?button(root,'',fn,'row'):node(root,'div','','row');
 symbols(el,type,online);
 const body=node(el,'div','','grow');node(body,'b',title);
 if(detail)node(body,'small',detail);
 if(fn)icon(el,'chevron-right');
 return el;
}
function empty(title,text,ico){
 const el=node($('content'),'section');el.id='emptyView';
 icon(el,ico);node(el,'b',title);node(el,'p',text);return el;
}
function section(title){
 node($('content'),'h2',title);return node($('content'),'section','','panel');
}
function scan(){
 const sheet=show(t('Scan desktop QR','扫描电脑二维码','掃描電腦 QR 碼'));
 const video=node(sheet,'video');video.playsInline=true;video.muted=true;
 const feedback=node(sheet,'p',t('Open phone sharing on the computer','请在电脑端打开手机共享','請在電腦端開啟手機共享'));
 cancel(sheet);
 const canvas=document.createElement('canvas'),ctx=canvas.getContext('2d',{willReadFrequently:true});
 loadingCamera=true;
 navigator.mediaDevices.getUserMedia({video:{facingMode:'environment'},audio:false}).then(async s=>{
  if(!sheet.open||!video.isConnected||!loadingCamera){s.getTracks().forEach(track=>track.stop());return;}
  stream=s;video.srcObject=s;await video.play();
  const tick=()=>{
   if(stream!==s||!sheet.open)return;
   if(video.videoWidth){
    const w=canvas.width=Math.min(720,video.videoWidth),h=canvas.height=Math.round(w*video.videoHeight/video.videoWidth);
    ctx.drawImage(video,0,0,w,h);const qr=jsQR(ctx.getImageData(0,0,w,h).data,w,h);
    if(qr){
     try{
      const url=new URL(qr.data);
      if(/^https?:$/.test(url.protocol)&&!url.username&&!url.password&&/^\/[a-f0-9]{48}\/$/.test(url.pathname)){
       stopCamera();show(t('Open sharing page','打开共享页面','開啟共享頁面'));
       node(sheet,'p',url.origin);option(sheet,t('Open in browser','在浏览器中打开','在瀏覽器開啟'),()=>call('web','',url.href));cancel(sheet);return;
      }
     }catch{}
     feedback.textContent=t('Use a LocalLink sharing code','请使用 LocalLink 共享码','請使用 LocalLink 共享碼');
    }
   }
   setTimeout(tick,240);
  };
  tick();
 }).catch(()=>feedback.textContent=t('Camera unavailable. Check permissions.','无法使用相机，请检查权限','無法使用相機，請檢查權限'));
}
function stopCamera(){loadingCamera=false;stream?.getTracks().forEach(track=>track.stop());stream=null;}
$('sheet').onclose=stopCamera;
function connect(){
 const sheet=show(t('Connect device','连接设备','連接裝置'));
 const input=node(sheet,'input');input.placeholder='192.168.1.20:53317';input.autocomplete='off';
 const ok=button(sheet,t('Connect','连接','連線'),()=>{
  if(!/^\d{1,3}(\.\d{1,3}){3}(:\d{1,5})?$/.test(input.value.trim())){input.focus();return;}
  call('connect','',input.value.trim());sheet.close();
 },'');
 input.onkeydown=e=>{if(e.key==='Enter')ok.click();};cancel(sheet);input.focus();
}
$('scan').onclick=scan;$('connect').onclick=connect;
$('scan').ariaLabel=t('Scan','扫一扫','掃描');$('connect').ariaLabel=t('Connect device','连接设备','連接裝置');
$('back').ariaLabel=t('Back','返回');$('back').onclick=()=>go(0);
function devices(q){
 const ids=[...new Set([...favorites,...state.devices.map(d=>d.id),...state.history.map(r=>r.peer)])].filter(id=>[name(id),device(id)?.ip].join(' ').toLowerCase().includes(q));
 const sharing=!!state.drafts.length||!!state.shared;
 if(sharing)node($('content'),'h2',t('Choose where to send','选择接收设备','選擇接收裝置')+' · '+(state.drafts.length||1));
 if(!ids.length){
  const el=empty(q?t('No matches','没有匹配的设备','沒有符合的裝置'):t('Looking for devices','正在查找附近设备','正在尋找附近裝置'),t('Open LocalLink on the same Wi-Fi.','让两台设备连接同一 Wi-Fi 并打开 LocalLink。','在相同 Wi-Fi 開啟 LocalLink。'),'radar');
  button(el,t('Connect manually','手动连接','手動連線'),connect);
 }
 for(const [title,filter] of [[t('Nearby','附近设备','附近裝置'),id=>device(id)&&!favorites.has(id)],[t('Favorites','常用设备','常用裝置'),id=>favorites.has(id)],[t('Recent','最近联系','最近聯絡'),id=>!device(id)&&!favorites.has(id)]]){
  const group=ids.filter(filter);if(!group.length)continue;
  const panel=section(title+' · '+group.length);
  for(const id of group){
   const p=device(id);
   row(panel,({mobile:'smartphone',phone:'smartphone',laptop:'laptop',tablet:'tablet'})[p?.type]||'monitor',name(id),p?.ip||t('Offline','离线','離線'),()=>go(0,id),!!p);
  }
 }
}
function fileMenu(r){
 const sheet=show(r.name);node(sheet,'p',format(r.size)+' · '+name(r.peer));
 for(const [action,label] of [['open',t('Open','打开','開啟')],['save',t('Save as','另存为','另存新檔')],['share',t('Share','系统分享','系統分享')]])option(sheet,label,()=>call(action,r.id));
 button(sheet,t('Delete local file','删除本地文件','刪除本機檔案'),()=>{
  show(t('Delete this file?','删除此文件？','刪除此檔案？'));
  node(sheet,'p',r.name);
  option(sheet,t('Delete from LocalLink','从 LocalLink 删除','從 LocalLink 刪除'),()=>call('delete',r.id));
  cancel(sheet);
 },'danger');
 cancel(sheet);
}
function fileType(name){
 if(/\.(jpe?g|png|gif|webp|heic|avif|bmp)$/i.test(name))return 1;
 if(/\.(mov|mp4|webm|mkv|avi|m4v)$/i.test(name))return 2;
 if(/\.(zip|rar|tar|gz|7z)$/i.test(name))return 3;
 return 4;
}
function fileRow(parent,r){
 const type=fileType(r.name);
 const el=row(parent,['','image','film','file-archive','file-text'][type],r.name.split('/').pop(),format(r.size)+' · '+name(r.peer)+' · '+new Date(r.time).toLocaleDateString(),()=>fileMenu(r));
 el.oncontextmenu=e=>{e.preventDefault();fileMenu(r);};
 if(type===1){
  const img=node(el.querySelector('.symbol'),'img');
  img.loading='lazy';img.src='image/'+r.id;img.alt='';
  img.onerror=()=>img.remove();
  img.onclick=e=>{e.stopPropagation();const d=$('viewer');d.querySelector('img').src=img.src+'?full';d.showModal();};
 }
}
function entry(parent,r){
 const box=node(parent,'div','','bubble'+(!r.incoming?' mine':''));
 node(box,'p',r.text||r.name);
 const busy=['sending','receiving'].includes(r.state);
 if(busy){
  const p=node(box,'progress');p.max=r.size||1;p.value=Math.min(r.done,r.size);
 }
 const eta=r.rate?Math.ceil((r.size-r.done)/r.rate):0;
 node(box,'small',[peer?'':name(r.peer),labels[r.state],r.text?'':(busy?format(r.done)+' / ':'')+format(r.size),busy&&r.rate?format(r.rate)+'/s · '+eta+' s':'',new Date(r.time).toLocaleTimeString([],{hour:'2-digit',minute:'2-digit'})].filter(Boolean).join(' · '));
 if(r.state==='received'&&!r.text){
  if(/\.(png|jpe?g|gif|webp|heic|avif|bmp)$/i.test(r.name)){
   const image=node(box,'img','','preview');image.alt=r.name;image.loading='lazy';image.src='image/'+r.id;
   image.onerror=()=>image.remove();
   image.onclick=()=>{
    const d=$('viewer');d.querySelector('img').src=image.src+'?full';d.showModal();
    d.onclose=()=>d.querySelector('img').removeAttribute('src');
   };
  }
  button(box,t('Open','打开','開啟'),()=>fileMenu(r));
  box.oncontextmenu=e=>{e.preventDefault();fileMenu(r);};
 }
 if(!r.incoming&&['sending','waiting'].includes(r.state))button(box,t('Pause','暂停','暫停'),()=>call('pause',r.id));
 if(!r.incoming&&['failed','paused'].includes(r.state)){
  button(box,t('Retry','继续发送','繼續傳送'),()=>call('retry',r.id));
  button(box,t('Remove','移除'),()=>call('discard',r.id));
 }
}
function history(q){
 if(tab===2){
  const types=node($('content'),'div','','types');
  [t('All','全部'),t('Photos','图片','圖片'),t('Videos','视频','影片'),t('Archives','压缩包','壓縮檔'),t('Other','其他')].forEach((title,i)=>{
   button(types,title,()=>{category=i;pageSize=80;render(true);},category===i?'active':'secondary');
  });
 }
 const all=state.history.filter(r=>(!peer||r.peer===peer)&&(tab!==2||r.state==='received'&&!r.text&&(!category||fileType(r.name)===category))&&[r.name,r.text,name(r.peer)].join(' ').toLowerCase().includes(q));
 const rows=all.slice(-pageSize);
 if(!rows.length){empty(peer?t('Share a file','分享文件','分享檔案'):t('No records','暂无记录','尚無記錄'),peer?name(peer):'',peer?'send':'inbox');return;}
 const root=node($('content'),'div');if(tab===2)root.className='panel files';else root.id='messages';
 if(rows.length<all.length)button(root,t('Show earlier','加载更早记录','載入更早記錄'),()=>{pageSize+=80;render();});
 if(!peer)rows.reverse();
 const folders=new Map();
 for(const r of rows){
  if(r.name?.includes('/')&&r.state==='received'){
   const folder=r.name.split('/')[0],key=r.peer+'/'+folder;
   if(!folders.has(key)){
    const details=node(root,'details');details.dataset.key=key;
    node(details,'summary',folder);folders.set(key,details);
   }
   (tab===2?fileRow:entry)(folders.get(key),r);
  }else (tab===2?fileRow:entry)(root,r);
 }
}
function settings(){
 const panel=section(t('This device','本机','本機'));
 row(panel,'smartphone',state.name,t('Device name','设备名称','裝置名稱'),()=>{
  const d=show(t('Device name','设备名称','裝置名稱')),i=node(d,'input');i.value=state.name;i.maxLength=60;
  option(d,t('Save','保存','儲存'),()=>call('settings','',i.value,{receive:state.receive}));cancel(d);
 });
 const allow=row(panel,'download',t('Receive requests','允许接收请求','允許接收請求'),t('Ask before receiving','每次接收前确认','每次接收前確認'));
 const input=node(allow,'input');input.type='checkbox';input.checked=state.receive;input.ariaLabel=allow.textContent;
 input.onchange=()=>call('settings','',state.name,{receive:input.checked});
 row(panel,'folder',t('Save a copy to…','接收后另存一份','接收後另存一份'),state.tree?decodeURIComponent(state.tree.split('/').pop()):t('App storage only','仅保存在应用内','僅儲存於應用程式'),()=>{
  const d=show(t('Receive folder','接收目录','接收資料夾'));
  option(d,t('Choose folder','选择文件夹','選擇資料夾'),()=>call('location'));
  if(state.tree)option(d,t('App storage only','仅保存在应用内','僅儲存於應用程式'),()=>call('resetLocation'));
  cancel(d);
 });
 row(panel,'bell',t('Transfer notifications','传输通知','傳輸通知'),'',()=>call('notify'));
 const view=section(t('Appearance','外观','外觀'));
 const theme=node(view,'select');theme.style.width='100%';theme.ariaLabel=t('Theme','主题','主題');
 [t('System','跟随系统','跟隨系統'),t('Dark','深色'),t('Light','浅色','淺色')].forEach((label,i)=>theme.add(new Option(label,['auto','dark','light'][i])));
 theme.value=document.documentElement.dataset.mode;
 theme.onchange=()=>{localStorage.setItem('theme',theme.value);applyTheme();};
 node($('content'),'small','LocalLink 1.3.0 · Android');
}
function render(reset=false){
 const body=$('content'),bottom=body.scrollHeight-body.scrollTop-body.clientHeight<50,top=body.scrollTop;
 const opened=new Set([...body.querySelectorAll('details[open]')].map(d=>d.dataset.key));
 document.querySelector('main').classList.toggle('chat',!!peer);
 $('back').hidden=!peer;$('editor').hidden=!peer;$('filter').hidden=!!peer||tab===3;
 $('connect').hidden=tab!==0||!!peer;$('scan').hidden=tab!==0;
 $('scan').onclick=peer?()=>{
  const d=show(name(peer));node(d,'p',peer);
  option(d,favorites.has(peer)?t('Unpin','取消常用','取消常用'):t('Pin device','设为常用','設為常用'),()=>{
   if(!favorites.delete(peer))favorites.add(peer);
   localStorage.setItem('favorites',JSON.stringify([...favorites]));
  });cancel(d);
 }:scan;
 $('scan').replaceChildren();icon($('scan'),peer?'info':'scan-line');
 $('scan').ariaLabel=peer?t('Device details','设备详情','裝置詳情'):t('Scan','扫一扫','掃描');
 document.querySelector('h1').textContent=peer?name(peer):tab?tabs[tab]:'LocalLink';
 $('host').textContent=peer?(device(peer)?.ip||t('Offline','离线','離線')):tab?'':state.name||'';
 const nav=document.querySelector('nav');nav.hidden=!!peer;
 [...nav.children].forEach((el,i)=>el.classList.toggle('active',tab===i));
 const q=$('search').value.trim().toLowerCase();
 body.replaceChildren();
 $('search').placeholder=tab===0?t('Search devices or IP','搜索设备或 IP','搜尋裝置或 IP'):t('Search files or devices','搜索文件或设备','搜尋檔案或裝置');
 if(peer||tab===1||tab===2)history(q);else if(tab===3)settings();else devices(q);
 for(const d of body.querySelectorAll('details'))d.open=opened.has(d.dataset.key);
 const tray=document.querySelector('.chips');tray.replaceChildren();
 for(const f of state.drafts){
  const chip=node(tray,'div','','chip');node(chip,'span',f.name+' · '+format(f.size));
  button(chip,'×',()=>call('remove',f.id),'icon');
 }
 $('draft').hidden=!!state.drafts.length;
 if(state.preparing)node(tray,'small',t('Preparing…','正在准备…','正在準備…'));
 if(state.drafts.length)node(tray,'span',state.drafts.length+' · '+format(state.drafts.reduce((s,f)=>s+f.size,0)),'muted');
 syncSend();paint();body.scrollTop=peer&&(reset||bottom)?body.scrollHeight:reset?0:top;
}
$('search').placeholder=t('Search devices or files','搜索设备或文件','搜尋裝置或檔案');
$('search').oninput=()=>render(true);
$('attach').onclick=()=>{
 const sheet=show(t('Add attachment','添加附件','加入附件'));
 option(sheet,t('Photos','照片'),()=>call('pick','','image'));
 option(sheet,t('Files','文件','檔案'),()=>call('pick'));
 option(sheet,t('Folder','文件夹','資料夾'),()=>call('folder'));cancel(sheet);
};
$('attach').ariaLabel=t('Attach','附件');$('send').ariaLabel=t('Send','发送','傳送');
$('draft').placeholder=t('Message…','输入文字或链接…','輸入文字或連結…');
function syncSend(){$('send').disabled=!!state.preparing||!device(peer)||(!state.drafts.length&&!$('draft').value.trim());}
$('draft').oninput=()=>{
 const d=$('draft');d.style.height='auto';d.style.height=d.scrollHeight+'px';
 if(peer)drafts.set(peer,d.value);syncSend();
};
$('compose').onsubmit=e=>{
 e.preventDefault();if($('send').disabled)return;
 call('send',peer,$('draft').value);$('send').disabled=true;
 if(!state.drafts.length){$('draft').value='';$('draft').oninput();}
};
tabs.forEach((title,i)=>{
 const b=button(document.querySelector('nav'),'',()=>go(i),'');
 icon(b,['monitor-smartphone','arrow-left-right','folder','settings'][i]);b.append(title);
});
window.update=raw=>{
 const next=JSON.parse(raw);
 if(!next.devices)return;
 const incoming=next.shared&&next.shared!==state.shared;
 const renderSettings=state.name!==next.name||state.tree!==next.tree||state.receive!==next.receive;
 state=next;
 let changed=false;
 for(const d of state.devices)if(names[d.id]!==d.name){names[d.id]=d.name;changed=true;}
 if(changed)localStorage.setItem('names',JSON.stringify(names));
 if(state.error)notice(state.error);
 if(incoming)go(0);else if(tab!==3||renderSettings)render();
 const offer=state.offers[0],d=$('offer');
 if(!offer){offerId='';d.close();return;}
 if(offer.id===offerId)return;
 offerId=offer.id;d.replaceChildren();
 node(d,'h2',t('Receive from ','接收来自 ','接收來自 ')+offer.peer);
 node(d,'p',offer.name.slice(0,150));node(d,'small',offer.count+' · '+format(offer.size));
 for(const allow of [true,false])button(d,allow?t('Accept','接受'):t('Decline','拒绝','拒絕'),()=>{call('answer',offer.id,'',{allow});d.close();},allow?'':'secondary');
 d.oncancel=()=>call('answer',offer.id);
 d.showModal();
};
$('viewer').querySelector('button').onclick=()=>$('viewer').close();
window.goBack=()=>{
 if($('viewer').open){$('viewer').close();return true;}
 if($('offer').open){call('answer',offerId);$('offer').close();return true;}
 if($('sheet').open){$('sheet').close();return true;}
 if(peer||tab){go(0);return true;}
 return false;
};
document.addEventListener('visibilitychange',()=>{if(!document.hidden)call('refresh');else stopCamera();});
render();call('refresh');
