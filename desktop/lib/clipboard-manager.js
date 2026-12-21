const {clipboard, ClipboardItem, globalShortcut, BrowserWindow, screen, ipcMain, app} = require('electron');
const {createHash} = require('node:crypto');

module.exports = function createClipboardManager(store, window, transport, favorite) {
  const db = store.db;
  db.exec('CREATE TABLE IF NOT EXISTS local_clipboard(id TEXT PRIMARY KEY,type TEXT NOT NULL,data BLOB NOT NULL,used INTEGER NOT NULL)');
  const prefs = {...{enabled:false, shortcut:'Ctrl+Shift+Space', peer:'', interval:750, limit:200, days:7, images:true, theme:'dark',font:'system',size:'15'}, ...store.getSetting('locallink.clipboard', {})};
  let previous, registered, timer, busy=false, generation=0;
  let sequence, sampledSequence,hasFiles,ctrlSide;
  if(process.platform==='win32'){
    try{const native=require('./transfer-win32-'+process.arch+'.node');hasFiles=native.clipboardHasFiles;ctrlSide=native.clipboardCtrlSide;}catch{}
  }
  if(process.platform==='win32' && process.arch==='x64'){
    try{sequence=require('../vendor/clipboard-sequence/sequence.node');}
    catch(error){console.warn('Clipboard sequence unavailable:',error.message);}
  }
  let queue=Promise.resolve();
  const serialize = fn => {const task=queue.then(fn); queue=task.catch(()=>{}); return task;};
  const save = ()=>store.setSetting('locallink.clipboard',prefs);
  const trusted = id=>Boolean(id && store.getSetting('locallink.trust.'+id,{}).paired);
  const allowed = id=>id===prefs.peer && trusted(id);
  const desktopPeer=id=>{
    const peer=transport()?.peers.get(id);
    return ['desktop','laptop'].includes(peer?.deviceType) && peer.protocol==='https' && peer.locallink?.clipboard===1;
  };
  const validPng=data=>data.length>=24 && data.subarray(0,8).equals(Buffer.from('89504e470d0a1a0a','hex')) &&
    data.readUInt32BE(16)>0 && data.readUInt32BE(20)>0 && data.readUInt32BE(16)*data.readUInt32BE(20)<=32000000;
  const hash=(type,data)=>createHash('sha256').update(type).update(data).digest('hex');
  const prune=()=>db.prepare('DELETE FROM local_clipboard WHERE id IN (SELECT id FROM (SELECT id, row_number() OVER (ORDER BY used DESC,rowid DESC) n, sum(length(data)) OVER (ORDER BY used DESC,rowid DESC) bytes, used FROM local_clipboard) WHERE n>? OR bytes>104857600 OR used<?)').run(prefs.limit,Date.now()-prefs.days*86400000);
  function remember(type,data,id){
    if(!prefs.enabled || (type==='image/png' && !prefs.images))return;
    db.prepare('INSERT INTO local_clipboard VALUES(?,?,?,?) ON CONFLICT(id) DO UPDATE SET used=excluded.used').run(id,type,data,Date.now());
    prune();
  }
  async function write(type,data){
    await clipboard.write([new ClipboardItem({[type]:new Blob([data],{type})})]);
    previous=hash(type,data);
  }
  async function sample(){
    if(busy || !(prefs.enabled || allowed(prefs.peer)))return;
    const stamp=typeof sequence==='function'?sequence():0;
    if(stamp && stamp===sampledSequence)return;
    busy=true;
    const epoch=generation;
    try {
      const packet=await serialize(async()=>{
        if(epoch!==generation)return;
        if(hasFiles?.()){previous=null;return;}
        const [item]=await clipboard.read();
        if(item?.types.some(type=>/^(text\/uri-list|application\/x-gnome-copied-files|public\.file-url|CF_HDROP)$/i.test(type))){previous=null;return;}
        const type=['image/png','text/plain'].find(t=>item?.types.includes(t));
        if(!type){previous=null;return;}
        if(type==='image/png' && !prefs.images && !allowed(prefs.peer)){previous=null;return;}
        const blob=await item.getType(type);
        if(blob.size>8*1024*1024 || !blob.size){previous=null;return;}
        const data=Buffer.from(await blob.arrayBuffer()), id=hash(type,data);
        // A slow PNG conversion must not overwrite newer clipboard content.
        if(epoch!==generation || previous===id || (stamp && sequence()!==stamp))return;
        if(type==='image/png'&&!validPng(data)){previous=null;return;}
        const baseline=previous===undefined;
        previous=id;
        if(baseline)return;
        remember(type,data,id);
        if(allowed(prefs.peer)&&desktopPeer(prefs.peer))return {type,data:data.toString('base64')};
      });
      if(epoch===generation)sampledSequence=stamp;
      const service=transport(), peer=service?.peers.get(prefs.peer);
      if(packet && epoch===generation && allowed(prefs.peer) && peer?.protocol==='https' && peer.locallink?.clipboard===1)
        await service.request(peer,'locallink-clipboard',packet,null,{signal:AbortSignal.timeout(4000)});
    } catch(error){if(error.message!==lastError){lastError=error.message;console.warn('Clipboard:',lastError);}}
    finally{busy=false;}
  }
  let lastError='';
  let popup, lastPosition;
  function open(){
    if(!prefs.enabled)return;
    if(popup){popup.focus();return;}
    const path=require('node:path');
    const area=screen.getDisplayNearestPoint(lastPosition||screen.getCursorScreenPoint()).workArea;
    const width=Math.min(352,area.width),height=Math.min(288,area.height);
    const x=lastPosition?Math.max(area.x,Math.min(lastPosition.x,area.x+area.width-width)):Math.round(area.x+(area.width-width)/2);
    const y=lastPosition?Math.max(area.y,Math.min(lastPosition.y,area.y+area.height-height)):Math.round(area.y+(area.height-height)/2);
    popup=new BrowserWindow({frame:false,width,height,x,y,show:false,alwaysOnTop:true,skipTaskbar:true,autoHideMenuBar:true,title:'LocalLink · 剪贴板',webPreferences:{sandbox:true,contextIsolation:true,preload:path.join(__dirname,'clipboard-preload.js')}});
    popup.once('ready-to-show',()=>{popup?.show();popup?.focus();});
    popup.on('moved',()=>{if(popup){const [x,y]=popup.getPosition();lastPosition={x,y};}});
    popup.on('blur',()=>popup?.close());
    popup.once('closed',()=>{popup=null;});
    popup.loadFile(path.join(__dirname,'../src/clipboard-history.html'));
  }
  function onShortcut(){
    if(prefs.ctrlSide&&registered?.includes('Ctrl+')&&ctrlSide?.()!==prefs.ctrlSide)return;
    open();
  }
  function configure(change){
    const next={...prefs,...change};
    if(!next.enabled && registered){
      globalShortcut.unregister(registered);registered=null;
    }else if(next.enabled && registered!==next.shortcut){
      let acquired=false;
      try{acquired=globalShortcut.register(next.shortcut,onShortcut);}catch(error){console.warn('Clipboard shortcut:',error.message);}
      if(acquired){
        if(registered)globalShortcut.unregister(registered);
        registered=next.shortcut;
      }
    }
    const resetCapture=prefs.enabled!==next.enabled || prefs.peer!==next.peer;
    Object.assign(prefs,next);
    if(!prefs.enabled && popup)popup.close();
    if(resetCapture){generation++;previous=undefined;sampledSequence=undefined;}
    save();prune();
    clearInterval(timer);if(prefs.enabled || allowed(prefs.peer)){timer=setInterval(sample,prefs.interval);void sample();}
    return state();
  }
  function state(){return {...prefs,canChooseCtrl:!!ctrlSide,shortcutFailed:prefs.enabled && registered!==prefs.shortcut,activeShortcut:registered||null};}
  configure({});
  ipcMain.handle('ll-clipboard',async(e,{action,value}={})=>{
    if(e.sender!==window()?.webContents && !(e.sender===popup?.webContents && ['list','copy','appearance','thumbnail','favorite'].includes(action)))throw Error('Invalid window');
    switch(action){
      case 'favorite':{
        const row=prefs.enabled&&db.prepare('SELECT type,data FROM local_clipboard WHERE id=?').get(value);
        if(!row)throw Error('Item unavailable');
        return favorite(row.type,row.data);
      }
      case 'open':open();return;
      case 'days':if([1,7,30].includes(value))return configure({days:value});throw Error('Invalid retention');
      case 'images':return configure({images:value===true});
      case 'appearance':return {locale:store.getSetting('locallink.language','en'),theme:prefs.theme,font:prefs.font,size:prefs.size};
      case 'theme':case 'font':case 'size':{
        const choices={theme:['dark','light','system'],font:['system','Microsoft YaHei UI','Consolas'],size:['13','15','17','19']};
        if(!choices[action].includes(value))throw Error('Invalid appearance option');
        prefs[action]=value;save();popup?.webContents.send('ll-clipboard-appearance');return;
      }
      case 'state':return state();
      case 'enable':return configure({enabled:value===true});
      case 'ctrlSide':if([0,1,2].includes(value)&&(!value||ctrlSide))return configure({ctrlSide:value});throw Error('Ctrl selection unavailable');
      case 'shortcut':{
        const {shortcut,ctrlSide:side}=typeof value==='string'?{shortcut:value,ctrlSide:0}:value||{};
        if(typeof shortcut!=='string'||!/^(?:(?:Ctrl|Alt|Shift|Super)\+)+(?:[A-Z0-9]|Space|F(?:[1-9]|1[0-2]))$/i.test(shortcut))throw Error('请输入带修饰键的快捷键');
        if(![0,1,2].includes(side)||(side&&(!ctrlSide||!shortcut.includes('Ctrl+'))))throw Error('Ctrl selection unavailable');
        return configure({shortcut,ctrlSide:side});
      }
      case 'interval':if([250,500,750,1000,2000].includes(Number(value)))return configure({interval:Number(value)});throw Error('Invalid clipboard interval');
      case 'limit':if([50,100,200].includes(value))return configure({limit:value});throw Error('Invalid limit');
      case 'peer':if(value && !trusted(value))throw Error('请先信任该设备');return configure({peer:value||''});
      case 'thumbnail':{
        if(!prefs.enabled || typeof value!=='string')return null;
        const row=db.prepare("SELECT data FROM local_clipboard WHERE id=? AND type='image/png'").get(value);
        if(!row)return null;
        const bytes=await require('sharp')(row.data,{limitInputPixels:50000000})
          .resize({width:160,height:96,fit:'inside',withoutEnlargement:true}).png().toBuffer();
        return 'data:image/png;base64,'+bytes.toString('base64');
      }
      case 'list':prune();return prefs.enabled?db.prepare("SELECT id,type,CASE WHEN type='text/plain' THEN substr(CAST(data AS TEXT),1,600) ELSE '' END AS preview,length(data) AS bytes FROM local_clipboard ORDER BY used DESC,rowid DESC").all():[];
      case 'copy':return serialize(async()=>{const row=db.prepare('SELECT * FROM local_clipboard WHERE id=?').get(value);if(!prefs.enabled||!row)throw Error('记录已失效');await write(row.type,row.data);previous=null;sampledSequence=undefined;});
      case 'clear':db.exec('DELETE FROM local_clipboard');return;
    }
  });
  app.once('will-quit',()=>{clearInterval(timer);if(registered)globalShortcut.unregister(registered);});
  return {state,allowed,revoke(id){if(id===prefs.peer)configure({peer:''});},receive(id,body){return serialize(async()=>{
    if(!allowed(id)||!desktopPeer(id)||!['text/plain','image/png'].includes(body?.type)||typeof body.data!=='string')return false;
    if(body.data.length>Math.ceil(8*1024*1024/3)*4)return false;
    const data=Buffer.from(body.data,'base64');
    if(!data.length||data.length>8*1024*1024)return false;
    if(body.type==='image/png' && !validPng(data))return false;
    await write(body.type,data);remember(body.type,data,previous);return true;
  });}};
};
