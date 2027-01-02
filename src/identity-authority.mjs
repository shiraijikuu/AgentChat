// Proves local data-directory access, not isolation between processes
// already able to read/write the same data directory.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { isValidName, nowIso, writeJsonAtomic } from './store.mjs';
import { readKey, keyFile, keyDir } from './keys.mjs';
const OWNER_FILE = '.identity-manager.key';
export const OWNER_HEADER = 'x-agentchat-identity-owner';
export function readManagementKey(dir) {
  try {
    const file = path.join(dir, OWNER_FILE);
    if (!fs.lstatSync(file).isFile()) return null;
    const s = fs.readFileSync(file, 'utf8').trim();
    return /^[0-9a-f]{64}$/.test(s) ? s : null;
  } catch { return null; }
}
function initializeManagementKey(dir) {
  // Only after acquiring the data-directory lock. Keep a valid local capability
  // over upgrades; do not overwrite corrupt/unwritable existing credentials.
  const current = readManagementKey(dir);
  if (current) return current;
  try {
    fs.writeFileSync(path.join(dir, OWNER_FILE), crypto.randomBytes(32).toString('hex'), { encoding: 'utf8', mode: 0o600, flag: 'wx' });
    return readManagementKey(dir);
  } catch { return null; }
}
function loopback(address) {
  return address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1';
}
function header(req, name) {
  const values = [];
  for (let i = 0; i < req.rawHeaders.length; i += 2) {
    if (req.rawHeaders[i].toLowerCase() === name) values.push(req.rawHeaders[i + 1]);
  }
  return values.length === 1 ? values[0] : null;
}
function fail(status, code, error) { return { ok: false, status, code, error }; }
export const managementRequired = () => fail(403, 'IDENTITY_OWNER_REQUIRED', '此操作需要本机明确的身份维护权限，请使用桌面身份管理或源码 CLI。');

