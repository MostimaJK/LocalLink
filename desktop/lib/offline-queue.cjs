'use strict';
const fs=require('node:fs/promises'),path=require('node:path');
const {randomUUID}=require('node:crypto');
const {statIdentity}=require('./transfer-staging');
const key='locallink.outbox.v1';

module.exports=function offlineQueue(db,online,send,notify){
 const jobs=db.getSetting(key,[]),active=new Set();
 const save=()=>{db.setSetting(key,jobs);notify();};
 for(const job of jobs)if(job.state==='sending')job.state='paused';
 async function add(peerId,sources,names){
  if(!/^localsend:[0-9a-f]{64}$/.test(peerId)||!sources.length||sources.length>10000)throw Error('Invalid offline selection');
  const files=[];
  for(const file of sources){
   const stat=await fs.lstat(file,{bigint:true}),identity=statIdentity(stat,true);
   if(!identity)throw Error('File changed');
   files.push({path:file,name:names.get(file)||path.basename(file),identity,size:Number(stat.size)});
  }
  if(jobs.length>=100)throw Error('Queue full');
  jobs.push({id:randomUUID(),peerId,files,state:'waiting',time:Date.now()});
  save();
 }
 function hold(tasks){
  const files=tasks.map(t=>({name:t.name,path:t.path,identity:t.diskIdentity,size:t.size,retryId:t.id}));
  jobs.push({id:randomUUID(),peerId:tasks[0].peerId,state:'paused',files,time:Date.now()});
  save();
 }
 const limit=()=>[1,2,3,4].includes(db.getSetting(key+'.limit',2))?db.getSetting(key+'.limit',2):2;
 function control(id,action){
  if(action==='limit'&&[1,2,3,4].includes(id)){db.setSetting(key+'.limit',id);return true;}
  const batch=id==='all';
  for(const job of [...jobs]){
   if((!batch&&id!==job.id)||job.state==='sending')continue;
   if(action==='cancel')jobs.splice(jobs.indexOf(job),1);
   if(action==='pause'&&job.state==='waiting')job.state='paused';
   if(action==='resume'&&job.state==='paused')job.state='waiting';
  }
  save();return true;
 }
 async function dispatch(job){
  active.add(job.peerId);job.state='sending';
  try{
   save();
   const result=await send(job);
   if(result.ok||result.cancelled)jobs.splice(jobs.indexOf(job),1);
   else if(result.remaining?.some(f=>f.retryId))jobs.splice(jobs.indexOf(job),1);
   else{job.state='paused';job.error=result.error||'Transfer interrupted';}
  }catch(error){job.state='paused';job.error=error.message;}
  finally{active.delete(job.peerId);save();}
 }
 function tick(){
  if(!jobs.length)return;
  const max=limit();
  for(const job of jobs){
   if(active.size>=max)break;
   if(job.state==='waiting'&&!active.has(job.peerId)&&online(job.peerId))void dispatch(job);
  }
 }
 function count(){return jobs.filter(j=>j.state!=='sending').length;}
 function list(){return jobs.map(({files,...job})=>({...job,name:files[0].name,count:files.length,size:files.reduce((s,f)=>s+f.size,0)}));}
 return {add,hold,tick,list,control,limit,count};
};
