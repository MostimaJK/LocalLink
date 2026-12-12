const path = require('node:path');
const fs = require('node:fs');
const { spawnSync } = require('node:child_process');
const cwd = path.resolve(__dirname, '../../native/transfer-node');
const cargo = process.platform === 'win32' ? path.join(require('node:os').homedir(), '.cargo/bin/cargo.exe') : 'cargo';
const build = spawnSync(fs.existsSync(cargo) ? cargo : 'cargo', ['build','--locked','--release'], {cwd,stdio:'inherit',env:{...process.env,CARGO_TARGET_DIR:path.join(cwd,'target')}});
if (build.error) throw build.error;
if (build.status !== 0) process.exit(build.status || 1);
const lib = {win32:'locallink_transfer_node.dll',darwin:'liblocallink_transfer_node.dylib',linux:'liblocallink_transfer_node.so'}[process.platform];
const target = path.join(__dirname,'../lib',`transfer-${process.platform}-${process.arch}.node`);
const source = path.join(cwd,'target/release',lib);
// An active preview can hold the binding open on Windows. Never overwrite
// an identical library, but still fail if a different build cannot be copied.
if (!fs.existsSync(target) || !fs.readFileSync(source).equals(fs.readFileSync(target))) {
  fs.copyFileSync(source,target);
}
if (!require(target).DigestJob) throw Error('Invalid native binding');
console.log(target,fs.statSync(target).size,'bytes');
