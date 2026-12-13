// Run in the desktop directory. Uses a fresh profile with LAN discovery disabled.
const {tmpUserDataDir,launchApp}=require('../tests/e2e/helpers');
const {setTimeout:wait}=require('node:timers/promises');
const fs=require('node:fs');
(async()=>{
 const dir=tmpUserDataDir('desktop-metrics');
 const start=performance.now();
 const {app,page}=await launchApp(dir,[],{keepBootState:true});
 try{
  await page.waitForSelector('#btn-nav-settings');
  console.log('Source launch to navigation (ms)',Math.round(performance.now()-start));
  console.log(await page.evaluate(()=>{
   const rows=Array.from({length:10000},(_,i)=>({id:'bench'+i,name:'File '+i,peerId:'localsend:bench',direction:'incoming',status:'received',startedAt:Date.now()-i}));
   window.orbitAPI.dbSetSetting('locallink.transfers',rows);
   const samples=[];
   for(let i=0;i<100;i++){
    const start=performance.now();
    const result=window.orbitAPI.sendSync('locallink-list-transfers',{offset:i*100,limit:100});
    if(result.length!==100)throw Error('Incomplete page');
    samples.push(performance.now()-start);
   }
   samples.sort((a,b)=>a-b);
   return {rows:rows.length,pageSize:100,pageP50ms:samples[49],pageP95ms:samples[94]};
  }));
  await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].hide());
  await wait(2500);
  const samples=[];
  for(let i=0;i<=Number(process.argv[2]||30);i++){
   const metrics=await app.evaluate(({app})=>app.getAppMetrics().reduce((m,p)=>({
    cpu:m.cpu+p.cpu.percentCPUUsage,privateMiB:m.privateMiB+(p.memory.privateBytes||0)/1024
   }),{cpu:0,privateMiB:0}));
   if(i)samples.push(metrics);
   await wait(1000);
  }
  console.log({hiddenSamples:samples.length,first:samples[0],last:samples.at(-1),meanCPU:samples.reduce((n,m)=>n+m.cpu,0)/samples.length});
 }finally{await app.close();fs.rmSync(dir,{recursive:true,force:true,maxRetries:3});}
})().catch(e=>{console.error(e);process.exitCode=1;});
