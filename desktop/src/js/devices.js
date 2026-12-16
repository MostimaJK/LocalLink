// Local-only presentation metadata. Never broadcast aliases or infer trust.
window.LocalLinkDevices = {
  nearby: new Map(),
  refreshing: false,
  refreshMessage: '',
  renderRefresh() {
    const t=window.LocalSendPanel.text;
    document.querySelectorAll('[data-device-refresh]').forEach(button=>{
      button.disabled=this.refreshing;button.setAttribute('aria-busy',String(this.refreshing));
      button.title=t(this.refreshing?'正在搜尋…':'重新搜尋裝置',this.refreshing?'正在搜索…':'刷新设备',this.refreshing?'Searching…':'Refresh devices');
      button.setAttribute('aria-label',button.title);
    });
    const status=document.getElementById('ll-device-refresh-status');if(status){status.textContent=this.refreshMessage;status.hidden=!this.refreshMessage;}
  },
  expireNearby() {
    let expired=false;const now=Date.now();
    this.nearby.forEach((seen,key)=>{if(now-seen>=45000){this.nearby.delete(key);expired=true;}});
    if(expired)window.store.setState({friends:[...window.store.getState().friends]});
  },
  async refresh() {
    if(this.refreshing)return;
    const t=window.LocalSendPanel.text;this.refreshing=true;this.refreshMessage='';this.renderRefresh();this.expireNearby();
    try{
      const result=await window.orbitAPI.invoke('locallink-rediscover');
      if(!result?.ok)throw new Error(result?.error||t('無法搜尋裝置','无法搜索设备','Could not discover devices'));
      // Allow LAN replies to arrive; silence is not proof that a device is offline.
      await new Promise(resolve=>setTimeout(resolve,2000));this.expireNearby();
      this.refreshMessage=t('已重新搜尋，裝置狀態會持續更新。','已重新搜索，设备状态会持续更新。','Discovery requested. Device status continues to update.');
    }catch(error){this.refreshMessage=t('搜尋失敗：','搜索失败：','Discovery failed: ')+error.message;}
    finally{this.refreshing=false;this.renderRefresh();}
  },
  observe(peer) {
    if (!peer || !peer.userId || peer.userId === 'local-echo') return;
    const wasNearby=this.isNearby(peer);
    this.nearby.set(this.key(peer.userId), Date.now());
    const meta=this.get(peer);
    const detectedType=peer.deviceType||meta.detectedType;
    const localLinkClient=peer.localLinkClient??meta.localLinkClient;
    if(detectedType!==meta.detectedType||localLinkClient!==meta.localLinkClient)
      window.orbitAPI.dbSetSetting(this.key(peer.userId),{...meta,detectedType,localLinkClient});
    const existing=window.store.getState().friends.find(friend=>friend.userId===peer.userId);
    if(wasNearby&&existing&&Object.keys(peer).every(key=>key==='lastSeen'||existing[key]===peer[key])){
      if(peer.lastSeen)existing.lastSeen=peer.lastSeen;
      return;
    }
    window.store.addOrUpdatePeer(peer);
  },
  isNearby(peer, now = Date.now()) {
    const seen = this.nearby.get(this.key(peer.userId));
    return seen != null && now - seen < 45000;
  },
  isFavorite(peer) { return this.get(peer).favorite === true; },
  toggleFavorite(peer) {
    const meta = this.get(peer);
    window.orbitAPI.dbSetSetting(this.key(peer.userId), {...meta, favorite: !meta.favorite});
    window.store.setState({friends: [...window.store.getState().friends]});
  },
  key(id) { return 'locallink.device.' + window.store.getState().currentUser.userId + '.' + id; },
  get(peer) { return window.orbitAPI.dbGetSetting(this.key(peer.userId), {}) || {}; },
  name(peer) { if (peer.userId === 'local-echo') return window.LocalSendPanel.text('本機回音','本机回声','Local echo'); return this.get(peer).alias || peer.username || 'Unnamed device'; },
  clientLabel(peer) {
    return (peer.localLinkClient??this.get(peer).localLinkClient)===true
      ? 'LocalLink'
      : window.LocalSendPanel.text('相容 LocalSend','兼容 LocalSend','LocalSend compatible');
  },
  icon(peer) { const meta=this.get(peer);const type=meta.type&&meta.type!=='unknown'?meta.type:peer.deviceType||meta.detectedType;return {phone:'smartphone',mobile:'smartphone',desktop:'monitor',laptop:'laptop',tablet:'tablet',server:'server',headless:'server',web:'globe'}[type]||'monitor-smartphone'; },
  connectDialog(){
    if(document.getElementById('ll-connect-dialog'))return;
    const t=window.LocalSendPanel.text.bind(window.LocalSendPanel);
    const dialog=document.createElement('dialog');dialog.id='ll-connect-dialog';dialog.className='ll-connect-dialog';
    dialog.innerHTML=`<form><button type="button" class="ll-dialog-close" aria-label="${t('關閉','关闭','Close')}">×</button><h2>${t('連接裝置','连接设备','Connect device')}</h2>
    <label for="ll-device-address">${t('裝置 IP 位址','设备 IP 地址','Device IP address')}</label><input id="ll-device-address" placeholder="192.168.1.10:53317" required autocomplete="off" spellcheck="false">
    <p id="ll-connect-error" role="status"></p><button class="ll-send" id="ll-connect-submit">${t('尋找裝置','查找设备','Find device')}</button></form>`;
    dialog.querySelector('.ll-dialog-close').onclick=()=>dialog.close();
    dialog.onclose=()=>dialog.remove();
    dialog.querySelector('form').onsubmit=async event=>{
      event.preventDefault();
      const button=dialog.querySelector('#ll-connect-submit');
      if(button.disabled)return;
      const status=dialog.querySelector('#ll-connect-error');
      button.disabled=true;
      status.textContent=t('正在尋找裝置…','正在查找设备…','Looking for device…');
      try {
        const result=await window.orbitAPI.invoke('locallink-discover',dialog.querySelector('input').value.trim());
        if(!dialog.open)return;
        if(result.ok){dialog.close();window.store.setState({activeChatId:result.peer.id});}
        else status.textContent=window.LocalSendPanel.errorLabel(result.error);
      } catch {
        status.textContent=t('無法搜尋裝置，請重試','无法查找设备，请重试','Could not find the device. Try again.');
      } finally {
        button.disabled=false;
      }
    };
    window.orbitAPI.invoke('locallink-diagnostics').then(info=>{
      if(!dialog.open || !info.running || !info.addresses.length)return;
      const addresses=document.createElement('section');
      const heading=document.createElement('h3');
      heading.textContent=t('本機連線位址','本机连接地址','This computer’s connection addresses');
      addresses.appendChild(heading);
      for(const ip of new Set(info.addresses)){
        const endpoint=ip+':'+info.port;
        const row=document.createElement('div');
        const address=document.createElement('code');
        address.className='selectable';address.textContent=endpoint;
        const copy=document.createElement('button');copy.type='button';
        const label=t('複製','复制','Copy');
        copy.textContent=label;copy.setAttribute('aria-label',label+' '+endpoint);
        copy.onclick=()=>{copy.textContent=window.orbitAPI.writeClipboard(endpoint)?t('已複製','已复制','Copied'):t('複製失敗，請重試','复制失败，请重试','Copy failed. Try again.');};
        row.append(address,copy);addresses.appendChild(row);
      }
      addresses.className='ll-connect-addresses';
      dialog.querySelector('form').appendChild(addresses);
    }).catch(()=>{});
    document.body.appendChild(dialog);dialog.showModal();dialog.querySelector('input').focus();
  },
  validateName(value) {
    if (typeof value !== 'string' || !value.trim() || Array.from(value.trim()).length > 32 || /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/u.test(value)) {
      throw new Error('Device name must contain 1–32 characters without control characters.');
    }
    return value.trim();
  },
  trust(peerId) { return window.orbitAPI.dbGetSetting('locallink.trust.'+peerId,{})||{}; },
  refreshTrust() {
    const t=window.LocalSendPanel.text.bind(window.LocalSendPanel);
    document.querySelectorAll('[data-trust-shield]').forEach(button=>{
      const state=this.trust(button.dataset.trustShield),paired=state.paired===true;
      button.classList.toggle('ll-trusted',paired);
      button.title=paired?(state.autoReceive?t('已信任 · 自動接收','已信任 · 自动接收','Trusted · Automatic receive'):t('已信任 · 接收需確認','已信任 · 接收需确认','Trusted · Ask before receiving')):t('尚未信任 · 配對裝置','尚未信任 · 配对设备','Not trusted · Pair device');
      button.setAttribute('aria-label',button.title);
    });
    document.querySelectorAll('[data-trust-editor]').forEach(section=>this.renderTrust(section,section._peer));
  },
  async workspaceList(){
    const t=window.LocalSendPanel.text;
    const dialog=document.createElement('dialog');
    dialog.className='ll-read-access';
    dialog.innerHTML=`<h2>${t('唯讀共享','只读共享','Read-only sharing')}</h2><p role="status"></p>
      <div class="ll-access-list"></div><div class="ll-device-actions"><button>${t('關閉','关闭','Close')}</button></div>`;
    dialog.querySelector('button').onclick=()=>dialog.close();
    dialog.onclose=()=>dialog.remove();
    document.body.append(dialog);dialog.showModal();
    const status=dialog.querySelector('[role=status]');
    try{
      const peers=(await window.orbitAPI.invoke('locallink-list-trusted')).filter(p=>/^localsend:[0-9a-f]{64}$/.test(p.peerId));
      if(!dialog.open)return;
      status.textContent=peers.length?t('選擇裝置以管理授權','选择设备以管理授权','Choose a device to manage access'):t('請先配對一台電腦','请先配对一台电脑','Pair a computer first');
      for(const item of peers){
        const peer=window.store.getState().friends.find(p=>p.userId===item.peerId)||{userId:item.peerId,username:item.alias||item.peerId};
        const b=document.createElement('button'),hint=document.createElement('small');
        b.textContent=this.name(peer);
        hint.textContent=item.peerId.slice(-10)+' ›';b.append(hint);
        b.onclick=()=>this.workspaceAccess(peer);
        dialog.querySelector('.ll-access-list').append(b);
      }
    }catch(error){status.textContent=error.message;}
  },
  async workspaceAccess(peer) {
    const t=window.LocalSendPanel.text;
    const dialog=document.createElement('dialog');
    dialog.className='ll-read-access';
    dialog.innerHTML=`<h2>${t('唯讀共享','只读共享','Read-only sharing')}</h2>
      <strong></strong><p>${t('對方可搜尋並下載此資料夾及子目錄中的檔案。','对方可搜索并下载此文件夹及子目录中的文件。','This device can search and download files in the folder and its subfolders.')}</p>
      <p role="status"></p><div class="ll-device-actions"><button>${t('關閉','关闭','Close')}</button><button class="ll-primary-button" hidden></button></div>`;
    dialog.querySelector('strong').textContent=this.name(peer);
    const status=dialog.querySelector('[role=status]'),action=dialog.querySelector('.ll-primary-button');
    dialog.querySelector('button').onclick=()=>dialog.close();
    dialog.onclose=()=>dialog.remove();
    document.body.append(dialog);dialog.showModal();
    const load=async operation=>{
      action.disabled=true;
      try{
        const root=await window.orbitAPI.invoke('ll-workspace',{id:peer.userId,action:operation});
        status.textContent=root||t('尚未授權','尚未授权','Not shared');
        action.textContent=root?t('撤銷授權','撤销授权','Revoke access'):t('選擇共享資料夾','选择共享文件夹','Choose shared folder');
        action.onclick=()=>load(root?'remove':'grant');
        action.hidden=false;
      }catch(error){status.textContent=error.message;}
      finally{action.disabled=false;}
    };
    await load('state');
  },
  renderTrust(section,peer) {
    const t=window.LocalSendPanel.text.bind(window.LocalSendPanel),state=this.trust(peer.userId),paired=state.paired===true;
    section.dataset.trustEditor=peer.userId;section._peer=peer;section.className='ll-device-trust';
    section.innerHTML=`<div class="ll-trust-heading"><h3 class="${paired?'ll-trusted':''}"><i data-lucide="shield-check"></i>${paired?t('已信任的裝置','已信任的设备','Trusted device'):t('尚未配對','尚未配对','Not paired')}</h3><div class="ll-file-actions"><button type="button" data-trust-action>${paired?t('解除信任','解除信任','Remove trust'):t('配對此裝置','配对此设备','Pair this device')}</button></div></div>
      <p class="ll-settings-copy">${t('僅控制本機接收對方內容的權限，收藏不代表信任。','仅控制本机接收对方内容的权限，收藏不代表信任。','Controls what this computer receives. Favorites do not grant trust.')}</p>
      ${paired?`<label class="ll-setting-row"><span class="ll-setting-label">${t('自動接收此裝置的內容','自动接收此设备的内容','Automatically receive from this device')}</span><input class="ll-switch" type="checkbox" role="switch" data-auto-receive ${state.autoReceive?'checked':''}></label>`:''}
      <p role="status" class="ll-settings-copy"></p>`;
    section.closest('dialog')?.querySelector('#device-error')?.parentElement.querySelector('[data-clipboard-slot]')?.remove();
    if(paired)window.LocalClipboard.device(section,peer);
    const action=section.querySelector('[data-trust-action]');
    action.disabled=!paired&&!this.isNearby(peer);
    const run=async(channel,payload)=>{
      section.querySelectorAll('button,input').forEach(el=>el.disabled=true);
      try{
        const result=await window.orbitAPI.invoke(channel,payload);
        if(section.isConnected){this.renderTrust(section,peer);if(result.error)section.querySelector('[role="status"]').textContent=result.error;}
      }catch(error){if(section.isConnected){this.renderTrust(section,peer);section.querySelector('[role="status"]').textContent=error.message;}}
    };
    action.onclick=()=>run(paired?'locallink-set-trust':'locallink-manage-trust',paired?{peerId:peer.userId,action:'revoke'}:peer.userId);
    const toggle=section.querySelector('[data-auto-receive]');
    if(toggle)toggle.onchange=()=>run('locallink-set-trust',{peerId:peer.userId,action:'autoReceive',enabled:toggle.checked});
    window.lucide.createIcons({root:section});
  },
  async manageTrusted() {
    if(document.getElementById('ll-trusted-dialog'))return;
    const t=window.LocalSendPanel.text.bind(window.LocalSendPanel);
    const dialog=document.createElement('dialog');dialog.id='ll-trusted-dialog';dialog.className='ll-connect-dialog';
    dialog.innerHTML=`<button type="button" class="ll-dialog-close" aria-label="${t('關閉','关闭','Close')}">×</button><h2>${t('可信裝置','可信设备','Trusted devices')}</h2><div role="status"></div>`;
    dialog.querySelector('button').onclick=()=>dialog.close();dialog.onclose=()=>dialog.remove();document.body.appendChild(dialog);dialog.showModal();
    try{
      const peers=await window.orbitAPI.invoke('locallink-list-trusted');if(!dialog.isConnected)return;
      dialog.querySelector('[role="status"]').textContent=peers.length?'':t('尚無可信裝置','暂无可信设备','No trusted devices yet');
      for(const item of peers){
        const section=document.createElement('section'),heading=document.createElement('h3');
        const peer=window.store.getState().friends.find(p=>p.userId===item.peerId)||{userId:item.peerId,username:item.alias||item.peerId};
        heading.textContent=this.name(peer);dialog.appendChild(heading);dialog.appendChild(section);this.renderTrust(section,peer);
      }
    }catch(error){dialog.querySelector('[role="status"]').textContent=error.message;}
  },
  async fillRoutes(select,id,pref=''){
    window.LocalLinkSelect.enhance(select.parentElement);
    const routes=id?await window.orbitAPI.invoke('locallink-routes',id):[];
    if(select.dataset.peer!==id)return;
    const t=window.LocalSendPanel.text;
    const auto=t('自動','自动','Auto');
    const route=routes[0]?.label||t('系統路由','系统路由','System route');
    select.replaceChildren(new Option(select.id==='device-transfer-route'?auto:auto+' · '+route,''));
    select.dataset.autoLabel=auto+' · '+route;
    for(const r of routes)if(!Array.from(select.options).some(o=>o.value===r.key))
      select.add(new Option(r.label+' · '+r.ip+(r.speed?' · '+r.speed/1e9+' Gbps':''),r.key));
    if(pref&&!routes.some(r=>r.key===pref))select.add(new Option(pref+t('（離線）','（离线）',' (offline)'),pref));
    select.value=pref;
    if(select.id==='device-transfer-route')select.parentElement.title=pref?select.selectedOptions[0]?.textContent||pref:select.dataset.autoLabel;
  },
  deleteHistory(peer,feedback){
    const t=window.LocalSendPanel.text;
    const dialog=document.createElement('dialog');
    dialog.id='ll-delete-history';dialog.className='ll-connect-dialog';
    dialog.setAttribute('aria-labelledby','ll-delete-history-title');
    dialog.innerHTML=`<form>
      <h2 id="ll-delete-history-title"></h2>
      <p class="ll-settings-copy">${t('僅刪除本機傳輸記錄，已儲存的檔案會保留。','仅删除本机传输记录，已保存的文件会保留。','Deletes local transfer history only. Saved files are kept.')}</p>
      <label for="ll-delete-history-range">${t('時間範圍','时间范围','Date range')}</label>
      <select id="ll-delete-history-range" aria-label="${t('時間範圍','时间范围','Date range')}">
        <option value="today">${t('今天','今天','Today')}</option>
        <option value="week">${t('最近 7 天','最近 7 天','Last 7 days')}</option>
        <option value="custom">${t('自訂日期','自定义日期','Custom dates')}</option>
        <option value="all">${t('全部記錄','全部记录','All records')}</option>
      </select>
      <div class="ll-delete-history-dates" hidden>
        <label>${t('開始日期','开始日期','Start date')}<input type="date" name="start"></label>
        <label>${t('結束日期','结束日期','End date')}<input type="date" name="end"></label>
      </div>
      <p class="ll-delete-history-count" role="status"></p>
      <p class="ll-error" role="alert"></p>
      <div class="ll-device-actions"><button type="button" data-device-cancel>${t('取消','取消','Cancel')}</button>
      <button type="submit" class="ll-delete-history-confirm" disabled></button></div>
    </form>`;
    const name=this.name(peer);
    dialog.querySelector('h2').textContent=t(`刪除與 ${name} 的傳輸記錄`,`删除与 ${name} 的传输记录`,`Delete transfer history with ${name}`);
    const form=dialog.querySelector('form'),range=form.querySelector('select'),dates=form.querySelector('.ll-delete-history-dates');
    const summary=form.querySelector('[role=status]'),error=form.querySelector('[role=alert]');
    const confirm=form.querySelector('[type=submit]'),cancel=form.querySelector('[data-device-cancel]');
    const deleteLabel=t('刪除傳輸記錄','删除传输记录','Delete transfer history');
    const failure=t('無法更新傳輸記錄，請重試。','无法更新传输记录，请重试。','Could not update transfer history. Try again.');
    let preview,revision=0,busy=false;
    const showCounts=result=>{
      const {total,incoming,outgoing}=result;
      summary.textContent=t(`將刪除本機 ${total} 筆記錄（傳送 ${outgoing} 筆、接收 ${incoming} 筆）`,
        `将删除本机 ${total} 条记录（发送 ${outgoing} 条、接收 ${incoming} 条）`,
        `Local records to delete: ${total} (sent: ${outgoing}, received: ${incoming})`);
      confirm.textContent=range.value==='all'&&total?t(`刪除全部 ${total} 筆記錄`,`删除全部 ${total} 条记录`,`Delete all ${total} records`):deleteLabel;
      confirm.disabled=!total;
    };
    const refresh=async()=>{
      if(busy)return;
      const requestRevision=++revision;
      preview=null;confirm.disabled=true;confirm.textContent=deleteLabel;error.textContent='';
      dates.hidden=range.value!=='custom';
      const request={peerId:peer.userId};
      if(range.value!=='all'){
        const start=new Date(),end=new Date();
        start.setHours(0,0,0,0);end.setHours(0,0,0,0);
        if(range.value==='week')start.setDate(start.getDate()-6);
        if(range.value==='custom'){
          start.setTime(new Date(form.elements.start.value+'T00:00:00').getTime());
          end.setTime(new Date(form.elements.end.value+'T00:00:00').getTime());
          if(!Number.isFinite(+start)||!Number.isFinite(+end)||start>end){
            summary.textContent=t('請選擇有效的開始及結束日期。','请选择有效的开始及结束日期。','Choose valid start and end dates.');
            return;
          }
        }
        end.setDate(end.getDate()+1);
        request.from=+start;request.to=+end;
      }
      summary.textContent=t('正在統計…','正在统计…','Counting records…');
      try{
        const result=await window.orbitAPI.invoke('locallink-device-history',request);
        if(!dialog.open||requestRevision!==revision)return;
        if(!result.ok)throw Error(failure);
        preview={request,counts:result};showCounts(result);
      }catch{
        if(dialog.open&&requestRevision===revision){summary.textContent='';error.textContent=failure;}
      }
    };
    form.onchange=refresh;
    cancel.onclick=()=>dialog.close();
    dialog.oncancel=event=>{if(busy)event.preventDefault();};
    form.onsubmit=async event=>{
      event.preventDefault();
      if(busy||!preview?.counts.total)return;
      busy=true;form.inert=true;confirm.disabled=true;error.textContent='';
      const {request,counts}=preview;
      try{
        const result=await window.orbitAPI.invoke('locallink-device-history',{...request,expected:counts});
        if(!result.ok)throw Error(failure);
        if(result.changed){
          error.textContent=t('記錄數量已變更，請確認新數量。','记录数量已变化，请确认新数量。','The record count changed. Review the new total.');
          preview.counts=result;showCounts(result);
        }else{
          feedback.textContent=t(`已刪除本機 ${result.deleted} 筆記錄`,`已删除本机 ${result.deleted} 条记录`,`Deleted ${result.deleted} local records`);
          dialog.close();
        }
      }catch{error.textContent=failure;confirm.disabled=false;}
      finally{busy=false;form.inert=false;if(dialog.open&&!confirm.disabled)confirm.focus();}
    };
    dialog.onclose=()=>{window.LocalLinkSelect.close();dialog.remove();};
    document.body.appendChild(dialog);window.LocalLinkSelect.enhance(dialog);dialog.showModal();refresh();
  },
  edit(peer) {
    if (document.getElementById('device-details-dialog')) return;
    const meta = this.get(peer);
    const dialog = document.createElement('dialog');
    dialog.id = 'device-details-dialog';
    dialog.setAttribute('aria-labelledby','ll-detail-title');
    dialog.innerHTML=`<form method="dialog">
      <header><h2 id="ll-detail-title" data-i18n="s30">Device details</h2><p id="device-reported-name"></p></header>
      <div class="ll-detail-body">
        <div class="ll-detail-fields">
          <div><label for="device-alias" data-i18n="s31">Local remark (optional)</label><input id="device-alias" maxlength="64"></div>
          <div><label for="device-type" data-i18n="s32">Device type (set locally)</label><select id="device-type">
            <option value="unknown"></option><option value="phone"></option><option value="desktop"></option><option value="laptop"></option><option value="tablet"></option>
          </select></div>
        </div>
        <div class="ll-detail-access"><div data-clip-anchor></div></div>
        <p id="device-error" role="alert"></p>
      </div>
      <div class="ll-device-actions"><button type="button" data-device-cancel data-i18n="s28">Cancel</button><button id="device-save" class="ll-primary-button" type="submit" data-i18n="s29">Save</button></div>
    </form>`;
    const lanPeer=peer.userId.startsWith('localsend:');
    dialog.querySelector('#device-reported-name').textContent = peer.username+(lanPeer?' · '+this.clientLabel(peer):'');
    dialog.querySelector('#device-alias').value = meta.alias || '';
    dialog.querySelector('#device-type').value = meta.type || 'unknown';
    if(peer.userId.startsWith('localsend:')){
      const section=document.createElement('section');dialog.querySelector('.ll-detail-access').prepend(section);this.renderTrust(section,peer);
    }
    const permissionWrites = [];
    dialog.querySelector('[data-device-cancel]').onclick = () => dialog.close();
    dialog.querySelector('form').onsubmit = event => {
      event.preventDefault();
      try {
        const raw = dialog.querySelector('#device-alias').value;
        const alias = raw.trim() ? this.validateName(raw) : '';
        window.orbitAPI.dbSetSetting(this.key(peer.userId), {...this.get(peer), alias, type:dialog.querySelector('#device-type').value});
        for (const savePermission of permissionWrites) savePermission();
        window.store.setState({friends: [...window.store.getState().friends]});
        dialog.close();
      } catch (error) { dialog.querySelector('#device-error').textContent = error.message; }
    };
    dialog.addEventListener('close', () => dialog.remove());
    document.body.appendChild(dialog);
    const close=document.createElement('button');close.type='button';close.className='ll-dialog-close';close.setAttribute('aria-label',window.I18n.t('s9'));close.title=window.I18n.t('s9');
    close.innerHTML='<svg viewBox="0 0 16 16" aria-hidden="true"><path d="m4 4 8 8m0-8-8 8" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg>';
    close.onclick=()=>dialog.close();dialog.appendChild(close);
    const typeLabels={unknown:'s33',phone:'s34',desktop:'s35',laptop:'s36',tablet:'s37'};
    dialog.querySelectorAll('#device-type option').forEach(option=>{option.textContent=window.I18n.t(typeLabels[option.value]);});
    window.I18n.apply();
    window.LocalLinkSelect.enhance(dialog);
    dialog.addEventListener('close',()=>window.LocalLinkSelect.close());
    dialog.showModal();
    if(peer.userId.startsWith('localsend:')){
      const grant=document.createElement('label'),check=document.createElement('input');
      grant.className='ll-setting-row ll-device-permission';
      check.type='checkbox';
      check.className='ll-switch';
      check.setAttribute('role','switch');
      const grantKey='agent.peer.'+peer.userId;
      check.checked=window.orbitAPI.dbGetSetting(grantKey,false);
      grant.append(window.LocalSendPanel.text('允許 MCP 和 CLI 讀取此裝置已驗證的收件','允许 MCP 和 CLI 读取此设备已验证的收件','Allow MCP and CLI to read authenticated items from this device'),check);
      dialog.querySelector('[data-clip-anchor]').after(grant);
      permissionWrites.push(()=>window.orbitAPI.dbSetSetting(grantKey,check.checked));
      const t=window.LocalSendPanel.text,history=document.createElement('section');
      history.className='ll-device-trust';
      history.innerHTML=`<div class="ll-trust-heading"><h3>${t('傳輸記錄','传输记录','Transfer history')}</h3>
        <div class="ll-file-actions"><button type="button" data-delete-device-history>${t('刪除傳輸記錄','删除传输记录','Delete transfer history')}</button></div></div>
        <p class="ll-settings-copy" role="status"></p>`;
      history.querySelector('button').onclick=()=>this.deleteHistory(peer,history.querySelector('[role=status]'));
      dialog.querySelector('#device-error').before(history);
    }
  }
};
document.addEventListener('click', function(event) {
  if (!event.target.closest('#btn-device-details')) return;
  const state = window.store.getState();
  const peer = state.friends.find(p => p.userId === state.activeChatId);
  if (peer) window.LocalLinkDevices.edit(peer);
});

