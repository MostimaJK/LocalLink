const {tmpUserDataDir,launchApp}=require('../tests/e2e/helpers');
const fs=require('node:fs');
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
(async()=>{
  for(const executable of process.argv.slice(2)){
    process.env.LOCALLINK_TEST_EXECUTABLE=require('node:path').resolve(executable);
    const dir=tmpUserDataDir('idle');
    const {app}=await launchApp(dir,[],{keepBootState:true,fixtureLocale:false});
    try{
      await sleep(5000);
      const samples=[];
      for(let i=0;i<11;i++){
        const sample=await app.evaluate(({app})=>{
          const m=app.getAppMetrics();
          return {v:app.getVersion(),n:m.length,rss:m.reduce((s,p)=>s+p.memory.workingSetSize,0)/1024,
            privateMiB:m.reduce((s,p)=>s+p.memory.privateBytes,0)/1024,
            cpu:m.reduce((s,p)=>s+p.cpu.percentCPUUsage,0)};
        });
        if(i)samples.push(sample);
        await sleep(1000);
      }
      console.log(executable,Object.fromEntries(['rss','privateMiB','cpu'].map(k=>[k,samples.reduce((s,p)=>s+p[k],0)/samples.length])),samples[0]);
    }finally{await app.close();fs.rmSync(dir,{recursive:true,force:true,maxRetries:3});}
  }
})().catch(e=>{console.error(e);process.exitCode=1;});
