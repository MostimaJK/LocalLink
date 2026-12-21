'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const create=require('../lib/favorites-store.cjs'),schedule=require('../lib/favorites-backup.cjs');
function fixture(t){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'ll-extensions-'));
 const vault=create(path.join(dir,'vault'));
 const settings=new Map();
 const db={getSetting:(k,v)=>settings.get(k)??v,setSetting:(k,v)=>settings.set(k,v)};
 let time=1800000000000;
 const start=()=>schedule({db,request:async(k,a)=>vault[k](a),tell:()=>{},privatePath:p=>p.startsWith(path.join(dir,'vault')),now:()=>time});
 const service=start();
 t.after(()=>{service.stop();vault.close();fs.rmSync(dir,{recursive:true,force:true})});
 return {dir,vault,service,start,days:n=>time+=n*86400000};
}
test('automatic snapshots are opt-in, skip unchanged data, recover missed weeks and restore originals',async t=>{
 const {dir,vault,service,start,days}=fixture(t);
 const target=path.join(dir,'private.txt');fs.writeFileSync(target,'test');
 await vault.add({paths:[target]});
 await service.run();assert.equal(service.status().last,undefined);
 await assert.rejects(service.configure(1,path.join(dir,'vault')));
 await service.configure(1,dir);await service.run();
 const first=service.status().last;
 assert.ok(fs.existsSync(path.join(first,'favorites-v1.jsonl')));
 days(2);await service.run();assert.equal(service.status().last,first);
 await vault.add({body:'new item'});
 await service.configure(7);days(2);await service.run();
 assert.equal(service.status().last,first);
 service.stop();days(6);
 const again=start();t.after(()=>again.stop());
 await again.run();
 const second=again.status().last;
 assert.notEqual(second,first);
 const copy=create(path.join(dir,'second'));
 try{
  assert.equal(await copy.restore({dir:second}),2);
  assert.equal(await copy.restore({dir:first}),0);
 }finally{copy.close()}
 await again.configure(0);days(14);await again.run();
 assert.equal(again.status().last,second);
});
test('storage totals count identical objects only once and track trash plus metadata',async t=>{
 const {dir,vault:v}=fixture(t);
 const file=path.join(dir,'test.bin');fs.writeFileSync(file,'123456789');
 const rows=await v.add({paths:[file,file]});
 let stats=await v.usage();
 assert.equal(stats.saved,9);assert.equal(stats.categories.file,9);
 assert.ok(stats.categories.database>0);
 assert.equal(stats.total,Object.values(stats.categories).reduce((a,b)=>a+b));
 v.edit({op:'trash',ids:[rows[0].uid]});
 assert.equal((await v.usage()).categories.trash,0);
 v.edit({op:'trash',ids:[rows[1].uid]});
 assert.equal((await v.usage()).categories.trash,9);
});
test('unavailable backup destinations never drop prior state and are retried',async t=>{
 const {dir,service,days}=fixture(t);
 await service.configure(1,dir);await service.run();
 const {last,dir:folder}=service.status();days(1);
 fs.renameSync(folder,folder+'-offline');
 await assert.rejects(service.run());assert.equal(service.status().failed,true);assert.equal(service.status().last,last);
 fs.renameSync(folder+'-offline',folder);days(1);
 await service.run();assert.equal(service.status().failed,false);
});
test('OCR failures remain retryable and a long OCR match gets a folded snippet',async t=>{
 const {dir,vault:v}=fixture(t);
 const f=path.join(dir,'wrong.png');fs.writeFileSync(f,'corrupt');
 const [{uid}]=await v.add({paths:[f]});
 await assert.rejects(v.ocr({uid}));
 assert.equal(v.list({}).items[0].ocrState,'failed');
 v.edit({op:'ocr',ids:[uid],value:'x'.repeat(1600)+'共享文件夹'});
 const [item]=v.list({query:'共享文件夾'}).items;
 assert.equal(item.ocrMatch,true);assert.match(item.snippet,/共享文件夹/);
});
