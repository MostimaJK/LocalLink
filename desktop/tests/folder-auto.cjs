const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {create}=require('../lib/folder-links.cjs');
const {grant}=require('../lib/workspace.cjs');
async function pair(t){
 // Use the same native resolver as grant() for Windows short names.
 const dir=await fs.promises.realpath(fs.mkdtempSync(path.join(os.tmpdir(),'ll-dual-')));
 const peers={};
 t.after(()=>{for(const peer of Object.values(peers))peer.close();fs.rmSync(dir,{force:true,recursive:true})});
 let id;
 for(const side of ['a','b']){
  const data=new Map([['locallink.trust.p',{paired:true}]]),events=[];
  const root=path.join(dir,side);
  fs.mkdirSync(root);
  const folder=await grant(root);
  const service=create({getSetting:(k,d)=>structuredClone(data.get(k)??d),setSetting:(k,v)=>data.set(k,structuredClone(v))},
   async(_,m)=>{
    if(peers[side].offline)throw Error('offline');
    return peers[side==='a'?'b':'a'].remote('p',m);
   },()=>{},path.join(dir,'versions'),d=>events.push(d));
  peers[side]={...service,events,root,folder,data,
   op:(op,opts={})=>service.local('p',{op,id,folderId:folder.id,...opts}),
   due:()=>{data.get('ll.links.p')[0].attempted=0;return service.checkDue('p')},
   write:(text,name='cv.md')=>fs.writeFileSync(path.join(root,name),text),
   read:(name='cv.md')=>fs.readFileSync(path.join(root,name),'utf8')};
 }
 const {a,b}=peers;
 id=(await a.local('p',{op:'new',name:'CV',invite:true},a.folder))[0].id;
 await b.local('p',{op:'accept',id},b.folder);
 await a.op('list');
 for(const peer of [a,b])await peer.op('allow',{value:true});
 return peers;
}
test('two-way batch shows opposite directions and identical totals on both devices',async t=>{
 const {a,b}=await pair(t);
 a.write('A');b.write(Buffer.alloc(800000),'from-b');
 await a.op('sync',{selected:await a.op('compare')});
 assert.deepEqual([...new Set(a.events.map(d=>d.direction))],['upload','download']);
 assert.deepEqual([...new Set(b.events.map(d=>d.direction))],['download','upload']);
 for(const p of [a,b]){
  const end=p.events.at(-1);
  assert.equal(end.run,a.events[0].run);assert.equal(end.status,'completed');
  assert.equal(end.bytes,800001);assert.equal(end.done,2);
 }
});
test('auto requires both sides, clean baseline, save watcher, offline catch-up and revocation',async t=>{
 const {a,b}=await pair(t);
 a.write('one');
 await assert.rejects(a.op('auto',{value:true}));
 await a.op('sync',{selected:await a.op('compare')});
 await a.op('auto',{value:true});
 a.write('two');await a.due();assert.equal(b.read(),'one');
 await a.op('sync');await b.op('auto',{value:true});
 b.write('three');
 for(let i=0;i<50&&a.read()!=='three';i++)await new Promise(r=>setTimeout(r,100));
 assert.equal(a.read(),'three');
 a.offline=true;a.write('four');await a.due();assert.equal(b.read(),'three');
 a.offline=false;await a.due();assert.equal(b.read(),'four');
 await b.op('pause',{value:true});a.write('five');await a.due();assert.equal(b.read(),'four');
 await b.op('pause',{value:false});await a.due();assert.equal(b.read(),'five');
 await b.op('allow',{value:false});await b.op('allow',{value:true});
 a.write('six');await a.due();assert.equal(b.read(),'five');
});
test('conflicts survive concurrent edits, stale decisions rejected, restore creates copy',async t=>{
 const {a,b}=await pair(t);
 a.write('base');b.write('base');
 for(const p of [a,b])await p.op('auto',{value:true});
 a.write('codex');b.write('gemini');
 await Promise.all([a.due(),b.due()]);
 assert.equal(a.read(),'codex');assert.equal(b.read(),'gemini');
 const resolve=row=>a.op('resolve',{name:row.name,selected:[{...row,kind:'download'}]});
 const [old]=await a.op('compare');b.write('gemini2');
 await assert.rejects(resolve(old));
 await resolve((await a.op('compare'))[0]);
 assert.equal(a.read(),'gemini2');
 const [v]=await a.op('history');
 await assert.rejects(a.op('recover',{value:'../outside'}));
 const copy=await a.op('recover',{value:v.id});
 assert.equal(a.read(copy),'codex');assert.equal(a.read(),'gemini2');
 fs.unlinkSync(path.join(a.root,'cv.md'));await b.due();
 assert.equal(b.read(),'gemini2');assert.equal(fs.existsSync(path.join(a.root,'cv.md')),false);
});
test('failed or paused batches close on both sides without reporting success',async t=>{
 const {a,b}=await pair(t);
 a.write('A');a.write('B','other.md');
 const selected=await a.op('compare');
 const original=b.remote;
 b.remote=async(p,m)=>{
  if(m.op==='receive')b.offline=true;
  return original(p,m);
 };
 await assert.rejects(a.op('sync',{selected}));
 for(const peer of [a,b])assert.equal(peer.events.at(-1).status,'unconfirmed');
 b.offline=false;
 b.remote=async(p,m)=>{
  if(m.op==='receive')await a.op('stop');
  return original(p,m);
 };
 const result=await a.op('sync',{selected});
 assert.equal(result.done,1);
 for(const peer of [a,b])assert.equal(peer.events.at(-1).status,'stopped');
});
test('folder rules skip entire subtrees on both peers, never delete and can be removed',async t=>{
 const {a,b}=await pair(t);
 const name='作品集';
 for(const p of [a,b])fs.mkdirSync(path.join(p.root,name,'图片'),{recursive:true});
 a.write('laptop','作品集/图片/a.png');b.write('desktop','作品集/b.txt');
 fs.mkdirSync(path.join(a.root,'作品集旧'));
 a.write('keep','作品集旧/notes.md');
 const stale=await a.op('compare');
 await b.op('exclude',{name});
 await assert.rejects(a.op('sync',{selected:stale}));
 for(const p of [a,b])assert.deepEqual((await p.op('compare')).map(r=>r.name),['作品集旧/notes.md']);
 await a.op('sync',{selected:await a.op('compare')});
 for(const p of [a,b])await p.op('auto',{value:true});
 a.write('new','作品集/new.txt');a.write('sync');
 await a.due();await b.due();
 assert.equal(b.read(),'sync');assert.equal(b.read('作品集旧/notes.md'),'keep');
 assert.equal(b.read('作品集/b.txt'),'desktop');assert.equal(a.read('作品集/图片/a.png'),'laptop');
 assert.equal(fs.existsSync(path.join(b.root,name,'new.txt')),false);
 assert.equal(fs.existsSync(path.join(a.root,name,'b.txt')),false);
 await assert.rejects(b.op('exclude',{name:'../escape'}));
 await b.op('include',{name});
 assert.equal((await a.op('compare')).length,3);
});
test('scope, one-way and allow list constrain preview, writes and reads',async t=>{
 const {a,b}=await pair(t);
 fs.mkdirSync(path.join(a.root,'docs'));fs.mkdirSync(path.join(b.root,'empty'));
 assert.deepEqual((await a.op('scope')).names,['empty']);
 a.write('version');a.write('draft','docs/file.md');
 await a.op('policy',{value:{only:['docs'],mode:'send'}});
 const plan=await a.op('compare');
 assert.deepEqual(plan.map(r=>r.name),['docs/file.md']);
 await a.op('sync',{selected:plan});
 assert.equal(b.read('docs/file.md'),'draft');
 const id=a.data.get('ll.links.p')[0].id;
 await assert.rejects(a.remote('p',{id,op:'read',name:'cv.md',offset:0}));
 b.write('wrong','docs/file.md');
 const [row]=await b.op('compare');
 assert.equal(row.kind,'conflict');
 assert.equal(row.noUpload,true);
 await assert.rejects(b.op('resolve',{name:row.name,selected:[{...row,kind:'upload'}]}));
 assert.equal(a.read('docs/file.md'),'draft');
 await a.op('policy',{value:{only:[],mode:'receive'}});
 assert.deepEqual(await b.op('compare'),[]);
});
test('estimate, text review, save peer copy, version retention and cleanup',async t=>{
 const {a,b}=await pair(t);
 for(const p of [a,b]){
  fs.mkdirSync(path.join(p.root,'portfolio'));p.write('same','portfolio/test');
  p.write('first');
 }
 await a.op('exclude',{name:'portfolio'});
 assert.deepEqual((await a.op('estimate')).map(r=>r.name),['portfolio/test']);
 await a.op('compare');a.write('A');b.write('B');
 const [row]=await a.op('compare');
 const opts={name:row.name,value:row};
 assert.deepEqual(await a.op('text',opts),{mine:'A',peer:'B'});
 const copy=await a.op('both',opts);
 assert.equal(a.read(copy),'B');assert.equal(a.read(),'A');
 await a.op('resolve',{name:row.name,selected:[{...row,kind:'download'}]});
 const [version]=await a.op('history');
 await assert.rejects(a.op('purge',{value:['../invalid']}));
 await a.op('purge',{value:[version.id]});
 assert.deepEqual(await a.op('history'),[]);assert.equal(a.read(),'B');
 assert.equal(a.data.get('ll.syncHistory.v17')[0].status,'completed');
});
test('resume interrupted large file and do not commit after a peer revokes access',async t=>{
 const {a,b}=await pair(t);
 const body=Buffer.alloc(1800000,42);a.write(body);
 const selected=await a.op('compare');
 const original=a.remote;let fail=true,first;
 a.remote=async(p,m)=>{
  if(m.op==='read'){
   first??=m.offset;
   if(fail&&m.offset)throw Error('offline');
  }
  return original(p,m);
 };
 await assert.rejects(a.op('sync',{selected}));
 assert.equal(fs.existsSync(path.join(b.root,'cv.md')),false);
 first=undefined;fail=false;
 await a.op('sync',{selected});
 assert.equal(first,384*1024);
 assert.deepEqual(fs.readFileSync(path.join(b.root,'cv.md')),body);
 a.write('fresh');
 const changed=await a.op('compare');
 a.remote=async(p,m)=>{
  if(m.op==='check')await a.op('allow',{value:false});
  return original(p,m);
 };
 await assert.rejects(a.op('sync',{selected:changed}));
 assert.deepEqual(fs.readFileSync(path.join(b.root,'cv.md')),body);
 assert.deepEqual(fs.readdirSync(b.root),['cv.md']);
});
test('paginated manifest rejects missing pages and changed revisions',async t=>{
 const {a,b}=await pair(t);
 const orig=b.remote;
 for(let i=0;i<3200;i++)b.write('test','long-name-for-pagination-00000000000000000000000000000-'+i+'.txt');
 let pages=0;
 b.remote=async(p,m)=>{
  if(m.op==='page')pages++;
  return orig(p,m);
 };
 assert.equal((await a.op('compare')).length,3200);assert.ok(pages>0);
 b.remote=async(p,m)=>m.op==='page'?{token:m.token,index:m.index,files:[]}:orig(p,m);
 await assert.rejects(a.op('sync'));
 b.remote=async(p,m)=>{
  if(m.op==='page')await b.op('pause',{value:true});
  return orig(p,m);
 };
 await assert.rejects(a.op('compare'));assert.deepEqual(fs.readdirSync(a.root),[]);
});
test('unique rename candidates are hints only, never auto-delete',async t=>{
 const {a,b}=await pair(t);
 a.write('original');b.write('original');await a.op('compare');
 fs.renameSync(path.join(a.root,'cv.md'),path.join(a.root,'next.md'));
 const plan=await a.op('compare');
 assert.equal(plan.find(r=>r.name==='next.md').possibleMove,'cv.md');
 a.write('original','copy.md');
 assert.ok((await a.op('compare')).every(r=>!r.possibleMove));
 assert.equal(b.read(),'original');
});
test('replacing folder mid-transfer invalidates in-flight upload, retry requires comparison',async t=>{
 const {a,b}=await pair(t);
 a.write('my draft');
 const selected=await a.op('compare'),original=b.remote;
 const replacement=path.join(b.root,'replacement');
 fs.mkdirSync(replacement);
 b.remote=async(p,m)=>{
  if(m.op==='receive')await b.local('p',{id:m.id,op:'edit',name:'relinked'},await grant(replacement));
  return original(p,m);
 };
 await assert.rejects(a.op('sync',{selected}));
 assert.deepEqual(fs.readdirSync(replacement),[]);
 assert.equal(fs.existsSync(path.join(b.root,'cv.md')),false);
});
test('legacy peers cannot silently enable automatic updates or bypass a restricted scope',async t=>{
 const {a,b}=await pair(t);
 const id=a.data.get('ll.links.p')[0].id;
 const orig=b.remote;
 b.remote=async(p,m)=>m.op==='manifest'?{files:[],folderId:b.folder.id,allowed:true}:orig(p,m);
 await assert.rejects(a.op('auto',{value:true}));
 await a.op('policy',{value:{mode:'send',only:['docs']}});
 await assert.rejects(a.op('sync'));
 await assert.rejects(a.remote('p',{op:'manifest',id}));
});
test('hash reuse, cancellation and storage or permission diagnostics',async t=>{
 const {a}=await pair(t);
 const {scan}=require('../lib/folder-links.cjs'),P=require('../lib/folder-policy.cjs');
 a.write('metadata');
 const cache=new Map(),stats={};
 await scan(a.folder,()=>false,cache,()=>false,stats);
 assert.equal(stats.bytesRead,8);
 await scan(a.folder,()=>false,cache,()=>false,stats);
 assert.equal(stats.bytesRead,0);
 await assert.rejects(scan(a.folder,()=>false,cache,()=>true),/cancelled/);
 assert.equal(P.issue(Error('ENOSPC')),'space');
 assert.equal(P.issue(Error('EBUSY')),'busy');
 assert.equal(P.issue(Error('权限')),'access');
 assert.equal(P.issue(Error('offline')),'offline');
});
