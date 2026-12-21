'use strict';
const path=require('node:path');
const {execFile}=require('node:child_process');

// Pass filenames as data, never as PowerShell source. Publish CF_HDROP for Explorer.
const script=`
$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Windows.Forms
$files=New-Object System.Collections.Specialized.StringCollection
$reader=New-Object IO.StreamReader([Console]::OpenStandardInput(),[Text.Encoding]::UTF8)
foreach($file in (ConvertFrom-Json -InputObject $reader.ReadToEnd())){
  if(-not [IO.File]::Exists($file)){throw 'Missing file'}
  [void]$files.Add($file)
}
[Windows.Forms.Clipboard]::SetFileDropList($files)
`;
module.exports=files=>new Promise((resolve,reject)=>{
  const exe=path.join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
  const child=execFile(exe,['-NoProfile','-NonInteractive','-STA','-Command',script],
    {windowsHide:true,timeout:15000},err=>err?reject(Error('File copy failed')):resolve());
  child.stdin.on('error',reject);
  child.stdin.end(JSON.stringify(files));
});
