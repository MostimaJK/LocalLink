#!/usr/bin/env node
'use strict';
const path=require('node:path'),os=require('node:os');
const preview=process.argv[2]==='--favorites-preview';
if(preview)process.argv.splice(2,1);
const [cmd,first,second]=process.argv.slice(2);
const favoriteCommands={
 list:['list_favorites',{before:Number(second)||undefined}],
 search:['search_favorites',{query:second,before:Number(process.argv[5])||undefined}],
 read:['read_favorite',{uid:second,offset:Number(process.argv[5])||0}],
 add:['add_favorite',{text:second}],
 tags:['list_favorite_tags',{}],
 suggest:['suggest_favorite_tags',{uid:second,tags:process.argv[5]}]
};
const commands={
 devices:['list_send_devices',{}],
 search:['search_local_files',{query:first}],
 send:['send_local_file',{peerId:first,path:second&&path.resolve(second)}],
 find:['search_workspace',{peerId:first,query:second||''}],
 pull:['pull_workspace_file',{peerId:first,ticket:second}],
 inbox:['list_received_items',{}]
};
if(cmd==='favorites'&&Object.hasOwn(favoriteCommands,first))commands.favorites=favoriteCommands[first];
if(!Object.hasOwn(commands,cmd)||Object.entries(commands[cmd][1]).some(([k,v])=>v===undefined&&k!=='before')){
 console.error('llink devices | search QUERY | send PEER FILE | find PEER [QUERY] | pull PEER TICKET | inbox | favorites [list [BEFORE] | search QUERY [BEFORE] | read UID [OFFSET] | add TEXT | tags | suggest UID TAGS]');
 process.exit(cmd==='--help'?0:2);
}
const [name,args]=commands[cmd];
const base=process.env.APPDATA||(process.platform==='darwin'?path.join(os.homedir(),'Library/Application Support'):process.env.XDG_CONFIG_HOME||path.join(os.homedir(),'.config'));
const profile=preview?path.join(process.env.LOCALAPPDATA||base,'LocalLink','Preview-1.6'):path.join(base,'orbit-beta');
process.argv=[process.execPath,__filename,path.join(profile,'orbit.db'),'--cli',name,JSON.stringify(args)];
require('./desktop/lib/inbox-mcp.cjs');
