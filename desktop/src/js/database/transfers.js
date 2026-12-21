'use strict';

// One indexed row per file. The JSON payload leaves older records forward-compatible.
// Chat filters classify the message itself. A .txt attachment is still a file.
function conversationKind(name,kind,text){
 if(kind==='text'){
  const value=(text||'').trim();
  if(/^https?:\/\/\S+$/i.test(value))return 'link';
  if(value.startsWith('```'))return 'code';
  return 'text';
 }
 if(/\.(png|jpe?g|webp|gif|avif|bmp|tiff?|heic|heif|svg)$/i.test(name))return 'image';
 if(/\.(mp4|m4v|mkv|mov|webm|avi|wmv|flv|3gp)$/i.test(name))return 'video';
 if(/\.(mp3|m4a|flac|wav|aac|ogg|opus|wma|aiff)$/i.test(name))return 'audio';
 return 'file';
}
class TransferStore {
 constructor(db) {
  this.db=db;
  db.function('ll_conversation_kind',{deterministic:true},conversationKind);
  this.pending=new Map();
  this.pages=new Map();
  db.exec(`CREATE TABLE IF NOT EXISTS locallink_transfers (
   id TEXT PRIMARY KEY, peerId TEXT NOT NULL, startedAt INTEGER NOT NULL,
   name TEXT NOT NULL, status TEXT NOT NULL, direction TEXT NOT NULL, payload TEXT NOT NULL
  ); CREATE INDEX IF NOT EXISTS ll_transfers_time ON locallink_transfers(startedAt,id);
  CREATE INDEX IF NOT EXISTS ll_transfers_peer_time ON locallink_transfers(peerId,startedAt,id);
  CREATE INDEX IF NOT EXISTS ll_transfer_receipt ON locallink_transfers(peerId,json_extract(payload,'$.receiptId')) WHERE status='received';
   CREATE INDEX IF NOT EXISTS ll_transfers_batch ON locallink_transfers(json_extract(payload,'$.batchId'),status);
   CREATE INDEX IF NOT EXISTS ll_transfers_path_tail ON locallink_transfers(lower(substr(json_extract(payload,'$.path'),-12)));
   CREATE INDEX IF NOT EXISTS ll_transfers_status ON locallink_transfers(status);`);
  this.put=db.prepare(`INSERT INTO locallink_transfers VALUES (@id,@peerId,@startedAt,@name,@status,@direction,@payload)
   ON CONFLICT(id) DO UPDATE SET peerId=excluded.peerId,startedAt=excluded.startedAt,name=excluded.name,
   status=excluded.status,direction=excluded.direction,payload=excluded.payload`);
  const old=db.prepare('SELECT value FROM settings WHERE key=?').get('locallink.transfers');
  if(old) db.transaction(()=>{
   const rows=JSON.parse(old.value);if(!Array.isArray(rows))throw new Error('Invalid transfer history');
   rows.forEach(r=>this.save(r));db.prepare('DELETE FROM settings WHERE key=?').run('locallink.transfers');
  })();
 }
 flush(){
  clearTimeout(this.flushTimer);this.flushTimer=null;
  if(!this.pending.size)return;
  this.db.transaction(()=>{for(const r of this.pending.values())this.save(r);})();
  this.pending.clear();
 }
 record(r){
  if(r.batchCount>1 && ['preparing','awaiting','transferring','confirming','receiving','verifying'].includes(r.status)){
   this.pending.set(r.id,r);
   if(this.pending.size>=256)this.flush();
   else if(!this.flushTimer)this.flushTimer=setTimeout(()=>this.flush(),200);
   return;
  }
  this.pending.delete(r.id);
  this.save(r);
 }
 pathCandidates(file){
  // The filename suffix stays the same when Windows uses a short alias for a parent directory.
  // The caller compares the resolved paths before using any candidate.
  return this.db.prepare("SELECT payload FROM locallink_transfers WHERE lower(substr(json_extract(payload,'$.path'),-12))=lower(substr(?,-12))").all(file).map(r=>JSON.parse(r.payload));
 }
 activeCount(){
  return this.db.prepare("SELECT count(*) AS n FROM (SELECT 1 FROM locallink_transfers WHERE status IN ('queued','preparing','awaiting','receiving','verifying','transferring','confirming') LIMIT 1000)").get().n;
 }
 receipt(peerId,id){
  const row=this.db.prepare("SELECT payload FROM locallink_transfers WHERE peerId=? AND status='received' AND json_extract(payload,'$.receiptId')=? ORDER BY startedAt DESC LIMIT 1").get(peerId,id);
  return row?JSON.parse(row.payload):null;
 }
 folderSummary(id,root){
  this.folderStats??=this.db.prepare(`SELECT count(*) AS total,
   coalesce(sum(json_extract(payload,'$.size')),0) AS bytes,
   count(*) FILTER (WHERE status IN ('delivered','received')) AS ready,
   max(CASE WHEN status IN ('received','delivered') AND json_extract(payload,'$.path') IS NOT NULL THEN id END) AS file
   FROM locallink_transfers WHERE json_extract(payload,'$.batchId')=? AND substr(name,1,instr(name,'/'))=?`);
  return this.folderStats.get(id,root+'/');
 }
 batchSummary(id){
  return this.db.prepare(`SELECT count(*) AS total,count(*) FILTER (WHERE status IN ('received','delivered','failed','cancelled','paused')) AS finished, count(*) FILTER (WHERE status='paused') AS paused,
    count(*) FILTER (WHERE status='failed') AS failed,count(*) FILTER (WHERE status='cancelled') AS cancelled
    FROM locallink_transfers WHERE json_extract(payload,'$.batchId')=?`).get(id);
 }
 save(r){
  if(!r?.id||!r.peerId)throw new Error('Invalid transfer record');
  this.put.run({id:r.id,peerId:r.peerId,startedAt:r.startedAt||r.time||0,name:r.name||'',status:r.status||'failed',direction:r.direction||(r.status==='received'?'incoming':'outgoing'),payload:JSON.stringify(r)});
 }
 get(id){const row=this.db.prepare('SELECT payload FROM locallink_transfers WHERE id=?').get(id);return row?JSON.parse(row.payload):null;}
 deviceHistory({peerId,from=null,to=null,expected}){
  if(typeof peerId!=='string'||!peerId.startsWith('localsend:')||peerId.length<=10||peerId.length>138||
     ((from!==null||to!==null)&&(!Number.isSafeInteger(from)||!Number.isSafeInteger(to)||from>=to))||
     (expected!==undefined&&(!Number.isSafeInteger(expected?.total)||!Number.isSafeInteger(expected?.incoming)||
       !Number.isSafeInteger(expected?.outgoing)||expected.total<=0||expected.incoming<0||expected.outgoing<0)))
   throw Error('Invalid history selection');
  const where="peerId=? AND status IN ('delivered','received','failed','cancelled','paused')"+(from===null?'':' AND startedAt>=? AND startedAt<?');
  const args=from===null?[peerId]:[peerId,from,to];
  const count=()=>this.db.prepare(`SELECT count(*) AS total,
   count(*) FILTER (WHERE direction='incoming') AS incoming,
   count(*) FILTER (WHERE direction='outgoing') AS outgoing FROM locallink_transfers WHERE ${where}`).get(...args);
  this.flush();
  if(expected===undefined)return count();
  return this.db.transaction(()=>{
   const counts=count();
   if(counts.total!==expected.total||counts.incoming!==expected.incoming||counts.outgoing!==expected.outgoing)
    return {...counts,changed:true};
   this.db.prepare("DELETE FROM settings WHERE key IN (SELECT 'agent.item.'||id FROM locallink_transfers WHERE "+where+')').run(...args);
   const deleted=this.db.prepare('DELETE FROM locallink_transfers WHERE '+where).run(...args).changes;
   return {...counts,deleted};
  })();
 }
 dailyCounts({peerId,from,to,query,chatKind}){
  if(!peerId||!Number.isSafeInteger(from)||!Number.isSafeInteger(to)||to<=from||to-from>32*86400000)return [];
  return this.list({peerId,from,to,query,chatKind,conversation:true},true);
 }
 list({peerId,batchId,query='',status,direction,from,to,kind,statuses,filesOnly,limit=200,offset=0,all=false,conversation=false,chatKind}={},daily=false){
  const where=[],params=[];
  if(peerId){where.push('peerId=?');params.push(peerId);}
  if(batchId){where.push("json_extract(payload,'$.batchId')=?");params.push(batchId);}
  if(chatKind){where.push("ll_conversation_kind(name,json_extract(payload,'$.kind'),json_extract(payload,'$.text'))=?");params.push(chatKind);}
  if(query){
   const pattern='%'+String(query).replace(/[\\%_]/g,'\\$&')+'%';
   if(conversation){
    where.push("(name LIKE ? ESCAPE '\\' OR json_extract(payload,'$.text') LIKE ? ESCAPE '\\')");
    params.push(pattern,pattern);
   }else{where.push("name LIKE ? ESCAPE '\\'");params.push(pattern);}
  }
  if(status){where.push('status=?');params.push(status);}
  if(Array.isArray(statuses)&&statuses.length){where.push('status IN ('+statuses.map(()=>'?').join(',')+')');params.push(...statuses);}
  if(filesOnly)where.push("(json_extract(payload,'$.path') IS NOT NULL OR json_extract(payload,'$.fileRemoved')=1)");
  if(direction){where.push('direction=?');params.push(direction);}
  if(from){where.push('startedAt>=?');params.push(Number(from));}
  if(to){where.push('startedAt<?');params.push(Number(to));}
  if(kind==='image')where.push("(lower(name) GLOB '*.png' OR lower(name) GLOB '*.jpg' OR lower(name) GLOB '*.jpeg' OR lower(name) GLOB '*.webp' OR lower(name) GLOB '*.gif')");
  if(kind==='text')where.push("(lower(name) GLOB '*.txt')");
  if(kind==='archive')where.push("(lower(name) GLOB '*.zip' OR lower(name) GLOB '*.7z' OR lower(name) GLOB '*.rar')");
  const source=' FROM locallink_transfers'+(where.length?' WHERE '+where.join(' AND '):'');
  if(daily)return this.db.prepare("SELECT date(startedAt/1000.0,'unixepoch','localtime') AS day,count(*) AS n"+source+" GROUP BY day").all(...params);
  let sql='SELECT payload'+source+' ORDER BY startedAt DESC,id DESC';
  if(!all){sql+=' LIMIT ? OFFSET ?';params.push(Math.max(1,Math.min(Number(limit)||200,1000)),Math.max(0,Number(offset)||0));}
  let stmt=this.pages.get(sql);
  if(!stmt){
   stmt=this.db.prepare(sql);
   if(this.pages.size>=24)this.pages.delete(this.pages.keys().next().value);
   this.pages.set(sql,stmt);
  }
  return stmt.all(...params).map(r=>JSON.parse(r.payload));
 }
 replace(rows){this.flush();this.db.transaction(()=>{this.db.exec('DELETE FROM locallink_transfers');rows.forEach(r=>this.save(r));})();}
 interrupt(){this.flush();for(const row of this.list({all:true,statuses:['queued','preparing','awaiting','transferring','confirming','receiving','verifying']}))this.save({...row,status:'failed',error:'Transfer interrupted',time:Date.now()});}
 remove(id){return this.db.prepare('DELETE FROM locallink_transfers WHERE id=?').run(id).changes;}
}
module.exports=TransferStore;
