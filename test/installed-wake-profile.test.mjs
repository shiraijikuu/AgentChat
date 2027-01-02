import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import vm from 'node:vm';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

const root=fileURLToPath(new URL('../',import.meta.url));
test('installed package includes fixed maintenance entry, held helper and bundled guide/template',()=>{
 const y=fs.readFileSync(path.join(root,'electron-builder.yml'),'utf8');
 for(const f of ['src/hook-profile.mjs','src/hook-profile-installed.mjs','src/hook-profile-installed.ps1'])assert.ok(y.includes('  - '+f),f+' must be unpacked');
 assert.match(y,/from: docs\/agent-wake-profile\.md[\s\S]*?to: wake-profile\/agent-wake-profile\.md/);
 assert.match(y,/from: docs\/wake-profile\.example\.json[\s\S]*?to: wake-profile\/wake-profile\.example\.json/);
 for(const f of ['src/hook-profile-installed.mjs','src/hook-profile-installed.ps1'])assert.ok(fs.existsSync(path.join(root,f)));
});
test('noninstalled ordinary Node is not accepted as installed maintenance entry',()=>{
 const child=spawnSync(process.execPath,[path.join(root,'src/hook-profile-installed.mjs'),'probe'],{encoding:'utf8',windowsHide:true});
 assert.equal(child.status,1);
 assert.equal(JSON.parse(child.stdout).code,'INSTALLED_ENTRY_UNAVAILABLE');
});
test('installed guide gives optional trusted maintenance path and probe without executing it during ordinary onboarding',()=>{
 const ui=fs.readFileSync(path.join(root,'ui/index.html'),'utf8'),i=ui.indexOf('function buildGuidePreflight('),j=ui.indexOf('// 用 DOM 填充频道选项',i);const v={};vm.createContext(v);vm.runInContext(ui.slice(i,j),v);
 const guide=v.buildHowHttpGuide('http://127.0.0.1:7788','one');
 assert.match(guide,/hook-profile-installed\.ps1/);assert.match(guide,/只使用已核实的原 AgentChat\.exe/);
 assert.match(guide,/probe/);assert.match(guide,/旧版或探测失败/);assert.match(guide,/不绕过原 CLI 的授权/);
 assert.ok(guide.split('\n').filter(l=>/hook-profile-installed|\bprobe\b|\bapply\b/.test(l)).every(l=>l.startsWith('#')));
});
