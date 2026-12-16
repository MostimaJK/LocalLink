'use strict';
// Compare two Windows build output directories without launching either application.
const fs=require('node:fs'),path=require('node:path');
const asar=require('@electron/asar');
function scan(root) {
 const groups={};
 function walk(dir){
  for(const item of fs.readdirSync(dir,{withFileTypes:true})){
   const p=path.join(dir,item.name);
   if(item.isDirectory())walk(p);
   if(!item.isFile())continue;
   const name=path.relative(root,p).replaceAll('\\','/');
   const key=name.endsWith('-Portable.exe')?'Portable':name.startsWith('LocalLink-Setup-')&&name.endsWith('.exe')?'Setup':
     !name.startsWith('win-unpacked/')?null:
     name==='win-unpacked/LocalLink.exe'?'Electron executable':
     name==='win-unpacked/resources/app.asar'?'app.asar':
     name.includes('/resources/')?'Other application resources':'Other runtime files';
   if(key)groups[key]=(groups[key]||0)+fs.statSync(p).size;
  }
 }
 walk(root);
 groups.unpacked=Object.entries(groups).reduce((n,[k,v])=>n+(['Portable','Setup'].includes(k)?0:v),0);
 const archive=path.join(root,'win-unpacked/resources/app.asar');
 const modules={};
 for(const name of asar.listPackage(archive)){
  const file=name.slice(1),stat=asar.statFile(archive,file);
  if(!stat.size||stat.unpacked)continue;
  const group=file.split(/[\\/]/).slice(0,2).join('/');
  modules[group]=(modules[group]||0)+stat.size;
 }
 return {groups,modules};
}
const [before,after]=process.argv.slice(2).map(scan);
if(!before||!after)throw Error('Usage: node scripts/compare-size.cjs BEFORE AFTER');
for(const section of ['groups','modules']){
 const names=new Set([...Object.keys(before[section]),...Object.keys(after[section])]);
 const rows=[...names].map(name=>{
  const bytes=before[section][name]||0,result=after[section][name]||0;
  if(section==='groups'&&(!bytes||!result))throw Error('Incomplete builds: missing '+name);
  return {name,before:bytes,after:result,saved:bytes-result,percent:bytes?((bytes-result)*100/bytes).toFixed(2):'new'};
 }).filter(r=>section==='groups'||r.saved!==0);
 console.table(rows.sort((a,b)=>b.saved-a.saved));
}
