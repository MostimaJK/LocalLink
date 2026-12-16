(() => {
  const call=(action,value)=>window.orbitAPI.invoke('ll-clipboard',{action,value});
  const t=(cn,en,tw=cn)=>window.LocalSendPanel.text(tw,cn,en);
  const notice=msg=>window.Toast?.show('LocalLink',msg,'info');
  function node(tag,text,cls){
    const el=document.createElement(tag);if(text)el.textContent=text;if(cls)el.className=cls;return el;
  }
  function toggle(text,on,change){
    const label=node('label',null,'ll-setting-row'),input=node('input',null,'ll-switch');
    input.type='checkbox';input.checked=on;input.setAttribute('role','switch');
    label.append(node('span',text),input);
    input.onchange=async()=>{input.disabled=true;try{await change(input.checked);}catch(e){input.checked=!input.checked;notice(e.message);}finally{input.disabled=false;}};
    return label;
  }
  function button(text,fn){
    const b=node('button',text);b.type='button';b.onclick=()=>Promise.resolve(fn()).catch(e=>notice(e.message));return b;
  }
  async function settings(host){
    const title=t('剪贴板','Clipboard','剪貼簿');
    const page=node('section',null,'ll-clipboard-settings');host.replaceChildren(page);
    const prefs=await call('state');
    page.append(node('h3',title,'ll-settings-title'));
    function card(label){
      const section=node('section',null,'ll-settings-card'),body=node('div',null,'ll-settings-card-body');
      section.append(node('div',label,'ll-settings-card-head'),body);page.append(section);return body;
    }
    const general=card(t('本机历史记录','Local history','本機歷史記錄'));
    general.append(toggle(t('启用剪贴板历史','Keep clipboard history','啟用剪貼簿歷史'),prefs.enabled,async enabled=>{
      await call('enable',enabled);await settings(host);
    }));
    {
      const row=node('label',null,'ll-setting-row'),key=node('input');key.value=prefs.shortcut.replace('Super','Win');key.readOnly=true;
      const hint=node('p',null,'ll-clip-warning');hint.id='ll-clip-shortcut-warning';hint.setAttribute('role','status');
      key.setAttribute('aria-describedby',hint.id);
      function showStatus(state){
        const ctrl=state.ctrlSide===1?t('左 Ctrl','Left Ctrl'):state.ctrlSide===2?t('右 Ctrl','Right Ctrl'):'Ctrl';
        key.value=state.shortcut.replace('Super','Win').replace('Ctrl',ctrl);
        key.setAttribute('aria-invalid',String(state.shortcutFailed));
        hint.hidden=!state.shortcutFailed;
        hint.textContent=state.shortcutFailed?t('快捷键未生效，可能已被其他应用占用或由系统保留。','Shortcut unavailable. Another app or the system may have reserved it.','快捷鍵未生效，可能已被其他應用程式佔用或由系統保留。'):'';
        if(state.shortcutFailed && state.activeShortcut)hint.textContent+=t('当前可用：',' Still active: ','目前可用：')+state.activeShortcut.replace('Super','Win');
      }
      showStatus(prefs);
      const held=new Set();
      if(prefs.canChooseCtrl)key.title=t('按左或右 Ctrl 录制，按住两侧 Ctrl 可设为左右通用','Record either Ctrl key, or hold both to accept either side','按左或右 Ctrl 錄製，按住兩側 Ctrl 可設為左右通用');
      key.onblur=()=>held.clear();
      key.onkeyup=e=>held.delete(e.code);
      key.onkeydown=async e=>{
        if(e.code==='ControlLeft'||e.code==='ControlRight')held.add(e.code);
        if(e.repeat)return;
        if(e.key==='Tab')return;e.preventDefault();
        const modifiers=[e.ctrlKey?'Ctrl':'',e.altKey?'Alt':'',e.shiftKey?'Shift':'',e.metaKey?'Super':''].filter(Boolean);
        const name=e.code==='Space'?'Space':e.key.toUpperCase();
        if(!modifiers.length||!/^(?:[A-Z0-9]|Space|F(?:[1-9]|1[0-2]))$/.test(name))return;
        const ctrlSide=prefs.canChooseCtrl&&e.ctrlKey&&held.size===1?(held.has('ControlLeft')?1:2):0;
        try{showStatus(await call('shortcut',{shortcut:[...modifiers,name].join('+'),ctrlSide}));}catch(err){notice(err.message);}
      };
      row.append(node('span',t('历史记录快捷键','History shortcut','歷史記錄快速鍵')),key);
      row.classList.add('ll-clip-shortcut');
      general.append(row,hint);
    }
    if(prefs.enabled){
      general.append(toggle(t('记录图片','Keep images','記錄圖片'),prefs.images,on=>call('images',on)));
      const storage=card(t('存储','Storage','儲存'));
      function choice(label,action,numbers,current,format){
        const line=node('label',null,'ll-setting-row'),select=node('select');
        for(const n of numbers)select.add(new Option(format(n),String(n)));
        select.value=String(current);select.onchange=()=>call(action,Number(select.value)).catch(e=>notice(e.message));
        line.append(node('span',label),select);storage.append(line);
      }
      choice(t('最多保留','Entry limit'),'limit',[50,100,200],prefs.limit,n=>t(n+' 条',String(n),n+' 筆'));
      choice(t('保留时间','Retention','保留時間'),'days',[1,7,30],prefs.days,n=>t(n+' 天',n+' days'));
      window.LocalLinkSelect.enhance(storage);
    }

    function option(body,label,action,choices){
      const line=node('label',null,'ll-setting-row'),select=node('select');
      for(const [value,title] of choices)select.add(new Option(title,value));
      select.value=prefs[action];select.onchange=()=>call(action,select.value).catch(e=>notice(e.message));
      line.append(node('span',label),select);body.append(line);
    }
    const detection=card(t('剪贴板检测','Clipboard detection','剪貼簿偵測'));
    option(detection,t('检查间隔','Check interval','檢查間隔'),'interval',[250,500,750,1000,2000].map(n=>[String(n),t(n+' 毫秒',n+' ms',n+' 毫秒')+(n===750?t('（默认）',' (default)','（預設）'):'')]));
    detection.append(node('p',t('用于历史记录和设备共享。间隔越短，发现新内容越快。','Applies to history and device sharing. Shorter intervals detect changes sooner.','用於歷史記錄和裝置共享。間隔越短，發現新內容越快。'),'ll-settings-copy'));
    window.LocalLinkSelect.enhance(detection);
    const appearance=card(t('历史窗口外观','History window appearance','歷史視窗外觀'));
    option(appearance,t('主题','Theme','主題'),'theme',[['dark',t('深色','Dark')],['light',t('浅色','Light','淺色')],['system',t('跟随 Windows','Follow Windows','跟隨 Windows')]]);
    option(appearance,t('字体','Font','字型'),'font',[['system',t('系统字体','System font','系統字型')],['Microsoft YaHei UI','Microsoft YaHei UI'],['Consolas','Consolas']]);
    option(appearance,t('字号','Font size','字級'),'size',['13','15','17','19'].map(n=>[n,n+' px']));
    window.LocalLinkSelect.enhance(appearance);
    const actions=node('div',null,'ll-clip-actions');
    if(prefs.enabled)actions.append(button(t('查看历史记录','View history','檢視歷史記錄'),()=>call('open')));
    actions.append(button(t('清空历史记录','Clear history','清空歷史記錄'),async()=>{if(confirm(t('清空本机剪贴板历史记录？','Clear local clipboard history?','清空本機剪貼簿歷史記錄？')))await call('clear');}));
    general.append(actions);
  }
  async function device(section,peer){
    const type=peer.deviceType||window.LocalLinkDevices.get(peer).detectedType;
    if(type && !['desktop','laptop'].includes(type))return;
    const marker=node('div');marker.dataset.clipboardSlot='';
    const anchor=section.closest('dialog')?.querySelector('[data-clip-anchor]');
    if(anchor){anchor.before(marker);}else{section.querySelector('[role=status]').before(marker);}
    const prefs=await call('state');if(!marker.isConnected)return;
    marker.dataset.clipboardPeer=peer.userId;
    marker.append(node('small',t('仅同步两台电脑之间的纯文本和 PNG，每条最多 8 MiB。文件和文件夹请手动发送。','Plain text and PNG only, up to 8 MiB between two desktops. Send files and folders manually.','僅同步兩台電腦間的純文字和 PNG，每筆最多 8 MiB。檔案和資料夾請手動傳送。')));
    marker.append(toggle(t('共享剪贴板','Share clipboard','共享剪貼簿'),prefs.peer===peer.userId,async on=>{
      await call('peer',on?peer.userId:'');
      if(on)document.querySelectorAll('[data-clipboard-peer]').forEach(el=>{if(el.dataset.clipboardPeer!==peer.userId)el.querySelector('input').checked=false;});
      const name=peer.alias||peer.username||peer.name||peer.userId;
      const msg=on?t('剪贴板已切换到 '+name,'Clipboard switched to '+name,'剪貼簿已切換至 '+name):t('已停止共享剪贴板','Clipboard sharing stopped','已停止共享剪貼簿');
      section.querySelector('[role=status]').textContent=msg;notice(msg);
    }));
  }
  window.orbitAPI?.on('ll-clipboard-shortcut-warning',()=>notice(t('剪贴板快捷键未生效，历史记录仍在运行。','Clipboard shortcut unavailable. History is still enabled.','剪貼簿快捷鍵未生效，歷史記錄仍在執行。')));
  window.LocalClipboard={settings,device};
})();
