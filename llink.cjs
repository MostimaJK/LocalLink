#!/usr/bin/env node
'use strict';
const path=require('node:path'),os=require('node:os');
const [cmd,first,second]=process.argv.slice(2);
const commands={
 devices:['list_send_devices',{}],
 search:['search_local_files',{query:first}],
 send:['send_local_file',{peerId:first,path:second&&path.resolve(second)}],
 find:['search_workspace',{peerId:first,query:second||''}],
 pull:['pull_workspace_file',{peerId:first,ticket:second}],
 inbox:['list_received_items',{}]
};
if(!Object.hasOwn(commands,cmd)||Object.values(commands[cmd][1]).includes(undefined)){
 console.error('llink devices | search QUERY | send PEER FILE | find PEER [QUERY] | pull PEER TICKET | inbox');
 process.exit(cmd==='--help'?0:2);
}
const [name,args]=commands[cmd];
const base=process.env.APPDATA||(process.platform==='darwin'?path.join(os.homedir(),'Library/Application Support'):process.env.XDG_CONFIG_HOME||path.join(os.homedir(),'.config'));
process.argv=[process.execPath,__filename,path.join(base,'orbit-beta','orbit.db'),'--cli',name,JSON.stringify(args)];
require('./desktop/lib/inbox-mcp.cjs');
