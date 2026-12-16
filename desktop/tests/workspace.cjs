const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {LocalSend}=require('../src/js/network/localsend');
const workspace=require('../lib/workspace.cjs');
const root=fs.mkdtempSync(path.join(os.tmpdir(),'ll-workspace-'));
function make(alias){
 const dataDir=path.join(root,alias);fs.mkdirSync(dataDir);
 return new LocalSend({dataDir,receiveDir:path.join(dataDir,'in'),port:0,discovery:false,alias:()=>alias,accept:async()=>true});
}
(async()=>{
 const a=make('a'),b=make('b'),c=make('c');
 try{
  const shared=path.join(root,'share');fs.mkdirSync(shared);
  fs.writeFileSync(path.join(shared,'demo.txt'),'test');fs.writeFileSync(path.join(shared,'.env'),'exclude');
  await Promise.all([a.start(),b.start(),c.start()]);
  const peer=await b.discover('127.0.0.1:'+a.port),other=await c.discover('127.0.0.1:'+a.port);
  let access=await workspace.grant(shared);
  a.opts.workspace=workspace.service(id=>id==='localsend:'+b.fingerprint?access:null,async(id,f)=>{
    await a.sendBatch(id,[f.path],{expected:new Map([[f.path,f.identity]])});return {ok:true};
  });
  const search={action:'search',query:''};
  await assert.rejects(c.request(other,'ll-workspace',search),/403/);
  const invoke=body=>b.request(peer,'ll-workspace',body);
  const result=await invoke(search);assert.deepEqual(result.items.map(i=>i.name),['demo.txt']);
  const pull={action:'pull',ticket:result.items[0].ticket};
  assert.equal((await invoke(pull)).delivered,true);
  assert.equal(fs.readFileSync(path.join(b.opts.receiveDir,'demo.txt'),'utf8'),'test');
  await assert.rejects(invoke(pull),/403/);
  const next=(await invoke(search)).items[0];
  fs.appendFileSync(path.join(shared,'demo.txt'),'changed');
  await assert.rejects(invoke({action:'pull',ticket:next.ticket}),/403/);
  const extra=path.join(root,'second');fs.mkdirSync(extra);
  fs.writeFileSync(path.join(extra,'notes.txt'),'second');
  const original={...access,name:'Docs'},another={...await workspace.grant(extra),name:'Notes'};
  access={id:'both',folders:[original,another]};
  const files=(await invoke(search)).items;
  assert.deepEqual(files.map(f=>f.name),['Docs/demo.txt','Notes/notes.txt']);
  assert.equal((await invoke({action:'pull',ticket:files[1].ticket})).delivered,true);
  const stale=(await invoke(search)).items[0];
  access={id:'one',folders:[another]};
  await assert.rejects(invoke({action:'pull',ticket:stale.ticket}),/403/);
  assert.deepEqual((await invoke(search)).items.map(f=>f.name),['Notes/notes.txt']);
  access=null;await assert.rejects(invoke(search),/403/);
  console.log('PASS TLS workspace search, pull, isolation, one-time tickets, changes, revocation');
 }finally{a.stop();b.stop();c.stop();fs.rmSync(root,{recursive:true,force:true});}
})().catch(e=>{console.error(e);process.exitCode=1;});
