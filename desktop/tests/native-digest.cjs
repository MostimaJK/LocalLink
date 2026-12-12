const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const {fileDigest,engine,streamEngine,createBodyDigest} = require('../lib/file-digest.cjs');
(async()=>{
  assert.equal(engine,process.argv[2]);
  assert.equal(streamEngine,process.argv[3] || 'node');
  const root = fs.mkdtempSync(path.join(require('node:os').tmpdir(),'ll-digest-'));
  const file = path.join(root,'测试.bin');
  try {
    await assert.rejects(fileDigest(file));
    for (const n of [0,1,262143,262144,262145,8388611]) {
      const data = crypto.randomBytes(n);
      const sha=createBodyDigest();
      const framed=Buffer.concat([Buffer.from('prefix'),data,Buffer.from('suffix')]);
      for(let i=0;i<n;i+=16381)sha.update(framed.subarray(6+i,6+Math.min(n,i+16381)));
      assert.equal(sha.finish(),crypto.createHash('sha256').update(data).digest('hex'));
      assert.throws(()=>sha.finish());
      assert.throws(()=>sha.update(data));
      fs.writeFileSync(file,data);
      assert.equal(await fileDigest(file),crypto.createHash('sha256').update(data).digest('hex'));
    }
    // Exercise the non-streaming compatibility path over actual HTTPS.
    const {LocalSend} = require('../src/js/network/localsend');
    const results = [];
    function create(alias) {
      const dataDir = path.join(root,alias);
      fs.mkdirSync(dataDir);
      return new LocalSend({dataDir,receiveDir:path.join(dataDir,'received'),port:0,
        discovery:false,maxBytes:16*1024*1024,alias:()=>alias,accept:async()=>true,
        result:r=>results.push(r)});
    }
    const a=create('a'), b=create('b');
    try {
      await a.start();
      await b.start();
      a.observe(b.info(),'127.0.0.1');
      const reachable=a.reachable.bind(a);
      a.reachable=async id=>({...await reachable(id),locallink:{}});
      const request=a.request.bind(a);
      let checked=false;
      a.request=(peer,action,body,...args)=>{
        if(action==='prepare-upload'){
          const entry=Object.values(body.files)[0];
          assert.equal(entry.sha256,crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex'));
          checked=true;
        }
        return request(peer,action,body,...args);
      };
      await a.send('localsend:'+b.fingerprint,file);
      assert.ok(checked);
      a.reachable=reachable;
      let streaming=false;
      a.request=(peer,action,body,...args)=>{
        if(action==='prepare-upload'){
          const entry=Object.values(body.files)[0];
          assert.equal(entry.streamDigest,true);
          assert.equal(entry.sha256,undefined);
          streaming=true;
        }
        return request(peer,action,body,...args);
      };
      await a.send('localsend:'+b.fingerprint,file);
      assert.ok(streaming);
      const received=results.filter(r=>r.status==='received');
      assert.equal(received.length,2);
      assert.deepEqual(fs.readFileSync(received[1].path),fs.readFileSync(file));
      assert.deepEqual(fs.readFileSync(results.find(r=>r.status==='received').path),fs.readFileSync(file));
    } finally {a.stop(); b.stop();}
    const controller = new AbortController();
    const result = fileDigest(file,controller.signal);
    controller.abort();
    await assert.rejects(result,{name:'AbortError'});
    await assert.rejects(fileDigest(file,controller.signal),{name:'AbortError'});
    console.log(engine,'digest OK',process.versions.electron || process.version);
  } finally { fs.rmSync(root,{recursive:true}); }
})().catch(e=>{console.error(e);process.exitCode=1;});
