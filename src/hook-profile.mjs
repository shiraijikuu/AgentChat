/* Local, opt-in configuration maintenance only. This module never runs a
 * proposed command, discovers executables, starts a server, or grants access
 * to another process. The user authorizes the exact plan outside this CLI.
 * Like direct local hooks.json editing, this is NOT a same-user sandbox. */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export const PROFILE_SCHEMA='agentchat-wake-profile/1';
const object=v=>v!==null&&typeof v==='object'&&!Array.isArray(v);
const exact=(v,keys)=>object(v)&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
const string=(v,max=4096)=>typeof v==='string'&&v.length>0&&v.length<=max&&!/[\0\r\n]/.test(v);
const hash=v=>crypto.createHash('sha256').update(v).digest('hex');
const validId=v=>typeof v==='string'&&/^ag_[a-f0-9]{8}$/.test(v);
const validName=v=>typeof v==='string'&&/^[A-Za-z0-9_-]{1,64}$/.test(v)&&
 !['wake','desktopnotify','all','everyone','here','__proto__','prototype','constructor'].includes(v.toLowerCase())&&
 !Object.hasOwn(Object.prototype,v);
const fail=(code,message)=>{throw Object.assign(Error(message),{code})};
const canonical=o=>object(o)?Object.fromEntries(Object.keys(o).sort().map(k=>[k,canonical(o[k])])):Array.isArray(o)?o.map(canonical):o;
const same=(a,b)=>JSON.stringify(canonical(a))===JSON.stringify(canonical(b));
const physical=p=>path.normalize(fs.realpathSync(p));
function sessionMode(session) {
 const notices={
  unknown:['SESSION_CAPABILITY_UNKNOWN','尚未验证 CLI 能否接续会话；保留手动接入。'],
  unsupported:['SESSION_RESUME_UNSUPPORTED','该 CLI 不支持精确接续；保留手动接入。'],
  'new-only':['SESSION_NEW_ONLY','仅能启动新会话，不能当作原会话自动唤醒。'],
  'desktop-only':['SESSION_DESKTOP_ONLY','仅在桌面客户端运行时可用；未实现关闭客户端后唤醒。'],
 };
 const entry=Object.hasOwn(notices,session?.mode)?notices[session.mode]:null;if(entry)fail(...entry);
 if(session?.mode!=='resume-exact')fail('PROFILE_INVALID','session.mode 必须明确为 resume-exact 或能力状态。');
}
function verifyContract(hook,meta) {
 if(!exact(meta,['schema','identityId','session','verification'])||meta.schema!==PROFILE_SCHEMA||!validId(meta.identityId))
  fail('PROFILE_INVALID','profile 版本或身份格式无效。');
 if(!string(hook.command)||!path.isAbsolute(hook.command)||!string(hook.cwd)||!path.isAbsolute(hook.cwd)||
   Object.hasOwn(hook,'run')||!Array.isArray(hook.args)||hook.args.length>128||
   hook.args.some(a=>typeof a!=='string'||a.length>8192||/[\0\r\n]/.test(a))||
   !Number.isSafeInteger(hook.cooldownSec)||hook.cooldownSec<0||hook.cooldownSec>86400)
  fail('PROFILE_INVALID','需要绝对路径、结构化 argv、cwd 和有效冷却时间；不接受 shell 命令。');
 if(process.platform==='win32'&&path.extname(hook.command).toLowerCase()!=='.exe')
  fail('PROFILE_INVALID','Windows 请直接使用原生 .exe 或经授权的解释器及结构化脚本参数，不使用 .cmd/.bat shell。');
 const s=meta.session;sessionMode(s);
 if(!exact(s,['mode','id','argumentIndex','prefix'])||!string(s.id,256)||s.id.startsWith('-')||
    typeof s.prefix!=='string'||s.prefix.length>128||/[\0\r\n]/.test(s.prefix)||
    !Number.isSafeInteger(s.argumentIndex)||s.argumentIndex<0||
    hook.args[s.argumentIndex]!==s.prefix+s.id||
    hook.args.filter(a=>a===s.prefix+s.id).length!==1||
    hook.args.some(a=>a==='--last'||a.startsWith('--last=')))
  fail('PROFILE_INVALID','argv 必须恰好包含这一个已核对的会话参数；禁止 --last 自动选择会话。');
 const v=meta.verification;
 if(!exact(v,['source','help','version','result'])||v.source!=='agent-reported'||!string(v.help,1000)||!string(v.version,128)||v.result!=='isolated-resume-observed')
  fail('PROFILE_TEST_REQUIRED','需先按官方帮助对获准的独立测试会话实际验证；Agent 的报告不是 AC 独立验真。');
}

