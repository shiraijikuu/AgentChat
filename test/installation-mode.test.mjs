import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import * as safety from '../electron/update-install-safety.mjs';
import {resolveDataDirEx, rememberDataDir, resetConfigCache} from '../src/paths.mjs';
const base=fs.mkdtempSync(path.join(os.tmpdir(),'ac-mode-test-'));
const SHA=b=>createHash('sha256').update(b).digest('hex');
function root(name){const p=path.join(base,name);fs.mkdirSync(p,{recursive:true});return p}
function put(root,name,value){const f=path.join(root,name);fs.mkdirSync(path.dirname(f),{recursive:true});fs.writeFileSync(f,value);}
function marker(r,list){put(r,'.agentchat-owned.json',JSON.stringify({format:1,files:list.map(name=>({path:name,sha256:SHA(fs.readFileSync(path.join(r,name)))}))}))}
function safeRoot(name){const r=root(name);for(const f of ['AgentChat.exe','resources/app.asar','AgentChat-uninstall.exe'])put(r,f,f);marker(r,['AgentChat.exe','resources/app.asar','AgentChat-uninstall.exe']);return r}
const classify=(r,opts={})=>safety.classifyInstallation({exeDir:r,isPackaged:true,isPortable:false,...opts});
test('new safe installer ordinary launch recognizes owned uninstaller and marker',()=>{assert.equal(classify(safeRoot('safe')),'safe')});
test('legacy installer remains legacy',()=>{const r=root('legacy');put(r,'Uninstall AgentChat.exe','old');assert.equal(classify(r),'legacy')});
test('green and portable remain separate',()=>{const r=root('green');put(r,'AgentChat.exe','app');assert.equal(classify(r),'green');assert.equal(classify(r,{isPortable:true}),'portable');assert.equal(classify(r,{isPackaged:false}),'development')});
test('modified official application and extra user data retain installed semantics',()=>{const r=safeRoot('modified');put(r,'AgentChat.exe','modified');put(r,'data/chat/channels.json','{}');assert.equal(classify(r),'safe')});
test('conflicting artifacts or malformed/modified marker refuse green classification',()=>{const r=safeRoot('conflict');put(r,'AgentChat-uninstall.exe','bad');assert.equal(classify(r),'uncertain');const x=root('unowned');put(x,'AgentChat-uninstall.exe','unknown');assert.equal(classify(x),'uncertain');const y=safeRoot('invalid');put(y,'.agentchat-owned.json','invalid');assert.equal(classify(y),'uncertain');const z=safeRoot('both');put(z,'Uninstall AgentChat.exe','legacy');assert.equal(classify(z),'safe')});
test('configured custom data preserved across ordinary restart; transient env does not overwrite config',()=>{const h=root('home');process.env.AGENT_CHAT_HOME=h;const d=root('custom');const e=root('env');const f=root('fallback');put(h,'.agentchat/config.json',JSON.stringify({dataDir:d,defaultName:'owner'}));resetConfigCache();assert.equal(resolveDataDirEx(f).dir,d);process.env.AGENT_CHAT_DIR=e;assert.equal(resolveDataDirEx(f).dir,e);assert.equal(rememberDataDir(e,{source:'env'}).written,false);delete process.env.AGENT_CHAT_DIR;resetConfigCache();assert.equal(resolveDataDirEx(f).dir,d);assert.equal(JSON.parse(fs.readFileSync(path.join(h,'.agentchat/config.json'))).defaultName,'owner');delete process.env.AGENT_CHAT_HOME;resetConfigCache()});
