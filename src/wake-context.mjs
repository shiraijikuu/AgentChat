// R9-2: runtime-only capabilities; persist bounded non-secret dispatch state.
import crypto from 'node:crypto';
import {loadWakeState,saveWakeState} from './wake-state.mjs';
export const DEFAULT_CHAIN_WAKE_LIMIT = 8;
const TTL = 60 * 60 * 1000;
const MAX = 4096;
const sha = token => crypto.createHash('sha256').update(token).digest('hex');
const valid = v => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v);
export class WakeContext {
  constructor({ now = Date.now, ttl = TTL, capacity = MAX, file = null } = {}) {
    this.now = now; this.ttl = ttl; this.capacity = capacity;
    this.tokens = new Map(); this.chains = new Map(); this.paused = new Map(); this.seen = new Map();
    this.capacityPause = false; this.epochs=new Map(); this.file=file; this.fault=null;
    if(file){
      try{
        const state=loadWakeState(file,{capacity,now:this.now(),ttl,limit:DEFAULT_CHAIN_WAKE_LIMIT});
        if(state){
          this.chains=new Map(state.chains.map(({chainId,...v})=>[chainId,v]));
          this.paused=new Map(state.paused.map(({project,...v})=>[project,v]));
          this.seen=new Map(state.seen.map(({key,expires})=>[key,{expires}]));
          this.epochs=new Map(state.epochs.map(({project,epoch})=>[project,epoch]));
          this.capacityPause=state.capacityPause;this.prune();
        }
      }catch{this.fault='read-failed'}
    }
  }
  epoch(project){return this.epochs.get(project)||'0'}
  storage(){return {state:this.fault|| (this.file?'ok':'memory-only'), recovery:this.fault==='read-failed'?'Preserve wake-state.json; stop the service and restore a validated backup before automatic wake.':this.fault==='write-failed'?'Fix state directory/file writes, then explicitly resume the target channel.':null}}
  snapshot(){
    return {chains:[...this.chains].map(([chainId,c])=>({chainId,project:c.project,count:c.count,expires:c.expires,epoch:c.epoch})),
      paused:[...this.paused].map(([project,p])=>({project,reason:p.reason,count:p.count,limit:p.limit,chainId:p.chainId,epoch:p.epoch})),
      seen:[...this.seen].map(([key,v])=>({key,expires:v.expires})),
      epochs:[...this.epochs].map(([project,epoch])=>({project,epoch})),capacityPause:this.capacityPause};
  }
  save(recover=false){
    if(!this.file)return true;
    if(this.fault==='read-failed'||(this.fault&&!recover))return false;
    try{saveWakeState(this.file,this.snapshot());this.fault=null;return true}
    catch{this.fault='write-failed';this.tokens.clear();return false}
  }
  prune() {
    const now = this.now();
    for (const map of [this.tokens,this.chains,this.seen]) for (const [k,v] of map) if (v.expires <= now) map.delete(k);
  }
  classify(msg, token, registry) {
    if (token === undefined) { this.prune(); return { kind: 'unknown' }; }
    const t = valid(token) && this.tokens.get(sha(token));
    this.prune();
    if (!t) return {kind:'invalid-context',reason:'unknown-token'};
    if(this.fault)return {kind:'invalid-context',reason:'state-unavailable'};
    if (t.expires<=this.now() || !this.chains.has(t.chainId)) return {kind:'invalid-context',reason:'expired-or-revoked'};
    const a = registry && Object.hasOwn(registry,msg.from) && registry[msg.from];
    if (!a?.keyHash || a.id !== msg.fromId || t.targetId !== msg.fromId || t.target !== msg.from)
      return {kind:'invalid-context',reason:'identity-mismatch'};
    if(t.project!==msg.project)return {kind:'invalid-context',reason:'channel-mismatch'};
    return { kind:'verified-wake', wakeId:t.wakeId, chainId:t.chainId, triggerMsgId:t.triggerMsgId };
  }
  newRoot(project) {
    this.prune();
    if (this.fault || this.chains.size >= this.capacity) return null;
    const id=crypto.randomUUID();
    this.chains.set(id,{project,count:0,expires:this.now()+this.ttl,epoch:this.epoch(project)});
    return id;
  }
  status(project) {
    this.prune();
    const p=this.paused.get(project),storage=this.storage(),epoch=this.epoch(project);
    const chains=[...this.chains].filter(([,c])=>c.project===project).map(([chainId,c])=>({chainId,count:c.count}));
    const base={project,epoch,chains,storage,limit:DEFAULT_CHAIN_WAKE_LIMIT};
    return p ? {...base,paused:true,reason:p.reason,count:p.count,chainId:p.chainId}
      : {...base,paused:!!this.fault||this.capacityPause,reason:this.fault|| (this.capacityPause?'capacity':null)};
  }
  statuses() { return [...this.paused.keys()].map(p=>this.status(p)); }
  resume(project) {
    if(this.fault==='read-failed')return this.status(project);
    const hadPause=this.paused.has(project);
    if(!hadPause&&!this.fault)return this.status(project);
    if(hadPause){
      if(!this.epochs.has(project)&&this.epochs.size>=this.capacity){this.capacityPause=true;this.save(true);return this.status(project)}
      this.epochs.set(project,crypto.randomUUID());
      this.paused.delete(project);
      if (this.paused.size<this.capacity) this.capacityPause=false;
      for(const [id,t] of this.tokens) if(t.project===project)this.tokens.delete(id);
      for(const [id,c] of this.chains) if(c.project===project)this.chains.delete(id);
    }
    // Retain seen IDs until expiry: resume never replays a previous message.
    this.save(true);
    return this.status(project);
  }
  check(msg, target, context, automatic) {
    this.prune();
    const seenKey=JSON.stringify([msg.project,msg.id,target]);
    if (this.seen.has(seenKey)) return {allowed:false,reason:'duplicate'};
    if(automatic&&this.fault)return {allowed:false,reason:'state-unavailable'};
    if (automatic && (this.paused.has(msg.project)||this.capacityPause)) return {allowed:false,reason:'channel-paused'};
    if (automatic && this.seen.size >= this.capacity*4) return {allowed:false,reason:'capacity'};
    if (context.kind==='verified-wake') {
      const c=this.chains.get(context.chainId);
      if (!c || c.project!==msg.project) return {allowed:false,reason:'invalid-context'};
      if (c.count >= DEFAULT_CHAIN_WAKE_LIMIT) {
        this.pause(msg.project,context.chainId,c);this.save();
        return {allowed:false,reason:'chain-limit'};
      }
    }
    return {allowed:true,seenKey};
  }
  pause(project,chainId,c){
    if(this.paused.size<this.capacity)this.paused.set(project,{reason:'chain-limit',count:c.count,limit:DEFAULT_CHAIN_WAKE_LIMIT,chainId,epoch:this.epoch(project)});
    else this.capacityPause=true;
  }
  reserve(key,context,automatic) {
    if(automatic&&this.fault)return {allowed:false};
    this.markAttempt(key);
    let charged=false,pausedAdded=false;const capacityWasPaused=this.capacityPause;
    if(context.kind==='verified-wake'){
      const c=this.chains.get(context.chainId);if(!c)return {allowed:false};
      c.count++;charged=true;
      // Durable reservation at the cap prevents a crash between final allowed
      // dispatch and ninth attempt from losing the channel pause.
      if(c.count===DEFAULT_CHAIN_WAKE_LIMIT&&!this.paused.has(c.project)){
        this.pause(c.project,context.chainId,c);pausedAdded=true;
      }
    }
    const saved=this.save();
    const reservation={allowed:saved||!automatic,charged,pausedAdded,capacityWasPaused,storageFault:!saved};
    // We know no dispatch occurred if persistence failed before spawn. Undo the
    // in-memory debit; disk may retain a conservative reservation if rename
    // succeeded but later fsync failed. Keep automatic fail-safe until recovery.
    if(!saved&&automatic)this.rollback(context,reservation);
    return reservation;
  }
  rollback(context,reservation){
    if(!reservation.charged)return;
    const c=this.chains.get(context.chainId);
    if(c){
      c.count=Math.max(0,c.count-1);
      if(reservation.pausedAdded&&this.paused.get(c.project)?.chainId===context.chainId)this.paused.delete(c.project);
      if(reservation.pausedAdded&&!reservation.capacityWasPaused)this.capacityPause=false;
    }
    this.save();
  }
  markAttempt(key) {
    if (this.seen.size<this.capacity*4) this.seen.set(key,{expires:this.now()+this.ttl});
  }
  count(context) {
    if(context.kind==='verified-wake'){
      const c=this.chains.get(context.chainId);
      if(c)c.count++;
    }
  }
  mint(msg, target, agent, chainId) {
    if (this.fault || !chainId || !agent?.id || !agent?.keyHash || this.tokens.size>=this.capacity) return null;
    const chain=this.chains.get(chainId);
    if(!chain || chain.project!==msg.project)return null;
    const token=crypto.randomBytes(32).toString('hex'),wakeId=crypto.randomUUID(),expires=this.now()+this.ttl;
    chain.expires=Math.max(chain.expires,expires);
    // The Hook reserves and durably saves all changed chain/seen state before passing this token to a process.
    this.tokens.set(sha(token),{wakeId,chainId,target,targetId:agent.id,project:msg.project,triggerMsgId:msg.id,expires});
    return {token,wakeId,chainId};
  }
  revoke(cap) { if(cap?.token)this.tokens.delete(sha(cap.token)); }
}
