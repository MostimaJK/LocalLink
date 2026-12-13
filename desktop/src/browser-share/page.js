'use strict';
const lang = navigator.language.toLowerCase();
const language = lang.startsWith('zh') ? (/tw|hk|mo|hant/.test(lang) ? 2 : 1) : 0;
document.documentElement.lang = ['en','zh-Hans','zh-Hant'][language];
const t = (en, cn, tw) => [en,cn,tw][language];
const el = id => document.getElementById(id);
el('title').textContent=t('LocalLink group','LocalLink 共享群','LocalLink 共享群');
el('hint').textContent=t('Group messages are visible to members.','群成员均可查看消息。','群組成員均可查看訊息。');
el('draft').placeholder=t('Message the group…','给群组发消息…','傳送群組訊息…');
el('draft').oninput=()=>{const d=el('draft');d.style.height='auto';d.style.height=d.scrollHeight+'px';d.classList.toggle('tall',d.scrollHeight>48);el('send').disabled=!d.value.trim();};
el('draft').setAttribute('aria-label',el('draft').placeholder);
const svg=d=>'<svg viewBox="0 0 24 24" aria-hidden="true"><path d="'+d+'"/></svg>';
el('send').innerHTML=svg('M21 3 3 10l8 3 3 8 7-18ZM11 13 21 3');
el('send').setAttribute('aria-label',t('Send','发送','傳送'));
el('send').disabled=true;
el('host').textContent=location.hostname;
el('attach').innerHTML=svg('M12 5v14M5 12h14');
el('attach').setAttribute('aria-label',t('Add attachment','添加附件','加入附件'));
const modes=['auto','dark','light'];
function theme(mode){
 document.documentElement.dataset.mode=mode;
 el('mode').innerHTML=svg(mode==='dark'?'M20 15A9 9 0 0 1 9 4a9 9 0 1 0 11 11Z':mode==='light'?'M12 6a6 6 0 1 0 .01 0M12 1v2m0 18v2M1 12h2m18 0h2M4 4l2 2m12 12 2 2M4 20l2-2M18 6l2-2':'M12 3a9 9 0 1 0 .01 0M12 3v18');
 el('mode').title=t('Theme','主题','主題')+' · '+mode;
 document.querySelector('meta[name=theme-color]').content=getComputedStyle(document.documentElement).getPropertyValue('--bg').trim();
}
try{theme(localStorage.getItem('ll-mode')||'auto');}catch{theme('auto');}
el('mode').onclick=()=>{const mode=modes[(modes.indexOf(document.documentElement.dataset.mode)+1)%3];theme(mode);try{localStorage.setItem('ll-mode',mode);}catch{}};
function fit(){
 const v=window.visualViewport;
 if(v&&v.scale===1)document.documentElement.style.setProperty('--vh',v.height+'px');
}
window.visualViewport?.addEventListener('resize',fit);fit();
const waiting=t('Start a conversation or share a file.','发条消息，或分享一个文件。','傳送訊息或分享檔案。');
el('compose').onsubmit=async event=>{
  event.preventDefault(); const draft=el('draft'), text=draft.value;
  if (!text.trim() || el('send').disabled) return;
  el('send').disabled=true;
  try {
    if (!(await fetch('message',{method:'POST',body:text})).ok) throw Error();
    if(draft.value===text){draft.value='';draft.style.height='';draft.classList.remove('tall');}
    await refresh();
  } catch {el('status').textContent=t('Message failed. Try again.','消息发送失败，请重试。','訊息傳送失敗，請重試。');}
  finally {el('send').disabled=!draft.value.trim();}
};
const sender=(n,me)=>n===me?t('You','你','你'):n===0?t('Computer','电脑','電腦'):t('Phone','手机','手機')+' #'+n;
function append(parent,tag,text){const child=document.createElement(tag);child.textContent=text;parent.append(child);return child;}
function renderRoom(room) {
  el('members').textContent=room.members+' '+t('members','位成员','位成員');
  const feed=el('messages');
  const scroller=el('downloads');
  const atEnd=scroller.scrollHeight-scroller.scrollTop-scroller.clientHeight<60;
  const opened=new Set([...feed.querySelectorAll('details[open]')].map(d=>d.dataset.key));
  const folders=new Map();
  let last;
  const stamp=m=>new Date(m.time).toLocaleTimeString([],{hour:'2-digit',minute:'2-digit'});
  function bubble(m,parent){
    const row=append(parent,'li','');
    if(m.sender===room.me)row.className='mine';
    if(last&&last.sender===m.sender&&m.time-last.time<300000&&last.parent===parent)row.classList.add('joined');
    else append(row,'small',sender(m.sender,room.me)+' · '+stamp(m));
    last={...m,parent};
    return row;
  }
  feed.replaceChildren();
  const items=[...room.messages,...room.files].sort((a,b)=>a.time-b.time);
  for(const m of items){
    if(m.text!==undefined){
      const row=bubble(m,feed);
      append(row,'p',m.text);
      continue;
    }
    const f=m;
    let parent=feed,name=f.name;
    if(name.includes('/')){
      const root=name.split('/')[0],key=f.sender+'-'+root;
      if(!folders.has(key)){
        const group=append(feed,'details','');group.dataset.key=key;group.open=opened.has(key);
        const summary=append(group,'summary','');
        folders.set(key,{summary,body:append(group,'ul',''),count:0,size:0});
      }
      const dir=folders.get(key);parent=dir.body;dir.size+=f.size;
      dir.summary.innerHTML=svg('M3 5h7l2 3h9v12H3Z');
      dir.summary.append(root+' · '+(++dir.count)+' '+t('files','个文件','個檔案')+' · '+format(dir.size));
      name=name.slice(root.length+1);
      if(f.decision==='pending'&&!previous)parent.parentNode.open=true;
    }
    const row=bubble(f,parent);
    const caption=append(row,'p','');caption.className='file-name';
    caption.innerHTML=svg('M5 3h9l5 5v13H5ZM14 3v6h5M9 13h6m-6 4h4');
    caption.append(name+' · '+format(f.size));
    addActions(row,f);
    if(f.hasPreview && f.decision!=='reject'){
      const img=append(row,'img','');img.className='preview';img.alt=f.name;img.loading='lazy';img.src='preview/'+f.id;
      img.onclick=()=>view(img.src,f);
    }
    if(f.decision==='sent'){
      append(row,'small',f.ready?t('Shared','已分享','已分享'):t('Waiting','等待接收','等待接收'));
    }else if(f.decision==='pending'){
      const actions=append(row,'div','');actions.className='decision-actions';
      for(const [value,label] of [['reject',t('Reject','拒绝','拒絕')],['accept',t('Accept','接受','接受')]]){
        const button=append(actions,'button',label);button.dataset.decision=value;if(value==='reject')button.className='secondary';
        button.onclick=async()=>{
          for(const b of row.querySelectorAll('button')) b.disabled=true;
          try {if(!(await fetch('decision',{method:'POST',headers:{'X-File-Id':f.id,'X-Decision':value}})).ok)throw Error();await refresh();}
          catch {previous=undefined;el('status').textContent=t('Try again','请重试','請重試');await refresh();}
        };
      }
    }else if(f.decision==='accept' && f.ready){
      const link=append(row,'a',t('Download file','下载文件','下載檔案'));link.href=f.id;link.download=f.name.split('/').pop();
    }else append(row,'small',f.decision==='reject'?t('Declined','已拒绝','已拒絕'):t('Waiting for upload','等待上传','等待上傳'));
  }
  if(atEnd) scroller.scrollTop=scroller.scrollHeight;
}
let previous, loading = false;
el('pin-label').textContent=t('Enter the six digits shown on the computer','输入电脑上显示的六位配对码','輸入電腦上顯示的六位配對碼');
el('confirm').textContent=t('Connect','连接','連線');
const digits=value=>value.normalize('NFKC').replace(/[^0-9]/g,'').slice(0,6);
el('pin').addEventListener('input',()=>{el('pin').value=digits(el('pin').value);el('pair-status').textContent='';});
el('pin').addEventListener('paste',event=>{
  const text=event.clipboardData?.getData('text');
  if(text){event.preventDefault();el('pin').value=digits(text);}
});
let pairing=false;
el('pair').onsubmit=async event=>{
  event.preventDefault();
  if(pairing)return;
  pairing=true;el('confirm').disabled=true;
  try {
    const result=await fetch('pair',{method:'POST',headers:{'X-Pair-Code':el('pin').value}});
    if(result.ok){el('pin').value='';await refresh();return;}
    el('pair-status').textContent=[409,410,429].includes(result.status)
      ? t('Start a new sharing session on the computer.','请在电脑上重新开始共享。','請在電腦上重新開始共享。')
      : t('Check the code and try again.','请核对配对码后重试。','請核對配對碼後重試。');
  } catch { el('pair-status').textContent=t('Check Wi-Fi or scan a new code.','请检查 Wi-Fi 或重新扫码。','請檢查 Wi-Fi 或重新掃碼。'); }
  finally {pairing=false;el('confirm').disabled=false;}
};
async function refresh() {
  if (loading || document.hidden) return;
  loading = true;
  const controller=new AbortController(), timeout=setTimeout(()=>controller.abort(),10000);
  try {
    const response = await fetch('room',{signal:controller.signal});
    el('retry').hidden=true;
    if(response.status===401){previous=undefined;el('pair').hidden=false;el('uploads').hidden=true;el('downloads').hidden=true;return;}
    if (!response.ok) throw new Error();
    const room = await response.json();
    el('pair').hidden=true;el('uploads').hidden=false;el('downloads').hidden=false;
    el('empty').textContent = room.files.length || room.messages.length ? '' : waiting;
    el('pick').disabled=sending;el('attach').disabled=sending;el('send-files').disabled=sending;
    const key = JSON.stringify(room);
    if (key === previous) return;
    renderRoom(room);
    previous = key;
  } catch {
    el('downloads').hidden=false;
    el('members').textContent='';
    previous = undefined;
    el('retry').hidden=false;
    el('pick').disabled=true;el('attach').disabled=true;el('send-files').disabled=true;
    el('empty').textContent = t('Connection lost. Check Wi-Fi or scan a new code.','连接已断开，请检查 Wi-Fi 或重新扫码。','連線已中斷，請檢查 Wi-Fi 或重新掃碼。');
  } finally { clearTimeout(timeout); loading = false; }
}
async function previewPixels(file,edge) {
  if(!/^image\/(jpeg|png|webp|gif|avif|heic|heif|bmp)$/i.test(file.type))return;
  const url=URL.createObjectURL(file);
  try {
    const img=new Image();img.src=url;await img.decode();
    const scale=Math.min(1,edge/Math.max(img.naturalWidth,img.naturalHeight));
    const canvas=document.createElement('canvas');
    canvas.width=Math.max(1,Math.round(img.naturalWidth*scale));
    canvas.height=Math.max(1,Math.round(img.naturalHeight*scale));
    const ctx=canvas.getContext('2d');
    ctx.fillStyle='white';ctx.fillRect(0,0,canvas.width,canvas.height);ctx.drawImage(img,0,0,canvas.width,canvas.height);
    const rgba=ctx.getImageData(0,0,canvas.width,canvas.height).data;
    let rgb='';
    for(let i=0;i<rgba.length;i+=4)rgb+=String.fromCharCode(rgba[i],rgba[i+1],rgba[i+2]);
    return {width:canvas.width,height:canvas.height,rgb:btoa(rgb)};
  } catch {return undefined;} finally {URL.revokeObjectURL(url);}
}
let sending = false,controller;
const cancel=el('cancel-send');
cancel.textContent=t('Cancel transfer','取消本次发送','取消本次傳送');
cancel.onclick=()=>controller?.abort();
function finishSending(){
  sending=false;controller=null;cancel.hidden=true;el('meter').hidden=true;el('attach').disabled=false;renderPending();el('pick').disabled=false;el('pick').value='';refresh();
}
const cancelled=t('Transfer cancelled','已取消发送','已取消傳送');
el('send-files').onclick = async () => {
  if(sending||!pending.length)return;
  const files=pending.slice();
  el('attach').disabled=true;el('send-files').hidden=true;el('chips').replaceChildren();
  controller=new AbortController();cancel.hidden=false;
  const {signal}=controller;
  sending = true; el('pick').disabled = true;
  let completed = 0, tokens;
  try {
    el('status').textContent = t('Waiting for a recipient…','等待成员接受…','等待成員接受…');
    const manifest=[];
    const edge=Math.min(192,Math.floor(Math.sqrt(700000/files.length)));
    for(const file of files){if(signal.aborted)throw Error();manifest.push({name:file.webkitRelativePath||file.name,size:file.size,pixels:await previewPixels(file,edge)});}
    const offer = await fetch('offer', {method:'POST',signal,body:JSON.stringify(manifest)});
    if (!offer.ok) throw offer.status;
    tokens = await offer.json();
  } catch (status) {
    el('status').textContent = signal.aborted?cancelled:status === 403 ? t('Declined or expired','已拒绝或请求已过期','已拒絕或請求已過期') :
      status === 413 ? t('Session limit reached','已达到本次共享上限','已達本次共享上限') : t('Request failed','请求失败','請求失敗');
    finishSending();return;
  }
  for (const [index,file] of files.entries()) {
    if (!tokens[index]) continue;
    el('status').textContent = (completed + 1) + '/' + files.length + ' · ' + file.name;
    try {
      await upload(file,tokens[index],signal,index,files);
      pending.splice(pending.indexOf(file),1);
      completed++;
      el('status').textContent = t('Sent','已发送','已傳送') + ' · ' + completed + '/' + files.length;
    } catch (status) {
      const message = signal.aborted?cancelled:status === 413 ? t('Session limit reached','已达到本次共享上限','已達本次共享上限') :
        status === 507 ? t('Computer disk is full','电脑磁盘空间不足','電腦磁碟空間不足') :
        t('Could not send','发送失败','傳送失敗');
      el('status').textContent = message + ' · ' + file.name + ' (' + completed + '/' + files.length + ')';
      break;
    }
  }
  finishSending();
};

