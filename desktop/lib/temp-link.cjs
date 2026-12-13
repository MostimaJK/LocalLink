'use strict';
const {randomBytes,randomInt}=require('node:crypto');
const fs=require('node:fs/promises'),path=require('node:path');
const {pipeline}=require('node:stream/promises');
const {statIdentity}=require('./transfer-staging');
const {shareSecurity}=require('./browser-share');

module.exports=async function createLink({address,file,minutes,limit,pin,allowHttp,changed}){
 if(![5,15,60,1440].includes(minutes)||![1,3,10].includes(limit))throw Error('Invalid limits');
 const lifetime=minutes*60000,{tls,hostname}=await shareSecurity(address,allowHttp,lifetime);
 const identity=statIdentity(await fs.lstat(file,{bigint:true}),true);
 if(!identity)throw Error('Invalid file');
 const token='/'+randomBytes(24).toString('hex')+'/';
 const code=pin?String(randomInt(1000000)).padStart(6,'0'):'';
 const name=path.basename(file);
 let remaining=limit,failed=0,closed=false,host,timer;
 function stop(force=true){
  if(!closed){closed=true;clearTimeout(timer);server.close();changed?.();}
  if(force)server.closeAllConnections();
 }
 const server=require(tls?'node:https':'node:http').createServer({...tls,requestTimeout:15000},async(req,res)=>{
  res.setHeader('Cache-Control','no-store');
  res.setHeader('Referrer-Policy','no-referrer');
  res.setHeader('Content-Security-Policy',"default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'");
  res.setHeader('X-Content-Type-Options','nosniff');
  const end=status=>res.writeHead(status).end();
  try{
   if(closed||req.headers.host!==host||req.url!==token)return end(404);
   if(req.method==='GET'){
    const label=name.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
    const zh=/^zh/i.test(req.headers['accept-language']||'');
    return res.writeHead(200,{'Content-Type':'text/html;charset=utf-8'}).end(`<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><title>LocalLink</title>
    <style>:root{color-scheme:light dark;font:16px system-ui}body{display:grid;place-items:center;min-height:90vh}form{width:min(85vw,340px);text-align:center;overflow-wrap:anywhere}input,button{display:block;font:inherit;padding:14px;width:100%;box-sizing:border-box;border:1px solid #8885;border-radius:16px;margin:14px auto}button{background:#0069dc;color:white}</style>
    <form method="post"><h2>LocalLink</h2><p>${label}</p>${pin?'<input name="pin" inputmode="numeric" required pattern="[0-9]{6}" placeholder="'+(zh?'六位访问码':'6-digit PIN')+'">':''}<button>${zh?'下载文件':'Download'}</button></form>`);
   }
   if(req.method!=='POST'||(req.headers.origin&&req.headers.origin!==url.slice(0,-token.length)))return end(403);
   let body='';
   for await(const chunk of req){body+=chunk;if(body.length>100)return end(413);}
   if(pin&&new URLSearchParams(body).get('pin')!==code){
    res.writeHead(403).end('Invalid PIN');
    if(++failed>=5)stop(false);
    return;
   }
   const handle=await fs.open(file,'r');
   try{
    const stat=await handle.stat({bigint:true});
    if(closed||!remaining||Date.now()>=expires)return end(410);
    if(statIdentity(stat,true)!==identity)return end(409);
    remaining--;changed?.();
    res.writeHead(200,{'Content-Type':'application/octet-stream','Content-Length':String(stat.size),'Content-Disposition':"attachment; filename*=UTF-8''"+encodeURIComponent(name).replace(/['()*]/g,c=>'%'+c.charCodeAt(0).toString(16))});
    if(!remaining)stop(false);
    await pipeline(handle.createReadStream(),res);
   }finally{await handle.close();}
  }catch{if(!res.headersSent)end(500);else res.destroy();}
 });
 await new Promise((resolve,reject)=>server.once('error',reject).listen(0,address,resolve));
 host=hostname+':'+server.address().port;
 const url=(tls?'https':'http')+'://'+host+token,expires=Date.now()+lifetime;
 timer=setTimeout(()=>stop(false),lifetime);timer.unref();
 return {stop,state:()=>closed?null:{url,expires,remaining,code,name}};
};
