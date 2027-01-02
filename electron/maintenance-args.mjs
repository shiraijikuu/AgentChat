/* Reserved maintenance namespace; malformed requests never fall through to
 * the application. Native isolation switches are fixed and not forwarded. */
import fs from 'node:fs';
import path from 'node:path';

export function packagedMaintenanceAvailable({isPackaged,appPath,exe,electronVersion,platform}){
 try{
  if(isPackaged!==true||platform!=='win32'||!electronVersion||path.basename(exe).toLowerCase()!=='agentchat.exe')return false;
  const root=path.dirname(fs.realpathSync(exe)),asar=path.join(root,'resources','app.asar');
  if(fs.realpathSync(appPath).toLowerCase()!==fs.realpathSync(asar).toLowerCase())return false;
  for(const name of ['hook-profile.mjs','hook-profile-installed.mjs']){
   const file=path.join(root,'resources','app.asar.unpacked','src',name),st=fs.lstatSync(file);
   if(!st.isFile()||st.isSymbolicLink()||fs.realpathSync(file).toLowerCase()!==file.toLowerCase())return false;
  }
  return true;
 }catch{return false}
}
export function readInstalledMaintenanceCapability(){
 try{return Boolean(process.versions.electron&&globalThis.__AGENTCHAT_INSTALLED_WAKE_CAPABILITY__?.()===true)}catch{return false}
}
export function classifyMaintenance(argv){
 const markers=argv.map((a,i)=>typeof a==='string'&&a.toLowerCase().startsWith('--agentchat-maintenance')?i:-1).filter(i=>i>=0);
 if(!markers.length)return{kind:'ordinary'};
 const invalid={kind:'invalid'};
 if(markers.length!==1||markers[0]!==0||argv[0]!=='--agentchat-maintenance'||argv.length<5)return invalid;
 const tail=argv.slice(-3),prefix='--user-data-dir=';
 if(typeof tail[0]!=='string'||!tail[0].startsWith(prefix)||tail[1]!=='--disable-gpu'||tail[2]!=='--disable-background-networking')return invalid;
 const scratch=tail[0].slice(prefix.length),args=argv.slice(1,-3);
 if(!scratch||/[\0\r\n]/.test(scratch)||args.some(a=>typeof a!=='string'||a.startsWith('--user-data-dir')||a==='--disable-gpu'||a==='--disable-background-networking'))return invalid;
 return{kind:'maintenance',args,scratch};
}
