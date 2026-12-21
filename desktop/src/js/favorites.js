'use strict';
window.Favorites=(()=>{
 const api=window.orbitAPI,panel=window.LocalSendPanel,t=panel.text,esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
 const title=()=>t('我的收藏','我的收藏','My Favorites'),label=()=>t('加入我的收藏','添加到我的收藏','Save to My Favorites');
 const content=window.FavoriteContent;
 let overview;
 const scopeLabels=()=>({week:t('最近 7 天','最近 7 天','Last 7 days'),untagged:t('未分類','未分类','Untagged'),large:'≥ 100 MiB',duplicates:t('重複附件','重复附件','Duplicate files'),unreadImages:t('待辨識圖片','待识别图片','Images awaiting OCR')});
 let gallery=true,dragIndex=-1;
 const isMarkdown=r=>!r.removed&&r.size<=2097152&&/\.(md|markdown)$/i.test(r.name);
 const isGrid=()=>kind==='image'&&gallery&&!trash&&list.length>0;
 const findText=()=>['calendar','search'].includes(view)?query:'';
 const collectionIcon='gallery-vertical-end';
 const icon=k=>panel.conversationIcon(k),call=(op,args={})=>api.invoke('ll-favorites',{op,...args});
 const button=(action,k,name,show=false,cls='')=>'<button type="button" data-do="'+action+'" class="'+cls+'" title="'+esc(name)+'" aria-label="'+esc(name)+'">'+(k?icon(k):'')+(show?esc(name):'')+'</button>';
 const toast=(msg,error=false)=>window.Toast?.show(title(),msg,error?'error':'success');
 const fail=e=>toast(String(e.message||e).replace(/^.*?Error: /,''),true);
 const guard=fn=>async(...a)=>{try{return await fn(...a)}catch(e){fail(e)}};
 const $=s=>root?.querySelector(s),all=s=>[...root.querySelectorAll(s)];
 const {kinds,dayKey}=window.ConversationBrowser;
 const words=()=>({save:t('儲存','保存','Save'),cancel:t('取消','取消','Cancel'),close:t('關閉','关闭','Close'),search:t('搜尋收藏','搜索收藏','Search favorites'),calendar:t('按日期查找','按日期查找','Jump to date'),multi:t('多選','多选','Select'),forward:t('轉發','转发','Forward'),copy:t('複製','复制','Copy'),tags:t('標籤','标签','Tags'),trash:t('資源回收筒','回收站','Trash'),remove:t('移至資源回收筒','移至回收站','Move to trash'),purge:t('永久刪除','永久删除','Delete forever'),restore:t('還原','还原','Restore'),pin:t('置頂','置顶','Pin'),organize:t('整理建議','整理建议','Organize'),settings:t('收藏設定','收藏设置','Preferences'),empty:t('沒有符合的收藏','没有匹配的收藏','No matches'),export:t('匯出','导出','Export'),ocr:t('辨識圖片文字','识别图片文字','Recognize text'),open:t('開啟副本','打开副本','Open a copy'),file:t('加入檔案','添加文件','Attach files'),folder:t('加入資料夾','添加文件夹','Add folder')});
 const localDate=key=>new Date(key+'T12:00:00').toLocaleDateString(window.I18n.locale,{year:'numeric',month:'short',day:'numeric'});
 const clock=r=>new Date(r.created).toLocaleTimeString(window.I18n.locale,{hour:'2-digit',minute:'2-digit',hour12:false});
 let hasEarlier=false,root,locale,kind='',scope='',view='',query='',draft='',staged=[],reply=null,trash=false,multi=false,selected=new Map(),list=[],results=[],lastChoice,focus=-1,day=dayKey(new Date()),month=day.slice(0,7),generation=0,sideVersion=0,timer,saving=false,observer,returnAt='',currentDialog;
 const conditions=()=>({kind,scope,trash});
 const selectedIds=()=>[...selected.keys()];
 const nav=(host,q)=>{
   if(api.dbGetSetting('favorites.hidden',false)||(q&&!title().toLowerCase().includes(q)))return;
   const el=document.createElement('button');
   const active=window.store.getState().activeChatId==='ll-saved';
   el.type='button';
   el.className='ll-side-row fv-entry'+(active?' is-selected':'');
   el.setAttribute('aria-current',String(active));
   el.innerHTML='<span class="avatar avatar-md">'+icon(collectionIcon)+'</span><span class="list-row-title">'+title()+'</span><span class="fv-pin" aria-hidden="true">'+icon('pin')+'</span>';
   el.onclick=e=>{e.stopPropagation();window.store.setState({activeTab:'dms',activeChatId:'ll-saved'})};
   host.insertBefore(el,host.querySelector('.ll-device-row')||host.querySelector('.ll-device-hint')?.nextSibling||null);
 };
 async function transfer(r){
   try{
     const peer=window.store.getState().friends.find(p=>p.userId===r.peerId);
     await call('transfer',{id:r.id,source:peer?window.LocalLinkDevices.name(peer):r.peerId});
     toast(t('已加入我的收藏','已添加到我的收藏','Saved'));
   }catch(e){fail(e)}
 }
 function show(name,html){
   currentDialog?.close();
   currentDialog?.remove();
   const d=currentDialog=document.createElement('dialog');
   d.className='fv-dialog';d.innerHTML='<div class="fv-row"><h3>'+esc(name)+'</h3>'+button('close','x',words().close)+'</div>'+html;
   d.querySelector('[data-do=close]').onclick=()=>d.close();
   document.body.append(d);d.onclose=()=>{d.remove();if(currentDialog===d)currentDialog=null};
   d.showModal();return d;
 }
 function render(host){
   host.style.display='flex';
   if(root?.isConnected&&locale===window.I18n.locale)return;
   locale=window.I18n.locale;const w=words();
   root=document.createElement('section');root.className='fv';host.replaceChildren(root);
   root.innerHTML='<div class="fv-main"><header><div class="fv-row"><div class="fv-head"><h2>'+title()+'</h2><small>'+icon('lock-keyhole')+'<span id="fv-count"></span></small></div>'+
     button('search','search',w.search+' (Ctrl+F)')+button('calendar','calendar-days',w.calendar+' (Ctrl+G)')+button('overview','chart-column',t('收藏概覽','收藏概览','Overview'))+button('organize','sparkles',w.organize)+button('multi','list-checks',w.multi,true)+button('settings','settings',w.settings,true,'fv-settings-button')+
     '</div><div class="fv-row fv-types"></div></header><div class="fv-viewport"><div class="fv-feed"></div><div class="fv-back"></div><section class="fv-stats" id="fv-stats" hidden></section><aside class="ll-browse-popup" hidden></aside></div><footer></footer></div>';
   overview=window.FavoriteOverview({host:$('.fv-stats'),trigger:$('[data-do=overview]'),t,icon,esc,call,guard,kinds:kinds(),scopeLabels:scopeLabels(),dayKey,localDate,words:w,size:n=>panel.size(n),
     choose:async(action,value)=>{
       if(action==='suggestions')return organize();
       view='';scope=kind=query='';trash=false;
       if(action==='kind')kind=value;
       if(action==='trash')trash=true;
       if(action==='scope')scope=value;
       if(action==='tag'){view='search';query='#"'+value+'"'}
       if(action==='date'){view='calendar';day=value;month=day.slice(0,7)}
       await refresh();
     }
   });
   root.onclick=guard(action);
   window.ConversationBrowser.bindComposerFocus($('.fv-feed'),()=>$('#fv-draft'));
   root.ondragover=e=>{e.preventDefault();if(!trash&&!multi&&dragIndex<0)root.classList.add('drag')};
   root.ondragleave=e=>{if(!root.contains(e.relatedTarget))root.classList.remove('drag')};
   root.ondrop=e=>{e.preventDefault();e.stopPropagation();root.classList.remove('drag');if(!trash&&!multi)stage([...e.dataTransfer.files])};
   observer?.disconnect();
   observer=new IntersectionObserver(entries=>{
     for(const {target,isIntersecting} of entries)if(isIntersecting){
       observer.unobserve(target);call('preview',{uid:target.dataset.image}).then(src=>target.src=src).catch(()=>target.remove());
     }
   },{root:$('.fv-feed'),rootMargin:'200px'});
   filters();footer();guard(load)();guard(side)();
 }
 function filters(){
   const w=words();
   $('.fv-types').innerHTML=Object.entries(kinds()).map(([k,v])=>button('type-'+k,'',v,true,k===kind&&!scope&&!trash?'active':'')).join('')+
     (kind==='image'&&!trash?button('gallery',gallery?'list':'layout-grid',gallery?t('時間軸','时间线','Timeline'):t('圖片牆','图片墙','Gallery')):'')+
     button('library','tags',w.tags,false,scope?'active push':'push')+button('trash','trash-2',w.trash,false,trash?'active':'');
   if(scope)$('.fv-types').insertAdjacentHTML('afterbegin',button('scope-'+scope,'x',scopeLabels()[scope],true,'active'));
   $('h2').textContent=trash?w.trash:title();
   $('[data-do=multi]').innerHTML=multi?w.cancel:icon('list-checks')+w.multi;
 }
 function recognition(r){
   if(r.kind!=='image'||trash)return '';
   const state=r.ocrState||(r.recognized?'done':'');
   if(!state)return '';
   const busy=['queued','running'].includes(state);
   const captions={
     queued:t('等待辨識','等待识别','Queued'),running:t('辨識中','识别中','Recognizing'),
     failed:t('辨識失敗 · 重試','识别失败 · 重试','Failed · Retry'),empty:t('未找到文字','未找到文字','No text found'),
     done:t('已辨識','已识别','Recognized')
   };
   const done=state==='done';
   return '<span class="fv-ocr '+state+'" role="status">'+
     (busy?icon(state==='queued'?'clock':'loader-circle')+captions[state]:
      button(done?'recognized':'ocr',done?'scan-text':'refresh-cw',captions[state],true))+'</span>';
 }
 const copyImageLabel=()=>t('複製圖片','复制图片','Copy image');
 const copyTextLabel=()=>t('複製文字','复制文字','Copy text');
 function quickCopy(r){
   if(trash||multi)return '';
   if(r.kind==='image')return button('copy-image','copy',copyImageLabel(),false,'fv-quick-copy');
   return r.body?button('copy','copy',copyTextLabel(),false,'fv-quick-copy'):'';
 }
 function tile(r){
   return '<article data-uid="'+r.uid+'" class="fv-tile '+(selected.has(r.uid)?'chosen':'')+'">'+
     '<button data-do="expand" class="fv-thumb" title="'+esc(r.name)+'">'+icon('image')+'<img data-image="'+r.uid+'" alt="'+esc(r.name)+'"></button>'+
     (multi?'<span class="fv-check">'+(selected.has(r.uid)?icon('check'):'')+'</span>':button('more','ellipsis',t('更多操作','更多操作','More'),false,'fv-more'))+
     quickCopy(r)+'<div class="fv-caption"><span>'+esc(r.body||r.name)+'</span><time>'+clock(r)+'</time></div>'+recognition(r)+'</article>';
 }
 function bodyMarkup(text){
   return content.formatted(text)?content.markdown(text):'<span class="fv-plain">'+esc(text)+'</span>';
 }
 const readMore=()=>t('展開全文','展开全文','Read more');
 const collapse=()=>t('收起','收起','Collapse');
 function row(r){
   const tags=JSON.parse(r.tags),time='<time>'+clock(r)+'</time>';
   const inline=r.body&&!r.name&&!r.pinned&&!tags.length&&!r.source&&!r.ref&&!content.formatted(r.body);
   const markup=r.body?'<div class="fv-text fv-md'+(r.length>800?' excerpt':'')+'">'+bodyMarkup(r.body)+(inline?time:'')+'</div>':'';
   const toggle=r.body?button('read-more','chevrons-down',readMore(),true,'fv-tag')+(inline?time:''):'';
   const meta=inline?'':'<div class="fv-row fv-meta">'+(r.pinned?icon('pin'):'')+
     tags.map(tag=>'<button class="fv-tag" data-do="tag" data-tag="'+esc(tag)+'"># '+esc(tag)+'</button>').join('')+
     recognition(r)+'<span>'+esc(r.source)+'</span>'+time+'</div>';
   return '<article data-uid="'+r.uid+'" class="'+(selected.has(r.uid)?'chosen':'')+'">'+
    (multi?'<span class="fv-check">'+(selected.has(r.uid)?icon('check'):'')+'</span>':'')+
    '<div class="fv-bubble">'+(r.ref?button('ref','reply',t('原始收藏','原收藏','Original'),true,'fv-tag'):'')+
    (r.kind==='image'?'<img data-image="'+r.uid+'" data-do="expand" alt="'+esc(r.name)+'">':'')+
    (r.name&&r.kind!=='image'?'<button data-do="'+(isMarkdown(r)?'markdown':'open')+'" class="fv-file">'+icon(r.kind==='file'?'file-text':r.kind==='video'?'film':'music')+'<span>'+esc(r.name)+'<small>'+panel.size(r.size)+'</small></span></button>':'')+
    markup+toggle+meta+'</div>'+quickCopy(r)+
    (multi?'':button('more','ellipsis',t('更多操作','更多操作','More'),'','fv-more'))+'</article>';
 }
 function checkExcerpt(block){
   if(block.classList.contains('expanded'))return;
   const clipped=block.scrollHeight>block.clientHeight+1;
   block.classList.toggle('clipped',clipped);
   block.nextElementSibling.hidden=!clipped&&!block.classList.contains('excerpt');
 }
 const excerptObserver=new ResizeObserver(entries=>{
   for(const {target} of entries)if(target.isConnected)checkExcerpt(target);
 });
 async function toggleExcerpt(b,r){
   const block=b.previousElementSibling;
   const expand=!block.classList.contains('expanded');
   if(expand){
     const full=block.classList.contains('excerpt')?await call('read',{uid:r.uid}):r;
     if(!b.isConnected)return;
     if(r.length>2000||full.body.split('\n',41).length>40)return details(full,false,true);
     if(block.classList.contains('excerpt')){
       const time=block.querySelector('time');
       block.classList.remove('excerpt');
       block.innerHTML=bodyMarkup(full.body);
       if(time)block.append(time);
       content.codeButtons(block,icon,words().copy);
       content.highlight(block,findText());
     }
   }
   block.classList.toggle('expanded',expand);
   block.classList.remove('clipped');
   if(!expand)checkExcerpt(block);
   const label=expand?collapse():readMore();
   b.innerHTML=icon(expand?'chevrons-up':'chevrons-down')+label;
   b.title=label;b.setAttribute('aria-label',label);b.setAttribute('aria-expanded',String(expand));
   const feed=$('.fv-feed');
   if(block.getBoundingClientRect().top<feed.getBoundingClientRect().top||b.getBoundingClientRect().bottom>feed.getBoundingClientRect().bottom)
     block.scrollIntoView({block:'start'});
 }
 // Thumbnail decoding and collapsing a multiline draft can both resize the feed
 // after the initial scroll. Follow only until the reader scrolls away.
 let tailObserver;
 function followLatest(feed){
   const pin=()=>{feed.scrollTop=feed.scrollHeight};
   pin();
   const observer=tailObserver=new ResizeObserver(pin);
   observer.observe(feed);
   for(const image of feed.querySelectorAll('[data-image]'))observer.observe(image);
   feed.onscroll=()=>{
     if(feed.scrollHeight-feed.clientHeight-feed.scrollTop>3){
       observer.disconnect();feed.onscroll=null;
     }
   };
 }
 function paint(at='',scroll=true){
   const feed=$('.fv-feed'),w=words();let prev='';
   observer.disconnect();excerptObserver.disconnect();tailObserver?.disconnect();feed.onscroll=null;
   const old=feed.scrollTop;
   feed.classList.toggle('fv-grid',isGrid());
   feed.classList.toggle('selecting',multi);
   feed.innerHTML=(hasEarlier?button('older','chevron-up',t('較早的收藏','更早的收藏','Earlier'),true,'fv-page'):'')+
    list.map(r=>{const date=r.day!==prev?'<div class="ll-date">'+localDate(r.day)+'</div>':'';prev=r.day;return date+(isGrid()?tile(r):row(r))}).join('')+
    (returnAt?button('newer','chevron-down',t('較新的收藏','较新的收藏','Newer'),true,'fv-page'):'');
   if(!list.length)feed.innerHTML='<div class="fv-empty">'+icon(trash?'trash-2':collectionIcon)+'<h3>'+(kind||scope||trash?w.empty:t('把好想法留在這裡','把好想法留在这里','Keep your ideas here'))+'</h3><p>'+(kind||scope||trash?'':t('貼上文字、截圖或拖入檔案。只有你能在這台電腦上查看。','粘贴文字、截图或拖入文件。仅保存在本机。','Paste text, screenshots or drop files. Saved on this device.'))+'</p></div>';
   content.codeButtons(feed,icon,w.copy);
   for(const r of list)if(r.length>800){
     const block=feed.querySelector('[data-uid="'+r.uid+'"] .fv-text');
     block?.querySelector('.fv-code:last-child [data-do=copy-code]')?.remove();
   }
   content.highlight(feed,findText());
   for(const block of feed.querySelectorAll('.fv-text')){
     checkExcerpt(block);excerptObserver.observe(block);
   }
   all('[data-image]').forEach(el=>observer.observe(el));
   feed.querySelectorAll('article').forEach(el=>el.oncontextmenu=e=>{
     const selection=window.getSelection();
     if(selection?.toString()&&el.contains(selection.anchorNode))return;
     e.preventDefault();e.stopPropagation();if(!multi)menu(list.find(r=>r.uid===el.dataset.uid),e.clientX,e.clientY);
   });
   $('.fv-back').innerHTML=returnAt?button('latest','arrow-down',t('回到最新','回到最新','Latest'),true):'';
   if(at){
     const target=feed.querySelector('[data-uid="'+at+'"]');
     target?.scrollIntoView({block:'center'});target?.classList.add('flash');
   }else if(scroll&&!returnAt)followLatest(feed);
   else feed.scrollTop=scroll?feed.scrollHeight:old;
 }
 async function load(opts={},scroll=true){
   const ver=++generation;
   const [{items,total}]=await Promise.all([call('list',{...conditions(),...opts,limit:51}),content.init()]);
   if(ver!==generation||!root?.isConnected)return;
   if((opts.before||opts.after)&&!items.length){toast(words().empty);return}
   hasEarlier=!!opts.after||items.length>50;
   returnAt=opts.before||(opts.after&&items.length>50)||opts.until?'older':'';
   list=opts.after?items.slice(0,50):items.slice(0,50).reverse();
   $('#fv-count').textContent=t('本機儲存','本机保存','Local only')+' · '+total;
   paint('',scroll);
 }
 async function jump(uid){
   const r=await call('read',{uid});if(r.removed!==+trash)throw Error(words().empty);
   const ver=++generation;
   const [older,newer]=await Promise.all([call('list',{...conditions(),until:r.id,limit:26}),call('list',{...conditions(),after:r.id,limit:26})]);
   if(ver!==generation)return;
   hasEarlier=older.items.length>25;
   list=[...older.items.slice(0,25).reverse(),...newer.items.slice(0,25)];returnAt=newer.items.length>25?'older':'';paint(uid);
   if(view==='search'&&findText()){
     const target=$('[data-uid="'+uid+'"]'),body=target?.querySelector('.fv-text');
     const match=body?.querySelector('mark');
     const hit=results.find(item=>item.uid===uid);
     if(hit?.ocrMatch)details(r,true);
     else if(hit?.snippet&&(!match||match.getBoundingClientRect().bottom>body.getBoundingClientRect().bottom))details(r);
   }
   if(view==='search'&&root.clientWidth<720){view='';await side()}
 }
 function footer(){
   const w=words(),el=$('footer');
   if(multi){
     const total=[...selected.values()].reduce((a,b)=>a+b,0);
     el.innerHTML='<div class="fv-row fv-bulk">'+button('all','check-check',selected.size?t('取消全選','取消全选','Clear'):t('全選','全选','All'),true)+'<small>'+selected.size+' · '+panel.size(total)+'</small><span class="push"></span>'+
       (trash?button('restore','undo-2',w.restore,true)+button('purge','trash',w.purge):button('tags','tag',w.tags)+button('copy','copy',w.copy)+button('export','download',w.export)+button('remove','trash-2',w.remove)+button('forward','forward',w.forward,true,'primary'))+'</div>';
     el.querySelectorAll('button:not([data-do=all])').forEach(b=>b.disabled=!selected.size);return;
   }
   if(trash){el.innerHTML='<small>'+t('只會刪除收藏副本，原始檔案不受影響。','只会删除收藏副本，原始文件不受影响。','Only saved copies are affected.')+'</small>';return}
   el.innerHTML='<div class="ll-compose-wrapper ll-capsule fv-input"><div class="fv-stage"></div>'+button('file','file',w.file,false,'ll-icon-button')+button('folder','folder-plus',w.folder,false,'ll-icon-button')+
    '<textarea id="fv-draft" rows="1"></textarea><div class="ll-draft-details" hidden></div>'+button('save','send',t('收藏','收藏','Save'),false,'primary ll-send')+'</div>';
   const input=$('#fv-draft');input.value=draft;
   const saveButton=el.querySelector('[data-do=save]');
   input.oninput=()=>{
     draft=input.value;
     // Set the initial color before scrollHeight flushes the first layout.
     saveButton.disabled=saving||(!draft.trim()&&!staged.length);
     const capsule=input.parentElement,scroll=input.scrollTop;
     capsule.classList.remove('ll-multiline');
     if(!staged.length&&!reply&&draft&&(draft.includes('\n')||input.clientHeight>26||input.scrollHeight>input.clientHeight))
       capsule.classList.add('ll-multiline');
     if(scroll)input.scrollTop=scroll;
   };
   input.onkeydown=e=>{if(e.key==='Enter'&&!e.shiftKey&&!e.isComposing&&e.keyCode!==229){e.preventDefault();guard(save)()}};
   input.onpaste=e=>{
     const files=e.clipboardData?.files;
     if(!files?.length||e.defaultPrevented)return;
     e.preventDefault();e.stopPropagation();stage([...files]);
   };
   showStaged();
 }
 function stage(files){
   if(saving)return;
   const start=staged.length;
   for(const f of files){
     const p=typeof f==='string'?f:api.getPathForFile(f);
     if(p)staged.push({path:p,name:p.split(/[\\/]/).pop()});
     else if(f.type.startsWith('image/'))staged.push({file:f,name:f.name,url:URL.createObjectURL(f)});
   }
   const disk=staged.slice(start).filter(s=>s.path);
   if(disk.length){
     const summary=panel.summarize(disk.map(s=>s.path));
     disk.forEach((s,i)=>s.metadata=summary.then(result=>result.items?.[i]));
   }
   showStaged();$('#fv-draft')?.focus();
 }
 function removeStage(index){
   if(saving||index<0||index>=staged.length)return;
   for(const s of staged.splice(index,1))if(s.url)URL.revokeObjectURL(s.url);
   showStaged();
 }
 function reorder(from,to){
   if(saving||from<0||to<0||to>=staged.length||from===to)return;
   const key=el=>el._stage;
   const before=LinkMotion.positions(all('.fv-attachment'),key);
   staged.splice(to,0,staged.splice(from,1)[0]);showStaged();
   LinkMotion.settle(before,all('.fv-attachment'),key);
   const el=all('.fv-attachment')[to];el.focus();el.scrollIntoView({block:'nearest'});
 }
 function showStaged(){
   const el=$('.fv-stage');if(!el)return;
   const hint=t('拖曳排序，或按 Alt + 方向鍵','拖动排序，或按 Alt + 方向键','Drag or use Alt + arrows to reorder');
   $('#fv-draft').placeholder=staged.length?t('新增說明，按 Enter 一起收藏','添加说明，按 Enter 一起收藏','Add a caption, then press Enter to save together'):t('貼上文字、截圖或拖入檔案…','粘贴文字、截图或拖入文件…','Paste text, screenshots or drop files…');
   const details=$('.fv-input .ll-draft-details');
   el.parentElement.classList.toggle('ll-draft-row',!!(reply||staged.length));
   details.hidden=!staged.length;
   details.replaceChildren();
   el.innerHTML=(reply?button('unreply','reply',(reply.body||reply.name).slice(0,50)+' ×',true):'')+
     (staged.length?'<div class="ll-draft-bubble"><ul class="fv-stage-grid"></ul>'+(staged.length>1?button('unstage-all','x',t('清空附件','清空附件','Clear attachments'),false,'ll-icon-button ll-draft-cancel'):'')+'</div>':'');
   const box=el.querySelector('.fv-stage-grid');
   if(box){
     const label=document.createElement('strong');
     label.textContent=staged.length+t(' 個附件',' 个附件',' attachments');
     details.append(label);
     if(staged.length>1){
       const note=document.createElement('small');note.textContent=hint;details.append(note);
     }
     Promise.all(staged.map(s=>s.file?{bytes:s.file.size,count:1}:s.metadata)).then(items=>{
       if(!box.isConnected||items.some(item=>!item))return;
       let count=0,bytes=0;
       items.forEach((item,i)=>{
         count+=item.count;bytes+=item.bytes;
         const tile=box.children[i];
         if(item.directory)tile.querySelector('.ll-chip-icon').innerHTML=icon('folder');
         tile.querySelector('small').textContent=panel.size(item.bytes);
       });
       label.textContent=t('待收藏','待收藏','Ready to save')+' · '+count+' '+t('個檔案','个文件',count===1?'file':'files')+' · '+panel.size(bytes);
     });
   }
   staged.forEach((s,i)=>{
     const tile=document.createElement('li');tile.className='fv-attachment';tile.tabIndex=0;tile.draggable=true;tile.title=s.name;tile._stage=s;
     const picture=s.url||/\.(png|jpe?g|webp|gif|bmp|avif|tiff?)$/i.test(s.name);
     tile.innerHTML='<span class="ll-chip-icon">'+icon(picture?'image':'file')+'</span><div><span>'+esc(s.name)+'</span><small></small></div>'+button('unstage-'+i,'x',t('移除','移除','Remove')+' '+s.name,false,'ll-icon-button ll-chip-remove');
     if(picture){
       const img=new Image();img.alt=s.name;img.loading='lazy';img.draggable=false;
       img.onload=()=>tile.querySelector('.ll-chip-icon svg')?.remove();img.onerror=()=>img.remove();
       tile.querySelector('.ll-chip-icon').append(img);
       if(s.url)img.src=s.url;
       else{
         s.thumb??=call('draftPreview',{file:s.path}).catch(()=>null);
         s.thumb.then(src=>{if(tile.isConnected&&src)img.src=src});
       }
     }
     tile.ondragstart=e=>{dragIndex=i;e.dataTransfer.setData('application/x-fv-index',String(i));e.dataTransfer.effectAllowed='move'};
     tile.ondragend=()=>{dragIndex=-1;root.classList.remove('drag')};
     tile.ondragover=e=>{if(dragIndex>=0){e.preventDefault();e.stopPropagation();tile.classList.add('over')}};
     tile.ondragleave=()=>tile.classList.remove('over');
     tile.ondrop=e=>{
       if(dragIndex<0)return;
       e.preventDefault();e.stopPropagation();tile.classList.remove('over');
       const from=dragIndex;dragIndex=-1;reorder(from,i);
     };
     tile.onkeydown=e=>{
       if(e.key==='Delete'){e.preventDefault();removeStage(i)}
       if(e.altKey&&['ArrowLeft','ArrowRight'].includes(e.key)){e.preventDefault();reorder(i,i+(e.key==='ArrowLeft'?-1:1))}
     };
     box.append(tile);
   });
   $('#fv-draft').oninput();
 }
 async function save(){
   if(saving||!draft.trim()&&!staged.length)return;
   const entries=[];
   let saved=false;
   saving=true;const el=$('#fv-draft');el.disabled=true;el.oninput();
   try{
     for(const s of staged){
       if(s.path)entries.push({path:s.path});
       else entries.push({upload:await call('pasteImage',{bytes:new Uint8Array(await s.file.arrayBuffer())})});
     }
     const tags=[...draft.matchAll(/(?:^|\s)#([\p{L}\p{N}_-]+)/gu)].map(m=>m[1]);
     const added=await call('add',{body:draft,entries,tags,ref:reply?.uid});
     for(const s of staged)if(s.url)URL.revokeObjectURL(s.url);
     draft='';staged=[];reply=null;kind=scope=view=query='';trash=false;
     if(root.isConnected){
       saved=true;filters();footer();$('#fv-draft').disabled=true;
       await Promise.all([load(),side()]);
       if(added?.length)LinkMotion.arrival($('[data-uid="'+added.at(-1).uid+'"]'));
     }
   }finally{
     if(entries.some(s=>s.upload))await call('clearUploads',{ids:entries.map(s=>s.upload).filter(Boolean)}).catch(fail);
     saving=false;if(root.isConnected){
       if(!saved)footer();
       const field=$('#fv-draft');
       if(field){field.disabled=false;field.oninput();field.focus({preventScroll:true})}
     }}
 }
 function menu(r,x,y){
   const w=words(),m=document.createElement('div');m.className='ll-file-menu fv-menu';m.popover='auto';
   m.innerHTML=trash?button('restore','undo-2',w.restore,true)+button('purge','trash-2',w.purge,true):
    button('forward','forward',w.forward,true)+
    (r.kind==='image'?button('copy-image','image',t('複製圖片','复制图片','Copy image'),true):'')+
    (r.name&&api.platform==='win32'?button('copy-file','copy',t('複製檔案','复制文件','Copy file'),true):'')+
    (r.body?button('copy','copy',t('複製文字','复制文字','Copy text'),true):'')+
    button('copy-link','link',t('複製收藏連結','复制收藏链接','Copy local link'),true)+
    (r.name?button('open','file',w.open,true):'')+
    (isMarkdown(r)?button('markdown','book-open',t('閱讀 Markdown','阅读 Markdown','Read Markdown'),true):'')+
    button('export','download',w.export,true)+
    button('edit','pencil',t('編輯文字','编辑文字','Edit text'),true)+button('reply','reply',t('引用','引用','Reply'),true)+
    button('pin','pin',r.pinned?t('取消置頂','取消置顶','Unpin'):w.pin,true)+button('tags','tag',w.tags,true)+
    (r.kind==='image'&&api.platform==='win32'?button('ocr','scan-text',w.ocr,true):'')+
    button('remove','trash-2',w.remove,true);
   if(!trash)m.children[1].classList.add('group-start');
   for(const id of ['open','edit','remove'])m.querySelector('[data-do='+id+']')?.classList.add('group-start');
   m.onclick=guard(async e=>{const op=e.target.closest('button')?.dataset.do;if(op){m.hidePopover();await operate(op,[r.uid],r)}});
   panel.presentMenu(m,x,y);
 }
 function summary(items,highlight=true){
   return items.map((r,i)=>'<button class="fv-result '+(highlight&&i===focus?'active':'')+'" data-do="jump" data-id="'+r.uid+'"><small>'+localDate(r.day)+' · '+clock(r)+'</small><span>'+esc(r.name||content.snippet(r.snippet||r.body))+'</span>'+(r.name&&r.snippet?'<span class="fv-excerpt">'+esc(content.snippet(r.snippet))+'</span>':'')+'</button>').join('')||'<p>'+words().empty+'</p>';
 }
 async function search(before){
   const ver=++sideVersion;
   await content.init();
   const local=query.trim().match(/^locallink:\/\/favorites\/([a-f0-9-]{36})$/);
   const page=local?{items:await call('read',{uid:local[1]}).then(r=>r.removed===+trash?[r]:[]).catch(()=>[])}:await call('list',{...conditions(),query,before,limit:50});
   if(ver!==sideVersion||!$('#fv-results'))return;timer=null;
   $('[data-do=remember]').hidden=!query.trim()||!!local;
   results=before?[...results,...page.items]:page.items;focus=-1;
   $('#fv-results').innerHTML=summary(results)+(page.items.length===50?button('more-results','chevron-down',t('更多','更多','More'),true):'');
   content.highlight($('#fv-results'),query);
   content.highlight($('.fv-feed'),query);
 }
 async function side(){
   const aside=$('aside'),w=words(),ver=++sideVersion;clearTimeout(timer);
   for(const k of ['calendar','search'])$('[data-do='+k+']').classList.toggle('active',view===k);
   content.highlight($('.fv-feed'),findText());
   const previous=root.dataset.displayed||'';
   if(!view&&previous){
     const closing=previous==='overview'?$('.fv-stats'):aside;
     await LinkMotion.leave(closing);
     if(ver!==sideVersion||view||!closing.isConnected)return;
   }
   root.dataset.displayed=view;
   aside.hidden=!view||view==='overview';aside.replaceChildren();
   overview.show(view==='overview');
   if(view&&previous!==view){
     const popup=view==='overview'?$('.fv-stats'):aside;
     LinkMotion.popup(popup,!!previous);
   }
   if(aside.hidden)return;
   aside.innerHTML='<div class="fv-row"><h3>'+w[view==='library'?'tags':view]+'</h3>'+button('close','x',w.close)+'</div>';
   if(view==='search'){
     aside.insertAdjacentHTML('beforeend','<div class="fv-find fv-row">'+icon('search')+'<input type="search" id="fv-query" value="'+esc(query)+'" placeholder="'+w.search+'"></div><small>type:image　#'+t('靈感','灵感','ideas')+'　after:2026-01-01</small><button class="fv-tag" data-do="remember" hidden>'+icon('folder-plus')+t('儲存搜尋','保存搜索','Save search')+'</button><div id="fv-results"></div>');
     const el=$('#fv-query');
     el.oninput=()=>{query=el.value;clearTimeout(timer);sideVersion++;timer=setTimeout(guard(()=>search()),140)};
     el.onkeydown=guard(async e=>{
       if(e.key==='Enter'&&!e.isComposing){e.preventDefault();if(timer){clearTimeout(timer);timer=null;await search()}await step(e.shiftKey?-1:1)}
     });
     el.select();await search();return;
   }
   if(view==='library'){
     const tags=await call('tags');if(ver!==sideVersion)return;
     const saved=api.dbGetSetting('favorites.filters',[]);
     if(saved.length)aside.insertAdjacentHTML('beforeend','<div class="fv-smart">'+saved.map((v,i)=>'<div class="fv-row">'+button('smart-'+i,'folder-search',v,true)+button('forget-'+i,'x',w.remove)+'</div>').join('')+'</div><hr>');
     const smart=scopeLabels();
     aside.insertAdjacentHTML('beforeend','<div class="fv-tags">'+button('pinned','pin',w.pin,true)+Object.entries(smart).map(([k,v])=>button('scope-'+k,'list-filter',v,true,scope===k?'active':'')).join('')+'</div><hr><div class="fv-tags">'+tags.map(tag=>'<button data-do="tag" data-tag="'+esc(tag)+'"># '+esc(tag)+'</button>').join('')+'</div>');
     return;
   }
   const [days,page]=await Promise.all([call('calendar',{...conditions(),query,month}),call('list',{...conditions(),query,day,ascending:true})]);
   if(ver!==sideVersion)return;
   const cells=window.ConversationBrowser.cells(month,day,days);
   if(query)aside.insertAdjacentHTML('beforeend',button('clear-query','x',query,true,'fv-tag'));
   aside.insertAdjacentHTML('beforeend','<div class="fv-row fv-month">'+button('prev','chevron-left',w.calendar)+'<input type="month" min="1900-01" max="9999-12" value="'+month+'">'+button('next','chevron-right',w.calendar)+'</div><div class="fv-cal">'+cells+'</div>'+button('today','calendar-check',t('今天','今天','Today'),true)+'<hr><strong>'+localDate(day)+'</strong>'+summary(page.items,false));
   content.highlight(aside,query);
   $('.fv-month input').onchange=guard(async e=>{if(e.target.value){month=e.target.value;day=month+'-01';await side()}});
 }
 async function step(dir){
   if(!results.length)return;
   focus=focus===-1&&dir<0?results.length-1:(focus+dir+results.length)%results.length;
   const nodes=all('.fv-result');nodes.forEach((n,i)=>n.classList.toggle('active',i===focus));nodes[focus]?.scrollIntoView({block:'nearest'});
   await jump(results[focus].uid);
 }
 function editDialog(name,value,fn){
   const d=show(name,'<textarea rows="5"></textarea><div class="fv-row">'+button('apply','check',words().save,true,'primary')+'</div>');
   const field=d.querySelector('textarea');field.value=value;field.focus();
   d.querySelector('[data-do=apply]').onclick=guard(async()=>{await fn(field.value);d.close()});
 }
 function details(r,ocr=false,textOnly=false){
   const w=words(),text=ocr?r.ocr:r.body,photo=r.kind==='image'&&!ocr&&!textOnly;
   const d=show(r.name||localDate(r.day),'<div class="fv-detail">'+(photo?'<img alt="">':'')+'<div class="fv-md"></div></div><div class="fv-row fv-reader-tools">'+
     (photo?button('previous','chevron-left',t('上一張','上一张','Previous'))+button('next','chevron-right',t('下一張','下一张','Next')):'')+
     (text&&!ocr&&(isMarkdown(r)||content.formatted(text))?button('raw','code',t('查看原文','查看原文','View source'),true):'')+
     (text?button('copy',photo?'text':'copy',copyTextLabel()):'')+
     (photo&&!r.removed?button('copy-image','copy',copyImageLabel()):'')+'</div>');
   const body=d.querySelector('.fv-md'),toggle=d.querySelector('[data-do=raw]');
   let raw=ocr||!toggle;
   function update(){
     body.classList.toggle('fv-plain',raw);
     if(raw)body.textContent=text;else body.innerHTML=content.markdown(text);
     if(toggle){
       toggle.innerHTML=icon(raw?'book-open':'code')+(raw?t('格式預覽','格式预览','Preview'):t('查看原文','查看原文','View source'));
     }
     content.codeButtons(body,icon,w.copy);content.highlight(d,findText());
     body.querySelector('mark')?.scrollIntoView({block:'center'});
   }
   update();
   if(toggle)toggle.onclick=()=>{raw=!raw;update()};
   const copy=d.querySelector('[data-do=copy]');
   if(copy)LinkMotion.bindCopy(copy,()=>api.writeClipboard(text));
   const copyImage=d.querySelector('[data-do=copy-image]');
   if(copyImage)LinkMotion.bindCopy(copyImage,async()=>(await call('copyImage',{uid:r.uid})).ok);
   if(photo){
     const images=list.filter(x=>x.kind==='image'),at=images.findIndex(x=>x.uid===r.uid);
     for(const [op,idx] of [['previous',at-1],['next',at+1]]){
       const b=d.querySelector('[data-do='+op+']');b.disabled=!images[idx];b.onclick=guard(async()=>{
         const next=await call('read',{uid:images[idx].uid});if(d.open)details(next);
       });
     }
     d.onkeydown=e=>{
       if(['ArrowLeft','ArrowRight'].includes(e.key)){e.preventDefault();d.querySelector('[data-do='+(e.key==='ArrowLeft'?'previous':'next')+']').click()}
     };
     const img=d.querySelector('img');
     const source=()=>$('[data-image="'+r.uid+'"]');
     const thumbnail=source()?.src;
     if(thumbnail)img.src=thumbnail;
     LinkMotion.photo(d,img,source);
     call('preview',{uid:r.uid,large:true}).then(src=>{if(d.open)img.src=src}).catch(fail);
   }
 }
 function reset(){multi=false;selected.clear();lastChoice=null;filters();footer()}
 async function refresh(){reset();await load();await side()}
 async function operate(op,ids,r){
   const uid=ids[0],w=words();
   const copied=ok=>toast(ok?t('已複製','已复制','Copied'):t('複製失敗','复制失败','Copy failed'),!ok);
   if(op==='copy-link')return copied(api.writeClipboard('locallink://favorites/'+uid));
   if(op==='copy-image')return copied((await call('copyImage',{uid})).ok);
   if(op==='copy-file')return copied(await call('copyFiles',{ids}));
   if(op==='reply'){reply=r;showStaged();$('#fv-draft').focus();return}
   if(op==='copy'){
     const text=[];
     let filesOnly=!r&&api.platform==='win32';
     for(const uid of ids){
       const item=await call('read',{uid});
       if(!item.name)filesOnly=false;
       text.push(item.body||item.name);
     }
     return copied(filesOnly?await call('copyFiles',{ids}):api.writeClipboard(text.join('\n\n')));
   }
   if(op==='forward'){await forward(ids);return}
   if(op==='export'||op==='backup'){
     const result=await call('backup',{ids:op==='backup'?undefined:ids});
     if(result)show(w.export,'<p>'+esc(result.dest)+'</p>');return;
   }
   if(op==='markdown')return details({...r,body:await call('readMarkdown',{uid})});
   if(op==='open')return call('open',{uid});
   if(op==='expand'||op==='recognized')return details(await call('read',{uid}),op==='recognized');
   if(op==='ocr'){
     if(['queued','running'].includes(r.ocrState))return;
     const text=await call('ocr',{uid}).catch(()=>null);
     if(text&&root.isConnected&&!currentDialog)details(await call('read',{uid}),true);
     return;
   }
   if(op==='edit'||op==='tags'){
     const edit=op==='edit',value=edit?(await call('read',{uid})).body:r?JSON.parse(r.tags).join(', '):'';
     return editDialog(edit?t('編輯文字','编辑文字','Edit text'):t('標籤，以逗號分隔','标签，用逗号分隔','Tags separated by commas'),value,async text=>{
       if(edit&&!text.trim()&&!r.name)throw Error(w.empty);
       await call('edit',{ids,action:edit?'body':r?'replace':'tags',value:edit?text:text.split(/[,，\n]/)});
       await refresh();
     });
   }
   if(op==='purge'&&!confirm(t('永久刪除所選收藏？無法還原。','永久删除所选收藏？无法恢复。','Permanently delete the selected items?')))return;
   await call('edit',{ids,action:op==='remove'?'trash':op,value:r?!r.pinned:false});await refresh();
 }
 async function forward(ids){
   const w=words(),devices=window.LocalLinkDevices,state=window.store.getState();
   const peers=state.friends.filter(p=>p.userId.startsWith('localsend:')&&(devices.isNearby(p)||p.manualEndpoint)).sort((a,b)=>Number(devices.isFavorite(b))-Number(devices.isFavorite(a)));
   const bytes=ids.reduce((a,id)=>a+(selected.get(id)||list.find(r=>r.uid===id)?.size||0),0);
   const d=show(w.forward,'<p>'+ids.length+' · '+panel.size(bytes)+'　'+t('只傳送正文及附件','仅发送正文与附件','Text and attachments only')+'</p><input type="search" placeholder="'+t('搜尋裝置','搜索设备','Search devices')+'"><div class="fv-peers"></div><div class="fv-row"><small></small>'+button('go','forward',w.forward,true,'primary')+'</div>');
   const box=d.querySelector('.fv-peers'),go=d.querySelector('[data-do=go]'),count=d.querySelector('.fv-row small'),choices=new Set();
   const update=()=>{go.disabled=!choices.size;count.textContent=t('已選','已选','Selected')+' · '+choices.size};
   for(const p of peers){
     const item=document.createElement('button');item.innerHTML=icon(devices.icon(p))+'<strong>'+esc(devices.name(p))+'</strong><span class="fv-check"></span>';
     item.onclick=()=>{const id=p.userId;choices.has(id)?choices.delete(id):choices.add(id);item.classList.toggle('chosen',choices.has(id));item.lastElementChild.innerHTML=choices.has(id)?icon('check'):'';update()};
     box.append(item);
   }
   if(!peers.length)box.textContent=t('沒有在線裝置','没有在线设备','No online devices');
   d.querySelector('input').oninput=e=>{for(const b of box.children)b.hidden=!b.textContent.toLowerCase().includes(e.target.value.trim().toLowerCase())};
   update();
   go.onclick=guard(async()=>{
     const targets=[...choices];d.close();
     const failed=await call('forward',{ids,peers:targets});
     if(failed.length)show(t('部分傳送失敗','部分发送失败','Some transfers failed'),'<p>'+failed.length+' · '+esc(failed[0].error)+'</p>');
     else{toast(t('已轉發','已转发','Forwarded'));reset();paint('',false)}
   });
 }
 async function organize(){
   const w=words(),suggestions=await call('proposals');
   const d=show(w.organize,'<p>'+t('來自 MCP 或 CLI 的標籤建議，確認後才會套用。','来自 MCP 或 CLI 的标签建议，确认后才会应用。','Review proposed MCP or CLI tags before applying.')+'</p><div class="fv-suggestions"></div><div class="fv-row">'+button('undo','undo-2',t('復原上次整理','撤销上次整理','Undo last edit'),true)+button('dismiss','x',t('略過','忽略','Dismiss'),true)+button('apply','check',w.save,true,'primary')+'</div>');
   const box=d.querySelector('.fv-suggestions');
   for(const s of suggestions){
     const r=await call('read',{uid:s.uid}).catch(()=>null);
     const el=document.createElement('label');
     el.innerHTML='<input type="checkbox" checked><span>'+esc(!r||r.removed?w.trash:(r.body||r.name).slice(0,60))+'<small>'+esc(s.tags)+'</small></span>';
     el.row=s;el.unavailable=!r||!!r.removed;box.append(el);
   }
   if(!suggestions.length)box.textContent=t('尚無待確認的建議','暂无待确认的建议','No pending suggestions');
   for(const op of ['apply','dismiss','undo']){
     const b=d.querySelector('[data-do='+op+']');b.disabled=op!=='undo'&&!suggestions.length;
     b.onclick=guard(async()=>{
       if(op==='undo'){if(!await call('undoTags'))toast(w.empty)}
       else{
         const changes=[...box.children].filter(el=>el.firstChild.checked&&(op==='dismiss'||!el.unavailable)).map(el=>({uid:el.row.uid,tags:el.row.tags.split(/[,，]/)}));
         const ids=changes.map(c=>c.uid);
         if(op==='apply')await call('edit',{ids,changes,action:'tags'});
         await call('dismiss',{ids});
       }
       d.close();await refresh();
     });
   }
 }
 async function storageSettings(){
   const w=words(),name=t('儲存與備份','存储与备份','Storage & backups');
   const d=show(name,'<div class="fv-capacity" aria-live="polite">…</div><hr><label><strong>'+t('自動備份','自动备份','Automatic backups')+'</strong><input type="checkbox" class="ll-switch" role="switch" id="fv-auto-backup"></label><div class="fv-backup-details" hidden>'+
     '<p>'+t('開啟時檢查到期的變更。保留完整快照，包含資源回收筒。請選擇私人目錄，舊備份需手動清理。','运行时按周期检查变化。完整快照包含回收站，请选私人目录，旧备份需手动清理。','Checks for changes while running. Choose a private folder. Snapshots include Trash and are kept until you remove them.')+'</p>'+
     '<div class="fv-row fv-frequency">'+[[1,t('每天','每天','Daily')],[7,t('每週','每周','Weekly')]].map(([days,text])=>button('days-'+days,'',text,true)).join('')+'</div>'+
     '<p class="fv-path"></p><div class="fv-row fv-options">'+button('choose','folder',t('更改目錄','更改目录','Change folder'),true)+button('run','refresh-cw',t('立即備份','立即备份','Back up now'),true)+'</div></div><small class="fv-status" role="status"></small>'+
     '<div class="fv-row">'+button('back','arrow-left',w.settings,true)+'</div>');
   d.querySelector('[data-do=back]').onclick=guard(settings);
   const labels={image:kinds().image,file:kinds().file,video:kinds().video,audio:kinds().audio,trash:w.trash,cache:t('縮圖','缩略图','Thumbnails'),database:t('資料庫與索引','数据库与索引','Database and index'),other:t('其他','其他','Other')};
   const status=d.querySelector('.fv-status');
   const toggle=d.querySelector('#fv-auto-backup');
   toggle.onchange=guard(async()=>{
     toggle.disabled=true;
     try{await call('schedule',{days:toggle.checked?7:0,choose:toggle.checked});await display()}
     catch(e){await display();status.textContent=e.message}
   });
   let days=0;
   async function display(){
     const state=await call('backupStatus');days=state.days||0;
     toggle.checked=!!days;toggle.disabled=!!state.running;
     d.querySelector('.fv-backup-details').hidden=!days;
     for(const b of d.querySelectorAll('.fv-frequency button'))b.setAttribute('aria-pressed',String(b.dataset.do==='days-'+days));
     d.querySelector('.fv-path').textContent=state.dir||t('開啟後選擇備份目錄','开启后选择备份目录','Choose a folder when enabling backups');
     for(const b of d.querySelectorAll('.fv-options button'))b.disabled=!days||state.running;
     for(const b of d.querySelectorAll('.fv-frequency button'))b.disabled=state.running;
     status.textContent=state.running?t('正在備份…','正在备份…','Backing up…'):!days?'':state.failed?t('備份失敗，將自動重試','备份失败，将自动重试','Backup failed. Will retry.'):state.completed?t('上次備份 ','上次备份 ','Last backup ')+new Date(state.completed).toLocaleString(locale):t('等待首次備份','等待首次备份','First backup pending');
   }
   d.refreshBackup=display;
   for(const b of d.querySelectorAll('.fv-frequency button,.fv-options button'))b.onclick=guard(async()=>{
     const action=b.dataset.do;
     try{
       b.disabled=true;
       if(action==='run'){status.textContent=t('正在備份…','正在备份…','Backing up…');await call('runBackup')}
       else await call('schedule',{days:action==='choose'?days:Number(action.slice(5)),choose:action==='choose'});
       await display();
     }catch(e){await display();status.textContent=e.message}
   });
   await display();
   const {total,saved,categories}=await call('usage');
   const entries=Object.entries(categories).filter(([,n])=>n).sort((a,b)=>b[1]-a[1]);
   d.querySelector('.fv-capacity').innerHTML='<div class="fv-row"><strong>'+t('本機佔用','本机占用','Local storage')+'</strong><b>'+panel.size(total)+'</b></div>'+
     '<div class="fv-meter">'+entries.map(([k,n])=>'<i class="usage-'+k+'" style="flex:'+n+'"></i>').join('')+'</div>'+
     '<div class="fv-breakdown">'+entries.map(([k,n])=>'<div><i class="usage-'+k+'"></i>'+labels[k]+'<span>'+panel.size(n)+'</span></div>').join('')+'</div>'+
     '<small>'+t('相同附件只計一次，已節省 ','相同附件只计一次，已节省 ','Deduplication saved ')+panel.size(saved)+'</small>';
 }
 async function settings(){
   const w=words(),o=await call('options'),toggles=[
     ['ocr',t('自動辨識新圖片文字 · Windows','自动识别新图片文字 · Windows','OCR new images · Windows')],
     ['allowSearch',t('允許搜尋收藏及標籤','允许搜索收藏及标签','Search saved items and tags')],
     ['allowRead',t('允許讀取正文及摘要','允许读取正文及摘要','Read text and excerpts')],
     ['allowWrite',t('允許新增文字','允许新增文字','Save text')],
     ['allowSuggest',t('允許提交標籤建議','允许提交标签建议','Suggest tags')]];
   const d=show(w.settings,'<div class="fv-row fv-location"><strong>'+t('收藏資料夾','收藏文件夹','Favorites folder')+'</strong>'+
    button('open-root','folder',t('開啟資料夾','打开文件夹','Open folder'),true)+'</div>'+
    '<div class="fv-row fv-root-row"><input id="fv-root" aria-label="'+t('儲存路徑','保存路径','Storage path')+'" value="'+esc(o.root)+'">'+
    button('pick-root','folder-open',t('選擇上層資料夾','选择父文件夹','Choose parent folder'))+'</div>'+
    '<small class="fv-move-status" role="status"></small>'+
    button('storage','hard-drive',t('儲存與自動備份','存储与自动备份','Storage & automatic backups'),true,'fv-storage-link')+'<div class="fv-row fv-options">'+
    button('backup','download',t('完整備份','完整备份','Backup'),true)+button('import','upload',t('合併匯入','合并导入','Import'),true)+'</div>'+
    '<p>'+t('快速收藏剪貼簿 · 留空停用','快速收藏剪贴板 · 留空禁用','Save clipboard globally · leave blank to disable')+'</p><input id="fv-key" value="'+esc(o.shortcut)+'" placeholder="Ctrl+Shift+S">'+
    toggles.map(([key,text],i)=>(i===1?'<hr><strong>MCP / CLI</strong><p>'+t('需同時啟用 MCP。外部 Agent 可能將獲准資料傳送至其服務。','需同时启用 MCP。外部 Agent 可能将获准数据发送至其服务。','Requires MCP. External agents may transmit authorized data to their services.')+'</p>':'')+
      (i||api.platform==='win32'?'<label>'+text+'<input type="checkbox" class="ll-switch" id="fv-'+key+'" '+(o[key]?'checked':'')+'></label>':'')).join('')+
    '<div class="fv-row">'+button('apply','check',w.save,true,'primary')+'</div>');
   d.querySelector('h3').insertAdjacentHTML('afterbegin',icon('settings'));
   const root=d.querySelector('#fv-root'),status=d.querySelector('.fv-move-status'),apply=d.querySelector('[data-do=apply]');
   function revealFolder(){
     root.title=root.value;
     root.scrollLeft=root.scrollWidth;
   }
   revealFolder();
   root.onblur=revealFolder;
   root.oninput=()=>{
     const dirty=root.value.trim()!==o.root;
     status.textContent=dirty?t('儲存時將收藏複製到新資料夾或空資料夾，保留原副本。','保存时将收藏复制到新文件夹或空文件夹，保留原副本。','Saving copies the library to a new or empty folder and retains the original.'):'';
     for(const b of d.querySelectorAll('[data-do=storage],[data-do=import],[data-do=open-root]'))b.disabled=dirty;
     apply.disabled=!root.value.trim();
   };
   d.querySelector('[data-do=open-root]').onclick=guard(()=>call('openLibrary'));
   d.querySelector('[data-do=pick-root]').onclick=guard(async()=>{
     const path=await call('pickLibrary');if(!path)return;
     root.value=path;root.oninput();root.focus();root.setSelectionRange(path.length,path.length);
   });
   apply.onclick=guard(async()=>{
     const args={shortcut:d.querySelector('#fv-key').value};
     for(const [key] of toggles)args[key]=!!d.querySelector('#fv-'+key)?.checked;
     const target=root.value.trim();
     if(!target)return;
     d.inert=true;
     try{
       await call('configure',args);
       if(target!==o.root){
         status.textContent=t('正在複製收藏…','正在复制收藏…','Copying library…');
         await call('migrate',{target});
         toast(t('已切換位置，保留原副本','已切换位置，保留原副本','Library moved. Original retained.'));
       }
       d.close();
     }catch(e){
       status.textContent=/EEXIST/.test(e.message)?t('這個資料夾已有內容，請選擇空資料夾。','这个文件夹已有内容，请选择空文件夹。','Choose an empty folder.'):
         /ENOENT|absolute folder path/.test(e.message)?t('請輸入完整路徑，確認上層資料夾存在。','请输入完整路径，确认父文件夹存在。','Enter a full path with an existing parent folder.'):e.message;
       status.scrollIntoView({block:'nearest'});
     }
     finally{d.inert=false}

   });
   d.querySelector('[data-do=storage]').onclick=guard(storageSettings);
   d.querySelector('[data-do=backup]').onclick=guard(()=>operate('backup',[]));
   d.querySelector('[data-do=import]').onclick=guard(async()=>{
     const n=await call('restore');if(n==null)return;
     d.close();toast(t('已匯入','已导入','Imported')+' · '+n);await refresh();
   });
 }
 async function action(e){
   const b=e.target.closest('[data-do]'),op=b?.dataset.do,article=e.target.closest('article');
   const r=article&&list.find(v=>v.uid===article.dataset.uid);
   if(r&&multi){
     const range=e.shiftKey&&lastChoice?list.findIndex(v=>v.uid===lastChoice):-1,i=list.indexOf(r);
     if(range>=0)for(const v of list.slice(Math.min(i,range),Math.max(i,range)+1))selected.set(v.uid,v.size);
     else selected.has(r.uid)?selected.delete(r.uid):selected.set(r.uid,r.size);
     lastChoice=r.uid;paint('',false);footer();return;
   }
   if(!op)return;
   if(saving&&['unstage-all','unreply','file','folder'].includes(op))return;
   if(op==='remember'||op.startsWith('smart-')||op.startsWith('forget-')){
     const filters=api.dbGetSetting('favorites.filters',[]),i=Number(op.split('-')[1]);
     if(op==='remember'){if(!filters.includes(query.trim()))filters.unshift(query.trim().slice(0,512));view='library'}
     else if(op.startsWith('smart-')){query=filters[i];view='search'}
     else filters.splice(i,1);
     api.dbSetSetting('favorites.filters',filters.slice(0,50));return side();
   }
   if(op==='clear-query'){query='';return side()}
   if(op==='settings')return settings();
   if(op==='organize')return organize();
   if(['overview','search','calendar','library','close'].includes(op)){view=view===op||op==='close'?'':op;return side()}
   if(op==='multi'){multi=!multi;selected.clear();lastChoice=null;filters();paint('',false);footer();return}
   if(op==='all'){
     if(selected.size)selected.clear();
     else if(view==='search'&&query.startsWith('locallink://favorites/')){for(const v of results)selected.set(v.uid,v.size)}
     else for(const v of await call('ids',{...conditions(),query:['search','calendar'].includes(view)?query:''}))selected.set(v.uid,v.size);
     footer();paint('',false);return;
   }
   if(op==='older')return load({before:list[0].id});
   if(op==='newer')return load({after:list.at(-1).id});
   if(op==='latest')return load();
   if(op==='trash'||op.startsWith('type-')||op.startsWith('scope-')){
     kind=op.startsWith('type-')?op.slice(5):'';scope=op.startsWith('scope-')&&op.slice(6)!==scope?op.slice(6):'';
     trash=op==='trash'&&!trash;return refresh();
   }
   if(op==='file'||op==='folder')return stage(await call('pick',{folder:op==='folder'}));
   if(op==='save')return save();
   if(op==='unreply'){reply=null;showStaged();return}
   if(op==='unstage-all'&&!saving){for(const s of staged)if(s.url)URL.revokeObjectURL(s.url);staged=[];showStaged();return}
   if(op.startsWith('unstage-')){removeStage(Number(op.slice(8)));return}
   if(op==='gallery'){gallery=!gallery;filters();paint('',true);return}
   if(op==='read-more')return toggleExcerpt(b,r);
   if(op==='more'){const rect=b.getBoundingClientRect();return menu(r,rect.left,rect.bottom)}
   if(op==='jump'){
     focus=results.findIndex(r=>r.uid===b.dataset.id);
     await jump(b.dataset.id);
     if(view==='calendar'||view==='search'){view='';await side()}
     return;
   }
   if(op==='ref'){kind=scope='';filters();await side();return jump(r.ref)}
   if(op==='tag'||op==='pinned'){query=op==='tag'?'#"'+b.dataset.tag+'"':'is:pinned';view='search';return side()}
   if(op==='more-results')return search(results.at(-1).id);
   if(op==='prev'||op==='next'){
     const d=new Date(month+'-01T12:00:00');d.setMonth(d.getMonth()+(op==='prev'?-1:1));day=dayKey(d);month=day.slice(0,7);return side();
   }
   if(op==='day'||op==='today'){
     day=b.dataset.day||dayKey(new Date());month=day.slice(0,7);await side();
     const uid=$('.fv-result')?.dataset.id;if(uid)await jump(uid);return;
   }
   return operate(op,r?[r.uid]:selectedIds(),r);
 }
 document.addEventListener('keydown',guard(async e=>{
   if(!root?.isConnected||!root.getClientRects().length||e.isComposing||document.querySelector('dialog[open]')||document.querySelector('#settings-overlay')?.getClientRects().length)return;
   const key=e.key.toLowerCase();
   if((e.ctrlKey||e.metaKey)&&!e.altKey&&!e.shiftKey){
     if(key==='f'||key==='g'){e.preventDefault();e.stopImmediatePropagation();view=key==='f'?'search':'calendar';return side()}
     if(multi&&!e.target.matches('input,textarea')&&['a','c'].includes(key)){
       e.preventDefault();if(key==='a')$('[data-do=all]').click();else if(selected.size)await operate('copy',selectedIds());return;
     }
   }
   if(key==='f3'&&view==='search'){e.preventDefault();return step(e.shiftKey?-1:1)}
   if(key==='escape'&&!document.querySelector(':popover-open')){
     if(view){const prior=view;view='';await side();$('[data-do='+prior+']')?.focus({preventScroll:true})}else if(multi)$('[data-do=multi]').click()
   }
 }),true);
 api.on('ll-favorites-event',guard(async({type,info})=>{
   if(type==='backupChanged'){await currentDialog?.refreshBackup?.();return}
   if(type==='backupError')return toast(t('自動備份失敗，請檢查儲存位置','自动备份失败，请检查存储位置','Backup failed. Check the destination.'),true);
   if(type==='error')return toast(t('收藏失敗','收藏失败','Could not save'),true);
   if(!root?.isConnected)return;
   if(type==='finished'){await load({},false);return}
   if(type==='recognition'){
     const row=list.find(r=>r.uid===info.uid);
     if(row){
       row.ocrState=info.state;
       if(info.state==='done')row.recognized=true;
       const article=$('[data-uid="'+row.uid+'"]');
       if(article){
         article.querySelector('.fv-ocr')?.remove();
         const meta=article.querySelector('.fv-meta');
         (meta||article).insertAdjacentHTML(meta?'afterbegin':'beforeend',recognition(row));
       }
     }
     if(view==='overview')overview.ocrChanged();
     if(info.state==='done'&&view==='search'&&query)await search();
   }
   if(type==='progress')$('#fv-count').textContent=words().forward+' · '+info.done+' / '+info.total;
   if(type==='added'&&!saving&&!multi&&!returnAt){await load();await side()}
 }));
 return {sidebar:nav,render,transfer,label};
})();