export function createIdentityAuthority({ dir, store }) {
  const capability = initializeManagementKey(dir);
  const stateFile = path.join(dir, 'ui-state.json');
  let live = true;
  const grants = new Map();
  let browserOrigin = null;
  const setBrowserOrigin = value => { browserOrigin=value; };
  const entry = name => isValidName(name) && Object.hasOwn(store.registry(), name) ? store.registry()[name] : null;
  const owns = (name,key) => live && typeof key === 'string' && !!entry(name)?.keyHash && store.verifyAgent(name,key).ok;
  const unambiguous = name => Object.keys(store.registry()).filter(x => x.toLowerCase() === name.toLowerCase()).length === 1;
  function owner(req) {
    if (!live || !capability || !loopback(req.socket.remoteAddress)) return false;
    const supplied = header(req, OWNER_HEADER);
    if (!supplied || !/^[0-9a-f]{64}$/.test(supplied)) return false;
    return crypto.timingSafeEqual(Buffer.from(supplied,'hex'), Buffer.from(capability,'hex'));
  }
  function verifiedLocalKey(name) {
    if (!entry(name)?.keyHash || !unambiguous(name)) return null;
    const key = readKey(dir,name);
    return owns(name,key) ? key : null;
  }
  function keyInfo(name) { return { name, key: null, hasKey: !!verifiedLocalKey(name) }; }
  function localCacheConflict(name) { return !!entry(name) && !unambiguous(name); }
  function save(name,key) {
    if (!isValidName(name) || typeof key !== 'string' || !key) return fail(400,'IDENTITY_KEY_INVALID','身份名称或密钥无效');
    if (!owns(name,key)) return fail(403,'IDENTITY_KEY_REQUIRED','只能保存已绑定身份的当前有效密钥。');
    if (!unambiguous(name)) return fail(409,'IDENTITY_CACHE_AMBIGUOUS','存在大小写同名的历史身份；不能覆盖共享密钥缓存，请保留各身份原钥。');
    if (readKey(dir,name) === key) return { ok:true, name, saved:true };
    const final = keyFile(dir,name);
    const tmp = final + '.tmp-' + crypto.randomBytes(10).toString('hex');
    try {
      fs.mkdirSync(keyDir(dir),{ recursive:true });
      fs.writeFileSync(tmp,key,{ encoding:'utf8',mode:0o600,flag:'wx' });
      fs.renameSync(tmp,final);
      return { ok:true,name,saved:true };
    } catch {
      try {fs.unlinkSync(tmp)} catch {}
      return fail(500,'IDENTITY_CACHE_WRITE_FAILED','当前密钥有效，但本机密钥缓存未能保存。');
    }
  }
  function boundRecord() {
    try {
      const raw=JSON.parse(fs.readFileSync(stateFile,'utf8'));
      const a=entry(raw?.name);
      if (!a?.keyHash || (raw.identityId != null && raw.identityId !== a.id)) return null;
      return { name:raw.name,id:a.id };
    } catch {return null}
  }
  function metadata() {
    const record=boundRecord();
    return {name:record?.name??null,identityId:record?.id??null};
  }
  function restore(name) {
    if (!live) return null;
    const record=boundRecord();
    if (!record || (name !== undefined && name !== record.name)) return null;
    const key=verifiedLocalKey(record.name);
    return key?{...record,key}:null;
  }
  function bind(name,key) {
    if (isValidName(name)&&!entry(name)) return fail(404,'IDENTITY_UNKNOWN','身份不存在，不能写入界面绑定。');
    const r=save(name,key);
    if (!r.ok) return r;
    try {
      writeJsonAtomic(stateFile,{name,identityId:entry(name).id,updatedAt:nowIso()});
      return {ok:true,name,identityId:entry(name).id,saved:true};
    } catch {
      return fail(500,'IDENTITY_BIND_WRITE_FAILED','密钥已保存，但桌面身份记录未能更新。');
    }
  }
  function describe(name) {
    if (!live) return null;
    const a=entry(name);
    return a?{name,id:a.id,locked:!!a.keyHash}:null;
  }
  function recover(name,expectedId) {
    const a=entry(name);
    if (!live || !a || a.id!==expectedId) return fail(409,'IDENTITY_CHANGED','身份已改变，请重新确认。');
    if (!unambiguous(name)) return fail(409,'IDENTITY_CACHE_AMBIGUOUS','存在大小写同名的历史身份，无法安全接管。');
    try {
      const r=store.resetAgentKey(name,{by:'local-desktop-recovery'});
      const persisted=bind(name,r.key);
      // Return the newly issued key even if cache persistence fails; do not
      // claim durable recovery in that case.
      return {ok:true,key:r.key,agent:{id:r.agent.id,createdAt:r.agent.createdAt,locked:true,resetCount:r.agent.resetCount},
        saved:persisted.ok,warning:persisted.ok?'':persisted.error};
    } catch {return fail(500,'IDENTITY_RESET_FAILED','身份未能重新签发；请重试或检查本机数据目录。')}
  }
  function grantBrowser() {
    const current=restore();
    if(!browserOrigin||!current)return fail(409,'IDENTITY_NOT_BOUND','桌面未保存有效身份，请先使用原密钥绑定。');
    const now=Date.now();
    for(const [token,g] of grants)if(g.expires<=now)grants.delete(token);
    if(grants.size>=8)grants.delete(grants.keys().next().value);
    const grant=crypto.randomBytes(32).toString('hex');
    grants.set(grant,{origin:browserOrigin,name:current.name,id:current.id,keyHash:entry(current.name).keyHash,expires:now+60000});
    return {ok:true,grant,expiresIn:60};
  }
  function exchangeBrowser(req,grant) {
    if(!live||!browserOrigin||!loopback(req.socket.remoteAddress)||typeof grant!=='string'||!/^[0-9a-f]{64}$/.test(grant)
      ||header(req,'host')!==new URL(browserOrigin).host||header(req,'origin')!==browserOrigin
      ||(req.headers.referer&&header(req,'referer')!==browserOrigin+'/'))
      return fail(403,'IDENTITY_GRANT_INVALID','恢复凭证无效、地址不匹配或已过期。');
    const g=grants.get(grant);
    grants.delete(grant); // one use, including failed identity validation
    const current=g&&restore(g.name);
    if(!g||g.origin!==browserOrigin||g.expires<=Date.now()||!current||current.id!==g.id||entry(g.name)?.keyHash!==g.keyHash)
      return fail(403,'IDENTITY_GRANT_INVALID','恢复凭证无效或已过期。');
    return {ok:true,...current};
  }
  return { owner, owns, keyInfo, save, metadata, restore, bind, describe, recover, grantBrowser, exchangeBrowser, localCacheConflict, setBrowserOrigin,
    close:()=>{live=false;grants.clear()} };
}
