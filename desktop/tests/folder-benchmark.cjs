'use strict';
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {grant}=require('../lib/workspace.cjs');
const {scan}=require('../lib/folder-links.cjs');
(async()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'ll-bench-'));
 try{
  const folder=await grant(root),report=[];
  const chunk=Buffer.alloc(1024*1024,9);
  for(let i=0;i<128;i++)fs.appendFileSync(path.join(root,'video.mp4'),chunk);
  let n=0;
  for(const count of [100,1000,10000]){
   while(n<count){fs.writeFileSync(path.join(root,n+'.md'),'initial');n++}
   const cache=new Map();
   for(const phase of ['cold','warm','edit']){
    if(phase==='edit')fs.writeFileSync(path.join(root,'0.md'),'changed-'+n);
    const start=performance.now(),stats={};
    await scan(folder,()=>false,cache,()=>false,stats);
    report.push({count,phase,ms:Math.round(performance.now()-start),...stats,rssMiB:Math.round(process.memoryUsage().rss/1048576)});
   }
  }
  console.log(JSON.stringify(report,null,2));
 }finally{fs.rmSync(root,{recursive:true,force:true})}
})().catch(e=>{console.error(e);process.exitCode=1});