const pending=[];
function format(n){
 const u=Math.min(4,Math.floor(Math.log10(Math.max(1,n))/3));
 return +(n/1000**u).toFixed(2)+' '+['B','KB','MB','GB','TB'][u];
}
function renderPending(){
 const tray=el('chips');tray.replaceChildren();
 const groups=new Map();
 for(const file of pending){
  const key=file.webkitRelativePath?file.webkitRelativePath.split('/')[0]:file;
  if(!groups.has(key))groups.set(key,[]);
  groups.get(key).push(file);
 }
 for(const [key,rows] of groups){
  const chip=append(tray,'div','');chip.className='chip';
  const folder=typeof key==='string';
  chip.innerHTML=svg(folder?'M3 5h7l2 3h9v12H3Z':'M5 3h9l5 5v13H5ZM14 3v6h5');
  const name=folder?key:rows[0].name;
  append(chip,'span',name+' · '+(folder?rows.length+' · ':'')+format(rows.reduce((n,f)=>n+f.size,0)));
  const remove=append(chip,'button','×');remove.type='button';remove.className='icon';
  remove.setAttribute('aria-label',t('Remove ','移除 ','移除 ')+name);
  remove.onclick=()=>{for(const f of rows)pending.splice(pending.indexOf(f),1);renderPending();};
 }
 const send=el('send-files');send.hidden=!pending.length;send.disabled=false;
 send.textContent=t('Send files','发送文件','傳送檔案')+' · '+pending.length+' · '+format(pending.reduce((n,f)=>n+f.size,0));
}
function upload(file,token,signal,index,files){
 return new Promise((resolve,reject)=>{
  if(signal.aborted)return reject(0);
  const xhr=new XMLHttpRequest(),meter=el('meter'),start=performance.now();
  xhr.open('POST','upload');
  xhr.setRequestHeader('X-Upload-Token',token);
  xhr.setRequestHeader('X-File-Name',encodeURIComponent(file.webkitRelativePath||file.name));
  xhr.setRequestHeader('X-File-Size',String(file.size));
  meter.hidden=false;meter.max=file.size||1;meter.value=0;
  xhr.upload.onprogress=e=>{
   const loaded=Math.min(file.size,e.loaded),speed=loaded*1000/Math.max(1,performance.now()-start);
   meter.value=loaded;
   const eta=speed?Math.ceil((file.size-loaded)/speed):0;
   el('status').textContent=(index+1)+'/'+files.length+' · '+format(loaded)+' / '+format(file.size)+' · '+(loaded===file.size?t('Confirming…','等待确认…','等待確認…'):format(speed)+'/s'+(eta?' · '+eta+' s':''));
  };
  const abort=()=>xhr.abort();
  signal.addEventListener('abort',abort,{once:true});
  xhr.onloadend=()=>{signal.removeEventListener('abort',abort);if(xhr.status>=200&&xhr.status<300)resolve();else reject(xhr.status);};
  xhr.send(file);
 });
}
function closeButton(dialog){
 const button=append(dialog,'button',t('Cancel','取消','取消'));button.className='secondary';
 button.onclick=()=>dialog.close();
}
const tools=el('tools');
tools.querySelector('h2').textContent=t('Share','发送内容','傳送內容');
el('attach').onclick=()=>tools.showModal();
for(const [id,label,d] of [
 ['photos',t('Photos','照片','照片'),'M3 4h18v16H3ZM3 17l6-6 4 4 3-3 5 5M15 8h1'],
 ['camera',t('Camera','拍摄','拍攝'),'M3 7h4l2-3h6l2 3h4v13H3ZM16 13a4 4 0 1 1-8 0 4 4 0 1 1 8 0'],
 ['pick',t('Files','文件','檔案'),'M5 3h9l5 5v13H5ZM14 3v6h5'],
 ['folder',t('Folder','文件夹','資料夾'),'M3 5h7l2 3h9v12H3Z'],
 ['paste',t('Paste','粘贴','貼上'),'M9 5H5v16h14V5h-4M9 3h6v4H9Z'],
 ['text',t('Text','文字','文字'),'M4 5h16M12 5v15M9 20h6']
]){
 const input=el(id);
 if(id==='folder'&&!('webkitdirectory' in input)||id==='camera'&&!('capture' in input)||id==='paste'&&!navigator.clipboard?.readText)continue;
 const b=append(tools.querySelector('.choices'),'button','');b.innerHTML=svg(d);b.append(label);
 b.onclick=async()=>{
  tools.close();
  if(input){input.click();return;}
  const draft=el('draft');draft.focus();
  if(id==='paste')try{draft.value=(draft.value+await navigator.clipboard.readText()).slice(0,8192);draft.oninput();}catch{el('status').textContent=t('Paste into the message field','请在输入框内粘贴','請在輸入框內貼上');}
 };
 if(input)input.onchange=()=>{
  if(!sending){
   const next=Array.from(input.files);
   if(pending.length+next.length>100)el('status').textContent=t('Up to 100 files per session','每次共享最多 100 个文件','每次共享最多 100 個檔案');
   else{
    el('status').textContent='';
    for(const file of next)if(!pending.some(f=>(f.webkitRelativePath||f.name)===(file.webkitRelativePath||file.name)&&f.size===file.size&&f.lastModified===file.lastModified))pending.push(file);
    renderPending();
   }
  }
  input.value='';
 };
}
closeButton(tools);
function view(src,file){
 const dialog=el('viewer'),image=dialog.querySelector('img');
 image.src=src;image.alt=file.name;
 dialog.showModal();dialog.querySelector('button').onclick=()=>dialog.close();
 dialog.onclose=()=>image.removeAttribute('src');
}
function addActions(row,f){
 let timer;
 const show=()=>{
  clearTimeout(timer);
  const sheet=el('actions');if(sheet.open)return;
  sheet.replaceChildren();append(sheet,'h2',f.name);append(sheet,'p',format(f.size)+' · '+new Date(f.time).toLocaleString());
  if(f.decision==='accept'&&f.ready){
   const download=append(sheet,'a',t('Download','下载文件','下載檔案'));download.href=f.id;download.download=f.name.split('/').pop();
   if(navigator.canShare&&f.size<=16*1024*1024){
    const share=append(sheet,'button',t('Share…','系统分享','系統分享'));
    share.onclick=async()=>{
     try{
      const response=await fetch(f.id);if(!response.ok)throw Error();
      const files=[new File([await response.blob()],download.download)];
      if(!navigator.canShare({files}))throw Error();
      await navigator.share({files});sheet.close();
     }catch(e){if(e.name!=='AbortError')share.textContent=t('Download to share','请下载后分享','請下載後分享');}
    };
   }
  }
  const copy=append(sheet,'button',t('Copy name','复制文件名','複製檔名'));
  copy.onclick=async()=>{try{await navigator.clipboard.writeText(f.name);sheet.close();}catch{const r=document.createRange();r.selectNodeContents(sheet.querySelector('h2'));getSelection().removeAllRanges();getSelection().addRange(r);}};
  closeButton(sheet);sheet.showModal();
 };
 row.oncontextmenu=e=>{e.preventDefault();show();};
 row.onpointerdown=e=>{if(e.target.closest('a,button'))return;timer=setTimeout(()=>{if(row.isConnected)show();},500);};
 for(const event of ['pointermove','pointerup','pointercancel'])row.addEventListener(event,()=>clearTimeout(timer));
}
for(const d of document.querySelectorAll('dialog'))d.addEventListener('click',e=>{if(e.target===d)d.close();});
el('retry').textContent=t('Reconnect','重新连接','重新連線');
el('retry').onclick=refresh;
window.addEventListener('online',refresh);
document.addEventListener('visibilitychange',refresh);
refresh();setInterval(refresh,3000);