// LAN sightings are session-only, distinct from persisted history and favorites.
if (window.orbitAPI) window.orbitAPI.on('locallink-lan-seen', peer => window.LocalLinkDevices.observe(peer));
if (window.orbitAPI) window.orbitAPI.on('locallink-trust-changed',()=>window.LocalLinkDevices.refreshTrust());
function refreshVisibleDevices(){
  if(document.hidden||!window.LocalLinkDevices.nearby.size||!window.store?.getState().currentUser)return;
  window.LocalLinkDevices.expireNearby();
}
document.addEventListener('visibilitychange',refreshVisibleDevices);
setInterval(refreshVisibleDevices,5000);

if(window.orbitAPI?.platform==='win32'){
 let timer,last='';
 const sync=async enabled=>{
  const state=window.store.getState();
  if(!state.currentUser)return;
  if(enabled===undefined&&!window.orbitAPI.dbGetSetting('locallink.sendToFavorites',false))return;
  const devices=window.LocalLinkDevices;
  const peers=state.friends.filter(p=>/^localsend:[a-f0-9]{64}$/.test(p.userId)&&devices.isFavorite(p))
    .map(p=>({id:p.userId,name:devices.name(p)}));
  const key=JSON.stringify(peers);
  if(enabled===undefined&&key===last)return;
  const result=await window.orbitAPI.invoke('ll-sendto-sync',{enabled,peers});
  last=result?key:'';
  return result;
 };
 window.LocalLinkDevices.syncSendTo=sync;
 const schedule=()=>{
  clearTimeout(timer);
  timer=setTimeout(()=>sync().catch(e=>window.Toast?.show('LocalLink',e.message,'error')),450);
 };
 window.store.subscribe((state,change)=>{if(change?.friends||change?.currentUser)schedule();});
 window.addEventListener('load',schedule,{once:true});
}