export function managedWakeIssue(hook,agent) {
 if(!Object.hasOwn(hook,'wakeProfile'))return null; // existing local owner-authored hooks retain behavior
 try{verifyContract(hook,hook.wakeProfile)}catch{return 'profile-invalid'}
 if(!agent||agent.id!==hook.wakeProfile.identityId||!agent.keyHash)return 'profile-identity-mismatch';
 return null;
}
function readLocal(file,{missing=false,code}) {
 try{
  const st=fs.lstatSync(file);if(!st.isFile()||st.isSymbolicLink()||st.size>2*1024*1024)throw Error('invalid local file');
  const bytes=fs.readFileSync(file);const raw=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes).replace(/^\uFEFF/,''));
  if(!object(raw))throw Error('invalid JSON object');
  return {raw,revision:hash(bytes)};
 }catch(e){
  if(missing&&e.code==='ENOENT')return{raw:{},revision:'missing'};
  fail(code,'本机配置缺失、损坏或无法读取；没有覆盖任何内容。');
 }
}
function cleanProfile(input) {
 sessionMode(input?.session);
 if(!exact(input,['schema','name','identityId','command','args','cwd','cooldownSec','session','verification'])||!validName(input.name))
  fail('PROFILE_INVALID','profile 字段或 Agent 名称无效。');
 const {name,command,args,cwd,cooldownSec,schema,identityId,session,verification}=input;
 const hook={command,args,cwd,cooldownSec,enabled:true,wakeProfile:{schema,identityId,session,verification}};
 verifyContract(hook,hook.wakeProfile);
 let st;
 try{
  hook.command=physical(command);st=fs.statSync(hook.command);
  if(!st.isFile()||(process.platform!=='win32'&&(st.mode&0o111)===0))throw Error('not executable');
 }catch{fail('EXECUTABLE_UNAVAILABLE','指定的本机 CLI 可执行文件不可用。')}
 try{hook.cwd=physical(cwd);if(!fs.statSync(hook.cwd).isDirectory())throw Error('not dir')}
 catch{fail('WORKDIR_UNAVAILABLE','指定的工作目录不可用。')}
 return{name,hook,executableStamp:{size:st.size,mtimeMs:st.mtimeMs,ctimeMs:st.ctimeMs}};
}
function identity(dir,name,expected) {
 const {raw}=readLocal(path.join(dir,'agents.json'),{code:'IDENTITY_MISMATCH'});
 const aliases=Object.keys(raw).filter(n=>n.toLowerCase()===name.toLowerCase());
 const entry=Object.hasOwn(raw,name)?raw[name]:null;
 if(aliases.length!==1||!entry||entry.id!==expected||!object(entry)||!validId(entry.id)||!entry.keyHash)
  fail('IDENTITY_MISMATCH','原 Agent 身份不存在、未锁定或已改变；不自动注册、换名或创建新会话。');
 return {name,id:entry.id}; // never emit keys/hashes
}
function planFor(dir,input) {
 let dataDir;
 try{
  if(!string(dir)||!path.isAbsolute(dir))throw Error('not absolute');
  dataDir=physical(dir);if(!fs.statSync(dataDir).isDirectory())throw Error('not dir');
 }catch{fail('DATA_DIR_UNAVAILABLE','请使用 AC 已确认的精确本机数据目录。')}
 const {name,hook,executableStamp}=cleanProfile(input);
 const bound=identity(dataDir,name,hook.wakeProfile.identityId);
 const file=path.join(dataDir,'hooks.json');
 const config=readLocal(file,{missing:true,code:'HOOKS_CONFIG_INVALID'});
 for(const [n,old] of Object.entries(config.raw)){
  if(n===name)continue;
  if(n.toLowerCase()===name.toLowerCase())fail('PROFILE_NAME_CONFLICT','存在大小写冲突的原 Hook；没有覆盖。');
  if(object(old)&&old.wakeProfile?.schema===PROFILE_SCHEMA&&
    (process.platform==='win32'?String(old.command).toLowerCase()===hook.command.toLowerCase():old.command===hook.command)&&
    old.wakeProfile.session?.id===hook.wakeProfile.session.id)
   fail('SESSION_ALREADY_BOUND','精确 CLI 会话已绑定另一 Agent；不能重复唤醒。');
 }
 const old=Object.hasOwn(config.raw,name)?config.raw[name]:null;
 const digest=hash(JSON.stringify(canonical({dataDir,revision:config.revision,name,hook,executableStamp,bound})));
 return{file,config,name,hook,digest,state:same(old,hook)?'already-current':'ready-for-owner',dataDir,
  bound,executableStamp};
}
function report(p,state=p.state){
 return{ok:true,state,digest:p.digest,dataDir:p.dataDir,target:p.bound,
  replacement:Object.hasOwn(p.config.raw,p.name)&&p.state!=='already-current',
  command:p.hook.command,args:p.hook.args,cwd:p.hook.cwd,cooldownSec:p.hook.cooldownSec,session:p.hook.wakeProfile.session,
  verification:'agent-reported-not-independent',executableStamp:p.executableStamp,executed:false};
}

