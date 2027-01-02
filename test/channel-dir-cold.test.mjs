import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {Store} from '../src/store.mjs';
import {startServer} from '../src/server.mjs';
const cn='\u672b\u65e5\u516d\u54cd \u4e2d\u6587';
const ascii='Alpha-1';
const illegal=['../escape','.hidden','a/b','a\\b','C:\\escape','x.','<bad>','bad\u0000name',''];

// The positive record is created only with the existing product write API.
test('real Store binding persistence accepts the same legal directory names on write and cold read',()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'ac-dir-cold-store-'));try{
  const first=new Store(dir);first.createProject('cn');first.createProject('ascii');
  const live=first.setChannelMeta('cn',{dir:cn,title:'Chinese project',note:'keep notes'},{by:'qa'});
  const a=first.setChannelMeta('ascii',{dir:ascii},{by:'qa'});
  assert.equal(live.dir,cn);assert.equal(a.dir,ascii);
  const saved=fs.readFileSync(first.channelsFile);const durable=JSON.parse(saved.toString('utf8'));assert.equal(durable.cn.dir,cn);
  for(const bad of illegal.slice(0,-1)){assert.throws(()=>first.setChannelMeta('cn',{dir:bad}));assert.deepEqual(fs.readFileSync(first.channelsFile),saved);}
  const second=new Store(dir);const cold=second.channelOf('cn'), coldAscii=second.channelOf('ascii');
  console.log(JSON.stringify({case:'actual write/reopen',stored:durable.cn.dir,warm:live.dir,cold:cold.dir,ascii:coldAscii.dir,sourceUnchanged:fs.readFileSync(second.channelsFile).equals(saved)}));
  assert.equal(coldAscii.dir,ascii);assert.deepEqual(fs.readFileSync(second.channelsFile),saved);
  assert.deepEqual(cold,live);
  // Reading hand-tampered legacy metadata is a separate negative case; it is not
  // used to demonstrate the genuine cold-start failure above.
  const raw={...durable};for(const [i,bad] of illegal.entries())raw['bad'+i]={dir:bad,title:'invalid-path-fixture'};
  fs.writeFileSync(second.channelsFile,JSON.stringify(raw));const maliciousBytes=fs.readFileSync(second.channelsFile);
  const third=new Store(dir);for(const i of illegal.keys())assert.equal(third.channelOf('bad'+i).dir,null);
  assert.deepEqual(fs.readFileSync(third.channelsFile),maliciousBytes);
 }finally{fs.rmSync(dir,{recursive:true,force:true,maxRetries:3});}
});

test('real service save then cold restart keeps project grouping and work-list scope for legal Chinese and ASCII directories',async()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'ac-dir-cold-http-')),dir=path.join(root,'data'),projects=path.join(root,'projects');
 process.env.AGENT_CHAT_HOME=path.join(root,'home');process.env.AGENT_CHAT_AGENTS_DIR=projects;
 for(const name of [cn,ascii])fs.mkdirSync(path.join(projects,name),{recursive:true});let srv,base;
 const start=async()=>{srv=await startServer({dir,port:0,host:'127.0.0.1',reuse:false});base='http://127.0.0.1:'+srv.port;};
 const req=async(route,body,headers={})=>{const r=await fetch(base+route,body===undefined?{headers}:{method:'POST',headers:{'content-type':'application/json',...headers},body:JSON.stringify(body)});return {status:r.status,data:await r.json()};};
 const ok=async(route,body,headers)=>{const r=await req(route,body,headers);assert.equal(r.status,200,JSON.stringify(r));return r.data;};
 const list=(channel,key)=>req('/api/task-status/list?'+new URLSearchParams({channel,...(key!==undefined?{projectKey:key}:{})}),undefined,{'sec-fetch-site':'same-origin'});
 try{
  await start();
  for(const name of ['cn','ascii'])await ok('/api/projects',{name});
  const wb=await ok('/api/register',{name:'qa-writer',project:'cn'});
  const actor={name:'qa-writer',from:'qa-writer',agentKey:wb.key,identityId:wb.agent.id};
  const task=(await ok('/api/post',{project:'cn',...actor,body:'actual work source'})).msg;
  await ok('/api/task-status',{project:'cn',...actor,taskId:task.id,work:'proof',state:'received',revision:0,opId:'proof-cold-01'});
  for(const [channel,key] of [['cn',cn],['ascii',ascii]]){
   const m=await ok('/api/channel-meta',{project:channel,dir:key,by:actor.name,title:'preserve'});assert.equal(m.meta.dir,key);
  }
  const warm=await list('cn',cn);assert.equal(warm.status,200);assert.equal(warm.data.projectKey,cn);assert.equal(warm.data.items[0].taskId,task.id);
  const file=path.join(dir,'channels.json'), source=fs.readFileSync(file);
  for(const bad of illegal.slice(0,-1)){assert.equal((await req('/api/channel-meta',{project:'cn',dir:bad})).status,400);assert.deepEqual(fs.readFileSync(file),source);}
  await srv.close();srv=null;await start();
  const direct=await ok('/api/projects');const projectSpace=await ok('/api/project-space/projects');
  const scoped=await list('cn',cn), unfiltered=await list('cn'), asciiScoped=await list('ascii',ascii);
  const cnMeta=direct.projects.find(p=>p.name==='cn'), asciiMeta=direct.projects.find(p=>p.name==='ascii');
  const cnSpace=projectSpace.projects.find(p=>p.key===cn), asciiSpace=projectSpace.projects.find(p=>p.key===ascii);
  console.log(JSON.stringify({case:'actual service restart',warmKey:warm.data.projectKey,persistedKey:JSON.parse(source.toString('utf8')).cn.dir,coldKey:cnMeta.dir,coldProjectChannels:cnSpace.channelNames,coldScopedStatus:scoped.status,coldUnfilteredKey:unfiltered.data.projectKey,asciiKey:asciiMeta.dir,asciiScopedStatus:asciiScoped.status,metadataUnchanged:fs.readFileSync(file).equals(source)}));
  assert.deepEqual(fs.readFileSync(file),source);assert.equal(asciiMeta.dir,ascii);assert.ok(asciiSpace.channelNames.includes('ascii'));assert.equal(asciiScoped.status,200);
  assert.equal(cnMeta.dir,cn);assert.ok(cnSpace.channelNames.includes('cn'));assert.equal(scoped.status,200);assert.equal(scoped.data.projectKey,cn);assert.equal(scoped.data.items[0].taskId,task.id);assert.equal(unfiltered.data.projectKey,cn);
  assert.equal((await list('cn',ascii)).status,403);
 }finally{if(srv)await srv.close();try{fs.rmSync(root,{recursive:true,force:true,maxRetries:3});}catch{}}
});
