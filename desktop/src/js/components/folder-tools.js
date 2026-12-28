'use strict';
window.FolderTools=(()=>{
 const t=(...labels)=>window.LocalSendPanel.text(...labels);
 const mode=m=>m==='send'?t('僅傳送','仅发送','Send only'):m==='receive'?t('僅接收','仅接收','Receive only'):t('雙向同步','双向同步','Two-way sync');
 const issue=code=>({
  busy:t('檔案被佔用或未獲授權，請關閉編輯器並檢查權限。','文件被占用或无权读写，请关闭编辑器并检查权限。','Close the file and check access rights.'),
  offline:t('請在對方上線後重新比對。','请在对方上线后重新比对。','Compare again when the peer is online.'),
  space:t('磁碟空間不足，請清理後重試。','磁盘空间不足，请清理后重试。','Free disk space and retry.'),
  access:t('目錄或權限有變，請重新檢查關聯。','目录或权限已变化，请重新检查关联。','Review the link and its permissions.')
 }[code]||t('請確認對方已上線並重新比對。','请确认对方在线并重新比对。','Check the connection and compare again.'));
 function scope({icon,item,link,render,esc,btn,run,refresh}){
  const roots=new Set(item.only||[]);
  let parent='',state;
  const checked=v=>v?' checked':'';
  const whitelist=t('只同步選定目錄','只同步选定目录','Only selected folders');
  const ignore=t('忽略此目錄','忽略此目录','Ignore folder');
  const restore=t('恢復同步','恢复同步','Resume sync');
  const read=async()=>{
   state=await link('scope',{id:item.id,name:parent});
   const all=new Set([...state.mine,...state.names]);
   for(const rule of [...(item.excluded||[]),...state.otherExcluded,...roots]){
    if(!parent||rule.startsWith(parent+'/'))all.add(rule.slice(parent?parent.length+1:0).split('/')[0]);
   }
   return [...all].sort().map(n=>parent?parent+'/'+n:n);
  };
  return (async()=>{
   let names=await read();
   render(t('同步範圍','同步范围','Sync scope'),'<section class="scope-options"><b>'+icon('folder')+''+esc(item.name)+'<span class="scope-peer"></span></b><div class="scope-modes">'+
    ['both','send','receive'].map(m=>'<label><input type="radio" name="scope-mode" value="'+m+'"'+checked(m===(item.mode||'both'))+'>'+icon({both:'arrow-left-right',send:'arrow-up',receive:'arrow-down'}[m])+mode(m)+'</label>').join('')+
    '</div><label class="scope-filter"><input type="checkbox" id="scope-only"'+checked(item.only)+'>'+whitelist+'</label><p id="scope-summary"></p></section>'+
    '<div class="scope-nav"><strong id="scope-path"></strong><button id="scope-up">'+icon('arrow-up')+''+t('上一層','上一级','Up')+'</button></div><section id="scope-tree"></section>'+
    '<div class="scope-actions">'+btn('estimate',t('估算可釋放空間','估算可释放空间','Estimate space'))+btn('applyPolicy',t('儲存範圍','保存范围','Save scope'),'','primary')+'</div>',true);
   const dlg=document.querySelector('dialog.ll-folders[open]'),q=s=>dlg.querySelector(s);
   const only=q('#scope-only');
   const current=()=>q('[name=scope-mode]:checked').value;
   function paint(){
    q('#scope-path').textContent=parent||t('根目錄','根目录','Root folder');
    q('#scope-up').disabled=!parent;
    const summary=only.checked?t('不含根目錄檔案，已選','不含根目录文件，已选','Root files excluded. Selected')+' · '+([...roots].join(', ')||'0'):t('包含所有未忽略的檔案','包含所有未忽略的文件','All non-ignored files');
    q('#scope-summary').textContent=summary;
    q('.scope-peer').textContent=(state.available?t('對方','对方','Peer')+' '+mode(state.remote.mode)+(state.remote.only?' · '+state.remote.only.join(', '):''):t('對方離線或版本過舊','对方离线或版本过旧','Peer offline or outdated'));
    const tree=q('#scope-tree');tree.replaceChildren();
    for(const path of names){
     const name=path.split('/').pop(),excluded=item.excluded?.includes(path),other=state.otherExcluded.includes(path);
     const inherited=[...roots].some(n=>path.startsWith(n+'/'));
     const row=document.createElement('div');row.className='ws-line scope-row';
     const status=other?t('對方已忽略','对方已忽略','Ignored by peer'):excluded?t('已忽略','已忽略','Ignored'):state.mine.includes(name)?state.names.includes(name)?t('雙方','双方','Both'):t('本機','本机','Local'):t('對方','对方','Peer');
     row.innerHTML='<input type="checkbox" aria-label="'+esc(path)+'"><button class="scope-open" title="'+esc(path)+'">'+icon(excluded||other?'folder-minus':'folder')+'<span>'+esc(name)+'</span>'+icon('chevron-right')+'</button><small>'+status+'</small><button class="scope-rule">'+(excluded?restore:ignore)+'</button>';
     const box=row.firstChild;
     row.classList.toggle('is-muted',!!excluded||other);box.hidden=!only.checked;box.checked=inherited||roots.has(path);
     box.indeterminate=!box.checked&&[...roots].some(n=>n.startsWith(path+'/'));
     box.disabled=inherited||!!excluded||other;
     box.onchange=()=>{if(box.checked)roots.add(path);else roots.delete(path);paint();tree.querySelectorAll('input')[names.indexOf(path)]?.focus({preventScroll:true})};
     const open=row.querySelector('.scope-open');
     open.disabled=!!excluded||other;
     open.onclick=()=>navigate(path);
     row.lastChild.disabled=other&&!excluded;
     row.lastChild.onclick=()=>run(async()=>{
      if(!confirm(path+'\n'+(excluded?restore:ignore)+' · '+t('立即套用至子目錄，保留已有檔案。恢復後可能自動傳輸。','立即应用于子目录，保留已有文件。恢复后可能自动传输。','Applies immediately to all descendants. No deletion. Resuming may start transfers.')))return;
      const links=await link(excluded?'include':'exclude',{id:item.id,name:path});
      Object.assign(item,links.find(i=>i.id===item.id));
      names=await read();paint();
     });
     row.oncontextmenu=e=>{e.preventDefault();row.lastChild.click()};
     tree.append(row);
    }
    window.lucide.createIcons({root:tree});
    q('#scope-up').hidden=!parent;
    q('[data-act=estimate]').hidden=!item.excluded?.length;
    if(!names.length)tree.textContent=t('沒有子目錄','没有子目录','No subfolders');
    q('[data-act=applyPolicy]').disabled=!item.allowed;
    q('#scope-only').disabled=!item.allowed;
    for(const option of dlg.querySelectorAll('[name=scope-mode]'))option.disabled=!item.allowed;
    if(!item.allowed)q('#scope-summary').textContent+=' · '+t('請先允許此目錄同步','请先允许此目录同步','Enable folder sync first');
    q('[data-act=estimate]').disabled=!item.allowed||!item.excluded?.length;
   }
   function navigate(path){run(async()=>{parent=path;names=await read();paint()})}
   q('#scope-up').onclick=()=>navigate(parent.split('/').slice(0,-1).join('/'));
   only.onchange=paint;
   const footer=dlg.querySelector('footer');
   footer.replaceChildren(q('.scope-actions'));
   q('[data-act=applyPolicy]').onclick=()=>run(async()=>{
    const value={mode:current(),only:only.checked?[...roots]:null};
    if(!confirm(mode(value.mode)+'\n'+q('#scope-summary').textContent+'\n'+q('.scope-peer').textContent+'\n'+t('將停用本機自動同步，請重新比對。','将关闭本机自动同步，请重新比对。','This turns off local auto-sync. Compare again.')))return;
    await refresh(await link('policy',{id:item.id,value}));
   });
   q('[data-act=estimate]').onclick=()=>run(async()=>{
    const files=await link('estimate',{id:item.id});
    render(t('空間估算','空间估算','Space estimate'),'<p>'+t('只列出本機忽略且對方有相同內容的檔案。不會刪除。','仅列出本机忽略且对方有相同内容的文件。不会删除。','Ignored local files with matching peer content. No files deleted.')+'</p><b>'+Notices.fmt(files.reduce((n,f)=>n+f.size,0))+'</b>'+files.map(f=>'<p>'+esc(f.name)+' · '+Notices.fmt(f.size)+'</p>').join(''),true);
   });
   paint();
  })();
 }
 function text(container,{mine,peer}){
  if(mine==null||peer==null)return;
  const lines=[mine,peer].map(v=>v.split(/\r?\n/));
  if(lines.some(group=>group.length>3000))return;
  container.className='sync-text';
  for(const [side,label] of [t('本機','本机','Local'),t('對方','对方','Peer')].entries()){
   const col=document.createElement('div');
   const title=document.createElement('b');title.textContent=label;col.append(title);
   lines[side].forEach((line,i)=>{
    const el=document.createElement('pre');el.textContent=(i+1)+'  '+line;
    if(lines[1-side][i]!==line)el.className='different';
    col.append(el);
   });
   container.append(col);
  }
 }
 return {scope,text,issue,mode};
})();
