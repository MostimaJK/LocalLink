'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const create=require('../lib/favorites-store.cjs');
function fixture(t){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'ll-favorites-'));
  const vault=create(path.join(dir,'library'));
  t.after(()=>{vault.close();fs.rmSync(dir,{recursive:true,force:true})});
  return {dir,vault};
}
test('normalized trigram and short searches, tags, reference, edit and trash',async t=>{
  const {vault:v}=fixture(t);
  const [{uid}]=await v.add({body:'共享資料夾 自動同步 #Sync',tags:['Sync']});
  assert.equal(v.list({query:'自动同步 #sync'}).items[0].uid,uid);
  assert.equal(v.list({query:'同步'}).items.length,1);
  assert.equal(v.calendar({month:v.read({uid}).day.slice(0,7)})[0].n,1);
  v.edit({ids:[uid],op:'tags',value:['new']});assert.equal(v.tags().length,2);
  assert.equal(v.undoTags(),true);assert.deepEqual(v.tags(),['Sync']);
  v.edit({ids:[uid],op:'body',value:'new value'});
  assert.equal(v.list({query:'自動同步'}).items.length,0);
  assert.equal(v.list({query:'new value'}).items.length,1);
  v.edit({ids:[uid],op:'trash'});assert.equal(v.list({}).total,0);
  assert.equal(v.list({trash:true}).items.length,1);
  v.edit({ids:[uid],op:'restore'});assert.equal(v.list({}).total,1);
  await v.add({body:'a reply',ref:uid});
  assert.equal(v.list({limit:1}).items[0].ref,uid);
});
test('originals survive source removal, deduplication, garbage collection and backup migration',async t=>{
  const {dir,vault:v}=fixture(t);
  const src=path.join(dir,'demo.txt');fs.writeFileSync(src,'immutable');
  const [{uid},second]=await v.add({paths:[src,src]});fs.unlinkSync(src);
  const objects=path.join(dir,'library','objects');assert.equal(fs.readdirSync(objects).length,1);
  v.edit({ids:[uid],op:'trash'});v.edit({ids:[uid],op:'purge'});
  const staged=await v.stage({uid:second.uid,dir});assert.equal(fs.readFileSync(staged.path,'utf8'),'immutable');
  const backup=await v.exportLibrary({dir});
  const copy=create(path.join(dir,'restored'));
  try{
    assert.equal(await copy.restore({dir:backup.dest}),1);
    assert.equal(await copy.restore({dir:backup.dest}),0);
    assert.equal(copy.read({uid:second.uid}).name,'demo.txt');
    v.edit({ids:[second.uid],op:'trash'});v.edit({ids:[second.uid],op:'purge'});
    assert.equal(fs.readdirSync(objects).length,0);
    const files=path.join(backup.dest,'files');
    fs.writeFileSync(path.join(files,fs.readdirSync(files)[0]),'corruption');
    await assert.rejects(v.restore({dir:backup.dest}),/Checksum/);assert.equal(v.list({}).total,0);
  }finally{copy.close()}
});
test('cursor paging does not duplicate records',async t=>{
  const {vault:v}=fixture(t);
  for(let i=0;i<130;i++)await v.add({body:'Entry '+i});
  const page=v.list({});assert.equal(page.items.length,50);
  const second=v.list({before:page.items.at(-1).id});
  assert.equal(second.items[0].id,80);
  assert.equal(v.ids({query:'entry'}).length,130);
});
