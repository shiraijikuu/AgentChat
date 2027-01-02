import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import vm from 'node:vm';
import {fileURLToPath} from 'node:url';
const root=fileURLToPath(new URL('../',import.meta.url));
const scratch=path.join(os.tmpdir(),'agentchat-maintenance-test');
const native=['--user-data-dir='+scratch,'--disable-gpu','--disable-background-networking'];
const mod=await import('../electron/maintenance-args.mjs').catch(e=>e);
test('ordinary desktop entry stays ordinary, reserved maintenance handles valid, malformed, misplaced and duplicate markers fail closed',()=>{
 assert.equal(typeof mod.classifyMaintenance,'function');
 const c=mod.classifyMaintenance;
 assert.deepEqual(c([]),{kind:'ordinary'});
 assert.deepEqual(c(['--some-normal-switch']),{kind:'ordinary'});
 assert.deepEqual(c(['--agentchat-maintenance','probe',...native]),{kind:'maintenance',args:['probe'],scratch});
 for(const argv of [
  ['--AGENTCHAT-MAINTENANCE','probe',...native],
  ['--agentchat-maintenance=probe',...native],
  ['--agentchat-maintenance-wrong','probe',...native],
  ['--unknown','--agentchat-maintenance','probe',...native],
  ['--agentchat-maintenance','probe','--agentchat-maintenance',...native],
  ['--agentchat-maintenance','probe'],
  ['--agentchat-maintenance','probe','--disable-gpu','--disable-gpu'],
 ])assert.equal(c(argv).kind,'invalid',JSON.stringify(argv));
});
test('packaged main is the thin bootstrap; normal main imported only on ordinary branch',()=>{
 const pkg=JSON.parse(fs.readFileSync(path.join(root,'package.json'),'utf8'));
 assert.equal(pkg.main,'electron/bootstrap.mjs');
 const entry=fs.readFileSync(path.join(root,pkg.main),'utf8');
 assert.match(entry,/if\s*\(choice.kind==='ordinary'\)\s*\{[\s\S]*?await import\('\.\/main\.mjs'\)/);
 assert.ok(!entry.includes('requestSingleInstanceLock'));assert.ok(!entry.includes('new BrowserWindow'));assert.ok(!entry.includes('startServer'));
 assert.match(entry,/app\.disableHardwareAcceleration\(\)/);assert.match(entry,/app\.setPath\('userData'/);assert.match(entry,/app\.setPath\('sessionData'/);
 assert.match(entry,/app\.exit\(/);
});
test('installed onboarding default path is AgentChat.exe fixed maintenance switch, not a PS7 prerequisite',()=>{
 const ui=fs.readFileSync(path.join(root,'ui/index.html'),'utf8'),i=ui.indexOf('function buildGuidePreflight('),j=ui.indexOf('// 用 DOM 填充频道选项',i);const v={};vm.createContext(v);vm.runInContext(ui.slice(i,j),v);
 const guide=v.buildHowHttpGuide('http://127.0.0.1:7788','one');
 assert.match(guide,/installedWakeMaintenance/);assert.match(guide,/--agentchat-maintenance/);
 assert.match(guide,/--user-data-dir/);
 assert.match(guide,/--disable-gpu/);assert.match(guide,/--disable-background-networking/);
 assert.match(guide,/不需要 PowerShell 7/);
 assert.ok(guide.split('\n').filter(l=>l.includes('--agentchat-maintenance')).every(l=>l.startsWith('#')));
});

test('installed wake capability requires actual packaged context and all same-root bundled helpers; ordinary Node cannot advertise it',t=>{
 assert.equal(typeof mod.packagedMaintenanceAvailable,'function');
 assert.equal(typeof mod.readInstalledMaintenanceCapability,'function');
 const fixture=fs.mkdtempSync(path.join(os.tmpdir(),'ac-default-cap-'));t.after(()=>{const z=fs.realpathSync(fixture);assert.equal(path.dirname(z),fs.realpathSync(os.tmpdir()));assert.ok(path.basename(z).startsWith('ac-default-cap-'));fs.rmSync(z,{recursive:true,force:true})});
 const exe=path.join(fixture,'AgentChat.exe'),asar=path.join(fixture,'resources','app.asar'),helper=path.join(fixture,'resources','app.asar.unpacked','src');fs.mkdirSync(helper,{recursive:true});fs.writeFileSync(exe,'inert');fs.writeFileSync(asar,'inert');
 const context={isPackaged:true,appPath:asar,exe,electronVersion:'44.4.3',platform:'win32'};
 assert.equal(mod.packagedMaintenanceAvailable(context),false);
 for(const name of ['hook-profile.mjs','hook-profile-installed.mjs'])fs.writeFileSync(path.join(helper,name),'inert');
 assert.equal(mod.packagedMaintenanceAvailable(context),true);
 assert.equal(mod.packagedMaintenanceAvailable({...context,isPackaged:false}),false);
 assert.equal(mod.packagedMaintenanceAvailable({...context,appPath:exe}),false);
 fs.unlinkSync(path.join(helper,'hook-profile-installed.mjs'));assert.equal(mod.packagedMaintenanceAvailable(context),false);
 const old=globalThis.__AGENTCHAT_INSTALLED_WAKE_CAPABILITY__;globalThis.__AGENTCHAT_INSTALLED_WAKE_CAPABILITY__=()=>true;try{assert.equal(mod.readInstalledMaintenanceCapability(),false)}finally{if(old===undefined)delete globalThis.__AGENTCHAT_INSTALLED_WAKE_CAPABILITY__;else globalThis.__AGENTCHAT_INSTALLED_WAKE_CAPABILITY__=old}
 const source=fs.readFileSync(path.join(root,'src/server.mjs'),'utf8');assert.match(source,/readInstalledMaintenanceCapability\(\)\s*\?\s*\{installedWakeMaintenance:\s*1\}/);
});
