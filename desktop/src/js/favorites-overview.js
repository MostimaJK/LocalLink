'use strict';
window.FavoriteOverview=({host,trigger,t,icon,esc,call,guard,kinds,scopeLabels,dayKey,localDate,words,size,choose})=>{
 const pages=[
   ['content',t('內容','内容','Items'),t('收藏內容分布','收藏内容分布','Content by type')],
   ['storage',t('空間','空间','Space'),t('儲存空間分析','存储空间分析','Local storage')],
   ['tags',words.tags,t('標籤與專案','标签与项目','Tags and projects')],
   ['organize',t('整理','整理','Tidy'),t('智慧整理中心','智能整理中心','Organize favorites')],
   ['activity',t('足跡','足迹','Year'),t('收藏足跡','收藏足迹','Activity')]
 ];
 const colors={image:'#519cff',text:'#5ac1af',file:'#a292e8',link:'#e7ac62',code:'#ec859a',video:'#61bada',audio:'#c581d9',database:'#869ab8',cache:'#9bafbd',trash:'#bd8e77',other:'#858589'};
 const now=new Date().getFullYear();
 let index=0,year=now,sequence=0,ocrTimer;
 const number=n=>n.toLocaleString(window.I18n.locale);
 const pct=(n,total)=>total?(n/total*100).toFixed(1).replace(/\.0$/,'')+'%':'0%';
 const title=trigger.title;
 const tool=(op,key,name,disabled=false)=>'<button data-stat="'+op+'" title="'+esc(name)+'" aria-label="'+esc(name)+'" '+(disabled?'disabled':'')+'>'+icon(key)+'</button>';
 trigger.setAttribute('aria-controls',host.id);
 trigger.setAttribute('aria-expanded','false');
 host.setAttribute('aria-label',title);
 host.innerHTML='<div class="fv-row"><h3>'+title+'</h3>'+tool('reload','refresh-cw',t('重新整理','刷新','Refresh'))+tool('close','x',words.close)+'</div>'+
   '<div class="fs-tabs" role="tablist" aria-label="'+title+'">'+pages.map(([id,label,name],i)=>
   '<button id="fs-'+id+'" role="tab" aria-controls="fs-body" data-stat="tab" data-value="'+i+'" title="'+name+'">'+label+'</button>').join('')+
   '</div><div class="fs-body" id="fs-body" role="tabpanel" tabindex="0"></div>';
 const body=host.querySelector('.fs-body'),tabs=host.querySelector('.fs-tabs');
 const action=(op,value,html,cls='',label='')=>'<button class="'+cls+'" data-stat="'+op+'" data-value="'+esc(value)+'" '+(label?'title="'+esc(label)+'" aria-label="'+esc(label)+'"':'')+'>'+html+'</button>';
 const empty=(key,message)=>'<div class="fs-empty">'+icon(key)+'<small>'+message+'</small></div>';
 function content(rows){
   const total=rows.reduce((sum,r)=>sum+r.n,0);
   let offset=0;
   const arcs=rows.map(({kind,n})=>{
     const span=n/total*100,gap=rows.length>1?Math.min(0.65,span/4):0;
     const arc='<circle cx="54" cy="54" r="46" pathLength="100" stroke="'+colors[kind]+'" stroke-dasharray="'+(span-gap)+' 100" stroke-dashoffset="'+(-offset)+'" data-kind="'+kind+'"><title>'+kinds[kind]+' · '+number(n)+'</title></circle>';
     offset+=span;return arc;
   }).join('');
   const legend=rows.map(({kind,n})=>action('kind',kind,'<i style="background:'+colors[kind]+'"></i><span>'+kinds[kind]+'</span><small>'+pct(n,total)+'</small><b>'+number(n)+'</b>','fs-line')).join('');
   return '<div class="fs-ring"><svg viewBox="0 0 108 108" fill="none" stroke-width="11" aria-hidden="true"><circle cx="54" cy="54" r="46" stroke="var(--fv-line)"/>'+arcs+'</svg>'+
    '<div><strong>'+number(total)+'</strong><small>'+t('全部收藏','全部收藏','All items')+'</small></div></div>'+
    (legend||'<small class="fs-note">'+t('加入第一筆收藏後即可查看分布','添加第一条收藏后即可查看分布','Save an item to see its type here')+'</small>');
 }
 function storage({categories,total,saved}){
   const labels={...kinds,trash:words.trash,database:t('資料庫與索引','数据库与索引','Database and index'),cache:t('縮圖','缩略图','Thumbnails'),other:t('其他','其他','Other')};
   const rows=Object.entries(categories).filter(([,n])=>n).sort((a,b)=>b[1]-a[1]);
   return '<strong class="fs-number">'+size(total)+'</strong><div class="fs-meter">'+rows.map(([key,n])=>'<i style="flex:'+n+';background:'+colors[key]+'" title="'+labels[key]+' · '+pct(n,total)+'"></i>').join('')+'</div>'+
     rows.map(([key,n])=>{
       const html='<i style="background:'+colors[key]+'"></i><span>'+labels[key]+'</span><b>'+size(n)+'</b>';
       return kinds[key]||key==='trash'?action(key==='trash'?'trash':'kind',key,html,'fs-line'):'<div class="fs-line">'+html+'</div>';
     }).join('')+'<hr><small>'+t('相同附件只計一次，已節省 ','相同附件只计一次，已节省 ','Duplicate storage saved ')+size(saved)+'</small><div class="fs-tools">'+
     action('scope','large',icon('hard-drive')+scopeLabels.large)+action('scope','duplicates',icon('copy')+scopeLabels.duplicates)+'</div>';
 }
 function tags(rows){
   if(!rows.length)return empty('tags',t('為收藏加上專案標籤，即可查看統計','给收藏添加项目标签，即可查看统计','Tag your favorites to see project counts'))+
     action('scope','untagged',scopeLabels.untagged+icon('chevron-right'),'fs-line');
   return '<small>'+t('依收藏數量排序，最多顯示 50 個標籤','按收藏数量排序，最多显示 50 个标签','Top 50 tags by item count')+'</small>'+
    rows.map(({tag,n})=>action('tag',tag,'<span># '+esc(tag)+'</span><b>'+number(n)+'</b><i><em style="width:'+100*n/rows[0].n+'%"></em></i>','fs-bar',tag+' · '+number(n))).join('');
 }
 function organize(counts){
   const tagged=counts.total-counts.untagged;
   const rows=[['untagged','tag'],['duplicates','copy'],['large','hard-drive'],['unreadImages','scan-text'],['suggestions','sparkles']];
   return '<div class="fs-progress"><strong>'+pct(tagged,counts.total)+'</strong><small>'+t('已加標籤','已加标签','Tagged')+' · '+number(tagged)+' / '+number(counts.total)+'</small></div>'+
    '<div class="fs-meter"><i style="width:'+pct(tagged,counts.total)+';background:var(--ll-key)"></i></div>'+
    rows.map(([key,glyph])=>action(key==='suggestions'?'suggestions':'scope',key,icon(glyph)+'<span>'+(scopeLabels[key]||words.organize)+'</span><b>'+number(counts[key])+'</b>'+icon('chevron-right'),'fs-line')).join('')+
    '<hr><small>'+t('重複附件按內容比對，點選只會篩選，不會刪除。','重复附件按内容比对，点击只会筛选，不会删除。','Duplicates match by content. Selecting a row never deletes anything.')+'</small>';
 }
 function activity(rows){
   const days=new Map(rows.map(r=>[r.day,r.n])),peak=Math.max(1,...days.values());
   const total=rows.reduce((sum,r)=>sum+r.n,0);
   let html='<div class="fs-year">'+tool('prev','chevron-left',t('上一年','上一年','Previous year'),year<=1970)+'<strong>'+year+'</strong>'+tool('next','chevron-right',t('下一年','下一年','Next year'),year>=now)+'</div>'+
     '<small class="fs-summary">'+t('收藏','收藏','Items')+' '+number(total)+' · '+t('活躍天數','活跃天数','Active days')+' '+days.size+'</small>';
   for(const first of [0,6]){
     const d=new Date(year,first,1,12),end=new Date(year,first+6,1,12);
     const offset=(d.getDay()+6)%7;
     let cells='<i></i>'.repeat(offset),labels='';
     for(let i=offset;d<end;i++,d.setDate(d.getDate()+1)){
       if(d.getDate()===1)labels+='<small style="grid-column:'+(1+Math.floor(i/7))+' / span 3">'+d.toLocaleString(window.I18n.locale,{month:'short'})+'</small>';
       const key=dayKey(d),n=days.get(key);
       const level=n?Math.max(1,Math.ceil(4*Math.sqrt(n/peak))):0;
       cells+=n?action('date',key,'','fs-level-'+level,localDate(key)+' · '+number(n)):'<i title="'+localDate(key)+'"></i>';
     }
     html+='<div class="fs-half"><div class="fs-months">'+labels+'</div><div class="fs-weeks">'+cells+'</div></div>';
   }
   return html+'<div class="fs-scale">'+t('少','少','Less')+[0,1,2,3,4].map(n=>'<i class="fs-level-'+n+'"></i>').join('')+t('多','多','More')+'</div>';
 }
 // Show the day and count immediately, including when moving with the keyboard.
 function inspectDay(e){
   const summary=body.querySelector('.fs-summary');
   if(!summary)return;
   if(!summary.dataset.total)summary.dataset.total=summary.textContent;
   const cell=e?.target.closest('.fs-weeks [title]');
   const caption=cell?cell.title+(cell.matches('i')?' · 0':''):summary.dataset.total;
   if(summary.textContent!==caption)summary.textContent=caption;
 }
 body.onmouseover=body.onfocusin=inspectDay;
 body.onmouseleave=body.onfocusout=()=>inspectDay();
 const render={content,storage,tags,organize,activity};
 let measuring;
 function measureStorage(){
   if(!measuring)measuring=call('usage').finally(()=>{measuring=null});
   return measuring;
 }
 let lastPage;
 async function update(){
   const ticket=++sequence,[page, ,heading]=pages[index];
   tabs.style.setProperty('--page',index);
   [...tabs.children].forEach((btn,i)=>{
     btn.setAttribute('aria-selected',String(i===index));btn.tabIndex=i===index?0:-1;
   });
   body.setAttribute('aria-labelledby','fs-'+page);
   const head='<h4>'+heading+'</h4>';
   body.innerHTML=head+'<small>…</small>';
   try{
     const data=page==='storage'?await measureStorage():await call('overview',{page,year});
     if(page==='organize')data.suggestions=(await call('proposals')).length;
     if(ticket!==sequence||!host.isConnected)return;
     body.innerHTML=head+render[page](data);
     if(lastPage!==page)LinkMotion.chart(body);
     lastPage=page;
     body.scrollTop=0;
   }catch(e){
     if(ticket===sequence)body.innerHTML=head+empty('circle-alert',t('載入失敗，請重新整理','加载失败，请刷新','Unable to load. Refresh to retry.'));
     throw e;
   }
 }
 const select=guard(async i=>{
   index=(i+pages.length)%pages.length;
   tabs.children[index].focus({preventScroll:true});await update();
 });
 tabs.onkeydown=e=>{
   const next={ArrowLeft:index-1,ArrowRight:index+1,Home:0,End:pages.length-1}[e.key];
   if(next!==undefined){e.preventDefault();select(next)}
 };
 let start;
 body.addEventListener('touchstart',e=>{start=e.touches[0]},{passive:true});
 body.addEventListener('touchend',e=>{
   if(!start)return;
   const dx=e.changedTouches[0].clientX-start.clientX,dy=e.changedTouches[0].clientY-start.clientY;
   if(Math.abs(dx)>Math.max(48,2*Math.abs(dy)))select(index+(dx<0?1:-1));
   start=null;
 });
 host.onclick=guard(async e=>{
   e.stopPropagation();
   const arc=e.target.closest('[data-kind]');
   if(arc)return choose('kind',arc.dataset.kind);
   const btn=e.target.closest('[data-stat]');if(!btn)return;
   const {stat,value}=btn.dataset;
   if(stat==='tab')return select(Number(value));
   if(stat==='close'){trigger.click();trigger.focus();return}
   if(stat==='reload')return update();
   if(stat==='prev'||stat==='next'){year+=stat==='prev'?-1:1;return update()}
   return choose(stat,value);
 });
 return {
   show(visible){
     if(!visible&&host.hidden)return;
     host.hidden=!visible;trigger.classList.toggle('active',visible);
     trigger.setAttribute('aria-expanded',String(visible));
     clearTimeout(ocrTimer);
     if(visible)guard(update)();else sequence++;
   },
   ocrChanged(){
     if(pages[index][0]!=='organize')return;
     clearTimeout(ocrTimer);
     ocrTimer=setTimeout(()=>{if(host.isConnected&&!host.hidden&&pages[index][0]==='organize')guard(update)()},400);
   }
 };
};
