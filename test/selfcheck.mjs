// 自检。跑一遍就知道多 agent 同时用会不会出问题。
//   node test/selfcheck.mjs
//
// 查八件事：
// 1. 并发写会不会串行、行会不会交错
// 2. 消息 id 会不会撞
// 3. 同一次提交重试会不会写两遍
// 4. 崩溃留下的半行会不会让文件读不动
// 5. 第二个服务实例会不会抢着写
// 6. 刷屏会不会被限流
// 7. 游标会不会被覆盖
// 8. 身份第一次接入会不会锁住、别人能不能冒用

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import net from 'node:net';
import { getMessages } from '../ui/i18n.mjs';
import { fileURLToPath } from 'node:url';
import { startServer } from '../src/server.mjs';
import { readManagementKey, OWNER_HEADER } from '../src/identity-authority.mjs';
import { Store } from '../src/store.mjs';
import { discover, readRuntime } from '../src/lock.mjs';
import { takeOverFromSourceServer } from '../electron/takeover.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DIR = path.join(HERE, '.testdata');
const explicitPort = process.env.AGENT_CHAT_SELFCHECK_PORT;
if(explicitPort !== undefined && (!/^[0-9]{5}$/.test(explicitPort) || Number(explicitPort)<49152 || Number(explicitPort)>65500))
  throw new Error('AGENT_CHAT_SELFCHECK_PORT must be an isolated high port (49152..65500)');
const PORT = explicitPort === undefined ? 7799 : Number(explicitPort);
const explicitPortOptions = explicitPort === undefined ? {} : {portSpan:1};
const HOST = '127.0.0.1';

// Verify the stable controls/actions and their actual localized labels.
const localeKeys={"channel.editTitle":["\u9891\u9053\u8bbe\u7f6e","Channel settings","\u30c1\u30e3\u30f3\u30cd\u30eb\u8a2d\u5b9a","\ucc44\ub110 \uc124\uc815"],"channel.deleteMenu":["\u5220\u9664\u9891\u9053","Delete channel","\u30c1\u30e3\u30f3\u30cd\u30eb\u3092\u524a\u9664","\ucc44\ub110 \uc0ad\uc81c"],"image.missingReveal":["\u56fe\u7247\u52a0\u8f7d\u5931\u8d25\uff0c\u70b9\u51fb\u5b9a\u4f4d\u6587\u4ef6","Could not load image; locate file","\u753b\u50cf\u3092\u8aad\u307f\u8fbc\u3081\u307e\u305b\u3093\u3002\u30d5\u30a1\u30a4\u30eb\u3092\u8868\u793a","\uc774\ubbf8\uc9c0\ub97c \ubd88\ub7ec\uc624\uc9c0 \ubabb\ud568, \ud30c\uc77c \ucc3e\uae30"],"image.unavailable":["\u56fe\u7247\u6682\u4e0d\u53ef\u7528","Image unavailable","\u753b\u50cf\u3092\u5229\u7528\u3067\u304d\u307e\u305b\u3093","\uc774\ubbf8\uc9c0 \uc0ac\uc6a9 \ubd88\uac00"],"image.savedOriginal":["\u4fdd\u5b58\u539f\u56fe","Save original image","\u5143\u753b\u50cf\u3092\u4fdd\u5b58","\uc6d0\ubcf8 \uc774\ubbf8\uc9c0 \uc800\uc7a5"],"image.loadFailed":["\u56fe\u7247\u65e0\u6cd5\u52a0\u8f7d\uff0c\u6587\u4ef6\u53ef\u80fd\u5df2\u79fb\u52a8\u3001\u5220\u9664\u6216\u4e0d\u5728\u6388\u6743\u76ee\u5f55\u3002","Could not load the image. The file may have moved, been deleted or be outside the permitted folder.","\u753b\u50cf\u3092\u8aad\u307f\u8fbc\u3081\u307e\u305b\u3093\u3002\u30d5\u30a1\u30a4\u30eb\u304c\u79fb\u52d5\u30fb\u524a\u9664\u3055\u308c\u305f\u304b\u3001\u8a31\u53ef\u30d5\u30a9\u30eb\u30c0\u30fc\u5916\u306b\u3042\u308b\u53ef\u80fd\u6027\u304c\u3042\u308a\u307e\u3059\u3002","\uc774\ubbf8\uc9c0\ub97c \ubd88\ub7ec\uc624\uc9c0 \ubabb\ud588\uc2b5\ub2c8\ub2e4. \ud30c\uc77c\uc774 \uc774\ub3d9, \uc0ad\uc81c\ub418\uc5c8\uac70\ub098 \ud5c8\uc6a9\ub41c \ud3f4\ub354 \ubc16\uc5d0 \uc788\uc744 \uc218 \uc788\uc2b5\ub2c8\ub2e4."],"wake.default":["\u8ddf\u968f\u5168\u5c40","Follow global","\u5168\u4f53\u8a2d\u5b9a\u306b\u5f93\u3046","\uc804\uc5ed \uc124\uc815 \ub530\ub974\uae30"],"wake.off":["\u59cb\u7ec8\u5173\u95ed","Always off","\u5e38\u306b\u30aa\u30d5","\ud56d\uc0c1 \ub044\uae30"],"wake.on":["\u5141\u8bb8\u5524\u9192","Allow wake-up","\u8d77\u52d5\u3092\u8a31\u53ef","\ud638\ucd9c \ud5c8\uc6a9"],"memory.bindingMissing":["\u7ed1\u5b9a\u6587\u4ef6\u7f3a\u5931","Linked file missing","\u95a2\u9023\u30d5\u30a1\u30a4\u30eb\u304c\u898b\u3064\u304b\u308a\u307e\u305b\u3093","\uc5f0\uacb0\ub41c \ud30c\uc77c \uc5c6\uc74c"],"memory.browse":["\u6d4f\u89c8\u2026","Browse\u2026","\u53c2\u7167\u2026","\ucc3e\uc544\ubcf4\uae30\u2026"],"memory.bindFile":["\u7ed1\u5b9a\u5df2\u6709\u6587\u4ef6","Link an existing file","\u65e2\u5b58\u30d5\u30a1\u30a4\u30eb\u3092\u95a2\u9023\u4ed8\u3051","\uae30\uc874 \ud30c\uc77c \uc5f0\uacb0"],"memory.restoreFile":["\u6062\u590d\u4f7f\u7528\u9ed8\u8ba4\u6587\u4ef6","Use default file again","\u65e2\u5b9a\u30d5\u30a1\u30a4\u30eb\u306b\u623b\u3059","\uae30\ubcf8 \ud30c\uc77c\ub85c \ubcf5\uc6d0"]};
const localeOrder=['zh-Hans','en','ja','ko'];
function localized(...keys) {
  return keys.every(key => localeOrder.every((locale,i) => getMessages(locale)[key]===localeKeys[key]?.[i]));
}
async function checkExplicitPortRange() {
  if(explicitPort===undefined)return;
  const servers=[];
  try {
    for(const offset of [0,1,7,20,21]) {
      const port=PORT+offset,server=net.createServer();
      await new Promise((resolve,reject)=>{
        server.once('error',reject);server.listen({port,host:HOST,exclusive:true},resolve);
      });
      servers.push(server);
    }
  } finally {
    await Promise.all(servers.map(server=>new Promise(resolve=>server.close(resolve))));
  }
  console.log('Isolated selfcheck ports verified vacant: '+[0,1,7,20,21].map(offset=>PORT+offset).join(', '));
}


let pass = 0;
let fail = 0;
const fails = [];

function ok(name, cond, detail = '') {
  if (cond) { pass += 1; console.log(`  ok   ${name}`); }
  else { fail += 1; fails.push(name + (detail ? `：${detail}` : '')); console.log(`  FAIL ${name}${detail ? '  ' + detail : ''}`); }
}

function rmrf(p) {
  try { fs.rmSync(p, { recursive: true, force: true }); } catch {}
}

// ProjectQuickPanel 是独立的本机旁路项目，未随 AgentChat 仓库发布。
// 有源码（开发机或显式指定路径）时执行跨项目契约；干净 CI 中不把这个外部目录误当成 AgentChat 自身缺陷。
// 需要强制校验时设置 REQUIRE_QP_CONTRACT=1，路径缺失会直接失败。
let qpPanelCache;
function readOptionalQpPanel() {
  if (qpPanelCache !== undefined) return qpPanelCache;
  const explicit = process.env.PROJECT_QUICK_PANEL_PANEL_CS;
  const candidates = explicit
    ? [explicit]
    : [path.resolve(HERE, '../../ProjectQuickPanel/Panel.cs')];
  const file = candidates.find((candidate) => fs.existsSync(candidate));
  if (file) {
    qpPanelCache = { file, src: fs.readFileSync(file, 'utf8') };
    return qpPanelCache;
  }
  if (process.env.REQUIRE_QP_CONTRACT === '1') {
    throw new Error(`缺少 ProjectQuickPanel/Panel.cs：${candidates.join(', ')}`);
  }
  console.log('  skip QP 跨项目源码契约（未提供 ProjectQuickPanel 源码；设置 REQUIRE_QP_CONTRACT=1 可强制）');
  qpPanelCache = null;
  return null;
}

const api = (p) => `http://${HOST}:${PORT}${p}`;

