'use strict';
const {execFile}=require('node:child_process');
const fs=require('node:fs/promises'),path=require('node:path');
const {randomUUID}=require('node:crypto');
// Only fixed PowerShell source is executed. The private temporary path is passed as data.
const program=String.raw`
$ErrorActionPreference='Stop'
[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$null=[Windows.Media.Ocr.OcrEngine,Windows.Foundation,ContentType=WindowsRuntime]
$null=[Windows.Storage.StorageFile,Windows.Storage,ContentType=WindowsRuntime]
$null=[Windows.Graphics.Imaging.BitmapDecoder,Windows.Graphics.Imaging,ContentType=WindowsRuntime]
$asTask=[System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.IsGenericMethod -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -like 'IAsyncOperation?1' } | Select-Object -First 1
function Resolve-OcrOperation($operation,[type]$type){
  $asTask.MakeGenericMethod($type).Invoke($null,@($operation)).GetAwaiter().GetResult()
}
$file=Resolve-OcrOperation ([Windows.Storage.StorageFile]::GetFileFromPathAsync($env:LL_IMAGE)) ([Windows.Storage.StorageFile])
$stream=Resolve-OcrOperation ($file.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])
$decoder=Resolve-OcrOperation ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
$bitmap=Resolve-OcrOperation ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
$lang=[Windows.Media.Ocr.OcrEngine]::AvailableRecognizerLanguages | Where-Object { $_.LanguageTag -like 'zh-*' } | Select-Object -First 1
if($lang){$engine=[Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage($lang)}
else{$engine=[Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()}
if(!$engine){throw 'Install a Windows OCR language'}
$result=Resolve-OcrOperation ($engine.RecognizeAsync($bitmap)) ([Windows.Media.Ocr.OcrResult])
foreach($line in $result.Lines){[Console]::WriteLine($line.Text)}
$bitmap.Dispose()
$stream.Dispose()
`;
module.exports=async function recognize(file,root){
  if(process.platform!=='win32')throw Error('Windows OCR unavailable');
  const temp=path.join(root,randomUUID()+'.png');
  try{
    await require('sharp')(file,{limitInputPixels:80000000}).rotate().resize(3600,3600,{fit:'inside',withoutEnlargement:true}).png().toFile(temp);
    const exe=path.join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
    return await new Promise((resolve,reject)=>execFile(exe,['-NoLogo','-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(program,'utf16le').toString('base64')],
      {windowsHide:true,timeout:30000,maxBuffer:2097152,env:{...process.env,LL_IMAGE:temp}},(err,text,stderr)=>{
        if(err)return reject(Error('Windows OCR unavailable: '+stderr.slice(0,200)));
        resolve(text.trim().replace(/(\p{Script=Han}) +(?=\p{Script=Han})/gu,'$1'));
      }));
  }finally{await fs.unlink(temp).catch(()=>{})}
};
