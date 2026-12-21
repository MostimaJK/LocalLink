(async()=>{
  let lang='en';
  const t=(cn,tw,en)=>lang==='zh-Hans'?cn:lang==='zh-Hant'?tw:en;
  async function applyAppearance(){
    const {theme,font,size,locale}=await window.clips.appearance();
    document.documentElement.lang=lang=locale||'en';
    document.title='LocalLink · '+t('剪贴板历史','剪貼簿歷史','Clipboard history');
    document.querySelector('.grip').title=t('拖动窗口','拖曳視窗','Drag window');
    const field=document.querySelector('#query'),reset=document.querySelector('#clear');
    field.placeholder=t('搜索历史','搜尋歷史','Search history');
    field.setAttribute('aria-label',field.placeholder);
    reset.title=t('清空搜索','清除搜尋','Clear search');reset.setAttribute('aria-label',reset.title);
    const style=document.documentElement.style;
    style.colorScheme=theme==='system'?'light dark':theme;
    document.documentElement.dataset.platform=window.clips.platform;
    style.fontFamily=font==='system'?'var(--font-body)':('"'+font+'", system-ui');
    style.fontSize=size+'px';
  }
  window.clips.onAppearance(applyAppearance);await applyAppearance();
  const query=document.querySelector('#query'),items=document.querySelector('#items'),status=document.querySelector('#status');
  const rows=await window.clips.list();
  const previews=new Map();
  const observer=new IntersectionObserver(entries=>{
    for(const {target,isIntersecting} of entries){
      if(!isIntersecting)continue;
      observer.unobserve(target);
      const id=target.dataset.id;
      if(!previews.has(id))previews.set(id,window.clips.thumbnail(id).catch(()=>null));
      previews.get(id).then(src=>{
        if(!target.isConnected)return;
        if(src)target.src=src;else target.remove();
      });
    }
  },{root:items});
  const clear=document.querySelector('#clear');
  clear.onclick=()=>{query.value='';render();query.focus();};
  function render(){
    clear.hidden=!query.value;
    observer.disconnect();
    items.replaceChildren();
    for(const row of rows){
      const label=row.type==='text/plain'?row.preview:t('图片','圖片','Image')+' · '+Math.ceil(row.bytes/1024)+' KiB';
      if(!label.toLowerCase().includes(query.value.toLowerCase()))continue;
      const b=document.createElement('button');b.textContent=label;
      if(row.type==='image/png'){
        b.className='clip-image';
        const image=document.createElement('img');image.alt='';image.dataset.id=row.id;
        b.prepend(image);observer.observe(image);
      }
      b.ondblclick=async()=>{
        try{await window.clips.copy(row.id);status.textContent=t('已复制','已複製','Copied');}catch(error){status.textContent=error.message;}
      };
      const mark=document.createElement('button');
      mark.textContent='☆';mark.title=t('添加到我的收藏','加入我的收藏','Save to My Favorites');
      mark.onclick=async()=>{try{await window.clips.favorite(row.id);mark.textContent='★';mark.disabled=true}catch(e){status.textContent=e.message}};
      items.append(b,mark);
    }
    status.textContent=items.children.length?'':query.value?t('没有匹配的记录','沒有符合的記錄','No matches'):t('暂无历史记录','暫無歷史記錄','No clipboard history yet');
  }
  query.oninput=render;document.onkeydown=e=>{
    if(e.key==='Escape')window.close();
    if(e.key==='Enter' && document.activeElement!==clear && (document.activeElement===query||document.activeElement?.ondblclick)){e.preventDefault();(document.activeElement===query?items.firstChild:document.activeElement)?.ondblclick?.();}
    if(e.key==='ArrowDown'||e.key==='ArrowUp'){
      e.preventDefault();const buttons=Array.from(items.children).filter(b=>b.ondblclick);
      buttons[Math.max(0,Math.min(buttons.length-1,buttons.indexOf(document.activeElement)+(e.key==='ArrowDown'?1:-1)))]?.focus();
    }
  };render();
})();
