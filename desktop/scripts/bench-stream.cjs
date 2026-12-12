// Run each engine in its own process. Both endpoints share this process.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const {LocalSend} = require('../src/js/network/localsend');
const {streamEngine,nativeUpload} = require('../lib/file-digest.cjs');
const {monitorEventLoopDelay} = require('node:perf_hooks');

async function run() {
  const engine=nativeUpload?'reader':streamEngine;
  assert.equal(engine, process.argv[2]);
  const root = fs.mkdtempSync(path.join(os.tmpdir(),'ll-loop-'));
  const size = 128 * 1024 * 1024;
  const received = [];
  function peer(alias) {
    const dataDir = path.join(root,alias);
    fs.mkdirSync(dataDir);
    return new LocalSend({dataDir,receiveDir:path.join(dataDir,'received'),port:0,
      discovery:false,maxBytes:size,alias:()=>alias,accept:async()=>true,
      result:r=>{if(r.status==='received')received.push(r.path);}});
  }
  const a=peer('a'), b=peer('b');
  const delay=monitorEventLoopDelay({resolution:5});
  try {
    const file=path.join(root,'source.bin');
    const chunk=require('node:crypto').randomBytes(1024*1024);
    for(let i=0;i<size;i+=chunk.length)fs.appendFileSync(file,chunk);
    await a.start();
    await b.start();
    a.observe(b.info(),'127.0.0.1');
    const rows=[];
    for(let i=0;i<6;i++){
      delay.enable();
      delay.reset();
      const cpu=process.cpuUsage(), start=performance.now();
      await a.send('localsend:'+b.fingerprint,file);
      const ms=performance.now()-start, used=process.cpuUsage(cpu);
      delay.disable();
      assert.equal(received.length,1);
      const dest=received.pop();
      assert.equal(fs.statSync(dest).size,size);
      fs.unlinkSync(dest);
      if(i)rows.push({ms:Math.round(ms),cpuMs:Math.round((used.user+used.system)/1000),
        MiBps:Math.round(128000/ms),peakRSSMiB:Math.round(process.resourceUsage().maxRSS/1024),
        loopP99ms:Number((delay.percentile(99)/1e6).toFixed(1))});
    }
    console.log(engine,rows);
    console.log('median',Object.fromEntries(Object.keys(rows[0]).map(k=>[k,rows.map(r=>r[k]).sort((x,y)=>x-y)[2]])));
  } finally {
    delay.disable();
    a.stop(); b.stop();
    fs.rmSync(root,{recursive:true,force:true});
  }
}
run().catch(e=>{console.error(e);process.exitCode=1;});
