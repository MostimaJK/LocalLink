'use strict';
// Only user-selected destinations are scheduled. Completed snapshots are never overwritten.
const fs=require('node:fs/promises');
const path=require('node:path');
const DAY=86400000;
module.exports=function createBackup({db,request,tell,privatePath,now=Date.now}){
  let timer,task,stopped=false;
  const key='favorites.autoBackup';
  const status=()=>({...db.getSetting(key,{}),running:!!task});
  function arm(){
    clearTimeout(timer);
    const {days,checked=0,retry=0}=status();
    if(stopped||!days||task)return;
    const delay=Math.min(3600000,Math.max(500,retry?retry-now():checked+days*DAY-now()));
    timer=setTimeout(()=>void run().catch(()=>{}),delay);
    timer.unref();
  }
  async function configure(days,parent){
    if(task)throw Error('Backup in progress');
    if(![0,1,7].includes(days))throw Error('Invalid interval');
    const prev=db.getSetting(key,{});
    const base=parent&&await fs.realpath(parent);
    const dir=base?path.basename(base)==='LocalLink - Backups'?base:path.join(base,'LocalLink - Backups'):prev.dir;
    if(days&&(!dir||privatePath(dir)))throw Error('Choose a backup destination outside the library');
    if(days){
      await fs.mkdir(dir,{recursive:true,mode:0o700});
      if((await fs.lstat(dir)).isSymbolicLink()||path.relative(dir,await fs.realpath(dir)))throw Error('Invalid backup location');
      const protectedDirs=db.getSetting('favorites.backupDirs',[]);
      if(!protectedDirs.includes(dir))db.setSetting('favorites.backupDirs',[...protectedDirs,dir]);
    }
    db.setSetting(key,{...(dir===prev.dir?prev:{}),dir,days,retry:0,failed:false});
    arm();return status();
  }
  async function run(force=false){
    if(task)return task;
    const config=db.getSetting(key,{}),{dir,days,last,checked=0,retry=0}=config;
    if(!days||!dir)return;
    if(!force&&now()<(retry||checked+days*DAY)){arm();return}
    clearTimeout(timer);
    task=(async()=>{
      try{
        if(path.relative(dir,await fs.realpath(dir))||privatePath(dir))throw Error('Backup location unavailable');
        const revision=await request('revision');
        const valid=last&&await fs.stat(path.join(last,'favorites-v1.jsonl')).catch(()=>null);
        if(force||!valid||revision!==config.revision){
          const result=await request('exportLibrary',{dir});
          config.revision=revision;config.last=result.dest;config.completed=now();
        }
        db.setSetting(key,{...config,checked:now(),retry:0,failed:false});
      }catch(err){
        db.setSetting(key,{...config,failed:true,retry:now()+3600000});
        if(!config.failed)tell('backupError');
        throw err;
      }finally{task=null;arm();tell('backupChanged')}
    })();
    return task;
  }
  arm();
  return {status,run,configure,stop(){stopped=true;clearTimeout(timer)}};
};
