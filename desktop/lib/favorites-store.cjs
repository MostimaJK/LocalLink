'use strict';
// The renderer never receives vault paths. All indexing, copying and hashing runs off the UI thread.
const path=require('node:path'), fs=require('node:fs'), fsp=fs.promises;
const {randomUUID,createHash}=require('node:crypto');
const {pipeline}=require('node:stream/promises');
const {sify}=require('chinese-conv');
const Database=require('better-sqlite3');
const fold=s=>sify(String(s).normalize('NFKC').toLowerCase());
const uidRE=/^[a-f0-9-]{36}$/;
const hashRE=/^[a-f0-9]{64}$/;
const cleanName=name=>{
  const parts=String(name).split(/[\\/]/);
  if(parts.some(p=>!p||p==='.'||p==='..'||/[\x00-\x1f<>:"|?*]|[. ]$/.test(p)||/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(p)))throw Error('Invalid file name');
  return parts.join('/');
};
const kindOf=name=>{
  const ext=path.extname(name).slice(1).toLowerCase();
  return /^(png|jpg|jpeg|webp|bmp|gif|avif|tiff?)$/.test(ext)?'image':
    /^(mp4|mkv|mov|webm|avi)$/.test(ext)?'video':/^(mp3|aac|wav|ogg|flac|m4a)$/.test(ext)?'audio':'file';
};
const dateKey=ms=>{
  const d=new Date(ms);
  return [d.getFullYear(),String(d.getMonth()+1).padStart(2,'0'),String(d.getDate()).padStart(2,'0')].join('-');
};
const asTags=tags=>[...new Set(tags.map(x=>String(x).trim().replace(/^#/,'').slice(0,48)).filter(Boolean))].slice(0,32);
const fields='id,uid,created,day,kind,name,size,source,tags,pinned,removed,ref,substr(body,1,800) AS body,length(body) AS length,length(ocr) AS recognized,(SELECT state FROM recognition WHERE recognition.uid=items.uid) AS ocrState';
function filters({query='',kind='',trash=false,day='',month='',before,after,scope='',until}={}){
  const where=['removed=?'],args=[+!!trash],terms=[];
  const add=(clause,value)=>{where.push(clause);args.push(value)};
  function type(v){
    if(['image','video','audio','link','code','text','file'].includes(v))add('kind=?',v);
    else add("lower(name) LIKE ?",'%.'+v.replace(/[^a-z0-9]/g,''));
  }
  if(kind)type(kind);
  if(day)add('day=?',day);
  if(month){where.push('day BETWEEN ? AND ?');args.push(month+'-01',month+'-31')}
  if(before)add('id<?',before);
  if(after)add('id>?',after);
  if(until)add('id<=?',until);
  if(scope==='untagged')where.push("tags='[]'");
  if(scope==='week')add('created>=?',Date.now()-7*86400000);
  if(scope==='unreadImages')where.push("kind='image' AND ocr='' AND NOT EXISTS (SELECT 1 FROM recognition WHERE uid=items.uid AND state='empty')");
  if(scope==='large')where.push('size>=104857600');
  if(scope==='duplicates')where.push("digest<>'' AND digest IN (SELECT digest FROM items WHERE removed=0 GROUP BY digest HAVING count(*)>1)");
  for(const term of String(query).trim().slice(0,512).match(/#"[^"]+"|\S+/g)?.slice(0,24)||[]){
    const [k,v]=term.split(':');
    if(term==='is:pinned')where.push('pinned=1');
    else if(term==='has:file')where.push("digest<>''");
    else if(k==='type'&&v)type(v.toLowerCase());
    else if(k==='from'&&v)add('instr(lower(source),?)>0',v.toLowerCase());
    else if((k==='after'||k==='before')&&/^\d{4}-\d\d-\d\d$/.test(v))add('day'+(k==='after'?'>=':'<=')+'?',v);
    else if(term.startsWith('#'))add('EXISTS(SELECT 1 FROM json_each(tags) WHERE value=? COLLATE NOCASE)',term.slice(1).replace(/^"|"$/g,''));
    else {
      const t=fold(term);
      if([...t].length>=3)terms.push('"'+t.replaceAll('"','""')+'"');
      else add('instr(indexed,?)>0',t);
    }
  }
  if(terms.length)add('id IN (SELECT rowid FROM ft WHERE ft MATCH ?)',terms.join(' AND '));
  return {sql:' FROM items WHERE '+where.join(' AND '),args};
}
function createVault(root){
  const objects=path.join(root,'objects'),thumbs=path.join(root,'thumbnails');
  for(const dir of [objects,thumbs])fs.mkdirSync(dir,{recursive:true,mode:0o700});
  const db=new Database(path.join(root,'favorites.db'));
  db.pragma('journal_mode = WAL');
  db.exec("CREATE TABLE IF NOT EXISTS items(id INTEGER PRIMARY KEY AUTOINCREMENT,uid TEXT UNIQUE NOT NULL,created INTEGER,day TEXT,kind TEXT,body TEXT,name TEXT,digest TEXT,size INTEGER,source TEXT,tags TEXT,pinned INTEGER DEFAULT 0,removed INTEGER DEFAULT 0,ref TEXT,ocr TEXT DEFAULT '',indexed TEXT);"+
    'CREATE INDEX IF NOT EXISTS days ON items(removed,day,id); CREATE INDEX IF NOT EXISTS kinds ON items(removed,kind,id); CREATE INDEX IF NOT EXISTS active ON items(removed,id); CREATE INDEX IF NOT EXISTS hashes ON items(digest);'+
    "CREATE VIRTUAL TABLE IF NOT EXISTS ft USING fts5(indexed,content='items',content_rowid='id',tokenize='trigram');"+
    "CREATE TRIGGER IF NOT EXISTS ai AFTER INSERT ON items BEGIN INSERT INTO ft(rowid,indexed) VALUES(new.id,new.indexed); END;"+
    "CREATE TRIGGER IF NOT EXISTS au AFTER UPDATE OF indexed ON items BEGIN INSERT INTO ft(ft,rowid,indexed) VALUES('delete',old.id,old.indexed); INSERT INTO ft(rowid,indexed) VALUES(new.id,new.indexed); END;"+
    "CREATE TRIGGER IF NOT EXISTS ad AFTER DELETE ON items BEGIN INSERT INTO ft(ft,rowid,indexed) VALUES('delete',old.id,old.indexed); END;");
  db.exec(`
    CREATE TABLE IF NOT EXISTS recognition(uid TEXT PRIMARY KEY,state TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS revision(n INTEGER NOT NULL);
    INSERT INTO revision SELECT 0 WHERE NOT EXISTS (SELECT 1 FROM revision);
    CREATE TRIGGER IF NOT EXISTS fav_insert AFTER INSERT ON items BEGIN UPDATE revision SET n=n+1; END;
    CREATE TRIGGER IF NOT EXISTS fav_change AFTER UPDATE ON items BEGIN UPDATE revision SET n=n+1; END;
    CREATE TRIGGER IF NOT EXISTS fav_remove AFTER DELETE ON items BEGIN
      DELETE FROM recognition WHERE uid=old.uid;
      UPDATE revision SET n=n+1;
    END;
  `);
  const revision=()=>db.prepare('SELECT n FROM revision').get().n;
  const index=r=>fold([r.body,r.name,r.source,r.tags,r.ocr].join('\n'));
  const insert=db.prepare('INSERT INTO items(uid,created,day,kind,body,name,digest,size,source,tags,ref,ocr,pinned,removed,indexed) VALUES(@uid,@created,@day,@kind,@body,@name,@digest,@size,@source,@tags,@ref,@ocr,@pinned,@removed,@indexed)');
  const get=uid=>{const r=db.prepare('SELECT * FROM items WHERE uid=?').get(uid);if(!r)throw Error('Item unavailable');return r};
  const object=hash=>{if(!hashRE.test(hash))throw Error('Invalid digest');return path.join(objects,hash)};
  async function ingest(file,bytes,expected){
    const tmp=path.join(objects,'.'+randomUUID());
    const hash=createHash('sha256');
    try{
      if(bytes){await fsp.writeFile(tmp,bytes,{flag:'wx'});hash.update(bytes)}
      else{
        if(!(await fsp.lstat(file)).isFile())throw Error('Select regular files only');
        const input=fs.createReadStream(file);
        input.on('data',chunk=>hash.update(chunk));
        await pipeline(input,fs.createWriteStream(tmp,{flags:'wx'}));
      }
      const digest=hash.digest('hex'),size=(await fsp.stat(tmp)).size;
      if(expected&&digest!==expected)throw Error('Checksum mismatch');
      if(!fs.existsSync(object(digest)))await fsp.rename(tmp,object(digest));
      else if((await fsp.stat(object(digest))).size!==size)throw Error('Damaged object');
      return {digest,size};
    }finally{await fsp.unlink(tmp).catch(()=>{})}
  }
  function normalized(r){
    const {body='',name='',digest='',size=Buffer.byteLength(body),source='',created=Date.now(),uid=randomUUID(),ocr='',ref=''}=r;
    if(!uidRE.test(uid)||typeof body!=='string'||body.length>2000000||typeof ocr!=='string'||ocr.length>2000000||!Number.isSafeInteger(created)||created<0||created>8640000000000000)throw Error('Invalid or oversized item');
    const kind=digest?kindOf(name):/^https?:\/\/\S+$/i.test(body.trim())?'link':/^\s*```/.test(body)?'code':'text';
    const row={uid,created,day:dateKey(created),kind,body,name:digest?cleanName(name):'',digest,size,source:String(source).slice(0,240),tags:JSON.stringify(asTags(r.tags||[])),ref:uidRE.test(ref)?ref:'',ocr,pinned:+!!r.pinned,removed:+!!r.removed};
    row.indexed=index(row);return row;
  }
  const commit=db.transaction(rows=>rows.forEach(r=>insert.run(r)));
  async function collect(file,name,out){
    const stat=await fsp.lstat(file);
    if(stat.isSymbolicLink())throw Error('Symbolic links are not supported');
    if(stat.isDirectory()){
      const abs=await fsp.realpath(file);
      if(!path.relative(abs,root).startsWith('..')&&!path.isAbsolute(path.relative(abs,root)))throw Error('Folder contains the favorites library');
      for(const entry of await fsp.readdir(file))await collect(path.join(file,entry),name+'/'+entry,out);
    }else if(stat.isFile())out.push({file,name:cleanName(name)});
    if(out.length>10000)throw Error('Maximum 10,000 files per batch');
  }
  async function add({body='',paths=[],images=[],source='',tags=[],ref='',entries}){
    const out=[],rows=[];
    if(typeof body!=='string'||body.length>2000000)throw Error('Text too long');
    for(const entry of entries||[...paths.map(path=>({path})),...images.map(bytes=>({bytes}))]){
      if(entry.path){await collect(entry.path,path.basename(entry.path),out);continue}
      const img=entry.bytes;
      if(!img?.byteLength||img.byteLength>64*1024*1024)throw Error('Image size');
      const buf=Buffer.from(img);
      const {format}=await require('sharp')(buf).metadata();
      if(!['png','jpeg','gif','webp','avif'].includes(format))throw Error('Invalid image');
      out.push({bytes:buf,name:'Image-'+randomUUID().slice(0,8)+'.'+format});
    }
    if(!out.length&&!body.trim())throw Error('No content');
    if(!out.length||out.length>1&&body.trim())rows.push(normalized({body,tags,ref,source}));
    for(const entry of out){
      const info=await ingest(entry.file,entry.bytes);
      rows.push(normalized({...info,name:entry.name,body:out.length===1?body:'',source,tags,ref}));
    }
    commit(rows);
    return rows.map(({uid,kind})=>({uid,kind}));
  }
  function list(q){
    const {sql,args}=filters(q),limit=Math.min(100,Math.max(1,Number(q.limit)||50));
    const items=db.prepare('SELECT '+fields+sql+' ORDER BY id '+(q.after||q.ascending?'ASC':'DESC')+' LIMIT ?').all(...args,limit);
    if(q.query){
      const terms=String(q.query).trim().slice(0,512).split(/\s+/).filter(v=>v&&!v.includes(':')&&!v.startsWith('#')).slice(0,24).map(fold);
      for(const item of items){
        if(!terms.length)break;
        const {body,ocr}=get(item.uid);
        for(const text of [body,ocr]){
          const normalized=fold(text);
          const at=terms.map(term=>normalized.indexOf(term)).find(n=>n>=0);
          if(at===undefined)continue;
          item.ocrMatch=text===ocr&&text!==body;
          item.snippet=(at>16?'…':'')+text.slice(Math.max(0,at-16),at+90);
          break;
        }
      }
    }
    return {items,total:db.prepare('SELECT count(*) n FROM items WHERE removed=0').get().n};
  }
  function ids(q){
    const {sql,args}=filters(q);
    const all=db.prepare('SELECT uid,size'+sql+' ORDER BY id LIMIT 10001').all(...args);
    if(all.length>10000)throw Error('Narrow the selection to 10,000 items');
    return all;
  }
  // Only aggregate the active page. No item bodies or paths are needed for charts.
  function overview({page,year}){
    if(page==='content')return db.prepare('SELECT kind,count(*) n FROM items WHERE removed=0 GROUP BY kind ORDER BY n DESC,kind').all();
    if(page==='tags')return db.prepare(`SELECT j.value AS tag,count(*) n FROM items i,json_each(i.tags) j
      WHERE i.removed=0 GROUP BY j.value ORDER BY n DESC,tag LIMIT 50`).all();
    if(page==='activity'&&Number.isInteger(year)&&year>=1970&&year<=9999){
      return db.prepare('SELECT day,count(*) n FROM items WHERE removed=0 AND day BETWEEN ? AND ? GROUP BY day')
        .all(year+'-01-01',year+'-12-31');
    }
    if(page==='organize'){
      const counts={};
      for(const scope of ['','untagged','duplicates','large','unreadImages']){
        const {sql,args}=filters({scope});
        counts[scope||'total']=db.prepare('SELECT count(*) n'+sql).get(...args).n;
      }
      return counts;
    }
    throw Error('Invalid overview page');
  }
  function calendar(q){
    const {sql,args}=filters(q);
    return db.prepare('SELECT day,count(*) n'+sql+' GROUP BY day ORDER BY day').all(...args);
  }
  const tags=()=>db.prepare('SELECT DISTINCT value FROM items,json_each(tags) WHERE removed=0 ORDER BY value LIMIT 500').all().map(x=>x.value);
  let undo=[];
  function edit({ids,op,value,changes}){
    const garbage=[],history=[];
    const sets={pin:'pinned',trash:'removed',restore:'removed'};
    db.transaction(()=>{
      for(const uid of new Set(ids)){
        const r=get(uid);
        if(op==='purge'){
          if(!r.removed)throw Error('Move to trash first');
          db.prepare('DELETE FROM items WHERE uid=?').run(uid);if(r.digest)garbage.push(r.digest);
        }else if(Object.hasOwn(sets,op))db.prepare('UPDATE items SET '+sets[op]+'=? WHERE uid=?').run(op==='pin'?+!!value:+(op==='trash'),uid);
        else{
          if(op==='tags'||op==='replace'){
            history.push({uid,tags:JSON.parse(r.tags)});
            const next=changes?changes.find(c=>c.uid===uid).tags:value;
            r.tags=JSON.stringify(asTags(op==='tags'?[...JSON.parse(r.tags),...next]:next));
          }else if(op==='ocr'||op==='body'){
            if(typeof value!=='string'||value.length>2000000)throw Error('Text too long');
            r[op]=value;
          }else throw Error('Invalid edit');
          db.prepare('UPDATE items SET tags=?,body=?,ocr=?,indexed=?,size=? WHERE uid=?').run(r.tags,r.body,r.ocr,index(r),r.digest?r.size:Buffer.byteLength(r.body),uid);
        }
      }
    })();
    if(history.length||op==='purge')undo=history;
    for(const hash of new Set(garbage))if(!db.prepare('SELECT 1 FROM items WHERE digest=?').get(hash)){
      for(const file of [object(hash),path.join(thumbs,hash)])fs.rmSync(file,{force:true});
    }
    return true;
  }
  async function usage(){
    const categories={image:0,file:0,audio:0,video:0,trash:0,cache:0,database:0,other:0};
    const hashes=new Map();
    let logical=0,unique=0;
    for(const file of db.prepare("SELECT digest,kind,removed,size FROM items WHERE digest<>'' ORDER BY removed").iterate()){
      logical+=file.size;
      if(!hashes.has(file.digest)){
        hashes.set(file.digest,file.removed?'trash':file.kind);
        unique+=file.size;
      }
    }
    for(const [dir,category] of [[root,'database'],[objects,'other'],[thumbs,'cache']]){
      const handle=await fsp.opendir(dir);
      for await(const f of handle){
        if(!f.isFile())continue;
        const stat=await fsp.stat(path.join(dir,f.name)).catch(()=>null);
        if(stat)categories[dir===objects?hashes.get(f.name)||'other':category]+=stat.size;
      }
    }
    return {categories,saved:logical-unique,total:Object.values(categories).reduce((a,b)=>a+b,0)};
  }
  async function draftPreview({file}){
    if(kindOf(file)!=='image'||!(await fsp.lstat(file)).isFile())return null;
    const buf=await require('sharp')(file,{limitInputPixels:80000000}).rotate().resize(160,160,{fit:'inside',withoutEnlargement:true}).webp().toBuffer();
    return 'data:image/webp;base64,'+buf.toString('base64');
  }
  async function readMarkdown({uid}){
    const r=get(uid);
    if(r.removed||!/[.](md|markdown)$/i.test(r.name)||r.size>2097152)throw Error('Markdown preview unavailable');
    return fsp.readFile(object(r.digest),'utf8');
  }
  async function preview({uid,large=false}){
    const r=get(uid);
    if(r.kind!=='image')throw Error('Not an image');
    const cache=path.join(thumbs,r.digest);
    let buf=!large&&await fsp.readFile(cache).catch(()=>null);
    if(!buf){
      const side=large?1900:480;
      buf=await require('sharp')(object(r.digest),{limitInputPixels:80000000}).rotate().resize(side,side,{fit:'inside',withoutEnlargement:true}).webp().toBuffer();
      if(!large)await fsp.writeFile(cache,buf);
    }
    return 'data:image/webp;base64,'+buf.toString('base64');
  }
  async function migrate({dest}){
    try{await fsp.mkdir(dest,{mode:0o700})}
    catch(e){
      if(e.code!=='EEXIST'||!(await fsp.lstat(dest)).isDirectory()||(await fsp.readdir(dest)).length)throw e;
    }
    const dir=path.join(dest,'objects');
    await fsp.mkdir(dir,{mode:0o700});
    for(const {digest} of db.prepare("SELECT DISTINCT digest FROM items WHERE digest<>''").iterate()){
      const source=object(digest),target=path.join(dir,digest);
      await fsp.copyFile(source,target,fs.constants.COPYFILE_EXCL);
      const hash=createHash('sha256');
      for await(const chunk of fs.createReadStream(target))hash.update(chunk);
      if(hash.digest('hex')!==digest)throw Error('Attachment verification failed');
    }
    const file=path.join(dest,'favorites.db');
    await db.backup(file);
    const check=new Database(file,{readonly:true,fileMustExist:true});
    try{
      if(check.pragma('quick_check',{simple:true})!=='ok'||
        check.prepare('SELECT count(*) n FROM items').get().n!==db.prepare('SELECT count(*) n FROM items').get().n)
        throw Error('Library verification failed');
    }finally{check.close()}
    return true;
  }
  async function exportLibrary({dir,selected}){
    const dest=path.join(dir,'LocalLink-'+new Date().toISOString().replace(/[:.]/g,'-')+'-'+randomUUID().slice(0,6));
    await fsp.mkdir(dest,{mode:0o700});
    const files=path.join(dest,'files');
    await fsp.mkdir(files);
    const manifest=await fsp.open(path.join(dest,'items.partial'),'wx');
    const md=await fsp.open(path.join(dest,'Favorites.md'),'wx');
    const chosen=selected?new Set(selected):null,done=new Set();
    const snapshot=new Database(path.join(root,'favorites.db'),{readonly:true,fileMustExist:true});
    let count=0;
    try{
      for(const row of snapshot.prepare('SELECT * FROM items ORDER BY id').iterate()){
        if(chosen&&!chosen.has(row.uid))continue;
        const {id,indexed,...r}=row;
        if(r.digest&&!done.has(r.digest)){
          await fsp.copyFile(object(r.digest),path.join(files,r.digest));
          done.add(r.digest);
        }
        await manifest.writeFile(JSON.stringify({...r,tags:JSON.parse(r.tags)})+'\n');
        if(!r.removed)await md.writeFile('## '+r.day+' · '+JSON.parse(r.tags).join(' · ')+'\n\n'+r.body+'\n\n'+(r.digest?'['+r.name.replace(/[[\]]/g,'')+'](files/'+r.digest+')\n\n':''));
        count++;
      }
    }finally{snapshot.close();await md.close();await manifest.close()}
    await fsp.rename(path.join(dest,'items.partial'),path.join(dest,'favorites-v1.jsonl'));
    return {count,dest};
  }
  async function restore({dir}){
    const manifest=path.join(dir,'favorites-v1.jsonl'),files=path.join(dir,'files');
    if(!(await fsp.lstat(manifest)).isFile()||!(await fsp.lstat(files)).isDirectory())throw Error('Invalid backup');
    const stream=fs.createReadStream(manifest),reader=require('node:readline').createInterface({input:stream,crlfDelay:Infinity});
    db.exec('CREATE TEMP TABLE staging AS SELECT * FROM items WHERE 0');
    const stage=db.prepare('INSERT INTO staging(uid,created,day,kind,body,name,digest,size,source,tags,ref,ocr,pinned,removed,indexed) VALUES(@uid,@created,@day,@kind,@body,@name,@digest,@size,@source,@tags,@ref,@ocr,@pinned,@removed,@indexed)');
    try{
      for await(const line of reader){
        const r=JSON.parse(line);
        if(!uidRE.test(r.uid)||typeof r.digest!=='string')throw Error('Invalid backup');
        if(db.prepare('SELECT 1 FROM items WHERE uid=?').get(r.uid))continue;
        if(r.digest){
          if(!hashRE.test(r.digest))throw Error('Invalid digest');
          r.size=(await ingest(path.join(files,r.digest),null,r.digest)).size;
        }else r.size=Buffer.byteLength(r.body);
        stage.run(normalized(r));
      }
      return db.prepare('INSERT OR IGNORE INTO items SELECT * FROM staging ORDER BY created,rowid').run().changes;
    }finally{stream.destroy();db.exec('DROP TABLE staging')}
  }
  const read=({uid})=>{
    const {indexed,digest,...r}=get(uid);return r;
  };
  async function stage({uid,dir,temporary}){
    const r=get(uid);
    if(r.removed)throw Error('Item in trash');
    const name=r.name||'Text-'+uid.slice(0,8)+'.txt';
    const dest=path.join(dir,temporary?randomUUID()+path.extname(name):path.basename(name));
    if(r.digest)await fsp.copyFile(object(r.digest),dest,fs.constants.COPYFILE_EXCL|fs.constants.COPYFILE_FICLONE);
    else await fsp.writeFile(dest,r.body,{flag:'wx'});
    return {path:dest,name};
  }
  async function ocr({uid}){
    const r=get(uid);
    if(r.kind!=='image'||r.removed)throw Error('Image unavailable');
    const state=value=>db.prepare('INSERT OR REPLACE INTO recognition(uid,state) SELECT ?,? WHERE EXISTS (SELECT 1 FROM items WHERE uid=?)').run(uid,value,uid);
    try{
      const result=await require('./favorites-ocr.cjs')(object(r.digest),root);
      if(!get(uid).removed){
        if(result)edit({ids:[uid],op:'ocr',value:result});
        state(result?'done':'empty');
      }
      return result;
    }catch(error){state('failed');throw error}
  }
  const undoTags=()=>{
    if(!undo.length)return false;
    edit({op:'replace',ids:undo.map(x=>x.uid),changes:undo});undo=[];return true;
  };
  return {overview,usage,draftPreview,readMarkdown,revision,migrate,add,list,ids,calendar,tags,read,edit,undoTags,preview,stage,exportLibrary,restore,ocr,close:()=>db.close()};
}
module.exports=createVault;
const {parentPort,workerData}=require('node:worker_threads');
if(parentPort&&workerData?.favoritesRoot){
  const vault=createVault(workerData.favoritesRoot);
  let queue=Promise.resolve();
  parentPort.on('message',({seq,op,args})=>{
    const run=async()=>{
      try{parentPort.postMessage({seq,result:await vault[op](args)})}
      catch(e){parentPort.postMessage({seq,error:e.message})}
    };
    // PowerShell recognition waits outside SQLite, so it must not stall search or typing.
    if(op==='ocr'||op==='draftPreview'||op==='exportLibrary'||op==='usage')void run();
    else queue=queue.then(run);
  });
}
