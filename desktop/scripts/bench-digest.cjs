const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const root=fs.mkdtempSync(path.join(os.tmpdir(),'ll-bench-'));
const file=path.join(root,'sample');
(async()=>{
try {
 const chunk=Buffer.alloc(1024*1024,123);
 for(let i=0;i<128;i++)fs.appendFileSync(file,chunk);
 for(let round=0;round<6;round++){
  for(const mode of (round%2?['1','0']:['0','1'])){
   process.env.LOCALLINK_NATIVE_TRANSFER=mode;
   delete require.cache[require.resolve('../lib/file-digest.cjs')];
   const {fileDigest,engine}=require('../lib/file-digest.cjs');
   if(mode==='1'&&engine!=='rust')throw Error('Build native binding first');
   const cpu=process.cpuUsage(),start=performance.now();
   const digest=await fileDigest(file);
   const used=process.cpuUsage(cpu);
   console.log(round,engine,Math.round(performance.now()-start),Math.round((used.user+used.system)/1000),digest.slice(0,8));
  }
 }
} finally {fs.rmSync(root,{recursive:true});}
})().catch(e=>{console.error(e);process.exitCode=1;});
