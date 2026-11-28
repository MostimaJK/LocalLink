(async()=>{
  async function applyAppearance(){
    const {theme,font,size}=await window.clips.appearance();
    const style=document.documentElement.style;
    style.colorScheme=theme==='system'?'light dark':theme;
    style.fontFamily=font==='system'?'system-ui':('"'+font+'", system-ui');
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
      const label=row.type==='text/plain'?row.preview:'图片 · '+Math.ceil(row.bytes/1024)+' KiB';
      if(!label.toLowerCase().includes(query.value.toLowerCase()))continue;
      const b=document.createElement('button');b.textContent=label;
      if(row.type==='image/png'){
        b.className='clip-image';
        const image=document.createElement('img');image.alt='';image.dataset.id=row.id;
        b.prepend(image);observer.observe(image);
      }
      b.ondblclick=async()=>{
        try{await window.clips.copy(row.id);status.textContent='已复制';}catch(error){status.textContent=error.message;}
      };items.append(b);
    }
    status.textContent=items.children.length?'':query.value?'没有匹配的记录':'暂无历史记录';
  }
  query.oninput=render;document.onkeydown=e=>{
    if(e.key==='Escape')window.close();
    if(e.key==='Enter' && document.activeElement!==clear){e.preventDefault();(document.activeElement===query?items.firstChild:document.activeElement)?.ondblclick?.();}
    if(e.key==='ArrowDown'||e.key==='ArrowUp'){
      e.preventDefault();const buttons=Array.from(items.children);
      buttons[Math.max(0,Math.min(buttons.length-1,buttons.indexOf(document.activeElement)+(e.key==='ArrowDown'?1:-1)))]?.focus();
    }
  };render();
})();
