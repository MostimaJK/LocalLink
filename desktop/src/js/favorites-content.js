'use strict';
// Lazy imports keep the normal transfer window independent of the reader.
window.FavoriteContent=(()=>{
  let reader,fold,ready;
  function init(){
    return ready??=Promise.all([
      import('../../node_modules/markdown-it/dist/browser/markdown-it.esm.min.mjs'),
      import('../../node_modules/chinese-conv/dist/index.js')
    ]).then(([md,conv])=>{
      fold=s=>conv.sify(s.normalize('NFKC').toLowerCase());
      reader=new md.default({html:false,breaks:true,linkify:false});
      // A saved document must never navigate the app or fetch tracking images.
      const escape=reader.utils.escapeHtml;
      reader.renderer.rules.image=(tokens,i)=>'<span class="fv-alt">'+escape(tokens[i].content||'image')+'</span>';
      reader.renderer.rules.link_open=(tokens,i)=>'<span class="fv-url" title="'+escape(tokens[i].attrGet('href')||'')+'">';
      reader.renderer.rules.link_close=()=>'</span>';
      reader.renderer.rules.fence=reader.renderer.rules.code_block=(tokens,i)=>{
        const token=tokens[i],lang=escape((token.info||'').trim().split(/\s/)[0].slice(0,30));
        return '<div class="fv-code"><div>'+lang+'<button data-do="copy-code" type="button"></button></div><pre><code>'+escape(token.content)+'</code></pre></div>';
      };
    });
  }
  // A numbered note should keep its spacing and numbering. Offer source view
  // only when there is actual Markdown formatting worth switching off.
  function formatted(body){
    return /^(?: {0,3}(?:#{1,6}\s|>|[-+*]\s|~~~|\x60\x60\x60)|\|? *:?-{1,}:? *\|)|\*\*[^*]+\*\*|__.+?__|~~.+?~~|\x60[^\n\x60]+\x60|\[[^\]]*\]\([^)]+\)|(?:^|\s)[*_][^\s*_][^\n*_]*[*_](?=\s|$)/m.test(body);
  }
  function markdown(body){
    if(!reader||body.length>300000)return '<div class="fv-plain">'+window.Sanitize.escapeHtml(body)+'</div>';
    return reader.render(body);
  }
  function codeButtons(container,icon,label){
    for(const li of container.querySelectorAll('.fv-md li')){
      const text=li.firstElementChild?.tagName==='P'?li.firstElementChild.firstChild:li.firstChild;
      const flag=text?.nodeType===Node.TEXT_NODE&&text.data.match(/^\[([ xX])\]\s/);
      if(!flag)continue;
      text.deleteData(0,flag[0].length);
      const box=document.createElement('span');
      box.className='fv-task';box.innerHTML=icon(flag[1]===' '?'square':'square-check');
      li.classList.add('task');text.before(box);
    }
    for(const b of container.querySelectorAll('[data-do=copy-code]')){
      b.innerHTML=icon('copy');b.title=label;b.setAttribute('aria-label',label);
      b.onclick=e=>{
        e.stopPropagation();
        if(window.orbitAPI.writeClipboard(b.closest('.fv-code').querySelector('code').textContent)){
          b.innerHTML=icon('check');setTimeout(()=>b.innerHTML=icon('copy'),1200);
        }
      };
    }
  }
  // Match the same folded text as the index, but render original glyphs.
  function highlight(container,query){
    if(!container)return;
    for(const old of container.querySelectorAll('mark.fv-hit')){
      const parent=old.parentNode;old.replaceWith(old.textContent);parent.normalize();
    }
    if(!fold||!query||query.startsWith('locallink://'))return;
    const terms=query.trim().slice(0,512).match(/#"[^"]+"|\S+/g)?.slice(0,24)
      .filter(s=>! /^(type|after|before|has|is):/.test(s))
      .map(s=>fold(s.replace(/^(from:|#)/,'').replace(/^"|"$/g,''))).filter(Boolean);
    if(!terms?.length)return;
    const matcher=new RegExp(terms.sort((a,b)=>b.length-a.length).map(s=>RegExp.escape(s)).join('|'),'gu');
    const nodes=document.createTreeWalker(container,NodeFilter.SHOW_TEXT),texts=[];
    while(nodes.nextNode())if(nodes.currentNode.parentElement.closest('.fv-md,.fv-result span,.fv-file,.fv-meta,.fv-plain,.fv-caption,.fv-detail h3'))texts.push(nodes.currentNode);
    let count=0;
    for(const node of texts){
      const text=node.data,normal=fold(text);
      let offset=0,indices;
      const frag=document.createDocumentFragment();
      for(const m of normal.matchAll(matcher)){
        if(++count>800)break;
        if(text.length!==normal.length&&!indices){
          indices=[];let pos=0;
          for(const char of text){for(let n=0;n<fold(char).length;n++)indices.push(pos);pos+=char.length}
          indices.push(pos);
        }
        const a=indices?indices[m.index]:m.index,end=m.index+m[0].length,b=indices?indices[end]:end;
        if(b<=a||a<offset||b==null)continue;
        const mark=document.createElement('mark');mark.className='fv-hit';mark.textContent=text.slice(a,b);
        frag.append(text.slice(offset,a),mark);offset=b;
      }
      if(offset){frag.append(text.slice(offset));node.replaceWith(frag)}
      if(count>800)break;
    }
  }
  function snippet(s){
    return s.replace(/\*\*|~~|\x60/g,'').replace(/^#{1,6}\s+/gm,'').replace(/\s+/g,' ');
  }
  return {init,formatted,markdown,codeButtons,highlight,snippet};
})();
