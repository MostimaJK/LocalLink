const {build,Platform}=require('electron-builder');
const path=require('path'),fs=require('fs');
// Optional checksum-verified local toolsets, prepared by prepare-windows-tools.ps1.
for(const [key,relative] of Object.entries({ELECTRON_BUILDER_NSIS_DIR:'nsis-bundle',ELECTRON_BUILDER_NSIS_RESOURCES_DIR:'nsis-bundle',ELECTRON_BUILDER_7ZIP_PATH:'7zip/bin/7za.exe'})){
 const local=path.resolve('dist/build-tools',relative);if(!process.env[key]&&fs.existsSync(local))process.env[key]=local;
}
// Pass quoted NSIS directives directly to the compiler. The bundle's .cmd
// trampoline can change embedded quotes when invoked through cross-spawn.
async function prepareCompiler(){
 if(process.platform!=='win32')return;
 const {getMakeNsisPath}=require('app-builder-lib/out/toolsets/windows');
 const compiler=await getMakeNsisPath('1.2.1');
 if(!compiler.path.endsWith('.cmd'))return;
 const bundle=path.dirname(compiler.path);
 const dir=path.join(bundle,'windows');
 fs.accessSync(path.join(dir,'Bin','makensis.exe'));
 fs.copyFileSync(path.join(bundle,'elevate.exe'),path.join(dir,'elevate.exe'));
 process.env.ELECTRON_BUILDER_NSIS_DIR=dir;
 process.env.ELECTRON_BUILDER_NSIS_RESOURCES_DIR ||= bundle;
}
const version=process.argv.slice(2).find(arg=>!arg.startsWith('--'));
const portable=process.argv.includes('--portable');
const both=process.argv.includes('--both');
const verification=process.argv.includes('--verification');
const output=process.env.LOCALLINK_BUILD_OUTPUT || (both?'dist/windows':verification?'dist/verification':portable?'dist/portable':'dist/installer');
const config={electronDist:path.dirname(require('electron')),npmRebuild:false,win:{signExecutable:false},directories:{output},nsis:{artifactName:'LocalLink-Setup-${version}.exe',deleteAppDataOnUninstall:false,runAfterFinish:false}};
// Opt in only with an explicitly selected LocalLink certificate in the Windows store.
const thumbprint=process.env.LOCALLINK_SIGNING_THUMBPRINT?.replace(/\s/g,'').toUpperCase();
if(thumbprint){
 if(!/^[0-9A-F]{40}$/.test(thumbprint))throw Error('Invalid LocalLink certificate thumbprint');
 config.forceCodeSigning=true;
 config.win={signExecutable:true,signtoolOptions:{certificateSha1:thumbprint,signingHashAlgorithms:['sha256']}};
}
if(portable||both)config.portable={artifactName:process.env.LOCALLINK_PORTABLE_NAME||'LocalLink-${version}-Portable.exe',useZip:false};
if(verification){
 config.appId='dev.locallink.install-verification';config.productName='LocalLink Verification';
 config.extraMetadata={version:version||'1.0.0'};
 config.nsis={...config.nsis,createDesktopShortcut:false,createStartMenuShortcut:false,uninstallDisplayName:'LocalLink Verification'};
}
const targets=both?['nsis','portable']:[portable?'portable':'nsis'];
prepareCompiler().then(()=>build({targets:Platform.WINDOWS.createTarget(targets),publish:'never',config}))
 .catch(error=>{console.error(error);process.exit(1);});
