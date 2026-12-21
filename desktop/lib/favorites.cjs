'use strict';
const {app,ipcMain,dialog,clipboard,shell,globalShortcut}=require('electron');
const {Worker}=require('node:worker_threads');
const path=require('node:path'),fs=require('node:fs/promises');
const {randomUUID}=require('node:crypto');

module.exports=function favorites({db,window,sendPaths,sendText,copyImage}){
  const data=app.getPath('userData');
  const libraryName='LocalLink - One Piece';
  const defaultRoot=['Favorites','LocalLink - 我的收藏',libraryName]
    .map(name=>path.join(data,name))
    .find(dir=>require('node:fs').existsSync(path.join(dir,'favorites.db'))) || path.join(data,libraryName);
  let root=db.getSetting('favorites.root',defaultRoot);
  const protectedPaths=()=>[root,...db.getSetting('favorites.oldRoots',[])];
  function inside(base,file){
    const rel=path.relative(base,path.resolve(file));
    return rel!=='..'&&!rel.startsWith('..'+path.sep)&&!path.isAbsolute(rel);
  }
  const inLibrary=file=>protectedPaths().some(base=>inside(base,file));
  const privatePath=file=>inLibrary(file)||db.getSetting('favorites.backupDirs',[]).some(base=>inside(base,file));
  let worker,seq=0,migrating=null;
  const pending=new Map();
  function request(op,args={}){
    if(migrating)return migrating.then(()=>request(op,args));
    if(!worker){
      if(root!==defaultRoot&&!require('node:fs').existsSync(path.join(root,'favorites.db')))
        throw Error('Favorites library unavailable. Reconnect the storage device.');
      const w=worker=new Worker(path.join(__dirname,'favorites-store.cjs'),{workerData:{favoritesRoot:root}});
      w.on('message',({seq,result,error})=>{
        const job=pending.get(seq);if(!job)return;
        pending.delete(seq);if(error)job.reject(Error(error));else job.resolve(result);
      });
      function stop(err){
        if(w!==worker)return;
        worker=null;for(const job of pending.values())job.reject(err);pending.clear();
      }
      w.on('error',stop);w.once('exit',()=>stop(Error('Library closed')));
    }
    return new Promise((resolve,reject)=>{
      pending.set(++seq,{resolve,reject,op});worker.postMessage({seq,op,args});
    });
  }
  const tell=(type,info)=>{const win=window();if(win&&!win.isDestroyed())win.webContents.send('ll-favorites-event',{type,info})};
  // Default to the favorites tools only. Preserve previously selected permissions.
  if(db.getSetting('agent.enabled',null)===null){
    for(const key of ['agent.search','agent.attachments']){
      if(db.getSetting(key,null)===null)db.setSetting(key,false);
    }
    db.setSetting('agent.enabled',true);
  }
  const options=()=>({allowSearch:true,allowRead:true,allowWrite:true,allowSuggest:true,...db.getSetting('favorites.options',{})});
  const backup=require('./favorites-backup.cjs')({db,request,tell,privatePath:inLibrary});
  app.once('will-quit',backup.stop);
  const ocrJobs=new Map();
  let ocrTail=Promise.resolve();
  function recognize(uid,auto=false){
    if(ocrJobs.has(uid))return ocrJobs.get(uid).job;
    const entry={state:'queued'};
    function update(state){
      entry.state=state;tell('recognition',{uid,state});
    }
    const job=ocrTail.then(async()=>{
      if(auto&&!options().ocr){update('');return ''}
      update('running');
      try{
        const text=await request('ocr',{uid});
        update(text?'done':'empty');return text;
      }catch(e){update('failed');throw e}
    }).finally(()=>ocrJobs.delete(uid));
    entry.job=job;ocrJobs.set(uid,entry);update('queued');
    ocrTail=job.catch(()=>{});
    return job;
  }
  async function add(args){
    const items=await request('add',args);
    if(process.platform==='win32'&&options().ocr){
      for(const item of items)if(item.kind==='image')recognize(item.uid,true);
    }
    tell('added',items.length);return items;
  }
  async function clip(type,bytes){
    return add(type==='image/png'?{images:[bytes],source:'Clipboard'}:{body:bytes.toString('utf8'),source:'Clipboard'});
  }
  let hotkey='';
  function register(key){
    if(hotkey===key)return;
    if(key){
      if(!/^(?:(?:CommandOrControl|Ctrl|Alt|Shift|Super)\+)+(?:[A-Z0-9]|Space|F(?:[1-9]|1[0-2]))$/i.test(key))throw Error('Invalid shortcut');
      if(!globalShortcut.register(key,async()=>{
        try{
          const image=clipboard.readImage();
          if(image.isEmpty())await add({body:clipboard.readText(),source:'Clipboard'});
          else await clip('image/png',image.toPNG());
        }catch{tell('error')}
      }))throw Error('Shortcut unavailable');
    }
    if(hotkey)globalShortcut.unregister(hotkey);
    hotkey=key;
  }
  try{register(options().shortcut||'')}catch{console.warn('Favorites shortcut unavailable')}
  app.once('will-quit',()=>{if(hotkey)globalShortcut.unregister(hotkey);worker?.terminate()});
  const directory=async()=> (await dialog.showOpenDialog(window(),{properties:['openDirectory','createDirectory']})).filePaths[0];
  async function pickLibrary(){
    const parent=await directory();if(!parent)return;
    return path.basename(parent)===libraryName?parent:path.join(parent,libraryName);
  }
  async function migrate(target){
    const chosen=target===undefined?await pickLibrary():target.trim();
    if(!chosen)return;
    if(!path.isAbsolute(chosen)||['','.','..'].includes(path.basename(chosen)))throw Error('Please enter an absolute folder path');
    const dest=path.join(await fs.realpath(path.dirname(chosen)),path.basename(chosen));
    if(!path.relative(root,dest))return root;
    if(privatePath(dest)||ocrJobs.size||forwarding||migrating||backup.status().running||[...pending.values()].some(task=>task.op==='exportLibrary'))throw Error('Choose a new folder when library is idle');
    // Existing queries are ahead of migration in the worker queue. New requests wait for the switch.
    const migration=request('migrate',{dest});
    const source=worker;
    migrating=migration.then(async()=>{
      await source.terminate();
      if(worker===source)worker=null;
      db.setSetting('favorites.oldRoots',protectedPaths());db.setSetting('favorites.root',dest);root=dest;return root;
    }).finally(()=>{migrating=null});
    return migrating;
  }
  let forwarding=false;
  async function forward({ids,peers}){
    if(forwarding)throw Error('Transfer in progress');
    forwarding=true;
    const failed=[],dir=path.join(data,'locallink-outbox');
    try{
      await fs.mkdir(dir,{recursive:true});
      let n=0;
      for(const uid of ids){
        const r=await request('read',{uid});if(r.removed)throw Error('Item in trash');
        let file;
        if(r.name||Buffer.byteLength(r.body)>65536)file=await request('stage',{uid,dir,temporary:true});
        for(const peerId of peers){
          try{
            if(file){
              const res=await sendPaths(peerId,[file]);
              if(!res.ok||res.remaining?.length)throw Error(res.error||'Transfer incomplete');
            }
            if(r.body&&(!file||r.name)){
              const res=await sendText({peerId,text:r.body});
              if(!res.ok||res.remaining?.length)throw Error(res.error||'Message incomplete');
            }
          }catch(e){failed.push({uid,peerId,error:e.message})}
          tell('progress',{done:++n,total:ids.length*peers.length});
        }
      }
      return failed;
    }finally{forwarding=false;tell('finished')}
  }
  // Stage one pasted image per IPC call, avoiding a single large buffer for the whole batch.
  const uploads=new Map();
  async function clearUploads(ids){
    for(const id of ids){
      const file=uploads.get(id);if(!file)continue;
      await fs.unlink(file).catch(()=>{});uploads.delete(id);
    }
  }
  app.on('will-quit',()=>{for(const file of uploads.values())try{require('node:fs').unlinkSync(file)}catch{}});
  ipcMain.handle('ll-favorites',async(event,{op,...args})=>{
    if(event.sender!==window()?.webContents||event.senderFrame!==event.sender.mainFrame)throw Error('Invalid window');
    switch(op){
      case 'backupStatus':return backup.status();
      case 'schedule':{
        let parent;
        if(args.days&&(args.choose||!backup.status().dir)){
          parent=await directory();if(!parent)return backup.status();
        }
        return backup.configure(args.days,parent);
      }
      case 'runBackup':await backup.run(true);return backup.status();
      case 'usage':return request('usage');
      case 'readMarkdown':return request('readMarkdown',{uid:args.uid});
      case 'draftPreview':return request('draftPreview',{file:args.file});
      case 'options':return {...options(),shortcut:hotkey,root};
      case 'configure':{
        const next={};
        for(const k of ['ocr','allowSearch','allowRead','allowWrite','allowSuggest'])next[k]=args[k]===true;
        next.shortcut=String(args.shortcut||'').trim();
        register(next.shortcut);db.setSetting('favorites.options',next);return true;
      }
      case 'pasteImage':{
        const bytes=args.bytes;
        if(!bytes?.byteLength||bytes.byteLength>64*1024*1024)throw Error('Image size');
        const {format}=await require('sharp')(Buffer.from(bytes.buffer,bytes.byteOffset,bytes.byteLength)).metadata();
        if(!['png','jpeg','gif','webp','avif'].includes(format))throw Error('Invalid image');
        const id=randomUUID(),file=path.join(app.getPath('temp'),'Image-'+id+'.'+format);
        await fs.writeFile(file,bytes,{flag:'wx',mode:0o600});uploads.set(id,file);return id;
      }
      case 'clearUploads':return clearUploads(args.ids);
      case 'add':{
        if(args.entries)args.entries=args.entries.map(item=>{
          if(!item.upload)return item;
          const file=uploads.get(item.upload);if(!file)throw Error('Image unavailable');
          return {path:file};
        });
        return add(args);
      }
      case 'transfer':{
        const r=db.transfers.get(args.id);
        if(!r||!['received','delivered'].includes(r.status)||r.fileRemoved)throw Error('Unavailable');
        if(r.kind!=='text'&&!r.path)throw Error('File missing');
        return add({source:args.source||r.peerId,...(r.kind==='text'?{body:r.text}:{paths:[r.path]})});
      }
      case 'pick':return (await dialog.showOpenDialog(window(),{properties:[args.folder?'openDirectory':'openFile','multiSelections']})).filePaths;
      case 'copyFiles':{
        if(process.platform!=='win32'||!Array.isArray(args.ids)||!args.ids.length||args.ids.length>10000)throw Error('Invalid selection');
        const files=[];
        try{
          for(const uid of args.ids){
            const dir=await fs.mkdtemp(path.join(app.getPath('temp'),'LocalLink-'));
            const staged=await request('stage',{uid,dir});
            files.push(staged.path);
          }
          await require('./windows-file-clipboard.cjs')(files);
          return true;
        }catch(error){
          for(const file of files)await fs.unlink(file).catch(()=>{});
          throw error;
        }
      }
      case 'copyImage':
      case 'open':{
        const dir=await fs.mkdtemp(path.join(app.getPath('temp'),'LocalLink-'));
        const staged=await request('stage',{uid:args.uid,dir});
        if(op==='copyImage'){
          try{return await copyImage({...staged,status:'received'});}
          finally{await fs.unlink(staged.path).catch(()=>{});await fs.rmdir(dir).catch(()=>{});}
        }
        const error=await shell.openPath(staged.path);
        if(error)throw Error(error);return true;
      }
      case 'backup':case 'restore':{
        const dir=await directory();if(!dir)return;
        if(inLibrary(await fs.realpath(dir)))throw Error('Choose a folder outside the library');
        return request(op==='backup'?'exportLibrary':'restore',{dir,selected:args.ids});
      }
      case 'pickLibrary':return pickLibrary();
      case 'openLibrary':{
        await request('revision');
        const err=await shell.openPath(root);if(err)throw Error(err);return;
      }
      case 'migrate':return migrate(args.target);
      case 'forward':return forward(args);
      case 'edit':return request('edit',{...args,op:args.action});
      case 'ocr':return recognize(args.uid);
      case 'list':{
        const page=await request(op,args);
        for(const r of page.items)if(ocrJobs.has(r.uid))r.ocrState=ocrJobs.get(r.uid).state;
        return page;
      }
      case 'overview':case 'calendar':case 'tags':case 'ids':case 'undoTags':
      case 'read':case 'preview':return request(op,args);
      case 'proposals':return db.getSetting('favorites.proposals',[]);
      case 'dismiss':db.setSetting('favorites.proposals',db.getSetting('favorites.proposals',[]).filter(r=>!args.ids.includes(r.uid)));return true;
      default:throw Error('Unknown operation');
    }
  });
  async function agent(name,a){
    const config=options();
    if(!db.getSetting('agent.enabled',false))throw Error('Agent disabled');
    if(name==='add_favorite'&&config.allowWrite&&typeof a.text==='string')return add({body:a.text,source:'Agent'});
    if(!config.allowSearch)throw Error('Favorites access disabled');
    if(name==='list_favorite_tags')return request('tags');
    if(name==='search_favorites'||name==='list_favorites'){
      const {items}=await request('list',{query:a.query||'',before:Number(a.before)||undefined,limit:50});
      return items.map(({uid,id,name,day,kind,tags,body,snippet,ocrMatch})=>({
        uid,id,name,day,kind,tags:JSON.parse(tags),
        ...(config.allowRead?{excerpt:snippet||body.slice(0,240),ocrMatch:!!ocrMatch}:{})
      }));
    }
    const r=await request('read',{uid:a.uid});if(r.removed)throw Error('Unavailable');
    if(name==='read_favorite'&&config.allowRead){
      const offset=Math.max(0,Number(a.offset)||0);
      return {uid:r.uid,body:r.body.slice(offset,offset+32768),length:r.body.length,day:r.day,name:r.name,tags:JSON.parse(r.tags)};
    }
    if(name==='suggest_favorite_tags'&&config.allowSuggest&&typeof a.tags==='string'){
      const suggestions=db.getSetting('favorites.proposals',[]).filter(i=>i.uid!==r.uid);
      if(suggestions.length>=500)throw Error('Review previous suggestions first');
      suggestions.push({uid:r.uid,tags:a.tags.slice(0,128)});
      db.setSetting('favorites.proposals',suggestions);return 'Pending local approval';
    }
    throw Error('Favorites permission denied');
  }
  return {clip,privatePath,agent};
};