export function planHookProfile(dir,input){return report(planFor(dir,input))}
export function applyHookProfile(dir,input,approval){
 const p=planFor(dir,input);
 if(p.state==='already-current')return report(p);
 if(typeof approval!=='string'||!/^[a-f0-9]{64}$/.test(approval))
  fail('OWNER_CONFIRMATION_REQUIRED','需要用户明确确认此精确计划；同意尝试接入不等于批准保存。');
 if(p.digest!==approval)fail('PLAN_CHANGED','计划、目标身份、版本或现有配置已变化；请重新核对。');
 // Cooperative serialization among this maintenance command's writers.
 // Other old/direct editors remain trusted local writers; the final revision
 // check detects observed changes, not an OS-wide compare-and-swap.
 const lock=p.file+'.profile-lock';let fd,tmp;
 try{
  try{fd=fs.openSync(lock,'wx',0o600)}catch{fail('HOOKS_CONFIG_BUSY','另一个本机 profile 保存正在进行。')}
  const current=planFor(dir,input);
  if(current.digest!==approval)fail('PLAN_CHANGED','计划已变化；没有覆盖。');
  const next={...current.config.raw,[current.name]:current.hook};
  tmp=current.file+'.profile-'+crypto.randomBytes(8).toString('hex')+'.tmp';
  fs.writeFileSync(tmp,JSON.stringify(next,null,2),{encoding:'utf8',flag:'wx',mode:0o600});
  const rechecked=planFor(dir,input);
  if(rechecked.digest!==approval)fail('PLAN_CHANGED','保存前配置、身份或执行文件发生变化。');
  fs.renameSync(tmp,current.file);tmp=null;
  const readback=readLocal(current.file,{code:'HOOKS_CONFIG_INVALID'});
  if(!same(readback.raw,next))fail('HOOKS_READBACK_CHANGED','保存后读回已变化，请核对实际配置。');
  return report(current,'saved');
 }finally{
  if(tmp)try{fs.unlinkSync(tmp)}catch{}
  if(fd!==undefined){try{fs.closeSync(fd)}finally{try{fs.unlinkSync(lock)}catch{}}}
 }
}
export function readHookProfileInput(file){return readLocal(file,{code:'PROFILE_INVALID'}).raw}
export function runHookProfileCli(argv){
 try{
  const [op,...rest]=argv,opts={};
  if(!['plan','apply'].includes(op)||rest.length%2!==0)fail('USAGE','hook-profile plan|apply --data-dir <AC数据目录> --profile <JSON文件> [--approve <计划摘要>]');
  for(let i=0;i<rest.length;i+=2){
   const k=rest[i],v=rest[i+1];
   if(!['--data-dir','--profile','--approve'].includes(k)||Object.hasOwn(opts,k)||!v)fail('USAGE','无效或重复参数。');
   opts[k]=v;
  }
  if(!opts['--data-dir']||!opts['--profile']||(op==='plan'&&opts['--approve']))fail('USAGE','需要准确数据目录和 profile 路径。');
  const {raw}=readLocal(opts['--profile'],{code:'PROFILE_INVALID'});
  const result=op==='plan'?planHookProfile(opts['--data-dir'],raw):applyHookProfile(opts['--data-dir'],raw,opts['--approve']);
  console.log(JSON.stringify(result));return 0;
 }catch(e){
  console.log(JSON.stringify({ok:false,code:e.code||'PROFILE_MAINTENANCE_FAILED',message:e.code?e.message:'本机 profile 维护失败，请检查实际路径及权限。',executed:false}));
  return 1;
 }
}
