/* Fixed, local installed maintenance entry. No main-process import, provider
 * boot, GUI, server startup, arbitrary code evaluation or HTTP writer. */
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {PROFILE_SCHEMA,readHookProfileInput,planHookProfile,applyHookProfile} from './hook-profile.mjs';
const ENTRY=1;
const fail=(code,message)=>{throw Object.assign(Error(message),{code})};
const sha=b=>crypto.createHash('sha256').update(b).digest('hex');
const real=p=>fs.realpathSync(p);
const samePath=(a,b)=>process.platform==='win32'?a.toLowerCase()===b.toLowerCase():a===b;
function installExecutable(appPath){
 try{
  const exe=real(process.execPath),entry=real(fileURLToPath(import.meta.url));
  const expected=path.join(path.dirname(exe),'resources','app.asar.unpacked','src','hook-profile-installed.mjs');
  if(process.platform!=='win32'||!process.versions.electron||path.basename(exe).toLowerCase()!=='agentchat.exe')throw Error('not installed runtime');
  if(appPath===undefined){
   if(process.env.ELECTRON_RUN_AS_NODE!=='1'||!samePath(entry,expected))throw Error('not fixed node entry');
   return{exe,executor:'electron-run-as-node'};
  }
  const asar=path.join(path.dirname(exe),'resources','app.asar');
  const inAsar=path.join(asar,'src','hook-profile-installed.mjs');
  if(process.env.ELECTRON_RUN_AS_NODE==='1'||!samePath(real(appPath),real(asar))||
     (!samePath(entry,expected)&&!samePath(entry,inAsar)))throw Error('not fixed packaged entry');
  return{exe,executor:'electron-packaged-maintenance'};
 }catch{fail('INSTALLED_ENTRY_UNAVAILABLE','Use the fixed local AgentChat installed maintenance launcher, not a source or arbitrary runtime.')}
}
function readRuntime(dir){
 const file=path.join(dir,'_runtime.json');
 const st=fs.lstatSync(file);
 if(!st.isFile()||st.isSymbolicLink()||st.size>65536)throw Error('invalid runtime file');
 const data=fs.readFileSync(file);if(data.length>65536)throw Error('runtime too large');
 return{rt:JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(data)),revision:sha(data)};
}
function healthAt(port){
 return new Promise((resolve,reject)=>{
  const req=http.get({hostname:'127.0.0.1',port,path:'/api/health',agent:false,headers:{accept:'application/json'}},res=>{
   if(res.statusCode!==200){res.resume();return reject(Error('health status'))}
   let bytes=0;const chunks=[];
   res.on('data',chunk=>{bytes+=chunk.length;if(bytes>65536){res.destroy();reject(Error('health too large'))}else chunks.push(chunk)});
   res.on('error',reject);res.on('end',()=>{try{resolve(JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks))))}catch(e){reject(e)}});
  });
  req.setTimeout(1800,()=>req.destroy(Error('health timeout')));req.on('error',reject);
 });
}
async function resolveRoute(dataDir,instanceId,exe,requireDefault=false){
 let dir,read;
 try{
  if(typeof dataDir!=='string'||!path.isAbsolute(dataDir)||!fs.statSync(dataDir).isDirectory()||! /^[a-f0-9]{8}$/.test(instanceId))throw Error('invalid scope');
  dir=real(dataDir);read=readRuntime(dir);
  const r=read.rt;
  if(r?.app!=='agent-chat'||r.electron!==true||r.instanceId!==instanceId||r.host!=='127.0.0.1'||
     !Number.isSafeInteger(r.pid)||r.pid<1||!Number.isInteger(r.port)||r.port<1||r.port>65535||
     !samePath(real(r.dir),dir)||!samePath(real(r.nodePath),exe))throw Error('wrong runtime');
 }catch{fail('INSTALLED_ROUTE_MISMATCH','The selected data directory, instance or installed executable does not match its local runtime record.')}
 let h;
 try{h=await healthAt(read.rt.port)}catch{fail('INSTALLED_ROUTE_UNAVAILABLE','The selected AC service is not available at its own verified loopback address; no service was started.')}
 try{
  const r=read.rt;
  if(h?.ok!==true||h.app!=='agent-chat'||h.instanceId!==instanceId||h.pid!==r.pid||h.port!==r.port||
     h.host!=='127.0.0.1'||!samePath(real(h.dir),dir)||readRuntime(dir).revision!==read.revision||(requireDefault&&h.capabilities?.installedWakeMaintenance!==1))throw Error('changed');
 }catch{fail('INSTALLED_ROUTE_MISMATCH','Selected live AC health or runtime scope changed; refresh the confirmed instance.')}
 return{dir,instanceId,pid:read.rt.pid,port:read.rt.port,revision:read.revision,exe,requireDefault};
}
function parse(argv){
 const [op,...rest]=argv;
 if(!['probe','plan','apply'].includes(op)||rest.length%2)fail('USAGE','Use probe, plan, or apply with the fixed launcher.');
 const opts={};
 for(let i=0;i<rest.length;i+=2){
  const k=rest[i],v=rest[i+1];
  if(!['--data-dir','--instance-id','--profile','--approve'].includes(k)||Object.hasOwn(opts,k)||typeof v!=='string'||!v||v.length>8192||/[\0\r\n]/.test(v))fail('USAGE','Invalid or duplicated fixed argument.');
  opts[k]=v;
 }
 if(op==='probe'&&rest.length===0)return{op};
 if(op==='probe'||!opts['--data-dir']||!opts['--instance-id']||!opts['--profile']||!path.isAbsolute(opts['--profile'])||
    (op==='plan'&&Object.hasOwn(opts,'--approve')))
  fail('USAGE','Plan/apply need the confirmed data directory, live instance ID and absolute profile path.');
 if(op==='apply'&&!/^[a-f0-9]{64}$/.test(opts['--approve']||''))fail('OWNER_CONFIRMATION_REQUIRED','Apply requires the precise installed plan digest confirmed by the owner.');
 return{op,dataDir:opts['--data-dir'],instanceId:opts['--instance-id'],profileFile:opts['--profile'],approval:opts['--approve']};
}
function seal(route,plan){return sha(JSON.stringify(['agentchat-installed-wake-profile',ENTRY,route.exe,route.dir,route.instanceId,route.pid,route.port,route.revision,route.requireDefault,plan.digest]))}
function receipt(route,result,digest){return{...result,digest,installedEntry:ENTRY,instanceId:route.instanceId,port:route.port,verifiedLocalRoute:true}};
export async function runInstalledWakeMaintenance(argv,{appPath,guard=()=>{}}={}){
 try{
  const {exe,executor}=installExecutable(appPath);
  const args=parse(argv);
  if(args.op==='probe')return{ok:true,state:'available',installedEntry:ENTRY,profileSchema:PROFILE_SCHEMA,executor,operations:['plan','apply'],executed:false};
  const requireDefault=executor==='electron-packaged-maintenance';
  const route=await resolveRoute(args.dataDir,args.instanceId,exe,requireDefault);
  guard();
  const input=readHookProfileInput(args.profileFile),plan=planHookProfile(route.dir,input),digest=seal(route,plan);
  if(args.op==='plan')return receipt(route,plan,digest);
  if(digest!==args.approval)fail('PLAN_CHANGED','The installed instance, exact profile or current hook revision differs from the approved plan.');
  const refreshed=await resolveRoute(args.dataDir,args.instanceId,exe,requireDefault);
  if(seal(refreshed,plan)!==digest)fail('PLAN_CHANGED','The selected running AC instance changed before saving.');
  guard();
  // Existing trusted local maintenance path owns identity/revision verification,
  // single-agent atomic merge and readback; only its current exact digest is passed.
  return receipt(refreshed,applyHookProfile(route.dir,input,plan.digest),digest);
 }catch(e){return{ok:false,code:e.code||'INSTALLED_MAINTENANCE_FAILED',message:e.code?e.message:'Local installed maintenance failed.',executed:false}}
}
if(process.argv[1]&&samePath(path.resolve(process.argv[1]),fileURLToPath(import.meta.url))){
 const result=await runInstalledWakeMaintenance(process.argv.slice(2));
 if(!result.ok)process.exitCode=1;
 console.log(JSON.stringify(result));
}
