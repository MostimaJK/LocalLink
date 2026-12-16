const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {create}=require('../lib/folder-links.cjs');
const {grant}=require('../lib/workspace.cjs');
test('offline retry, independent disable, conflict skip, revoke and reconnect',async t=>{
 const base=fs.mkdtempSync(path.join(os.tmpdir(),'folder-sync-'));
 t.after(()=>fs.rmSync(base,{recursive:true,force:true}));
 let offline=true;
 const createPeer=(name,other)=>{
  const dir=path.join(base,name);fs.mkdirSync(dir);
  const data=new Map([['locallink.trust.peer',{paired:true}]]);
  const db={getSetting:(k,d)=>structuredClone(data.get(k)??d),setSetting:(k,v)=>data.set(k,structuredClone(v))};
  const service=create(db,async(p,m)=>{if(offline)throw Error('offline');return other().remote(p,m)},()=>{},path.join(base,'versions'));
  return {...service,dir,data};
 };
 const a=createPeer('a',()=>b),b=createPeer('b',()=>a);
 const f=await grant(a.dir),g=await grant(b.dir);
 const [pending]=await a.local('peer',{op:'new',invite:true,name:'Notes'},f);
 assert.equal(pending.state,'pending');
 const id=pending.id;
 offline=false;
 a.data.get('ll.links.peer')[0].invitedAt=0;
 await a.checkDue('peer');
 await b.local('peer',{op:'accept',id},g);
 await a.local('peer',{op:'list'});
 const op=(service,action,opts={})=>service.local('peer',{id,op:action,...opts});
 await assert.rejects(op(a,'sync'));
 await op(a,'allow',{folderId:f.id,value:true});
 await assert.rejects(op(a,'sync'));
 await op(b,'allow',{folderId:g.id,value:true});
 fs.writeFileSync(path.join(a.dir,'file.txt'),'v1');
 const first=await op(a,'sync');assert.equal(first.preview.length,1);
 await op(a,'sync',{selected:first.preview});
 assert.equal(fs.readFileSync(path.join(b.dir,'file.txt'),'utf8'),'v1');
 offline=true;await op(a,'pause',{value:true});offline=false;
 assert.equal((await op(b,'list'))[0].remotePaused,true);
 await op(b,'pause',{value:true});await op(a,'pause',{value:false});
 await assert.rejects(op(a,'sync'));
 await op(b,'pause',{value:false});
 assert.equal((await op(a,'list'))[0].remotePaused,false);
 fs.writeFileSync(path.join(a.dir,'file.txt'),'a changed');
 fs.writeFileSync(path.join(b.dir,'file.txt'),'b changed');
 fs.writeFileSync(path.join(b.dir,'empty.txt'),'');
 const result=await op(a,'sync');
 assert.equal(result.remaining,1);assert.equal(result.done,1);
 assert.equal(fs.readFileSync(path.join(a.dir,'file.txt'),'utf8'),'a changed');
 assert.equal(fs.readFileSync(path.join(b.dir,'file.txt'),'utf8'),'b changed');
 assert.equal(fs.statSync(path.join(a.dir,'empty.txt')).size,0);
 offline=true;await op(a,'remove');offline=false;
 assert.deepEqual(await op(b,'list'),[]);
});

test('device trust is bilateral, inherited by new links and revocable',async t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'ll-mutual-'));
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const devices={};
 for(const id of ['a','b']){
  const other=id==='a'?'b':'a';
  const kv=new Map([['locallink.trust.peer',{paired:true}]]);
  devices[id]=create({getSetting:(k,d)=>structuredClone(kv.get(k)??d),setSetting:(k,v)=>kv.set(k,structuredClone(v))},
    (p,m)=>devices[other].remote(p,m));
 }
 const {a,b}=devices;
 const trust=(device,value)=>device.local('peer',{op:'trust',value});
 assert.deepEqual(await trust(a,true),{mine:true,other:false});
 assert.deepEqual(await b.local('peer',{op:'trustState'}),{mine:false,other:true});
 assert.deepEqual(await trust(b,true),{mine:true,other:true});
 const folder=async n=>{const p=path.join(root,n);fs.mkdirSync(p);return grant(p)};
 for(const n of ['1','2']){
  const [{id}]=await a.local('peer',{op:'new',invite:true,name:n},await folder('a'+n));
  await b.local('peer',{op:'accept',id},await folder('b'+n));
  await a.local('peer',{op:'list'});
  fs.writeFileSync(path.join(root,'a'+n,'note.txt'),'hello');
  const {preview}=await a.local('peer',{op:'sync',id});
  await a.local('peer',{op:'sync',id,selected:preview});
  assert.equal(fs.readFileSync(path.join(root,'b'+n,'note.txt'),'utf8'),'hello');
 }
 await trust(b,false);
 for(const r of await a.local('peer',{op:'list'}))await assert.rejects(a.local('peer',{op:'sync',id:r.id}));
});
