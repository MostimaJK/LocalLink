'use strict';
const fs = require('node:fs');
const path = require('node:path');
const {ignore} = require('./folder-transfer.cjs');

// Events are hints only. Always reconcile against the last shared hashes.
function createWatchers(run) {
 const jobs = new Map();
 function stop(key) {
  const job = jobs.get(key);
  if (!job) return;
  jobs.delete(key);
  clearTimeout(job.timer);
  job.watcher?.close();
 }
 function reconcile(peer, items) {
  const enabled = items.filter(i => i.state === 'linked' && i.auto && i.allowed && !i.paused);
  for (const [key, job] of jobs)
   if (job.peer === peer && !enabled.some(i => i.id === job.id && i.folder.id === job.folderId)) stop(key);
  for (const item of enabled) {
   const key = peer + '/' + item.id;
   if (jobs.has(key)) continue;
   const job = {peer, id:item.id, folderId:item.folder.id};
   const schedule = () => {
    clearTimeout(job.timer);
    job.timer = setTimeout(async () => {
     if (jobs.get(key) !== job) return;
     try { await run(peer,item.id); } catch { if(jobs.get(key)===job)stop(key); }
    }, 1400);
    job.timer.unref();
   };
   try {
    job.watcher = fs.watch(item.folder.root, {recursive:true,persistent:false}, (_,file) => {
     if (!file || !file.split(path.sep).some(part => ignore.test(part))) schedule();
    });
    jobs.set(key,job);
    job.watcher.on('error', () => stop(key));
   } catch { /* checkDue also reconciles missed events and unsupported filesystems */ }
  }
 }
 return {reconcile, close(){for (const key of jobs.keys()) stop(key)}};
}
module.exports = {createWatchers};
