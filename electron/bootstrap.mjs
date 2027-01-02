/* Normal desktop startup remains the exact original main module. Fixed
 * maintenance never imports it, requests its single-instance lock, or
 * creates a window, tray, updater, server or provider. */
import {app,BrowserWindow} from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {classifyMaintenance,packagedMaintenanceAvailable} from './maintenance-args.mjs';

const choice=classifyMaintenance(process.argv.slice(1));
if(choice.kind==='ordinary'){
 // The actual packaged bootstrap is the capability origin, never a client request.
 globalThis.__AGENTCHAT_INSTALLED_WAKE_CAPABILITY__=()=>packagedMaintenanceAvailable({isPackaged:app.isPackaged,appPath:app.getAppPath(),exe:process.execPath,electronVersion:process.versions.electron,platform:process.platform});
 await import('./main.mjs');
}else{
 const failure=(code,message)=>({ok:false,code,message,executed:false});
 let result,observations=[];
 // Do not consult the normal application userData path. The caller creates
 // a fresh owned scratch in TEMP and supplies native isolation switches.
 try{
  if(choice.kind!=='maintenance'||!app.isPackaged||process.platform!=='win32'||app.isReady())
   throw Object.assign(Error('Fixed maintenance request or early runtime is invalid.'),{code:'MAINTENANCE_USAGE'});
  if(!path.isAbsolute(choice.scratch)||!/^agentchat-maintenance-[A-Za-z0-9_-]{1,100}$/.test(path.basename(choice.scratch)))throw Error('scratch name');
  const fsInfo=fs.lstatSync(choice.scratch);
  const scratch=fs.realpathSync(choice.scratch),temp=fs.realpathSync(os.tmpdir());
  const eq=(a,b)=>a.toLowerCase()===b.toLowerCase();
  if(!fsInfo.isDirectory()||fsInfo.isSymbolicLink()||!eq(path.dirname(scratch),temp)||
     !app.commandLine.hasSwitch('disable-gpu')||!app.commandLine.hasSwitch('disable-background-networking')||
     !eq(path.resolve(app.commandLine.getSwitchValue('user-data-dir')),scratch))throw Error('scratch scope');
  app.disableHardwareAcceleration();
  app.setPath('userData',scratch);
  app.setPath('sessionData',scratch);
  app.setAppLogsPath(scratch);
  // This is an observed check, not a promise about arbitrary Electron internals.
  const observe=()=>{
   const windows=BrowserWindow.getAllWindows().length;
   const types=app.getAppMetrics().map(m=>m.type);
   observations.push({windows,types});
   if(windows||types.some(t=>/GPU|Renderer/i.test(t)))throw Object.assign(Error('Unexpected graphics or ordinary window process.'),{code:'MAINTENANCE_NOT_ISOLATED'});
  };
  observe();
  const {runInstalledWakeMaintenance}=await import('../src/hook-profile-installed.mjs');
  result=await runInstalledWakeMaintenance(choice.args,{appPath:app.getAppPath(),guard:observe});
  observe();
 }catch(e){
  result=failure(e.code||'MAINTENANCE_NOT_ISOLATED',e.code?e.message:'Fixed maintenance scratch or runtime isolation could not be verified.');
 }
 const output={...result,maintenanceBootstrap:1,observed:observations};
 let code=output.ok?0:1;
 try{await new Promise((resolve,reject)=>process.stdout.write(JSON.stringify(output)+'\n',e=>e?reject(e):resolve()))}
 catch{code=1}
 app.exit(code);
}
