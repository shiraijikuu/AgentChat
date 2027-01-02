import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const root = path.resolve(import.meta.dirname, '..');
const build = path.join(root, 'build');
const [appDir, output] = process.argv.slice(2).map(p => path.resolve(p));
if (!appDir || !output || !fs.statSync(appDir).isDirectory() || !fs.existsSync(path.join(appDir, 'AgentChat.exe'))) {
  throw Error('Usage: node scripts/safe-pack.mjs <win-unpacked> <setup-output.exe>');
}
if (fs.existsSync(output)) throw Error('Refusing to overwrite a prior setup artifact: ' + output);
const cacheRoot = process.env.ELECTRON_BUILDER_CACHE || path.join(process.env.LOCALAPPDATA, 'electron-builder', 'Cache');
const nsisCache = path.join(cacheRoot, 'nsis');
const makensis = process.env.AGENT_CHAT_MAKENSIS || fs.readdirSync(nsisCache)
  .filter(n => /^nsis-[\d.]+$/.test(n))
  .sort().reverse()
  .map(n => path.join(nsisCache, n, 'makensis.exe'))
  .find(p => fs.existsSync(p));
if (!makensis) throw Error('makensis not found; set AGENT_CHAT_MAKENSIS.');
function run(cmd, args) {
  const ret = spawnSync(cmd, args, { stdio: 'inherit', windowsHide: true });
  if (ret.status !== 0) throw Error(cmd + ' failed: ' + (ret.error || ret.status));
}
const stage = fs.mkdtempSync(path.join(os.tmpdir(), 'ac-safe-pack-'));
const payload = path.join(stage, 'payload');
function copyTree(src, dst) {
  fs.mkdirSync(dst, { recursive: true });
  for (const entry of fs.readdirSync(src, {withFileTypes: true})) {
    if (entry.name.toLowerCase() === '.agentchat-owned.json' || entry.name.toLowerCase() === 'agentchat-uninstall.exe') throw Error('Unexpected ownership file in builder output: ' + entry.name);
    const p = path.join(src,entry.name), d = path.join(dst,entry.name);
    if (fs.lstatSync(p).isSymbolicLink()) throw Error('Link in builder output: ' + p);
    if (entry.isDirectory()) copyTree(p,d);
    else if (entry.isFile()) fs.copyFileSync(p,d,fs.constants.COPYFILE_EXCL);
    else throw Error('Unexpected non-file entry: '+p);
  }
}
if (fs.lstatSync(appDir).isSymbolicLink()) throw Error('Unexpected linked source path');
copyTree(appDir, payload);
const helper = path.join(build, 'safe-files.ps1');
const manifest = path.join(payload,'.agentchat-owned.json');
const ps = path.join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
function generateManifest() {
 run(ps,['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',helper,'-Mode','Manifest','-Target',payload,'-Payload',payload]);
}
generateManifest();
run(makensis,['/V2','/WX','/DOUTPUT_FILE='+path.join(payload,'AgentChat-uninstall.exe'),'/DHELPER_FILE='+helper,'/DMANIFEST_FILE='+manifest,path.join(build,'safe-uninstall.nsi')]);
generateManifest();
run(makensis,['/V2','/WX','/DOUTPUT_FILE='+output,'/DHELPER_FILE='+helper,'/DPAYLOAD_DIR='+payload,path.join(build,'safe-setup.nsi')]);
console.log('Safe setup generated at ' + output + '; staging retained at ' + stage);