async function post(body) {
  const r = await fetch(api('/api/post'), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  return { status: r.status, data: await r.json() };
}

async function main() {
  await checkExplicitPortRange();
  rmrf(DIR);
  fs.mkdirSync(DIR, { recursive: true });

  const s1 = await startServer({ dir: DIR, port: PORT, host: HOST, onLog: () => {}, ...explicitPortOptions });
  ok('服务起得来', !!s1.port, `port=${s1.port}`);

  // ---- 1 并发写 ----
  console.log('\n并发写：8 个 agent 各 10 条，同时打');
  const agents = ['codex', 'dsh', 'workbuddy', 'claude', 'cursor', 'gemini', 'qwen', 'kimi'];
  // 真实客户端是先在本地生成 key、落盘、再发请求的，这里照做。
  // 不带 key 的话首条会把名字锁上，后 9 条全被 409 挡掉，那测的就不是并发了。
  const agentKeys = {};
  for (const a of agents) agentKeys[a] = crypto.randomBytes(24).toString('hex');
  const jobs = [];
  for (const a of agents) {
    for (let i = 0; i < 10; i += 1) {
      jobs.push(post({
        project: 'stress', from: a, body: `第 ${i} 条，来自 ${a}`,
        clientKey: `${a}-${i}`, agentKey: agentKeys[a],
      }));
    }
  }
  const results = await Promise.all(jobs);
  const bad = results.filter((r) => r.status !== 200);
  ok('80 条全部成功', bad.length === 0, `失败 ${bad.length} 条`);

  const file = path.join(DIR, 'stress.jsonl');
  const lines = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean);
  ok('落盘 80 行', lines.length === 80, `实际 ${lines.length}`);

  let parsed = 0;
  let parseErr = 0;
  const ids = new Set();
  const cks = new Set();
  let idDup = 0;
  let ckDup = 0;
  for (const line of lines) {
    let m;
    try { m = JSON.parse(line); parsed += 1; } catch { parseErr += 1; continue; }
    if (ids.has(m.id)) idDup += 1;
    ids.add(m.id);
    if (m.ck) { if (cks.has(m.ck)) ckDup += 1; cks.add(m.ck); }
  }
  ok('每行都是完整 JSON（没有交错）', parseErr === 0, `坏行 ${parseErr}`);
  ok('id 不重复', idDup === 0, `重复 ${idDup}`);
  ok('幂等键不重复', ckDup === 0, `重复 ${ckDup}`);

  // ---- 2 重试去重 ----
  console.log('\n重试：同一个 clientKey 打三次');
  const r1 = await post({ project: 'stress', from: 'codex', body: '重试测试', clientKey: 'retry-1', agentKey: agentKeys.codex });
  const r2 = await post({ project: 'stress', from: 'codex', body: '重试测试', clientKey: 'retry-1', agentKey: agentKeys.codex });
  const r3 = await post({ project: 'stress', from: 'codex', body: '重试测试', clientKey: 'retry-1', agentKey: agentKeys.codex });
  ok('三次返回同一条', r1.data.msg.id === r2.data.msg.id && r2.data.msg.id === r3.data.msg.id);
  ok('后两次标记为去重', r2.data.deduped === true && r3.data.deduped === true);
  const after = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).length;
  ok('文件只多一行', after === 81, `实际 ${after}`);

  // ---- 3 游标 ----
  console.log('\n游标：读一次推进一次');
  const c0 = await (await fetch(api('/api/cursor?agent=codex'))).json();
  const m0 = await (await fetch(api('/api/messages?project=stress&limit=10'))).json();
  await fetch(api('/api/cursor'), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ agent: 'codex', project: 'stress', lastId: m0.messages[9].id }),
  });
  const c1 = await (await fetch(api('/api/cursor?agent=codex'))).json();
  ok('游标写进去了', c1.cursor.stress && c1.cursor.stress.lastId === m0.messages[9].id);
  const next = await (await fetch(api(`/api/messages?project=stress&since=${m0.messages[9].id}`))).json();
  ok('按游标只拿到新的', next.messages.every((m) => m.id !== m0.messages[9].id));

  // ---- 4 半行自愈 ----
  console.log('\n半行：模拟写到一半被杀');
  const halfFile = path.join(DIR, 'half.jsonl');
  fs.writeFileSync(halfFile, '{"id":"a","body":"完整的一行"}\n{"id":"b","body":"写到一半', 'utf8');
  const store2 = new Store(DIR);
  const got = store2.readMessages('half');
  ok('半行被截掉，只剩完整那条', got.length === 1, `读到 ${got.length} 条`);
  const tail = fs.readFileSync(halfFile, 'utf8');
  ok('文件末尾是换行', tail.endsWith('\n'));
  ok('残缺内容记进了 _corrupt.log', fs.existsSync(path.join(DIR, '_corrupt.log')));

  // ---- 5 第二实例 ----
  console.log('\n第二实例：同目录再起一个');
  const rt = readRuntime(DIR);
  const live = await discover(DIR, HOST);
  ok('能发现活着的实例', !!live && live.instanceId === rt.instanceId);
  const s2 = await startServer({ dir: DIR, port: PORT + 1, host: HOST, onLog: () => {}, ...explicitPortOptions });
  ok('第二实例直接复用，不新起', s2.reused === true && s2.instanceId === s1.instanceId);
  await s2.close();
  ok('复用实例的 close 不会杀掉真服务', !!(await discover(DIR, HOST)));

  // ---- 6 限流 ----
  console.log('\n限流：一个 agent 连打 50 条');
  const floodKey = crypto.randomBytes(24).toString('hex');
  let limited = 0;
  for (let i = 0; i < 50; i += 1) {
    const r = await post({ project: 'flood', from: 'flooder', body: `刷屏 ${i}`, agentKey: floodKey });
    if (r.status === 429) limited += 1;
  }
  ok('超量被拦下来了', limited > 0, `429 共 ${limited} 条`);

  // ---- 7 名字校验 ----
  console.log('\n名字校验：中文名、带斜杠的项目名');
  const badName = await post({ project: 'stress', from: '张三', body: 'x' });
  ok('中文 agent 名被拒', badName.status === 400);
  const badProj = await post({ project: '../etc', from: 'codex', body: 'x' });
  ok('路径穿越被拒', badProj.status === 400);

  // ---- 8 身份 ----
  console.log('\n身份：注册、锁定、认领');
  const reg = await fetch(api('/api/register'), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'locked_agent', project: 'ident' }),
  }).then((r) => r.json());
  ok('注册拿到固定 id', /^ag_[0-9a-f]{8}$/.test(String(reg.agent?.id)), `id=${reg.agent?.id}`);
  ok('注册返回 key', typeof reg.key === 'string' && reg.key.length >= 32);

  const noKey = await post({ project: 'ident', from: 'locked_agent', body: '不带 key' });
  ok('锁住之后不带 key 被拒', noKey.status === 409, `status=${noKey.status}`);

  const wrongKey = await post({ project: 'ident', from: 'locked_agent', body: '错的 key', agentKey: 'deadbeef' });
  ok('带错 key 被拒', wrongKey.status === 409);

  const goodKey = await post({ project: 'ident', from: 'locked_agent', body: '对的 key', agentKey: reg.key });
  ok('带对 key 能发', goodKey.status === 200, `status=${goodKey.status}`);
  ok('消息里记了 fromId', goodKey.data.msg?.fromId === reg.agent.id);

  const again = await post({ project: 'ident', from: 'locked_agent', body: '再发一条', agentKey: reg.key });
  ok('同一个 key 可以反复用', again.status === 200 && again.data.msg?.fromId === reg.agent.id);

  const auto = await post({ project: 'ident', from: 'fresh_agent', body: '第一次来' });
  ok('没注册过的名字自动建档', auto.status === 200 && /^ag_[0-9a-f]{8}$/.test(String(auto.data.agent?.id)));
  ok('自动建档当场锁定', auto.data.agent?.locked === true, '还是没锁');
  ok('锁定时把 key 交回来', typeof auto.data.agentKey === 'string' && auto.data.agentKey.length >= 32);

  const autoNoKey = await post({ project: 'ident', from: 'fresh_agent', body: '不带 key 再来' });
  ok('自动锁定之后不带 key 被拒', autoNoKey.status === 409, `status=${autoNoKey.status}`);

  const auto2 = await post({ project: 'ident', from: 'fresh_agent', body: '带 key 再来', agentKey: auto.data.agentKey });
  ok('自动签发的 key 能用，id 不变', auto2.status === 200 && auto2.data.msg?.fromId === auto.data.agent.id);

  // 客户端自带 key：服务端不存明文，也就不该把 key 再吐回来
  const ownKey = crypto.randomBytes(24).toString('hex');
  const own = await post({ project: 'ident', from: 'selfkey_agent', body: '自带 key', agentKey: ownKey });
  ok('客户端自带 key 能建档', own.status === 200 && /^ag_/.test(String(own.data.agent?.id)));
  ok('自带 key 时不回传明文', own.data.agentKey === null, `回了 ${String(own.data.agentKey).slice(0, 8)}`);
  const ownAgain = await post({ project: 'ident', from: 'selfkey_agent', body: '还用这把', agentKey: ownKey });
  ok('自带 key 可以反复用', ownAgain.status === 200 && ownAgain.data.msg?.fromId === own.data.agent.id);

  // 同一个 agent 并发发首条：本地先落盘同一把 key，服务端不会自己把自己锁在外面
  const raceKey = crypto.randomBytes(24).toString('hex');
  const race = await Promise.all([0, 1, 2, 3, 4].map((i) => post({
    project: 'ident', from: 'race_agent', body: `并发首条 ${i}`, clientKey: `race-${i}`, agentKey: raceKey,
  })));
  ok('并发首条全部成功（同一把 key）', race.every((r) => r.status === 200),
    `失败 ${race.filter((r) => r.status !== 200).length} 条`);
  ok('并发首条拿到同一个 id',
    new Set(race.map((r) => r.data.msg?.fromId)).size === 1);

  // id 是全局的，跟名字绑，不分频道。同一个名字在两个频道发言，id 必须是同一个。
  const crossKey = crypto.randomBytes(24).toString('hex');
  const m1 = await post({ project: 'ident', from: 'multi', body: '在 ident 说', agentKey: crossKey });
  const m2 = await post({ project: 'stress', from: 'multi', body: '在 stress 说', agentKey: crossKey });
  ok('跨频道是同一个 id', m1.data.msg?.fromId === m2.data.msg?.fromId, `${m1.data.msg?.fromId} vs ${m2.data.msg?.fromId}`);
  ok('两个频道都记进同一个档案',
    (await fetch(api('/api/who')).then((r) => r.json())).agents?.multi?.projects?.length === 2);

  // 身份也可以从 header 带，body 优先
  const hdrOk = await fetch(api('/api/post'), {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${crossKey}`, 'x-agent-name': 'multi' },
    body: JSON.stringify({ project: 'ident', body: '用 header 带身份' }),
  });
  const hdrData = await hdrOk.json();
  ok('header 带 key 和名字也认', hdrOk.status === 200 && hdrData.msg?.fromId === m1.data.msg?.fromId);
  const hdrBad = await fetch(api('/api/post'), {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-agent-key': '0'.repeat(48), 'x-agent-name': 'multi' },
    body: JSON.stringify({ project: 'ident', body: 'header 里带错 key' }),
  });
  ok('header 带错 key 被拒', hdrBad.status === 409, `status=${hdrBad.status}`);

  // 升级前的老条目（只有 {project, lastSeen}，没 id 没 key）第一次接入就锁定
  const legacyDir = path.join(DIR, 'legacy');
  fs.mkdirSync(legacyDir, { recursive: true });
  fs.writeFileSync(path.join(legacyDir, 'agents.json'), JSON.stringify({
    oldie: { project: 'ident', lastSeen: '2026-01-01T00:00:00+08:00' },
  }));
  const ls = new Store(legacyDir);
  const legacyId = ls.registry().oldie.id;
  const legacyPost = ls.post({ project: 'ident', from: 'oldie', body: '升级后第一次' });
  ok('老条目第一次发消息就锁定', !!ls.registry().oldie.keyHash);
  ok('老条目锁定时交出 key', typeof legacyPost.agentKey === 'string' && legacyPost.agentKey.length >= 32);
  ok('老条目 id 沿用原来那个', ls.registry().oldie.id === legacyId);
  let legacyBlocked = false;
  try { ls.post({ project: 'ident', from: 'oldie', body: '冒充' }); } catch (e) { legacyBlocked = e.code === 'NAME_TAKEN'; }
  ok('老条目锁定后不带 key 被拒', legacyBlocked);

  // 升级收尾：把所有还没锁的条目一次锁上，本地已有 key 的沿用不覆盖
  const sealDir = path.join(DIR, 'seal');
  fs.mkdirSync(sealDir, { recursive: true });
  fs.writeFileSync(path.join(sealDir, 'agents.json'), JSON.stringify({
    aaa: { project: 'ident', lastSeen: '2026-01-01T00:00:00+08:00' },
    bbb: { project: 'ident', lastSeen: '2026-01-02T00:00:00+08:00' },
  }));
  const ss = new Store(sealDir);
  const keep = crypto.randomBytes(24).toString('hex');
  const sealed = ss.sealUnlockedAgents({ by: 'selfcheck', keys: { bbb: keep } });
  ok('seal 锁上所有未锁条目', sealed.length === 2, `锁了 ${sealed.length} 个`);
  ok('seal 沿用本地已有的 key', sealed.find((s) => s.name === 'bbb')?.adopted === true);
  let sealBlocked = false;
  try { ss.post({ project: 'ident', from: 'aaa', body: '没 key 还想发' }); } catch (e) { sealBlocked = e.code === 'NAME_TAKEN'; }
  ok('seal 之后没 key 用不了', sealBlocked);
  ok('seal 之后沿用 key 的照常能用',
    ss.post({ project: 'ident', from: 'bbb', body: '我有 key', agentKey: keep }).msg.fromId ===
    sealed.find((s) => s.name === 'bbb').id);

  const who = await fetch(api('/api/who')).then((r) => r.json());
  ok('who 里能看到 id 和锁定状态',
    who.agents?.locked_agent?.id === reg.agent.id && who.agents?.locked_agent?.locked === true);
  ok('who 里看不到 key 哈希', who.agents?.locked_agent?.keyHash === undefined);

  const reclaim = await fetch(api('/api/register'), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'locked_agent' }),
  }).then((r) => r.json());
  ok('已锁的名字再注册拿不到 key', reclaim.key === null && reclaim.agent?.id === reg.agent.id);
  ok('已锁的名字再注册标记为不可用', reclaim.usable === false);

  const mine = await fetch(api('/api/register'), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'locked_agent', key: reg.key }),
  }).then((r) => r.json());
  ok('拿自己的 key 去注册标记为可用', mine.usable === true && mine.key === null);

  // key 丢了重新签发：旧 key 立刻失效，新 key 接上同一个 id
  const reset = await fetch(api('/api/reset-key'), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'locked_agent', key:reg.key, by: 'selfcheck' }),
  }).then((r) => r.json());
  ok('reset 签发新 key', typeof reset.key === 'string' && reset.key !== reg.key);
  const dead = await post({ project: 'ident', from: 'locked_agent', body: '旧 key', agentKey: reg.key });
  ok('reset 之后旧 key 立刻失效', dead.status === 409, `status=${dead.status}`);
  const rev = await post({ project: 'ident', from: 'locked_agent', body: '新 key', agentKey: reset.key });
  ok('reset 之后新 key 接上同一个 id', rev.status === 200 && rev.data.msg?.fromId === reg.agent.id);
  ok('reset 记了审计日志',
    fs.existsSync(path.join(DIR, '_identity.log')) &&
    fs.readFileSync(path.join(DIR, '_identity.log'), 'utf8').includes('locked_agent'));

  // forget 释放名字，之后重新用会拿到新 id
  await post({ project: 'ident', from: 'tempname', body: '先建一个', agentKey: crypto.randomBytes(24).toString('hex') });
  const fg = await fetch(api('/api/forget'), {
    method: 'POST',
    headers: { 'content-type': 'application/json', [OWNER_HEADER]:readManagementKey(DIR) },
    body: JSON.stringify({ name: 'tempname', by: 'selfcheck' }),
  }).then((r) => r.json());
  ok('forget 删掉条目并回报原 id', fg.ok === true && /^ag_[0-9a-f]{8}$/.test(String(fg.id)));
  const refg = await post({ project: 'ident', from: 'tempname', body: '重新来一次', agentKey: crypto.randomBytes(24).toString('hex') });
  ok('forget 之后名字能被重新占用，id 是新的', refg.status === 200 && refg.data.msg?.fromId !== fg.id);

  // ---- 9 频道与成员 ----
  console.log('\n频道与成员：建频道、拉人、踢人');
  const mk = await fetch(api('/api/projects'), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'teamroom', by: 'locked_agent' }),
  }).then((r) => r.json());
  ok('建频道成功', mk.ok === true && mk.project === 'teamroom');
  const dupProj = await fetch(api('/api/projects'), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'teamroom' }),
  });
  ok('重名频道被拒', dupProj.status === 409, `status=${dupProj.status}`);

  const whoAll = await fetch(api('/api/who')).then((r) => r.json());
  const gm = await fetch(api('/api/members?project=general')).then((r) => r.json());
  ok('主频道返回全部 agent',
    gm.main === true && gm.count === Object.keys(whoAll.agents).length,
    `${gm.count} vs ${Object.keys(whoAll.agents).length}`);

  const tm = await fetch(api('/api/members?project=teamroom')).then((r) => r.json());
  ok('新频道里只有建的人', tm.count === 1 && tm.members[0]?.name === 'locked_agent');

  await fetch(api('/api/invite'), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ project: 'teamroom', name: 'fresh_agent' }),
  });
  const tm2 = await fetch(api('/api/members?project=teamroom')).then((r) => r.json());
  ok('拉人之后出现在成员里', tm2.count === 2 && tm2.members.some((m) => m.name === 'fresh_agent'));
  ok('被拉进来但没发言的标成未参与',
    tm2.members.find((m) => m.name === 'fresh_agent')?.joined === false);

  const kickMain = await fetch(api('/api/kick'), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ project: 'general', name: 'fresh_agent' }),
  });
  // 403 而不是 400：不是参数写错了，是这个操作本身不允许
  ok('主频道不能踢人', kickMain.status === 403, `status=${kickMain.status}`);

  const kicked = await fetch(api('/api/kick'), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ project: 'teamroom', name: 'fresh_agent' }),
  });
  ok('普通频道能踢人', kicked.status === 200);
  const tm3 = await fetch(api('/api/members?project=teamroom')).then((r) => r.json());
  ok('踢完之后成员少一个', tm3.count === 1);

  // ---- 10 @ 触发启动命令 ----
  console.log('\n@ 触发：配了命令的名字，被 @ 就拉起来');
  const hookOut = path.join(DIR, 'hook-out.txt');
  fs.writeFileSync(path.join(DIR, 'hooks.json'), JSON.stringify({
    // desktopNotify 是配置项不是 agent。数组也是 object，不排掉的话会出现在
    // hooks 列表里，界面上就多出一个叫 desktopNotify 的假成员。
    desktopNotify: ['hookprobe'],
    hookprobe: {
      command: process.execPath,
      args: ['-e', `require('fs').appendFileSync(${JSON.stringify(hookOut)}, process.env.AGENT_CHAT_MSG_ID + '|' + process.env.AGENT_CHAT_PROJECT + '\\n')`],
      cooldownSec: 3600,
    },
  }, null, 2), 'utf8');

  const hk = await fetch(api('/api/hooks')).then((r) => r.json());
  ok('hooks 配置能读出来',
    hk.exists === true && hk.hooks.length === 1 && hk.hooks[0].name === 'hookprobe');
  ok('desktopNotify 不算一个 agent',
    !hk.hooks.some((h) => h.name === 'desktopNotify'),
    JSON.stringify(hk.hooks.map((h) => h.name)));

  const callerKey = crypto.randomBytes(24).toString('hex');
  await post({ project: 'ident', from: 'caller', body: '@hookprobe 你来看一下', agentKey: callerKey });
  await new Promise((r) => setTimeout(r, 1400));
  const fired = fs.existsSync(hookOut) ? fs.readFileSync(hookOut, 'utf8').trim() : '';
  ok('@ 之后命令被拉起来了', fired.includes('ident'), `输出 ${JSON.stringify(fired)}`);

  const beforeHook = fs.existsSync(hookOut) ? fs.readFileSync(hookOut, 'utf8') : '';
  await post({ project: 'ident', from: 'caller', body: '@hookprobe 再来一条', agentKey: callerKey });
  await new Promise((r) => setTimeout(r, 1000));
  const afterHook = fs.existsSync(hookOut) ? fs.readFileSync(hookOut, 'utf8') : '';
  ok('冷却期内不重复拉起', afterHook === beforeHook);

  const payloadFiles = fs.existsSync(path.join(DIR, '_hook-payload'))
    ? fs.readdirSync(path.join(DIR, '_hook-payload'))
    : [];
  ok('载荷文件写下来了', payloadFiles.length >= 1, `实际 ${payloadFiles.length} 个`);
  if (payloadFiles.length) {
    const pf = JSON.parse(fs.readFileSync(path.join(DIR, '_hook-payload', payloadFiles[0]), 'utf8'));
    ok('载荷里有正文和频道', pf.project === 'ident' && String(pf.body).includes('hookprobe'));
  }

  // 没配命令的名字，@ 了也不该拉起任何东西
  const outBefore = fs.existsSync(hookOut) ? fs.readFileSync(hookOut, 'utf8') : '';
  await post({ project: 'ident', from: 'caller', body: '@nohook 你好', agentKey: callerKey });
  await new Promise((r) => setTimeout(r, 700));
  ok('没配命令的名字不会被拉起',
    (fs.existsSync(hookOut) ? fs.readFileSync(hookOut, 'utf8') : '') === outBefore);

  // ---- 10b 单实例：上一轮没跑完，不重复拉起 ----
  //
  // 冷却只能防连发，防不了「这一轮跑得比冷却久」。两个进程同时读同一个 inbox
  // 会重复回复，所以拉起前要按名字看上一轮是否还活着。
  console.log('\n单实例：上一轮没结束就不拉新的');
  const slowOut = path.join(DIR, 'hook-slow.txt');
  const slowScript = `const fs=require('fs');fs.appendFileSync(${JSON.stringify(slowOut)},'start\\n');setTimeout(()=>{fs.appendFileSync(${JSON.stringify(slowOut)},'end\\n')},2600)`;
  fs.writeFileSync(path.join(DIR, 'hooks.json'), JSON.stringify({
    slowprobe: {
      command: process.execPath,
      args: ['-e', slowScript],
      // 0 就是真的不冷却，正好把单实例这道闸单独露出来
      cooldownSec: 0,
    },
  }, null, 2), 'utf8');

  const startsOf = () => (fs.existsSync(slowOut) ? (fs.readFileSync(slowOut, 'utf8').match(/start/g) || []).length : 0);
  await post({ project: 'ident', from: 'caller', body: '@slowprobe 第一条', agentKey: callerKey });
  await new Promise((r) => setTimeout(r, 700));
  ok('第一条被拉起来了', startsOf() === 1, `start 出现 ${startsOf()} 次`);

  await post({ project: 'ident', from: 'caller', body: '@slowprobe 第二条', agentKey: callerKey });
  await new Promise((r) => setTimeout(r, 700));
  ok('上一轮还在跑，第二条没被拉起', startsOf() === 1, `start 出现 ${startsOf()} 次`);

  const slowLog = fs.existsSync(path.join(DIR, '_hooks.log')) ? fs.readFileSync(path.join(DIR, '_hooks.log'), 'utf8') : '';
  ok('日志里说清了为什么跳过', /slowprobe 上一轮还没结束，跳过/.test(slowLog));

  // 等第一轮真跑完
  await new Promise((r) => setTimeout(r, 2400));
  ok('第一轮跑完了', fs.readFileSync(slowOut, 'utf8').includes('end'));

  await post({ project: 'ident', from: 'caller', body: '@slowprobe 第三条', agentKey: callerKey });
  await new Promise((r) => setTimeout(r, 700));
  ok('上一轮结束后能重新拉起', startsOf() === 2, `start 出现 ${startsOf()} 次`);

  // ---- 11 收件箱已读 ----
  console.log('\n收件箱：未读、标记已读、又来新的');
  const ibKey = crypto.randomBytes(24).toString('hex');
  await post({ project: 'ident', from: 'ibcaller', body: '@ibagent 第一条', agentKey: ibKey });
  await post({ project: 'ident', from: 'ibcaller', body: '@ibagent 第二条', agentKey: ibKey });

  const ib1 = await fetch(api('/api/inbox?agent=ibagent&unread=1')).then((r) => r.json());
  ok('未读能捞到两条 @', ib1.count === 2, `实际 ${ib1.count}`);

  const ibLast = ib1.messages[ib1.messages.length - 1];
  await fetch(api('/api/inbox/ack'), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ agent: 'ibagent', lastId: ibLast.id, lastTs: ibLast.ts }),
  });
  const ib2 = await fetch(api('/api/inbox?agent=ibagent&unread=1')).then((r) => r.json());
  ok('标记之后未读清空', ib2.count === 0, `实际 ${ib2.count}`);

  const ib3 = await fetch(api('/api/inbox?agent=ibagent')).then((r) => r.json());
  ok('全部模式还能看到那两条', ib3.count === 2, `实际 ${ib3.count}`);

  await post({ project: 'ident', from: 'ibcaller', body: '@ibagent 第三条', agentKey: ibKey });
  const ib4 = await fetch(api('/api/inbox?agent=ibagent&unread=1')).then((r) => r.json());
  ok('新来的一条又变成未读', ib4.count === 1 && String(ib4.messages[0].body).includes('第三条'));

  // ---- 11b 收件箱分页 ----
  // 未读比 limit 多的时候，以前是 slice(-N) 取最后 N 条，ack 一推游标，
  // 前面那些就被永久跨过去了。这里盯住三点：从头取、total 报全量、翻页不跳号。
  console.log('\n收件箱分页：超 limit 从头取，ack 之后接着往下');
  const pgKey = crypto.randomBytes(24).toString('hex');
  for (let i = 1; i <= 5; i += 1) {
    await post({ project: 'ident', from: 'pgcaller', body: `@pgagent 第${i}条`, agentKey: pgKey });
  }

  const pg1 = await fetch(api('/api/inbox?agent=pgagent&unread=1&limit=2')).then((r) => r.json());
  const pg1Bodies = pg1.messages.map((m) => String(m.body));
  ok('第一页只给 limit 条', pg1.count === 2, `实际 ${pg1.count}`);
  ok('total 报出全部未读', pg1.total === 5, `实际 ${pg1.total}`);
  ok('第一页是最早那两条',
    pg1Bodies.length === 2 && pg1Bodies[0].includes('第1条') && pg1Bodies[1].includes('第2条'),
    JSON.stringify(pg1Bodies));

  const ack1 = pg1.messages[pg1.messages.length - 1];
  await fetch(api('/api/inbox/ack'), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ agent: 'pgagent', lastId: ack1.id, lastTs: ack1.ts }),
  });

  const pg2 = await fetch(api('/api/inbox?agent=pgagent&unread=1&limit=2')).then((r) => r.json());
  const pg2Bodies = pg2.messages.map((m) => String(m.body));
  ok('第二页接着往下，不跳号',
    pg2Bodies.length === 2 && pg2Bodies[0].includes('第3条') && pg2Bodies[1].includes('第4条'),
    JSON.stringify(pg2Bodies));
  ok('剩余总数跟着减', pg2.total === 3, `实际 ${pg2.total}`);

  // ---- 12 @全体成员 和文件路径引用 ----
  console.log('\n@全体成员：展开成所有人；文件路径引用');
  const allKey = crypto.randomBytes(24).toString('hex');

  // @全体成员 展开的是这个频道的成员，不是整个注册表。
  // 拿频道成员和展开结果对，另外单独验一条：别的频道的人不能被喊到。
  const identMembers = (await fetch(api('/api/members?project=ident')).then((r) => r.json())).members
    .map((m) => m.name).sort();

  const allMsg = (await post({
    project: 'ident',
    from: 'allcaller',
    body: '@全体成员 都看一下 D:/work/a.mjs:120 这里',
    agentKey: allKey,
  })).data.msg;
  const allMentions = (allMsg.mentions || []).slice().sort();
  ok('@全体成员 标记成全体', allMsg.mentionsAll === true);
  ok('@全体成员 展开成这个频道的人',
    allMentions.length > 0 && allMentions.every((n) => identMembers.includes(n)),
    `展开 ${allMentions.length} 个（${allMentions.join(',')}），频道 ${identMembers.length} 人`);
  ok('@全体成员 不把「全体成员」本身当名字', !allMentions.includes('全体成员'));

  // 另建一个频道，放两个人进去，在这个频道里 @全体成员 不能喊到 ident 的人
  await fetch(api('/api/projects'), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'otherch', by: 'other1' }),
  });
  const key1 = crypto.randomBytes(24).toString('hex');
  const key2 = crypto.randomBytes(24).toString('hex');
  await post({ project: 'otherch', from: 'other1', body: '我在别的频道', agentKey: key1 });
  await post({ project: 'otherch', from: 'other2', body: '我也在', agentKey: key2 });

  const otherAll = (await post({
    project: 'otherch',
    from: 'other1',
    body: '@全体成员 这个频道的人都看下',
    agentKey: key1,
  })).data.msg;
  ok('别的频道 @全体成员 只喊本频道',
    JSON.stringify((otherAll.mentions || []).slice().sort()) === JSON.stringify(['other2']),
    JSON.stringify(otherAll.mentions));
  ok('别的频道 @全体成员 不喊 ident 的人',
    !(otherAll.mentions || []).some((n) => n === 'allcaller' || n === 'ibagent'),
    JSON.stringify(otherAll.mentions));

  const identInbox = await fetch(api('/api/inbox?agent=ibagent&unread=1')).then((r) => r.json());
  ok('跨频道的全体消息不会进 ident 的收件箱',
    !(identInbox.messages || []).some((m) => m.project === 'otherch'),
    `共 ${identInbox.count} 条`);

  ok('文件路径被解析出来', Array.isArray(allMsg.files) && allMsg.files.length === 1,
    JSON.stringify(allMsg.files));
  ok('路径和行号分开存', allMsg.files?.[0]?.path === 'D:/work/a.mjs' && allMsg.files?.[0]?.line === 120,
    JSON.stringify(allMsg.files?.[0]));

  const bs = (await post({ project: 'ident', from: 'allcaller', body: '反斜杠 D:\\work\\b.mjs 也行', agentKey: allKey })).data.msg;
  ok('反斜杠路径认', bs.files?.[0]?.path === 'D:\\work\\b.mjs', JSON.stringify(bs.files));

  const punc = (await post({ project: 'ident', from: 'allcaller', body: '看 D:/work/c.mjs，还有 D:/work/d.mjs。', agentKey: allKey })).data.msg;
  ok('尾部中文标点被剥掉',
    punc.files?.length === 2 && punc.files[0].path === 'D:/work/c.mjs' && punc.files[1].path === 'D:/work/d.mjs',
    JSON.stringify(punc.files?.map((f) => f.path)));

  const range = (await post({ project: 'ident', from: 'allcaller', body: 'D:/work/e.mjs:10-20', agentKey: allKey })).data.msg;
  ok('行号区间认', range.files?.[0]?.line === 10 && range.files?.[0]?.lineEnd === 20,
    JSON.stringify(range.files?.[0]));

  const rel = (await post({ project: 'ident', from: 'allcaller', body: '相对路径 src/store.mjs 不算', agentKey: allKey })).data.msg;
  ok('相对路径不当文件引用', Array.isArray(rel.files) && rel.files.length === 0);

  // https:// 里的 s:// 长得跟盘符路径一模一样，盘符前不排除英文字母就会被收进来。
  // 实测 https://302ai.cn/x 曾经在收件箱里显示成「文件 s://302ai.cn/x」。
  const url = (await post({ project: 'ident', from: 'allcaller', body: '可以借鉴 https://302ai.cn/ 这个站', agentKey: allKey })).data.msg;
  ok('URL 不当文件引用', Array.isArray(url.files) && url.files.length === 0, JSON.stringify(url.files));

  const urlMixed = (await post({ project: 'ident', from: 'allcaller', body: 'https://302ai.cn/a 和 D:/work/f.mjs', agentKey: allKey })).data.msg;
  ok('URL 和真路径混写只收路径',
    urlMixed.files?.length === 1 && urlMixed.files[0].path === 'D:/work/f.mjs',
    JSON.stringify(urlMixed.files?.map((f) => f.path)));

  const bare = (await post({ project: 'ident', from: 'allcaller', body: '@全体 单独写不算保留字', agentKey: allKey })).data.msg;
  ok('非保留字的 @全体 不触发全体语义，也不被当成人名',
    bare.body === '@全体 单独写不算保留字' && bare.mentionsAll === false && bare.mentions.length === 0,
    JSON.stringify({ body: bare.body, mentions: bare.mentions, mentionsAll: bare.mentionsAll }));

  // 保留字不能被注册成名字
  const reserved = await post({ project: 'ident', from: 'all', body: '我想叫 all', agentKey: crypto.randomBytes(24).toString('hex') });
  ok('all 是保留字，注册被拒', reserved.data.code === 'NAME_RESERVED', `code=${reserved.data.code}`);

  // @全体成员 展开的是注册表里的人（发过言或被注册过的）。
  // 从没露过面的名字不在注册表里，也就不会被喊到，这里一并钉住。
  const inboxCaller = await fetch(api('/api/inbox?agent=caller&unread=1')).then((r) => r.json());
  ok('@全体成员 进到别人的未读里',
    inboxCaller.messages?.some((m) => m.mentionsAll === true),
    `共 ${inboxCaller.count} 条：${JSON.stringify((inboxCaller.messages || []).map((m) => [m.from, String(m.body).slice(0, 20), m.mentionsAll]))}`);
  ok('从没露过面的名字不在全体里', !allMentions.includes('ibagent'));

  // ---- 13 收件人规则 ----
  console.log('\n收件人规则：普通消息不自动 @；回复自动 @ 原发送者');
  const rrAliceKey = crypto.randomBytes(24).toString('hex');
  const rrBobKey = crypto.randomBytes(24).toString('hex');
  const rrCarolKey = crypto.randomBytes(24).toString('hex');

  const rrBase = (await post({
    project: 'recipient-rules', from: 'rr-alice', body: '@rr-bob 请看基础消息', agentKey: rrAliceKey,
  })).data.msg;
  await post({
    project: 'recipient-rules', from: 'rr-bob', body: '@rr-alice 我已加入', agentKey: rrBobKey,
  });
  await post({
    project: 'recipient-rules', from: 'rr-carol', body: '@rr-alice 我也加入', agentKey: rrCarolKey,
  });
  const recipientRulesFile = path.join(DIR, 'recipient-rules.jsonl');
  const historicalPrefix = fs.readFileSync(recipientRulesFile, 'utf8');

  const directed = (await post({
    project: 'recipient-rules', from: 'rr-alice', body: '@rr-bob 只给 Bob', agentKey: rrAliceKey,
  })).data.msg;
  ok('明确 @ 一人时不扩散',
    JSON.stringify(directed.mentions) === JSON.stringify(['rr-bob']) && directed.mentionsAll === false,
    JSON.stringify({ body: directed.body, mentions: directed.mentions, mentionsAll: directed.mentionsAll }));

  const autoReply = (await post({
    project: 'recipient-rules', from: 'rr-bob', body: '收到', replyTo: rrBase.id, agentKey: rrBobKey,
  })).data.msg;
  ok('回复漏写 @ 时自动补原发送者',
    autoReply.body === '@rr-alice 收到' && JSON.stringify(autoReply.mentions) === JSON.stringify(['rr-alice']),
    JSON.stringify({ body: autoReply.body, mentions: autoReply.mentions }));

  const namedReply = (await post({
    project: 'recipient-rules', from: 'rr-bob', body: '@rr-alice 已经写了', replyTo: rrBase.id, agentKey: rrBobKey,
  })).data.msg;
  ok('回复已有原发送者时不重复补 @',
    namedReply.body === '@rr-alice 已经写了' && JSON.stringify(namedReply.mentions) === JSON.stringify(['rr-alice']),
    JSON.stringify({ body: namedReply.body, mentions: namedReply.mentions }));

  const fallback = (await post({
    project: 'recipient-rules', from: 'rr-alice', body: '漏写收件人', agentKey: rrAliceKey,
  })).data.msg;
  ok('普通消息没有显式 @ 时不改写正文或补全体',
    fallback.body === '漏写收件人' && fallback.mentionsAll === false && fallback.autoAll === false,
    JSON.stringify({ body: fallback.body, mentionsAll: fallback.mentionsAll, autoAll: fallback.autoAll }));
  ok('普通消息不产生任何收件人提及',
    Array.isArray(fallback.mentions) && fallback.mentions.length === 0,
    JSON.stringify(fallback.mentions));

  const missingReply = (await post({
    project: 'recipient-rules', from: 'rr-alice', body: '引用不存在', replyTo: 'missing-message-id', agentKey: rrAliceKey,
  })).data.msg;
  ok('不存在的 replyTo 不会虚构收件人或补全体',
    missingReply.body === '引用不存在' && missingReply.mentionsAll === false && missingReply.mentions.length === 0,
    JSON.stringify({ body: missingReply.body, mentions: missingReply.mentions }));

  const otherChannelBase = (await post({
    project: 'recipient-other', from: 'rr-outsider', body: '@rr-alice 另一频道',
    agentKey: crypto.randomBytes(24).toString('hex'),
  })).data.msg;
  const crossReply = (await post({
    project: 'recipient-rules', from: 'rr-bob', body: '跨频道引用', replyTo: otherChannelBase.id, agentKey: rrBobKey,
  })).data.msg;
  ok('跨频道 replyTo 不会 @ 另一频道发送者，也不补全体',
    crossReply.body === '跨频道引用' && crossReply.mentionsAll === false && !(crossReply.mentions || []).includes('rr-outsider'),
    JSON.stringify({ body: crossReply.body, mentions: crossReply.mentions }));

  const selfBase = (await post({
    project: 'recipient-rules', from: 'rr-alice', body: '@rr-bob 自己的原消息', agentKey: rrAliceKey,
  })).data.msg;
  const selfReply = (await post({
    project: 'recipient-rules', from: 'rr-alice', body: '回复自己', replyTo: selfBase.id, agentKey: rrAliceKey,
  })).data.msg;
  ok('回复自己的消息不会 @ 自己，也不补全体',
    selfReply.body === '回复自己' && selfReply.mentionsAll === false && !(selfReply.mentions || []).includes('rr-alice'),
    JSON.stringify({ body: selfReply.body, mentions: selfReply.mentions }));
  ok('启用新规则后不会改写既有消息',
    fs.readFileSync(recipientRulesFile, 'utf8').startsWith(historicalPrefix));

  const solo = (await post({
    project: 'recipient-solo', from: 'rr-solo', body: '单人频道消息', agentKey: crypto.randomBytes(24).toString('hex'),
  })).data.msg;
  ok('单人频道普通消息保持原文且不产生 @',
    solo.body === '单人频道消息' && solo.mentionsAll === false && solo.mentions.length === 0,
    JSON.stringify({ body: solo.body, mentions: solo.mentions, mentionsAll: solo.mentionsAll }));

  // ---- 14 频道绑项目 ----
  console.log('\n频道绑项目：建的时候带目录和说明');
  const dirs = await fetch(api('/api/agents-projects')).then((r) => r.json());
  ok('/api/agents-projects 能列项目', Array.isArray(dirs.projects) && dirs.projects.length >= 0,
    `根 ${dirs.root}，${dirs.projects?.length || 0} 个`);

  // 绑一个真实存在的项目目录名（不一定真的在这个根下，元数据只记名字）
  const bound = await fetch(api('/api/projects'), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'boundch', by: 'diruser', dir: 'lumedit', note: '修图软件那个项目' }),
  }).then((r) => r.json());
  ok('建频道时能带项目和说明', bound.meta?.dir === 'lumedit' && bound.meta?.note === '修图软件那个项目',
    JSON.stringify(bound.meta));

  const plist = await fetch(api('/api/projects')).then((r) => r.json());
  const boundInList = plist.projects.find((p) => p.name === 'boundch');
  ok('频道列表带回绑定信息', boundInList?.dir === 'lumedit' && boundInList?.note === '修图软件那个项目',
    JSON.stringify({ dir: boundInList?.dir, note: boundInList?.note }));

  // 没绑的频道不该有这些字段的值
  const plainCh = plist.projects.find((p) => p.name === 'ident');
  ok('没绑的频道是空的', !plainCh?.dir && !plainCh?.note, JSON.stringify({ dir: plainCh?.dir, note: plainCh?.note }));

  // 后改绑定
  const rebind = await fetch(api('/api/channel-meta'), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ project: 'boundch', dir: 'website', note: '改成网站那个了' }),
  }).then((r) => r.json());
  ok('能给已有频道改绑', rebind.meta?.dir === 'website' && rebind.meta?.note === '改成网站那个了',
    JSON.stringify(rebind.meta));

  // 解绑
  const unbind = await fetch(api('/api/channel-meta'), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ project: 'boundch', dir: null }),
  }).then((r) => r.json());
  ok('能解绑', unbind.meta?.dir === null, JSON.stringify(unbind.meta));

  // 目录名不合法要拒掉
  const badDir = await fetch(api('/api/channel-meta'), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ project: 'boundch', dir: '../../etc' }),
  });
  ok('非法目录名被拒', badDir.status === 400, `status=${badDir.status}`);

  const chineseDir = await fetch(api('/api/channel-meta'), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ project: 'boundch', dir: '中文项目', note: '中文目录绑定' }),
  }).then((r) => r.json());
  ok('中文项目目录可以绑定', chineseDir.meta?.dir === '中文项目', JSON.stringify(chineseDir.meta));
  await fetch(api('/api/channel-meta'), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ project: 'boundch', dir: null }),
  });

  // 元数据要落盘，服务重启后还在
  const channelsFile = path.join(DIR, 'channels.json');
  ok('绑定信息落盘了', fs.existsSync(channelsFile), channelsFile);

  // ---- 14 频道改名 ----
  //
  // 名字散在四个地方：jsonl 文件名、每条消息的 project 字段、channels.json 的键、
  // 成员关系和游标。改完要挨个查，漏一处就会出现「收件箱里还有旧频道」这种事。
  console.log('\n频道改名：文件、消息、成员、游标一起迁');
  const rk = crypto.randomBytes(24).toString('hex');
  await post({ project: 'boundch', from: 'renuser', body: '改名之前说一句', agentKey: rk });
  await post({ project: 'boundch', from: 'renuser', body: '再说一句', agentKey: rk });

  const before = await fetch(api('/api/messages?project=boundch')).then((r) => r.json());
  const lastId = before.messages[before.messages.length - 1].id;
  // 游标也设一个，看改名会不会跟着走
  await fetch(api('/api/cursor'), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ agent: 'renuser', project: 'boundch', lastId }),
  });

  const ren = await fetch(api('/api/rename-project'), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ from: 'boundch', to: 'renamed' }),
  }).then((r) => r.json());
  ok('改名接口通', ren.ok === true && ren.project === 'renamed', JSON.stringify(ren));
  ok('旧文件没了', !fs.existsSync(path.join(DIR, 'boundch.jsonl')));
  ok('新文件在', fs.existsSync(path.join(DIR, 'renamed.jsonl')));

  const afterMsgs = await fetch(api('/api/messages?project=renamed')).then((r) => r.json());
  ok('消息跟着过去了', afterMsgs.count === 2, `count=${afterMsgs.count}`);
  ok('消息里的 project 字段改成新名', afterMsgs.messages.every((m) => m.project === 'renamed'),
    JSON.stringify(afterMsgs.messages.map((m) => m.project)));

  const renList = await fetch(api('/api/projects')).then((r) => r.json());
  ok('频道列表里是新名', renList.projects.some((p) => p.name === 'renamed')
    && !renList.projects.some((p) => p.name === 'boundch'));
  ok('改名把绑定信息带过去',
    renList.projects.find((p) => p.name === 'renamed')?.dir === null,
    JSON.stringify(renList.projects.find((p) => p.name === 'renamed')));

  const renMembers = await fetch(api('/api/members?project=renamed')).then((r) => r.json());
  ok('成员关系跟到新频道', renMembers.members.some((m) => m.name === 'renuser'),
    JSON.stringify(renMembers.members.map((m) => m.name)));

  const renCursor = await fetch(api('/api/cursor?agent=renuser')).then((r) => r.json());
  ok('游标键换成新名', renCursor.cursor?.renamed?.lastId === lastId
    && !('boundch' in (renCursor.cursor || {})),
    JSON.stringify(Object.keys(renCursor.cursor || {})));

  const renTo = await fetch(api('/api/rename-project'), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ from: 'renamed', to: 'ident' }),
  });
  ok('改成已存在的名字被拒', renTo.status === 409, `status=${renTo.status}`);

  const renMain = await fetch(api('/api/rename-project'), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ from: 'general', to: 'main' }),
  });
  ok('general 不给改名', renMain.status === 403, `status=${renMain.status}`);

  const renMissing = await fetch(api('/api/rename-project'), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ from: 'nosuchchannel', to: 'whatever' }),
  });
  ok('改不存在的频道报 404', renMissing.status === 404, `status=${renMissing.status}`);

  // ---- 15 删频道 ----
  console.log('\n删频道：消息挪到 _deleted 留底，成员和游标清干净');
  const del = await fetch(api('/api/delete-project'), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ project: 'renamed' }),
  }).then((r) => r.json());
  ok('删除接口通', del.ok === true && del.deleted === true, JSON.stringify(del));
  ok('消息条数报对了', del.count === 2, `count=${del.count}`);
  ok('频道文件挪走了', !fs.existsSync(path.join(DIR, 'renamed.jsonl')));
  ok('留底文件在 _deleted 里', !!del.archived && fs.existsSync(del.archived), del.archived);
  ok('留底文件里消息没丢',
    !!del.archived && fs.readFileSync(del.archived, 'utf8').split('\n').filter(Boolean).length === 2);

  const delList = await fetch(api('/api/projects')).then((r) => r.json());
  ok('频道列表里没了', !delList.projects.some((p) => p.name === 'renamed'));
  ok('成员关系也清了', !(delList.agents.renuser?.projects || []).includes('renamed'),
    JSON.stringify(delList.agents.renuser?.projects));

  const delCursor = await fetch(api('/api/cursor?agent=renuser')).then((r) => r.json());
  ok('游标里的键清掉了', !('renamed' in (delCursor.cursor || {})),
    JSON.stringify(Object.keys(delCursor.cursor || {})));

  const delMain = await fetch(api('/api/delete-project'), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ project: 'general' }),
  });
  ok('general 不给删', delMain.status === 403, `status=${delMain.status}`);

  const delMissing = await fetch(api('/api/delete-project'), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ project: 'nosuchchannel' }),
  });
  ok('删不存在的频道报 404', delMissing.status === 404, `status=${delMissing.status}`);

  // 同名重建不该带着旧成员
  const rebuild = await fetch(api('/api/projects'), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'renamed' }),
  }).then((r) => r.json());
  const rebuildMembers = await fetch(api('/api/members?project=renamed')).then((r) => r.json());
  ok('同名重建不带旧成员', rebuild.ok === true
    && !rebuildMembers.members.some((m) => m.name === 'renuser'),
    JSON.stringify(rebuildMembers.members.map((m) => m.name)));

  // ---- 16 界面的 key 存在数据目录里 ----
  //
  // 界面原来只把 key 存 localStorage，那是按 origin 分的，端口一变（7788 被占就换 7789）
  // 就是另一份存储，换安装目录 userData 变了也一样。表现是每次重进都要重新接管名字。
  // 现在 key 存数据目录，界面读不到本地缓存就问服务端要。
  console.log('\n界面身份：key 存数据目录，不靠 localStorage');
  const uiKey = 'f'.repeat(48);
  const lockUi = await post({ project: 'general', from: 'uikeyuser', body: '占个名字', agentKey: uiKey });
  ok('先把名字锁上', lockUi.status === 200, `status=${lockUi.status}`);

  const noKeyYet = await fetch(api('/api/key?name=uikeyuser')).then((r) => r.json());
  ok('还没存时读到 null', noKeyYet.key === null, JSON.stringify(noKeyYet));

  const putKey = await fetch(api('/api/key'), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'uikeyuser', key: uiKey }),
  }).then((r) => r.json());
  ok('能写进数据目录', putKey.saved === true, JSON.stringify(putKey));

  const gotKey = await fetch(api('/api/key?name=uikeyuser')).then((r) => r.json());
  ok('HTTP不导出明文但确认已保存', gotKey.key === null && gotKey.hasKey === true, JSON.stringify(gotKey));
  ok('落的是 .agents 下的文件',
    fs.existsSync(path.join(DIR, '.agents', 'uikeyuser.key')));

  const keyBadName = await fetch(api('/api/key?name=' + encodeURIComponent('../etc'))).then((r) => r.status);
  ok('非法名字被拒', keyBadName === 400, `status=${keyBadName}`);

  const uiBefore = await fetch(api('/api/ui-identity')).then((r) => r.json());
  ok('未记录界面身份时返回 null', uiBefore.name === null, JSON.stringify(uiBefore));

  const uiUnknown = await fetch(api('/api/ui-identity'), {
    method: 'POST',
    headers: { 'content-type': 'application/json', [OWNER_HEADER]:readManagementKey(DIR) },
    body: JSON.stringify({ name: 'no_such_ui_user' }),
  }).then((r) => r.status);
  ok('不能给不存在的身份写界面绑定', uiUnknown === 404, `status=${uiUnknown}`);

  const uiSave = await fetch(api('/api/ui-identity'), {
    method: 'POST',
    headers: { 'content-type': 'application/json', [OWNER_HEADER]:readManagementKey(DIR) },
    body: JSON.stringify({ name: 'uikeyuser', key:uiKey }),
  }).then((r) => r.json());
  ok('能记录当前界面身份名', uiSave.ok === true && uiSave.name === 'uikeyuser', JSON.stringify(uiSave));

  const uiAfter = await fetch(api('/api/ui-identity')).then((r) => r.json());
  ok('重启后能读回界面身份名', uiAfter.name === 'uikeyuser', JSON.stringify(uiAfter));

  // 读回来的 key 拿去发言，应该通
  const useKey = await post({ project: 'general', from: 'uikeyuser', body: '用数据目录里那把 key', agentKey: s1.identityAdmin.restore('uikeyuser')?.key });
  ok('读回来的 key 真能用', useKey.status === 200, `status=${useKey.status}`);

  // ---- 17 项目清单里的总结份数 ----
  //
  // 这里踩过一次：原来只认 总结/PROJECT-SUMMARY.md，而实际 11 个项目里只有 lumedit
  // 用了这个统一文件名，其余叫「说明书01-xxx.md」。结果界面上十个项目全标「没写总结」，
  // 明明都有内容。改成数目录里的文件，另外单独标出有没有那份统一的。
  console.log('\n项目清单：总结要数份数，不能只看有没有 PROJECT-SUMMARY.md');
  const agRoot = path.join(DIR, 'fakeagents');
  const mkSummary = (proj, files) => {
    const d = path.join(agRoot, proj, '总结');
    fs.mkdirSync(d, { recursive: true });
    for (const f of files) fs.writeFileSync(path.join(d, f), 'x');
  };
  mkSummary('withsum', ['PROJECT-SUMMARY.md', '说明书01-a.md']);
  mkSummary('loose', ['说明书01-a.md', '00-经验总结.txt']);
  mkSummary('emptydir', []);
  fs.mkdirSync(path.join(agRoot, 'nodir'), { recursive: true });

  process.env.AGENT_CHAT_AGENTS_DIR = agRoot;
  const fakeDirs = await fetch(api('/api/agents-projects')).then((r) => r.json());
  delete process.env.AGENT_CHAT_AGENTS_DIR;

  const byName = Object.fromEntries(fakeDirs.projects.map((p) => [p.name, p]));
  ok('有统一那份的同时报出份数',
    byName.withsum?.hasSummary === true && byName.withsum?.summaryCount === 2,
    JSON.stringify(byName.withsum));
  ok('零散总结数份数，hasSummary 为假',
    byName.loose?.hasSummary === false && byName.loose?.summaryCount === 2,
    JSON.stringify(byName.loose));
  ok('空的总结目录算 0', byName.emptydir?.summaryCount === 0, JSON.stringify(byName.emptydir));
  ok('没有总结目录也算 0', byName.nodir?.summaryCount === 0, JSON.stringify(byName.nodir));

  const appearanceModuleResponse = await fetch(api('/appearance.mjs'));
  ok('浏览器模块使用 JavaScript MIME', appearanceModuleResponse.status === 200
    && String(appearanceModuleResponse.headers.get('content-type')).startsWith('text/javascript'),
    `status=${appearanceModuleResponse.status} type=${appearanceModuleResponse.headers.get('content-type')}`);

  await s1.close();
  ok('关掉之后运行时文件清干净', !fs.existsSync(path.join(DIR, '_runtime.json')));
  ok('关掉之后锁也清了', !fs.existsSync(path.join(DIR, '_server.lock')));

  // ---- 18 桌面设置：默认、校验、原子落盘 ----
  console.log('\n桌面设置：默认、校验、原子落盘');
  let settingsMod = null;
  try { settingsMod = await import('../electron/app-settings.mjs'); } catch {}
  ok('设置控制器模块存在', !!settingsMod);
  if (settingsMod) {
    const settingsDir = path.join(DIR, 'app-user-data');
    const ctl = settingsMod.createAppSettings({ dir: settingsDir });
    const initial = ctl.snapshot();
    ok('首次启动使用安全默认值', initial.closeAction === 'ask'
      && initial.appearance?.mode === 'system'
      && initial.appearance?.accent === '#2563EB'
      && initial.appearance?.font === 'system', JSON.stringify(initial));
    ok('读取默认值不会提前创建文件', !fs.existsSync(path.join(settingsDir, 'app-settings.json')));

    for (const action of ['ask', 'tray', 'quit']) {
      ctl.update({ closeAction: action });
      ok(`关闭行为 ${action} 可保存`, ctl.snapshot().closeAction === action);
    }
    ok('保存后设置文件存在', fs.existsSync(path.join(settingsDir, 'app-settings.json')));
    ok('原子写临时文件没有残留', !fs.existsSync(path.join(settingsDir, 'app-settings.json.tmp')));

    ctl.update({
      appearance: {
        mode: 'custom', accent: '#FF6600', background: '#000000', foreground: '#757575', font: 'microsoft-yahei',
      },
    });
    const reopened = settingsMod.createAppSettings({ dir: settingsDir }).snapshot();
    ok('重开控制器能读回完整外观', reopened.appearance.mode === 'custom'
      && reopened.appearance.accent === '#FF6600'
      && reopened.appearance.background === '#000000'
      && reopened.appearance.foreground === '#757575'
      && reopened.appearance.font === 'microsoft-yahei', JSON.stringify(reopened));
    ok('黑白对比度是 21', Math.abs(settingsMod.contrastRatio('#000000', '#FFFFFF') - 21) < 0.001);

    const beforeBad = JSON.stringify(ctl.snapshot());
    const badPatches = [
      { closeAction: 'hide' },
      { appearance: { ...ctl.snapshot().appearance, accent: 'blue' } },
      { appearance: { ...ctl.snapshot().appearance, font: 'comic-sans' } },
      { appearance: { mode: 'custom', accent: '#2563EB', background: '#777777', foreground: '#777778', font: 'system' } },
    ];
    for (const bad of badPatches) {
      let rejected = false;
      try { ctl.update(bad); } catch { rejected = true; }
      ok('非法设置被拒绝', rejected);
      ok('拒绝后内存状态不变', JSON.stringify(ctl.snapshot()) === beforeBad);
    }

    const mixedDir = path.join(DIR, 'mixed-user-data');
    fs.mkdirSync(mixedDir, { recursive: true });
    fs.writeFileSync(path.join(mixedDir, 'app-settings.json'), JSON.stringify({
      closeAction: 'tray',
      appearance: { mode: 'dark', accent: '坏颜色', background: '#101010', foreground: '#F0F0F0', font: 'segoe-ui' },
    }));
    const mixed = settingsMod.createAppSettings({ dir: mixedDir }).snapshot();
    ok('损坏配置只回退坏字段', mixed.closeAction === 'tray'
      && mixed.appearance.mode === 'dark'
      && mixed.appearance.accent === '#2563EB'
      && mixed.appearance.background === '#101010'
      && mixed.appearance.foreground === '#F0F0F0'
      && mixed.appearance.font === 'segoe-ui', JSON.stringify(mixed));

    console.log('\n桌面设置接口：可用与不可用路径');
    const settingsApiDir = path.join(DIR, 'settings-api-data');
    const settingsApiCtl = settingsMod.createAppSettings({ dir: path.join(DIR, 'settings-api-user') });
    const settingsServer = await startServer({
      dir: settingsApiDir, port: PORT + 20, host: HOST, reuse: false, onLog: () => {}, appSettings: settingsApiCtl, ...explicitPortOptions,
    });
    const settingsBase = `http://${HOST}:${settingsServer.port}`;
    const getSettings = await fetch(settingsBase + '/api/app-settings');
    const getSettingsJson = await getSettings.json();
    ok('桌面壳设置接口标记为可用', getSettings.status === 200 && getSettingsJson.available === true,
      `status=${getSettings.status} ${JSON.stringify(getSettingsJson)}`);

    const savedSettingsRes = await fetch(settingsBase + '/api/app-settings', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ closeAction: 'tray' }),
    });
    const savedSettings = await savedSettingsRes.json();
    ok('接口能保存关闭行为', savedSettingsRes.status === 200 && savedSettings.closeAction === 'tray');

    const savedAppearanceRes = await fetch(settingsBase + '/api/app-settings', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        appearance: { mode: 'light', accent: '#7C3AED', background: '#F6F7F9', foreground: '#1C1F24', font: 'segoe-ui' },
      }),
    });
    const savedAppearance = await savedAppearanceRes.json();
    ok('接口能保存完整外观', savedAppearanceRes.status === 200
      && savedAppearance.appearance?.mode === 'light'
      && savedAppearance.appearance?.accent === '#7C3AED', JSON.stringify(savedAppearance));

    const beforeInvalidApi = JSON.stringify(settingsApiCtl.snapshot());
    const invalidSettingsRes = await fetch(settingsBase + '/api/app-settings', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        appearance: { mode: 'custom', accent: '#2563EB', background: '#777777', foreground: '#777778', font: 'system' },
      }),
    });
    ok('接口拒绝低对比度外观', invalidSettingsRes.status === 400, `status=${invalidSettingsRes.status}`);
    ok('接口拒绝后设置不变', JSON.stringify(settingsApiCtl.snapshot()) === beforeInvalidApi);
    await settingsServer.close();

    const bareDir = path.join(DIR, 'bare-settings-api');
    const bareServer = await startServer({ dir: bareDir, port: PORT + 21, host: HOST, reuse: false, onLog: () => {}, ...explicitPortOptions });
    const bareBase = `http://${HOST}:${bareServer.port}`;
    const bareGet = await fetch(bareBase + '/api/app-settings');
    const bareGetJson = await bareGet.json();
    ok('独立服务明确设置不可用', bareGet.status === 200 && bareGetJson.available === false
      && bareGetJson.closeAction === 'ask', `status=${bareGet.status} ${JSON.stringify(bareGetJson)}`);
    const barePost = await fetch(bareBase + '/api/app-settings', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ closeAction: 'quit' }),
    });
    ok('独立服务不伪装已保存', barePost.status === 400, `status=${barePost.status}`);
    await bareServer.close();
  }

  // ---- 19 窗口关闭策略：显式退出、托盘兜底 ----
  console.log('\n窗口关闭策略：显式退出、托盘兜底');
  let lifecycleMod = null;
  try { lifecycleMod = await import('../electron/window-lifecycle.mjs'); } catch {}
  ok('窗口生命周期模块存在', !!lifecycleMod);
  if (lifecycleMod) {
    const resolve = lifecycleMod.resolveCloseAction;
    ok('显式退出永远直接退出', ['ask', 'tray', 'quit', 'bad'].every((preference) =>
      resolve({ preference, explicitQuit: true, trayAvailable: true }) === 'quit'));
    ok('询问模式保持询问', resolve({ preference: 'ask', explicitQuit: false, trayAvailable: true }) === 'ask');
    ok('退出模式保持退出', resolve({ preference: 'quit', explicitQuit: false, trayAvailable: true }) === 'quit');
    ok('托盘可用时可以隐藏', resolve({ preference: 'tray', explicitQuit: false, trayAvailable: true }) === 'tray');
    ok('托盘不可用时回落询问', resolve({ preference: 'tray', explicitQuit: false, trayAvailable: false }) === 'ask');
    ok('未知行为回落询问', resolve({ preference: 'unknown', explicitQuit: false, trayAvailable: true }) === 'ask');
  }

  // ---- 20 外观计算：模式、字体、颜色、对比度 ----
  console.log('\n外观计算：模式、字体、颜色、对比度');
  let appearanceMod = null;
  try { appearanceMod = await import('../ui/appearance.mjs'); } catch {}
  ok('外观计算模块存在', !!appearanceMod);
  if (appearanceMod) {
    const baseAppearance = {
      mode: 'system', accent: '#2563eb', background: '#0d0f13', foreground: '#e6e8eb', font: 'system',
    };
    const systemLight = appearanceMod.appearanceToCss(baseAppearance, { systemDark: false });
    const systemDark = appearanceMod.appearanceToCss(baseAppearance, { systemDark: true });
    ok('跟随系统能解析浅色', systemLight.theme === 'light' && systemLight.vars['--bg'] === '#F6F7F9');
    ok('跟随系统能解析深色', systemDark.theme === 'dark' && systemDark.vars['--bg'] === '#0D0F13');
    ok('明确浅色不受系统深色影响',
      appearanceMod.appearanceToCss({ ...baseAppearance, mode: 'light' }, { systemDark: true }).theme === 'light');
    ok('明确深色不受系统浅色影响',
      appearanceMod.appearanceToCss({ ...baseAppearance, mode: 'dark' }, { systemDark: false }).theme === 'dark');

    const custom = appearanceMod.appearanceToCss({
      mode: 'custom', accent: '#ff6600', background: '#101820', foreground: '#f2f2f2', font: 'microsoft-yahei',
    });
    ok('自定义颜色规范成大写并写进变量', custom.theme === 'custom'
      && custom.vars['--accent'] === '#FF6600'
      && custom.vars['--bg'] === '#101820'
      && custom.vars['--text'] === '#F2F2F2', JSON.stringify(custom));
    ok('微软雅黑映射到固定字体栈', custom.fontFamily === '"Microsoft YaHei", "Segoe UI", sans-serif');
    ok('Segoe UI 映射到固定字体栈', appearanceMod.appearanceToCss({ ...baseAppearance, font: 'segoe-ui' }).fontFamily
      === '"Segoe UI", "Microsoft YaHei", sans-serif');
    ok('系统字体映射包含平台回退', systemLight.fontFamily
      === '-apple-system, "Segoe UI", "Microsoft YaHei", sans-serif');
    ok('外观模块黑白对比度是 21', Math.abs(appearanceMod.contrastRatio('#000000', '#ffffff') - 21) < 0.001);
    ok('相近颜色对比度低于 4.5', appearanceMod.contrastRatio('#777777', '#777778') < 4.5);
  }

  // ---- 13b 更新检查：网络抖动要重试，报错要说清是网络还是清单 ----
  console.log('\n更新检查：重试与报错');
  {
    const { checkForUpdate, candidateUrls } = await import('../src/update.mjs');
    const src = { url: 'https://example.invalid/update.json' };
    // 更新完整性为必要条件；仍用同一合成清单与相同网络重试断言。
    const oldAsset = 'https://github.com/shiraijikuu/AgentChat/releases/download/V1.0.0/';
    const okRes = { ok: true, status: 200, json: async () => ({
      version: '1.0.0', build: 99,
      downloads: { windows: oldAsset + 'AgentChat-1.0.0-setup.exe', windowsZip: oldAsset + 'AgentChat-1.0.0-win.zip' },
      sha256: 'a'.repeat(64), size: 42, sha256Zip: 'b'.repeat(64), sizeZip: 43,
    }) };
    const netErr = () => { const e = new Error('fetch failed'); e.cause = { code: 'ECONNRESET' }; return e; };

    // 前两次网络错误，第三次成功
    let calls = 0;
    const flaky = async () => { calls += 1; if (calls < 3) throw netErr(); return okRes; };
    const r1 = await checkForUpdate({ localVersion: '1.0.0', localBuild: 22, source: src, fetchImpl: flaky });
    ok('抖动两次后第三次成功', r1.kind === 'rebuilt' && calls === 3, `kind=${r1.kind} calls=${calls}`);

    // 一直失败：报错要带地址和原因，并且说清试了几次
    let calls2 = 0;
    const dead = async () => { calls2 += 1; throw netErr(); };
    const r2 = await checkForUpdate({ localVersion: '1.0.0', localBuild: 22, source: src, fetchImpl: dead });
    ok('一直失败时报错带地址和原因',
      r2.kind === 'error' && r2.message.includes('example.invalid') && r2.message.includes('ECONNRESET'), r2.message);
    ok('一直失败时报错说清试了几次', /试了 3 次/.test(r2.message), r2.message);
    ok('重试次数没有失控', calls2 === 3, `实际 ${calls2}`);

    // 404 是地址问题，重试没意义
    let calls3 = 0;
    const notFound = async () => { calls3 += 1; return { ok: false, status: 404, json: async () => ({}) }; };
    const r3 = await checkForUpdate({ localVersion: '1.0.0', localBuild: 22, source: src, fetchImpl: notFound });
    ok('404 不重试', calls3 === 1 && r3.kind === 'error' && r3.message.includes('404'), `calls=${calls3} msg=${r3.message}`);

    // 5xx 是服务端临时问题，要重试
    let calls4 = 0;
    const boom = async () => { calls4 += 1; return { ok: false, status: 503, json: async () => ({}) }; };
    const r4 = await checkForUpdate({ localVersion: '1.0.0', localBuild: 22, source: src, fetchImpl: boom });
    ok('503 会重试', calls4 === 3 && r4.kind === 'error', `calls=${calls4}`);

    // 主入口一直被重置，换镜像
    const seen = [];
    const mirrorOk = async (u) => {
      const host = new URL(u).hostname;
      seen.push(host);
      if (host === 'cdn.jsdelivr.net') throw netErr();
      return okRes;
    };
    const r5 = await checkForUpdate({
      localVersion: '1.0.0',
      localBuild: 22,
      source: { url: 'https://cdn.jsdelivr.net/gh/shiraijikuu/AgentChat@main/update.json' },
      fetchImpl: mirrorOk,
    });
    ok('主入口不通时换镜像能成功', r5.kind === 'rebuilt', `kind=${r5.kind}`);
    ok('换的是 fastly 入口', seen.includes('fastly.jsdelivr.net'), JSON.stringify([...new Set(seen)]));
    ok('主入口试满 3 次才换', seen.filter((h) => h === 'cdn.jsdelivr.net').length === 3,
      `实际 ${seen.filter((h) => h === 'cdn.jsdelivr.net').length}`);

    ok('非 jsdelivr 源不展开镜像', candidateUrls('https://example.invalid/x.json').length === 1);
    ok('jsdelivr 源展开成三个候选', candidateUrls('https://cdn.jsdelivr.net/gh/a/b@main/x.json').length === 3);
  }

  // ---- 14 桌面版接管源码态服务 ----
  // 源码态服务占着端口时，桌面版直接复用它，结果更新能力没了、跑的还可能是旧代码。
  // 这里起一个真的源码态服务，看接管逻辑会不会把它收掉。
  console.log('\n桌面版启动：端口被源码态服务占着时要接管');
  {
    const tkDir = path.join(HERE, '.testdata-takeover');
    const tkPort = PORT + 7;
    rmrf(tkDir);
    fs.mkdirSync(tkDir, { recursive: true });

    const child = spawn(process.execPath, [path.join(HERE, '..', 'src', 'standalone.mjs')], {
      env: { ...process.env, AGENT_CHAT_DIR: tkDir, AGENT_CHAT_PORT: String(tkPort) },
      stdio: 'ignore',
    });
    child.unref();

    const upDeadline = Date.now() + 15000;
    let up = false;
    while (Date.now() < upDeadline) {
      if(explicitPort!==undefined){
        let ownRuntime=null;
        try{ownRuntime=JSON.parse(fs.readFileSync(path.join(tkDir,'_runtime.json'),'utf8'));}catch{}
        if(ownRuntime && (ownRuntime.pid!==child.pid || ownRuntime.port!==tkPort)){
          try{child.kill();}catch{}
          throw new Error('Isolated takeover fixture did not bind the exact requested port');
        }
        if(!ownRuntime){await new Promise(r=>setTimeout(r,100));continue;}
      }
      try {
        const r = await fetch(`http://${HOST}:${tkPort}/api/health`, { signal: AbortSignal.timeout(300) });
        if (r.ok) { up = true; break; }
      } catch { /* 还没起来 */ }
      await new Promise((r) => setTimeout(r, 100));
    }
    ok('源码态服务起来了', up);

    const rt = (() => { try { return JSON.parse(fs.readFileSync(path.join(tkDir, '_runtime.json'), 'utf8')); } catch { return null; } })();
    ok('运行时记录写着 electron: false', rt && rt.electron === false, JSON.stringify(rt && { electron: rt.electron, pid: rt.pid }));

    if(explicitPort!==undefined && (!up || !rt || rt.pid!==child.pid || rt.port!==tkPort)){
      try{child.kill();}catch{}
      throw new Error('Refuse takeover of a process other than the isolated child');
    }
    const aliveBefore = (() => { try { process.kill(rt.pid, 0); return true; } catch { return false; } })();
    const verdict = await takeOverFromSourceServer({ dir: tkDir, port: tkPort });
    const aliveAfter = (() => { try { process.kill(rt.pid, 0); return true; } catch { return false; } })();

    ok('判定为接管', verdict === 'taken-over', `实际 ${verdict}`);
    ok('源码态进程被停掉', aliveBefore && !aliveAfter);
    const portFree = await (async () => {
      try {
        await fetch(`http://${HOST}:${tkPort}/api/health`, { signal: AbortSignal.timeout(300) });
        return false;
      } catch { return true; }
    })();
    ok('端口已释放，桌面版能自己起', portFree);

    // 端口空了再调一次，不该再动手
    ok('端口空了返回 none', (await takeOverFromSourceServer({ dir: tkDir, port: tkPort })) === 'none');

    // 记录写着 electron: true 说明是另一个桌面版实例，只能复用，不能杀
    fs.writeFileSync(path.join(tkDir, '_runtime.json'), JSON.stringify({ pid: process.pid, port: tkPort, electron: true }));
    ok('另一个桌面版实例不动手', (await takeOverFromSourceServer({ dir: tkDir, port: tkPort })) === 'kept');

    rmrf(tkDir);
  }

  rmrf(DIR);

  // ---- 文件引用解析：落盘契约与读时装饰 ----
  // 这一组不依赖服务，纯函数。用例在 test/parse_files.test.mjs 里跑全量，
  // 这里只挑几条最关键的塞进自检，保证「改了 store.mjs 忘了跑那个文件」也能被发现。
  console.log('\n文件引用：落盘契约与读时装饰');
  {
    const { parseFileRefs, decorateFiles } = await import('../src/store.mjs');

    const r1 = parseFileRefs('看 `E:\\a\\b.txt` 这个文件');
    ok('显式分隔优先', r1.files.length === 1 && r1.files[0].path === 'E:\\a\\b.txt' && r1.candidates.length === 0);

    const r2 = parseFileRefs('见 https://302ai.cn/x 这个');
    ok('协议头不误收', r2.files.length === 0 && r2.candidates.length === 0);

    const r3 = parseFileRefs('看 E:\\docs\\report最终版.txt 吧');
    ok('CJK 边界出候选不进 files', r3.files.length === 0 && r3.candidates.length === 1
      && r3.candidates[0].reason === 'cjk-ascii-boundary');

    const r4 = parseFileRefs('先看 E:\\a\\b.mjs 再看 E:\\a\\b.mjs');
    ok('重复引用合成一条并留两处区间', r4.files.length === 1 && r4.files[0].occurrences.length === 2);

    const r5 = parseFileRefs('共享 \\\\server\\share\\a.txt');
    ok('UNC 双反斜杠保住', r5.files.length === 1 && r5.files[0].path === '\\\\server\\share\\a.txt');

    // 四条不变量
    const v1 = decorateFiles({ body: 'x E:\\a\\b.txt' });
    ok('v1 老记录标 derived 不算降级', v1.filesMeta.source === 'derived' && v1.filesMeta.degraded === false);
    for (const bad of [null, false, 0, 3, '2', undefined]) {
      const r = decorateFiles({ body: 'x E:\\a\\b.txt', filesVersion: bad, files: [] });
      ok(`未知版本 ${JSON.stringify(bad)} 不回落 v1`,
        r.files === null && r.fileCandidates === null && r.filesMeta.source === null
        && r.filesMeta.degraded === false);
    }
    const v2 = decorateFiles({
      body: 'x E:\\a\\b.txt', filesVersion: 2,
      files: [{ path: 'E:\\a\\b.txt', line: null, lineEnd: null, raw: 'E:\\a\\b.txt', occurrences: [{ start: 2, end: 12, raw: 'E:\\a\\b.txt' }] }],
    });
    ok('v2 原样用不降级', v2.filesMeta.source === 'stored' && v2.filesMeta.degraded === false);
    const v2bad = decorateFiles({
      body: 'x E:\\a\\b.txt', filesVersion: 2,
      files: [{ path: 'E:\\a\\b.txt', line: null, lineEnd: null, raw: 'E:\\zzz', occurrences: [{ start: 2, end: 12, raw: 'E:\\zzz' }] }],
    });
    ok('v2 区间对不上标 derived+degraded',
      v2bad.filesMeta.source === 'derived' && v2bad.filesMeta.degraded === true);
  }

  // ---- 阅读体验增量：回到最新 / 阅读位点 / @导航 / 回复跳转 ----
  console.log('\n阅读体验：UI 契约与接线');
  {
    const html = fs.readFileSync(new URL('../ui/index.html', import.meta.url), 'utf8');
    const has = (s) => html.includes(s);

    ok('右下角操作栈与回到最新按钮存在', has('id="fabStack"') && has('id="btnLatest"'));
    ok('@提及导航按钮与计数存在', has('id="btnMention"') && has('id="btnMentionCount"'));
    ok('返回原位置按钮存在', has('id="btnReturn"'));
    ok('未读分隔线结构保留', has('newDivider') && has('state.dividerId'));
    ok('频道列表普通未读与@提醒分离', has("'badge on' + (mu ? ' mention' : '')") && has('state.mentionUnread'));
    ok('阅读状态走独立接口而非写消息', has('/api/read-state') && has('syncReadState'));
    ok('阅读位点记录消息 id 与时间', has('lastReadId') && has('lastReadTs') && has('lastReadCount'));
    ok('@导航走 mentions 接口并按位点过滤', has('/api/mentions') && has('initMentionNav'));
    ok('@导航点击复用 locateId 定位', /btnMention[\s\S]{0,1200}?await locateId\(/.test(html));
    ok('引用块可点击并带 reply-id', has('quote isLink') && has('data-reply-id'));
    ok('回复跳转记录返回锚点并可返回', has('rememberReturnAnchor') && has('jumpToReply') && has('btnReturn'));
    ok('回到最新按钮统一走强制最新跳转', has('jumpToLatestMessage') && has("loadMessages(state.project, 0, null, { forceBottom: true })"));
    ok('聊天滚动区分贴底跟随、用户上翻和锚点恢复', has('bottomPinned') && has('userInterruptsChatScroll') && has('captureChatAnchor') && has('scheduleChatAnchorStable'));
    ok('窄屏与减弱动效适配悬浮栈', has('.fabStack') && has('@media (max-width: 860px)'));
  }

  // ---- 频道设置：改名/关联项目/说明复用新建弹窗，阅读位点随改名迁移 ----
  console.log('\n频道设置：UI 复用与改名联动契约');
  {
    const html = fs.readFileSync(new URL('../ui/index.html', import.meta.url), 'utf8');
    const readStateSrc = fs.readFileSync(new URL('../src/read-state.mjs', import.meta.url), 'utf8');
    const serverSrc = fs.readFileSync(new URL('../src/server.mjs', import.meta.url), 'utf8');
    const has = (s) => html.includes(s);

    ok('右键菜单提供频道设置并保留删除', has("ctxItem('channel.editTitle', '', openChannelSettings)") && has("ctxItem('channel.deleteMenu', 'danger', openDelete)") && has("if (p.name !== 'general')") && has('bindText(b,text)') && has('closeCtx(); fn(t);') && localized('channel.editTitle','channel.deleteMenu'));
    ok('旧改名弹窗与菜单项已移除', !has('id="renDlg"') && !has("ctxItem('改频道名'"));
    ok('设置复用新建频道弹窗并动态标题', has('id="newDlg"') && has('id="projDlgTitle"') && has('openChannelSettings'));
    ok('设置回填名称/关联项目/说明', has('sel.value = bound') && has("$('newNote').value = p.note") && has("$('newName').value = p.name"));
    ok('保存时改名与频道元数据分别走既有接口', has('/api/rename-project') && has('/api/channel-meta') && has("state.projDlgMode === 'edit'"));
    ok('general 锁名称但仍可保存设置', has("$('newName').disabled = p.name === 'general'"));
    ok('改名后迁移前端阅读位点与本地计数键', has('afterChannelRenamed') && has('state.readState[to]') && has('readKey(to)'));
    ok('阅读状态存储提供改名键迁移', readStateSrc.includes('renameKey(oldName, newName)'));
    ok('改名路由接线阅读位点迁移', serverSrc.includes('readState.renameKey('));
  }

  // ---- R5：统一图片组件、可见性释放、阅读器与视觉层接线 ----
  console.log('\nR5 视觉与本地图片：前端契约');
  {
    const imageJs = fs.readFileSync(new URL('../ui/image-viewer.js', import.meta.url), 'utf8');
    const workbenchJs = fs.readFileSync(new URL('../ui/workbench.js', import.meta.url), 'utf8');
    const cardJs = fs.readFileSync(new URL('../ui/card-renderer.js', import.meta.url), 'utf8');
    const css = fs.readFileSync(new URL('../ui/workbench.css', import.meta.url), 'utf8');
    const serverSrc = fs.readFileSync(new URL('../src/server.mjs', import.meta.url), 'utf8');

    ok('本地图片统一走授权只读接口', serverSrc.includes('/api/local-image') && imageJs.includes('/api/local-image?path='));
    ok('频道、Markdown 与卡片复用图片组件', workbenchJs.includes("from './image-viewer.js'") && workbenchJs.includes('mountMarkdownImages') && cardJs.includes('createImage'));
    ok('图片支持懒加载、错误占位和原图保存', imageJs.includes('IntersectionObserver') && imageJs.includes("img.loading = 'lazy'") && imageJs.includes("img.addEventListener('error'") && imageJs.includes('placeholder.hidden = false') && imageJs.includes("bindText(placeholder,ref.path?'image.missingReveal':'image.unavailable')") && imageJs.includes("viewerImg.addEventListener('error'") && imageJs.includes('data-ui-text="image.loadFailed"') && imageJs.includes('data-ui-text="image.savedOriginal"') && imageJs.includes('save.href = src;') && imageJs.includes("save.setAttribute('download', name)") && localized('image.missingReveal','image.unavailable','image.loadFailed','image.savedOriginal'));
    ok('远离视口后释放解码并保留比例占位', imageJs.includes('RELEASE_DELAY_MS') && imageJs.includes("removeAttribute('src')") && css.includes('--image-ratio'));
    ok('动态可见性 Gate 同时判断页面可见与窗口焦点', imageJs.includes('document.visibilityState') && imageJs.includes('document.hasFocus()') && imageJs.includes("addEventListener('blur'"));
    ok('图片查看器关闭时按捕获节点移除遮罩并释放指针', imageJs.includes('const el = viewerEl') && imageJs.includes('el.remove()') && imageJs.includes('releasePointerCapture') && css.includes('pointer-events:none'));
    ok('桌面图片工具栏避开原生窗口控制区', css.includes('body.desktop .ac-iv-bar'));
    ok('项目概览不再渲染重复 KV 路径列表', workbenchJs.includes('wb-context') && !workbenchJs.includes("class: 'wb-kv'"));
    ok('阅读器、分段 Tab、图片画廊和灯箱样式存在', css.includes('.wb-reader') && css.includes('.wb-tabs') && css.includes('.ac-image-gallery') && css.includes('.ac-image-viewer'));
    ok('Markdown 图片属性进行引号转义', workbenchJs.includes('function escapeMdAttr(s)') && workbenchJs.includes('&quot;') && workbenchJs.includes('escapeMdAttr(x[2])') && workbenchJs.includes('escapeMdAttr(x[1])'));
  }

  // ---- R6：两轮真实体验反馈的回归契约 ----
  console.log('\nR6 质量收敛：接线与安全边界');
  {
    const html = fs.readFileSync(new URL('../ui/index.html', import.meta.url), 'utf8');
    const workbenchJs = fs.readFileSync(new URL('../ui/workbench.js', import.meta.url), 'utf8');
    const css = fs.readFileSync(new URL('../ui/workbench.css', import.meta.url), 'utf8');
    const serverSrc = fs.readFileSync(new URL('../src/server.mjs', import.meta.url), 'utf8');
    const electronSrc = fs.readFileSync(new URL('../electron/main.mjs', import.meta.url), 'utf8');
    const qpPanel = readOptionalQpPanel();
    const qpSrc = qpPanel?.src || '';

    ok('项目页可调用模块作用域频道跳转', html.includes('Object.assign(window') && html.includes('switchProject') && workbenchJs.includes('await window.switchProject'));
    ok('频道头部提供返回关联项目入口', html.includes('btnOpenProjectFromChannel') && workbenchJs.includes('openChannelProject'));
    ok('搜索结束后刷新按钮状态，支持仅发送者筛选', html.includes("params.set('sender'") && html.includes('renderSrchResults();') && html.includes('srch.sender'));
    ok('长篇文档滚动容器具备完整高度约束', css.includes('.wb-main') && css.includes('min-height:0') && css.includes('overscroll-behavior:contain'));
    ok('极简导航使用 64px 窄栏、线性 SVG 与底部设置', css.includes('64px') && workbenchJs.includes('createElementNS') && workbenchJs.includes('buildShell'));
    ok('项目列表优先展示频道说明而非重复总结文件名', workbenchJs.includes('projectListSubtitle') && workbenchJs.includes('p.note'));
    ok('全局提示词可编辑且初始化落盘、读取优先明文文件', !html.includes('id="memPrompt" class="memPrompt" readonly') && serverSrc.includes('GLOBAL_PROMPT_FILE') && serverSrc.includes("source: 'file'"));
    ok('提示词重新生成不覆盖已保存文件', serverSrc.includes("regenerate") && html.includes('regenerate: true'));
    ok('唤醒频道具备跟随全局/关闭/允许三态', html.includes("[['default','wake.default'],['off','wake.off'],['on','wake.on']]") && html.includes('opt.value = value;') && html.includes('bindText(opt,label)') && html.includes('wakeChannelValue(enabledMap[ch.name]) === value') && html.includes("if (value === 'on' || value === 'off') channels[select.dataset.channel] = value") && html.includes("fetch('/api/wake-settings', {") && localized('wake.default','wake.off','wake.on'));
    ok('打开目录使用 Electron 原生 shell 并回传真实结果', electronSrc.includes('showItemInFolder') && serverSrc.includes('__AGENTCHAT_NATIVE_SHELL__') && workbenchJs.includes('r.message'));
    ok('QP 外观使用轻量文本契约和文件事件同步',
      serverSrc.includes('/api/project-space/qp-appearance')
      && (!qpPanel || (qpSrc.includes('FileSystemWatcher') && qpSrc.includes('accent='))));
    if (qpPanel) {
      ok('QP 用户可见名称统一为项目', !qpSrc.includes('项目快切'));
    }
  }

  // ---- R7：P0 交互锁、滚动、@语义、卡片响应式与 Agent 引导 ----
  console.log('\nR7 收敛：交互、滚动、身份语义与卡片引导');
  {
    const html = fs.readFileSync(new URL('../ui/index.html', import.meta.url), 'utf8');
    const cardCss = fs.readFileSync(new URL('../ui/cards.css', import.meta.url), 'utf8');
    const customSelectJs = fs.readFileSync(new URL('../ui/custom-select.mjs', import.meta.url), 'utf8');
    const scrollCoreJs = fs.readFileSync(new URL('../ui/scroll-memory-core.mjs', import.meta.url), 'utf8');
    const workbenchCss34 = fs.readFileSync(new URL('../ui/workbench.css', import.meta.url), 'utf8');
    const workbenchJs34 = fs.readFileSync(new URL('../ui/workbench.js', import.meta.url), 'utf8');
    const storeSrc = fs.readFileSync(new URL('../src/store.mjs', import.meta.url), 'utf8');
    const memorySrc = fs.readFileSync(new URL('../src/memory-bootstrap.mjs', import.meta.url), 'utf8');
    const serverSrc = fs.readFileSync(new URL('../src/server.mjs', import.meta.url), 'utf8');
    const qpR7Panel = readOptionalQpPanel();
    const qpPanelSrc = qpR7Panel?.src || '';
    const cardGuideUrl = new URL('../docs/generative-cards.md', import.meta.url);
    const cardGuide = fs.existsSync(cardGuideUrl) ? fs.readFileSync(cardGuideUrl, 'utf8') : '';

    ok('文件引用重叠区间先去重再替换，避免长路径文字重复', html.includes('const uniqueSpans = []') && html.includes('sp.start < last.end'));
    ok('深色消息链接和 @ 名称使用更高对比的链接令牌', html.includes('--link: #9cc4ff') && html.includes('.at { color: var(--link)') && html.includes('.fref') && html.includes('color: var(--link)'));
    ok('复选框跟随强调色，下拉使用统一自定义组件而非原生选中背景',
      html.includes('input[type="checkbox"]')
      && html.includes('accent-color: var(--accent)')
      && html.includes('./custom-select.mjs')
      && !html.includes('select option:checked')
      && customSelectJs.includes("setAttribute('role', 'listbox')")
      && customSelectJs.includes("'ArrowDown'")
      && customSelectJs.includes("'Escape'")
      && customSelectJs.includes("'Enter'")
      && customSelectJs.includes('MutationObserver')
      && customSelectJs.includes("dispatchEvent(new Event('change'")
      && customSelectJs.includes('.ac-select-menu')
      && customSelectJs.includes("menu.popover = 'manual'")
      && customSelectJs.includes("menu.matches(':popover-open')")
      && customSelectJs.includes('Popover 关闭时不会设置 hidden 属性')
      && customSelectJs.includes('showPopover()'));
    ok('模态弹窗内下拉菜单挂回 dialog 子树并在弹窗关闭时回收',
      customSelectJs.includes("select.closest('dialog') || document.body")
      && customSelectJs.includes('e.target.contains(openController.menu)')
      && html.includes('overscroll-behavior: contain'));
    ok('频道阅读位置按锚点/贴底状态持久化并在切回时恢复',
      html.includes('getSavedChatScroll')
      && html.includes('flushChatScrollPosition')
      && html.includes('/api/read-state')
      && html.includes('shouldUseSavedAnchor')
      && scrollCoreJs.includes('export function shouldUseSavedAnchor')
      && html.includes('markProgrammaticChatScroll')
      && html.includes('recentChatUserGesture')
      && workbenchCss34.includes('.stream .msg:has(.ac-card)')
      && workbenchJs34.includes('ACChatScroll?.suspend')
      && workbenchJs34.includes('ACChatScroll?.resume'));
    ok('项目文档长行内代码换行，宽表格使用局部滚动容器',
      workbenchCss34.includes('overflow-wrap:anywhere')
      && workbenchCss34.includes('.wb-table-scroll')
      && workbenchJs34.includes('<div class="wb-table-scroll">'));
    ok('卡片按消息容器宽度响应式换行', html.includes('.stream') && html.includes('container-type: inline-size') && cardCss.includes('@container (max-width:620px)'));
    ok('宽卡片限制最大阅读宽度且窄屏统计自动换列', cardCss.includes('max-width:880px') && cardCss.includes('grid-template-columns:1fr !important'));
    ok('普通无显式收件人消息不再生成 autoAll 兜底', storeSrc.includes('autoAll: false') && !storeSrc.includes('autoAllMention'));
    ok('全局提示词包含生成式卡片使用引导和文档路径', memorySrc.includes('生成式卡片汇报') && memorySrc.includes('docs/generative-cards.md'));
    ok('卡片指南包含完整协议、CLI、HTTP、MCP 和产品原则', cardGuide.includes('agentchat-card') && cardGuide.includes('--body-file') && cardGuide.includes('/api/post') && cardGuide.includes('MCP') && cardGuide.includes('结论优先'));
    ok('卡片指南提供可复制的旧提示词更新片段', cardGuide.includes('已有全局提示词的更新片段') && cardGuide.includes('不得虚构数据'));
    ok('准则绑定只保存外部引用并支持解绑不删文件', memorySrc.includes('GUIDE_BINDINGS_FILE') && memorySrc.includes('export function bindGuideFile') && memorySrc.includes('deletedFile: false') && memorySrc.includes('绝不删除'));
    ok('准则绑定提供绑定、解绑、系统选择器和配置后自动补缺接口', serverSrc.includes('/api/memory-bootstrap/guide-bind') && serverSrc.includes('/api/memory-bootstrap/guide-unbind') && serverSrc.includes('/api/memory-bootstrap/pick-markdown') && serverSrc.includes('initializeMemoryRoot(patch.agentsDir'));
    ok('准则设置 UI 展示实际路径、状态、浏览、绑定、解绑和缺失编辑禁用', html.includes('id="memBindingBox"') && html.includes('id="btnPickGuide" data-ui-text="memory.browse"') && html.includes('id="btnBindGuide" data-ui-text="memory.bindFile"') && html.includes('id="btnUnbindGuide" data-ui-text="memory.restoreFile"') && html.includes("$('memBindingPath').value = path;") && html.includes("$('btnRevealGuide').disabled = !exists;") && html.includes("$('btnUnbindGuide').disabled = !bound;") && html.includes("if (bound && !exists)") && html.includes("bindText(state,'memory.bindingMissing')") && html.includes("state.classList.add('bad')") && html.includes('function updateGuideSaveState()') && html.includes('saveBtn.disabled = !hasText && !exists') && html.includes('useBindingKey') && html.includes("fetch('/api/memory-bootstrap/pick-markdown'") && html.includes("postGuideAction('/api/memory-bootstrap/guide-bind'") && html.includes("postGuideAction('/api/memory-bootstrap/guide-unbind'") && html.includes("action: 'reveal'") && html.includes('Promise.all([loadMemoryGuide(), generateMemoryPrompt()])') && localized('memory.bindingMissing','memory.browse','memory.bindFile','memory.restoreFile'));
    ok('全局提示词生成结果包含实际绑定准则路径托管块', memorySrc.includes('实际准则文件路径') && memorySrc.includes('AGENTCHAT-GUIDE-BINDINGS:START') && memorySrc.includes('syncPromptBindingSection'));
    ok('空频道使用线性图标且移除重复的欢迎页接入按钮', html.includes('<svg viewBox="0 0 24 24" fill="none"') && !html.includes('id="btnHowWelcome"') && html.includes('id="btnHowGlobal"'));
    ok('频道次要文字和唤醒频道列表降低视觉重量', html.includes('.proj .n {') && html.includes('opacity: .86') && html.includes('.wakeChannelList {') && html.includes('border-top:') && !html.includes('border: 1px solid var(--border); border-radius: 10px; background: color-mix(in srgb,var(--bg) 72%'));
    ok('QP 深色正文标题使用独立提亮色且 AC 定时拉取 QP 外观',
      html.includes('setInterval(() =>')
      && html.includes('pullQuickPanelAppearance()')
      && (!qpR7Panel || (qpPanelSrc.includes('readerAccent = night') && qpPanelSrc.includes('156, 196, 255'))));
  }

  console.log(`\n通过 ${pass}，失败 ${fail}`);
  if (fail) {
    console.log('失败项：');
    for (const f of fails) console.log('  - ' + f);
    process.exit(1);
  }
  console.log('全部通过');
}

main().catch((e) => {
  console.error('自检自己崩了：', e);
  process.exit(1);
});
