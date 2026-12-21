'use strict';
// Favorites and device history use the same local dates, category labels and calendar.
window.ConversationBrowser=(()=>{
 const t=(...args)=>window.LocalSendPanel.text(...args);
 const kinds=()=>({'':t('全部','全部','All'),text:t('文字','文字','Text'),image:t('圖片','图片','Images'),file:t('檔案','文件','Files'),link:t('連結','链接','Links'),code:t('程式碼','代码','Code'),video:t('影片','视频','Video'),audio:t('音訊','音频','Audio')});
 const dayKey=d=>[d.getFullYear(),String(d.getMonth()+1).padStart(2,'0'),String(d.getDate()).padStart(2,'0')].join('-');
 function bounds(key){
   if(!key)return {};
   const monthly=key.length===7;
   const start=new Date(key+(monthly?'-01':'')+'T00:00:00'),end=new Date(start);
   if(monthly)end.setMonth(end.getMonth()+1);else end.setDate(end.getDate()+1);
   return {from:+start,to:+end};
 }
 function cells(month,day,days){
   const [year,m]=month.split('-').map(Number);
   const counts=new Map(days.map(r=>[r.day,r.n]));
   let html=[...t('一二三四五六日','一二三四五六日','MTWTFSS')].map(v=>'<small>'+v+'</small>').join('');
   html+='<i></i>'.repeat((new Date(year,m-1,1).getDay()+6)%7);
   for(let i=1;i<=new Date(year,m,0).getDate();i++){
     const key=month+'-'+String(i).padStart(2,'0'),n=counts.get(key);
     html+='<button data-do="day" data-day="'+key+'" aria-label="'+key+'" aria-pressed="'+(day===key)+'" '+(n?'title="'+key+' · '+n+'"':'disabled')+' class="'+(day===key?'primary':'')+'">'+i+'</button>';
   }
   return html;
 }
 // Reused timelines keep their DOM node while the composer can be replaced.
 function bindComposerFocus(feed,composer){
   let start;
   feed.onpointerdown=e=>{start={target:e.target,x:e.clientX,y:e.clientY}};
   feed.onclick=e=>{
     if(e.defaultPrevented||e.button!==0||e.ctrlKey||e.metaKey||e.altKey||e.shiftKey)return;
     const target=e.target;
     if(target!==feed&&!target.matches('.ll-transfer,.fv-feed>article:not(.fv-tile),.ll-date')&&
        !target.closest('.fv-empty,.ll-conversation-empty'))return;
     if(!start||start.target!==target||Math.hypot(start.x-e.clientX,start.y-e.clientY)>5)return;
     start=null;
     const input=composer();
     if(input&&!input.disabled&&input.getClientRects().length)input.focus({preventScroll:true});
   };
 }
 function bind({panel,host,peer,records,timeline,filter,offset,limit,locale,folderKey}){
   bindComposerFocus(timeline,()=>host.querySelector('#ll-message-input'));
   const id=peer.userId,icon=k=>panel.conversationIcon(k),esc=window.Sanitize.escapeHtml;
   const state=panel.browsers.get(id),find=host.querySelector('#ll-find'),date=host.querySelector('#ll-date-find');
   const popup=host.querySelector('.ll-browse-popup'),field=popup.querySelector('#ll-search-files');
   const calendar=popup.querySelector('.ll-date-grid'),results=popup.querySelector('.ll-matches');
   const title=popup.querySelector('h3'),status=popup.querySelector('[role=status]');
   const redraw=()=>panel.render(peer,host);
   const resetPage=()=>{panel.offsets.delete(id);redraw()};
   const controls=host.querySelector('.ll-browse-types');
   const refreshTypes=()=>{
     const chip=(key,value)=>'<button class="active ll-applied" data-clear="'+key+'" title="'+esc(value)+'"><span>'+esc(value)+'</span>'+icon('x')+'</button>';
     controls.innerHTML=(state.day?chip('day',state.day):'')+(!state.mode&&filter.query?chip('query',filter.query):'')+
       Object.entries(kinds()).map(([k,label])=>'<button data-kind="'+k+'" aria-pressed="'+(k===state.kind)+'" class="'+(k===state.kind?'active':'')+'">'+label+'</button>').join('');
     controls.querySelector('[aria-pressed=true]')?.scrollIntoView({block:'nearest',inline:'nearest'});
   };
   controls.onclick=e=>{
     const b=e.target.closest('button');if(!b)return;
     if(b.dataset.clear==='day')state.day='';
     else if(b.dataset.clear==='query')panel.queries.delete(id);
     else state.kind=b.dataset.kind;
     panel.searchPositions.delete(id);resetPage();
   };
   const label=r=>{
     const text=(r.kind==='text'?r.text:r.name)||r.name||'';
     const at=filter.query?text.toLowerCase().indexOf(filter.query.toLowerCase()):0;
     const start=Math.max(0,at-12);
     return (start?'…':'')+text.slice(start,start+140);
   };
   const hits=[...timeline.querySelectorAll('[data-transfer-id]')];
   function highlight(index){
     const row=hits[index];if(!row)return;
     timeline.querySelector('.ll-find-hit')?.classList.remove('ll-find-hit');
     row.classList.add('ll-find-hit');
     row.scrollIntoView({block:'center',inline:'nearest'});
     status.textContent=(index+1)+' / '+hits.length;
   }
   function paintCalendar(){
     const month=state.month;
     const counts=window.orbitAPI.sendSync('locallink-transfer-days',{...filter,...bounds(month)});
     calendar.innerHTML='<div class="fv-row fv-month"><button class="ll-icon-button" data-step="-1" aria-label="'+t('上個月','上个月','Previous month')+'">'+icon('chevron-left')+'</button>'+
       '<input type="month" min="1900-01" max="9999-12" value="'+month+'"><button class="ll-icon-button" data-step="1" aria-label="'+t('下個月','下个月','Next month')+'">'+icon('chevron-right')+'</button></div>'+
       '<div class="fv-cal">'+cells(month,state.day,counts)+'</div><div class="ll-date-actions"><button data-today>'+t('今天','今天','Today')+'</button>'+
       (state.day?'<button data-reset>'+state.day+icon('x')+'</button>':'')+'</div>';
     calendar.querySelector('input').onchange=e=>{
       if(e.target.value&&e.target.validity.valid){state.month=e.target.value;paintCalendar()}
     };
   }
   calendar.onclick=e=>{
     const b=e.target.closest('button');if(!b)return;
     if(b.dataset.step){
       const d=new Date(state.month+'-01T12:00:00');
       d.setMonth(d.getMonth()+Number(b.dataset.step));
       if(d.getFullYear()>=1900&&d.getFullYear()<=9999)state.month=dayKey(d).slice(0,7);
       paintCalendar();return;
     }
     state.day=b.hasAttribute('data-reset')?'':b.dataset.day||dayKey(new Date());
     if(state.day)state.month=state.day.slice(0,7);
     resetPage();
   };
   function paint(){
     popup.hidden=!state.mode;
     find.setAttribute('aria-expanded',String(state.mode==='search'));
     date.setAttribute('aria-expanded',String(state.mode==='calendar'));
     refreshTypes();
     if(!state.mode)return;
     popup.scrollTop=0;
     title.textContent=(state.mode==='calendar'?date:find).getAttribute('aria-label');
     calendar.hidden=state.mode!=='calendar';
     if(!calendar.hidden)paintCalendar();
     const ordered=[...records].reverse();
     const stamp=new Intl.DateTimeFormat(locale,{month:'short',day:'numeric',hour:'2-digit',minute:'2-digit',hour12:false});
     const pager=(step,label)=>'<button data-page="'+step+'">'+label+'</button>';
     results.innerHTML=(offset?pager(-1,t('較新記錄','较新记录','Newer records')):'')+
       ordered.map((r,i)=>'<button class="fv-result" data-match="'+i+'"><small>'+stamp.format(r.startedAt||r.time)+' · '+
       (r.direction==='incoming'||r.status==='received'?t('接收','接收','Received'):t('傳送','发送','Sent'))+'</small><span>'+esc(label(r))+'</span></button>').join('')+
       (ordered.length===limit?pager(1,t('更早記錄','更早记录','Earlier records')):'')+
       (!ordered.length?'<small>'+t('沒有符合的記錄','没有匹配的记录','No matching records')+'</small>':'');
   }
   async function open(mode){
     if(mode&&mode===state.mode)mode='';
     if(!mode){
       const previous=state.mode;
       if(!await LinkMotion.leave(popup)||previous!==state.mode||!popup.isConnected)return;
       const prev=panel.searchPositions.get(id);panel.searchPositions.delete(id);
       state.mode='';state.day=prev?.day||'';
       if(prev?.query)panel.queries.set(id,prev.query);else panel.queries.delete(id);
       panel.offsets.set(id,prev?.offset||0);redraw();
       if(prev)host.querySelector('.ll-timeline').scrollTop=prev.top;
       return;
     }
     if(!state.mode)panel.searchPositions.set(id,{offset,top:timeline.scrollTop,query:filter.query,day:state.day});
     const swap=!!state.mode;
     state.mode=mode;
     if(mode==='calendar'&&state.day)state.month=state.day.slice(0,7);
     paint();
     if(mode==='search'){field.focus();field.select()}
     LinkMotion.popup(popup,swap);
   }
   results.onclick=e=>{
     const b=e.target.closest('button');if(!b)return;
     if(b.dataset.page){panel.offsets.set(id,Math.max(0,offset+Number(b.dataset.page)*limit));redraw();return}
     const row=records[records.length-1-Number(b.dataset.match)];
     if(!row)return;
     // A hit can be inside a collapsed folder. Expand only that batch.
     if(row.batchId){
       panel.expandedBatches.add(row.batchId);
       if(row.name.includes('/'))panel.expandedBatches.add(folderKey(row));
     }
     state.mode='';panel.searchPositions.delete(id);redraw();
     const target=host.querySelector('.ll-timeline [data-transfer-id="'+CSS.escape(row.id)+'"]');
     target?.classList.add('ll-find-hit');target?.scrollIntoView({block:'center'});
   };
   find.onclick=()=>open('search');
   date.onclick=()=>open('calendar');
   popup.querySelector('#ll-end-find').onclick=()=>open('');
   const move=step=>{
     if(!hits.length)return;
     const current=hits.findIndex(el=>el.classList.contains('ll-find-hit'));
     highlight(current<0?(step<0?hits.length-1:0):(current+step+hits.length)%hits.length);
   };
   popup.querySelector('#ll-prev-find').onclick=()=>move(-1);
   popup.querySelector('#ll-next-find').onclick=()=>move(1);
   field.onkeydown=e=>{if(!e.isComposing&&e.key==='Enter'){e.preventDefault();move(e.shiftKey?-1:1)}};
   field.oninput=e=>{
     if(e.isComposing)return;
     panel.queries.set(id,field.value);resetPage();
   };
   field.oncompositionend=()=>queueMicrotask(()=>{if(field.isConnected&&field.value!==filter.query)field.oninput({})});
   paint();
 }
 return {kinds,cells,dayKey,bounds,bind,bindComposerFocus};
})();
