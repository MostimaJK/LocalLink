const fs=require('node:fs/promises');
const path=require('node:path');
module.exports=async function summarize(paths){
 const seen=new Set();
 let bytes=0,count=0;
 const items=paths.map(()=>({count:0,bytes:0,directory:false}));
 const queue=paths.map((item,index)=>({file:path.resolve(typeof item==='string'?item:item.path),index,root:true}));
 async function visit({file,index,root}){
  const key=process.platform==='win32'?file.toLowerCase():file;
  if(seen.has(key))return;
  seen.add(key);
  const stat=await fs.lstat(file);
  if(stat.isSymbolicLink())throw Error('Symbolic links are not supported');
  if(root)items[index].directory=stat.isDirectory();
  if(stat.isDirectory()){
   for(const name of await fs.readdir(file))queue.push({file:path.join(file,name),index});
  }else if(stat.isFile()){
   count++;bytes+=stat.size;
   items[index].count++;items[index].bytes+=stat.size;
   if(!Number.isSafeInteger(bytes))throw Error('File selection too large');
  }else throw Error('Unsupported file');
 }
 while(queue.length)await Promise.all(queue.splice(-16).map(visit));
 return {count,bytes,items};
};
