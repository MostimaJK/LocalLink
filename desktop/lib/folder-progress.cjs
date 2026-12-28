'use strict';
// One progress stream per initiator and link. The peer owns its clock and labels.
function mirror(emit) {
 const active=new Map();
 function finish(peer,id,run,status){
  const key=peer+'/'+id, job=active.get(key);
  if(!job||job.run!==run)return;
  clearTimeout(job.timeout);
  active.delete(key);
  const {timeout,...event}=job;
  if(status==='completed'){event.bytes=event.bytesTotal;event.done=event.total}
  emit({...event,status});
 }
 function update(peer,item,task,name,direction,offset){
  if(!task)return;
  const {run,done,total,completed,bytesTotal,size}=task;
  if(typeof run!=='string'||!/^[a-f0-9-]{36}$/.test(run)||
     ![done,total,completed,bytesTotal,size,offset].every(v=>Number.isSafeInteger(v)&&v>=0)||
     done>=total||total>200000||completed+size>bytesTotal||typeof name!=='string'||name.length>512)return;
  const key=peer+'/'+item.id,prev=active.get(key),now=Date.now();
  if(prev&&prev.run!==run)finish(peer,item.id,prev.run,'failed');
  const job=prev?.run===run?prev:{peerId:peer,id:item.id,folder:item.name,started:now,remote:true,run};
  if(offset&&now-job.tick<120)return;
  clearTimeout(job.timeout);
  Object.assign(job,{done,total,bytesTotal,bytes:completed+Math.min(offset,size),direction,name,tick:now});
  active.set(key,job);
  job.timeout=setTimeout(()=>finish(peer,item.id,run,'unconfirmed'),120000);
  job.timeout.unref();
  const {timeout,...event}=job;
  emit(event);
 }
 return {update,finish};
}
module.exports={mirror};
