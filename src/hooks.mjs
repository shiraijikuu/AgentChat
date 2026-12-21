// 收到 @ 时按配置执行命令。
//
// 这是整个项目里唯一一处「消息板主动拉起外部程序」的地方，所以规矩定死：
//
// 1. 配置在 <数据目录>/hooks.json。文件不存在就完全不触发，默认是关的。
// 2. 只认配置里明确写了 command 或 run 的名字，没写的名字一律不管。
// 3. 同一个名字有冷却时间，默认 60 秒。防止有人连发几条 @ 就拉起一堆进程。
// 4. 消息内容写到 <数据目录>/_hook-payload/<消息id>-<名字>.json，
//    路径通过环境变量 AGENT_CHAT_PAYLOAD 给。不拼进命令行，正文里有引号、
//    换行、特殊符号都不会把命令搞坏。
// 5. 每次触发、跳过、失败都写 <数据目录>/_hooks.log，出了事能查。
//
// 配置长这样：
// {
//   "desktopNotify": ["doubao", "qoder", "workbuddy", "dsh"],
//   "dsh":   { "run": "codex resume --last", "cwd": "D:/work", "cooldownSec": 60 },
//   "doubao": { "command": "node", "args": ["D:/tools/wake.mjs"], "cooldownSec": 120 }
// }
//
// run 走 shell，command + args 不走 shell。能用 command + args 就别用 run。
//
// desktopNotify 是给「没有命令行、拉不起来」的 agent 用的：被 @ 的时候弹一条
// Windows 通知，人看到就知道该去开哪个。写 true 表示全部名字都弹。
// 能拉起来的 agent 也能写进来，代价是每条 @ 都弹一次，因为通知在冷却判断之前。

import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { nowIso } from './store.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
// 打包之后这里是 app.asar 里面的虚拟路径，PowerShell 读不到，所以要指向解包出去的那份。
// electron-builder.yml 里 asarUnpack 配了这个文件。开发态路径里没有 app.asar，替换是空操作。
const TOAST_SCRIPT = path.join(HERE, 'notify-desktop.ps1').replace(
  `app.asar${path.sep}`,
  `app.asar.unpacked${path.sep}`,
);
const DEFAULT_COOLDOWN = 60;
// 通知比拉起轻得多，冷却短一点，但也别让连发几条 @ 弹一屏
const NOTIFY_COOLDOWN = 20;
// 上一轮的进程记录最多认多久。
//
// detached 加 unref 之后，子进程的 close 事件不保证还能收到。收不到就会在
// running 里留一条永远 exitCode === null 的记录，之后这个名字再也不会被拉起。
// 所以给个上限，超过就当成它已经结束了，宁可偶尔重叠也不要永久卡死。
const STALE_RUN_MS = 15 * 60 * 1000;

// 历史 autoAll 消息是旧版“漏写收件人自动补全体”的产物；这些自动广播默认不拉起 Agent。
// R7 起新的普通无 @ 消息不会进入 mentions，因此根本不会到达唤醒循环。
// 用户仍可在 hooks.json 显式打开旧自动广播的全局或单频道兜底唤醒；显式 @、回复补 @ 和主动派工不受此默认值限制。
export function autoAllWakeEnabled(msg, channel, config = {}) {
  if (!msg?.autoAll) return true;
  const wake = config.wake && typeof config.wake === 'object' ? config.wake : {};
  const channelName = channel?.name || msg?.project;
  const channels = wake.channels && typeof wake.channels === 'object' ? wake.channels : {};
  const override = channels[channelName];
  // 频道三态：on/true 始终允许，off/false 始终关闭，default/缺省跟随全局。
  if (override === 'on' || override === true) return true;
  if (override === 'off' || override === false) return false;
  return wake.fallbackAll === true || wake.autoAll === true;
}

export const DEFAULT_AUTO_WAKE_LIMIT = 8;
export const AUTO_WAKE_WINDOW_MS = 60_000;

export function normalizeWakeSettings(input = {}, current = {}) {
  const base = current && typeof current === 'object' && !Array.isArray(current) ? { ...current } : {};
  const next = input && typeof input === 'object' && !Array.isArray(input) ? input : {};

  if ('fallbackAll' in next) base.fallbackAll = next.fallbackAll === true;
  // 兼容早期文档里的 autoAll 别名；新配置统一写 fallbackAll。
  if ('autoAll' in next && !('fallbackAll' in next)) base.fallbackAll = next.autoAll === true;

  if ('channels' in next) {
    const channels = next.channels && typeof next.channels === 'object' && !Array.isArray(next.channels)
      ? next.channels
      : {};
    base.channels = Object.fromEntries(
      Object.entries(channels)
        .map(([name, value]) => {
          if (typeof name !== 'string' || !name.trim()) return null;
          if (value === true || value === 'on') return [name.trim(), value === true ? true : 'on'];
          if (value === false || value === 'off') return [name.trim(), value === false ? false : 'off'];
          if (value === 'default') return [name.trim(), 'default'];
          return null;
        })
        .filter(Boolean),
    );
  } else if (!base.channels || typeof base.channels !== 'object' || Array.isArray(base.channels)) {
    base.channels = {};
  }

  if (typeof base.fallbackAll !== 'boolean') base.fallbackAll = false;

  const guardInput = next.loopGuard && typeof next.loopGuard === 'object' ? next.loopGuard
    : (base.loopGuard && typeof base.loopGuard === 'object' ? base.loopGuard : {});
  const maxRaw = Number(guardInput.maxPerMinute ?? guardInput.max);
  const maxPerMinute = Number.isFinite(maxRaw)
    ? Math.min(100, Math.max(1, Math.round(maxRaw)))
    : DEFAULT_AUTO_WAKE_LIMIT;
  base.loopGuard = {
    enabled: guardInput.enabled !== false,
    maxPerMinute,
    windowSec: AUTO_WAKE_WINDOW_MS / 1000,
  };
  return base;
}

export class Hooks {
  constructor(dir) {
    this.dir = dir;
    this.file = path.join(dir, 'hooks.json');
    this.logFile = path.join(dir, '_hooks.log');
    this.payloadDir = path.join(dir, '_hook-payload');
    this.last = new Map();
    this.lastNotify = new Map();
    // 频道 -> 最近一分钟内由系统补 @ / 自动回复触发的唤醒时间。
    // 只限制自动消息，用户显式 @ 与既有单 Agent 冷却/运行锁不受此预算影响。
    this.autoWakeEvents = new Map();
    // 名字 -> { child, at }。冷却只能防连发，防不了「这一轮跑得比冷却久」。
    // 两个进程同时读同一个 inbox 会重复回复，比不回复更糟，所以拉起前先看这个。
    this.running = new Map();
    // 子进程的输出留一份。命令一启动就报错（比如参数冲突）的时候，
    // stdio: 'ignore' 会把错误全吞掉，日志里只剩「已拉起」，实际什么都没干。
    // 这个坑踩过一次，之后必须有地方能看。
    this.outDir = path.join(dir, '_hook-out');
    this._cache = null;
    this._mtime = 0;
    // 载荷文件是临时数据，每次启动清掉，别越攒越多
    try {
      fs.rmSync(this.payloadDir, { recursive: true, force: true });
    } catch {}
    try { fs.mkdirSync(this.payloadDir, { recursive: true }); } catch {}
    try { fs.mkdirSync(this.outDir, { recursive: true }); } catch {}
    // 输出日志留 7 天，太久远的删掉，别无限涨
    try {
      const cut = Date.now() - 7 * 24 * 3600 * 1000;
      for (const f of fs.readdirSync(this.outDir)) {
        const full = path.join(this.outDir, f);
        try { if (fs.statSync(full).mtimeMs < cut) fs.unlinkSync(full); } catch {}
      }
    } catch {}
  }

  _log(line) {
    try { fs.appendFileSync(this.logFile, `[${nowIso()}] ${line}\n`, 'utf8'); } catch {}
  }

  // 每次读之前看一眼 mtime，改完配置不用重启服务
  config() {
    let st;
    try {
      st = fs.statSync(this.file);
    } catch {
      this._cache = {};
      return this._cache;
    }
    if (this._cache && st.mtimeMs === this._mtime) return this._cache;
    try {
      const raw = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      this._cache = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
    } catch (e) {
      this._log(`hooks.json 解析失败，这轮不触发：${e.message}`);
      this._cache = {};
    }
    this._mtime = st.mtimeMs;
    return this._cache;
  }

  // 冷却秒数。写 0 就是真的不冷却。
  // 早先写成 Number(x) || DEFAULT，0 是 falsy，写 0 反而变成默认 60 秒。
  _cooldownOf(h) {
    const n = Number(h && h.cooldownSec);
    return Number.isFinite(n) && n >= 0 ? n : DEFAULT_COOLDOWN;
  }

  // 这个名字上一轮是不是还在跑。超过 STALE_RUN_MS 就当它结束了。
  _isRunning(name) {
    const live = this.running.get(name);
    if (!live) return false;
    if (live.child.exitCode !== null) return false;
    return Date.now() - live.at < STALE_RUN_MS;
  }

  list() {
    const cfg = this.config();
    return Object.entries(cfg)
      // desktopNotify 是配置项不是 agent，数组也是 object，这里一并排掉
      .filter(([name, h]) => name !== 'desktopNotify' && name !== 'wake' && h && typeof h === 'object' && !Array.isArray(h))
      .map(([name, h]) => ({
        name,
        run: h.run ? String(h.run) : null,
        command: h.command ? String(h.command) : null,
        args: Array.isArray(h.args) ? h.args.map(String) : [],
        cwd: h.cwd ? String(h.cwd) : this.dir,
        cooldownSec: this._cooldownOf(h),
        enabled: h.enabled !== false,
        running: this._isRunning(name),
      }));
  }

  wakeSettings() {
    return normalizeWakeSettings(this.config().wake);
  }

  // 只更新保留键 wake，其他 Agent 命令、desktopNotify 和未知配置原样保留。
  // hooks.json 损坏时拒绝覆盖，避免一次设置保存把用户手工配置清空。
  updateWakeSettings(input = {}) {
    let raw = {};
    try {
      if (fs.existsSync(this.file)) raw = JSON.parse(fs.readFileSync(this.file, 'utf8'));
    } catch (e) {
      const err = new Error(`hooks.json 解析失败，未保存唤醒设置：${e.message}`);
      err.code = 'HOOKS_CONFIG_INVALID';
      throw err;
    }
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new Error('hooks.json 顶层必须是对象，未保存唤醒设置');
    }
    raw.wake = normalizeWakeSettings(input, raw.wake);
    const tmp = `${this.file}.tmp-${process.pid}-${Date.now()}`;
    fs.writeFileSync(tmp, JSON.stringify(raw, null, 2), 'utf8');
    fs.renameSync(tmp, this.file);
    this._cache = raw;
    try { this._mtime = fs.statSync(this.file).mtimeMs; } catch {}
    return raw.wake;
  }

  _autoBudgetAllows(msg, channel, wake) {
    const guard = wake.loopGuard;
    if (!guard || guard.enabled === false) return true;
    const key = String(channel?.name || msg?.project || '_');
    const now = Date.now();
    const windowMs = AUTO_WAKE_WINDOW_MS;
    const recent = (this.autoWakeEvents.get(key) || []).filter((at) => now - at < windowMs);
    if (recent.length >= guard.maxPerMinute) {
      this.autoWakeEvents.set(key, recent);
      this._log(`${key} 自动唤醒超过每分钟 ${guard.maxPerMinute} 次，跳过 ${msg.id}`);
      return false;
    }
    recent.push(now);
    this.autoWakeEvents.set(key, recent);
    return true;
  }

  // 要弹桌面通知的名字。desktopNotify 写 true 就是全部，写数组就只这些。
  _notifyList(cfg) {
    const v = cfg.desktopNotify;
    if (v === true) return 'all';
    if (Array.isArray(v)) return v.map(String);
    return null;
  }

  /**
   * 弹一条 Windows 通知。
   *
   * 给 doubao、qoder、workbuddy 这种没有命令行通道的 agent 用：它们拉不起来，
   * 但人得知道有人 @ 了它们。通知弹出来，人自己去开那个应用，开了就读 inbox。
   * 火起来失败不影响消息落盘，日志里留一行。
   */
  _notify(name, msg, channel) {
    const prev = this.lastNotify.get(name) || 0;
    if (Date.now() - prev < NOTIFY_COOLDOWN * 1000) return false;
    this.lastNotify.set(name, Date.now());

    const ch = channel || {};
    const where = ch.note ? `${msg.project}（${ch.note}）` : String(msg.project || '');
    const title = `${msg.from} 在 ${where} 里 @ 了 ${name}`;
    // 正文压成一行，太长会撑爆通知气泡
    const body = String(msg.body || '').replace(/\s+/g, ' ').trim().slice(0, 120) || '（空消息）';

    if (!fs.existsSync(TOAST_SCRIPT)) {
      this._log(`通知脚本不在（${TOAST_SCRIPT}），跳过 ${name}`);
      return false;
    }
    try {
      const child = spawn('powershell', [
        '-NoProfile', '-ExecutionPolicy', 'Bypass',
        '-File', TOAST_SCRIPT,
        '-Title', title,
        '-Text', body,
      ], { detached: true, stdio: 'ignore', windowsHide: true });
      child.on('error', (e) => this._log(`通知弹不出来：${e.message}`));
      child.unref();
      this._log(`已弹通知给 ${name}（${msg.id} @ ${msg.project}，来自 ${msg.from}）`);
      return true;
    } catch (e) {
      this._log(`通知弹不出来：${e.message}`);
      return false;
    }
  }

  /**
   * 消息落盘之后调。同步返回触发了哪些名字，实际进程异步跑，不阻塞响应。
   *
   * channel 是这条消息所在频道的元数据（绑了哪个项目、说明）。被拉起的会话
   * 光看正文不知道 qqbot 是干什么的，所以一起塞进载荷里。
   */
  fire(msg, channel = null) {
    const mentions = Array.isArray(msg.mentions) ? msg.mentions : [];
    if (!mentions.length) return [];
    const cfg = this.config();
    if (!autoAllWakeEnabled(msg, channel, cfg)) return [];
    const notify = this._notifyList(cfg);
    const wake = normalizeWakeSettings(cfg.wake);
    const automatic = msg.autoAll === true || msg.autoReply === true;
    let autoBudgetChecked = false;
    const started = [];
    for (const name of mentions) {
      if (name === msg.from) continue;

      const h = cfg[name];
      const willNotify = notify === 'all' || (Array.isArray(notify) && notify.includes(name));
      const willSpawn = h && typeof h === 'object' && !Array.isArray(h) && h.enabled !== false
        && (h.run || h.command);
      if (!willNotify && !willSpawn) continue;

      // 自动补 @ / 自动回复可能在多个 Agent 间形成回环。按频道做每分钟预算；
      // 放在第一个有通知或启动动作的目标前，避免空 mention 累计事件。
      if (automatic && !autoBudgetChecked) {
        autoBudgetChecked = true;
        if (!this._autoBudgetAllows(msg, channel, wake)) return started;
      }

      // 通知和拉起是两条独立的线：能拉起来的（dsh）也会弹一条，让人知道发生了什么；
      // 只想要拉起不要通知，就把这个名字从 desktopNotify 里去掉。
      if (willNotify) this._notify(name, msg, channel);
      if (!willSpawn) continue;

      const cooldown = this._cooldownOf(h) * 1000;
      const prev = this.last.get(name) || 0;
      if (Date.now() - prev < cooldown) {
        this._log(`${name} 冷却中，跳过 ${msg.id}`);
        continue;
      }
      // 上一轮还没跑完就不拉。这时候不动 last，等它真结束了下一轮照常触发。
      if (this._isRunning(name)) {
        this._log(`${name} 上一轮还没结束，跳过 ${msg.id}`);
        continue;
      }
      this.last.set(name, Date.now());
      if (this._spawn(name, h, msg, channel)) started.push(name);
    }
    return started;
  }

  _spawn(name, hook, msg, channel = null) {
    const payload = {
      name,
      msgId: msg.id,
      project: msg.project,
      // 这个频道绑了什么项目、在做什么。没有就是 null。
      channel: channel || null,
      from: msg.from,
      fromId: msg.fromId || null,
      type: msg.type,
      body: msg.body,
      ts: msg.ts,
      mentions: msg.mentions || [],
      mentionsAll: !!msg.mentionsAll,
      // 正文里提到的文件路径，被拉起的会话直接读这个数组，不用自己再解析一遍。
      // 只给已确认的 files；fileCandidates 是解析不确定的，不往这里放 ——
      // 被拉起的会话拿到的应该是能直接 open 的路径，不是「两种可能」。
      files: Array.isArray(msg.files) ? msg.files : [],
      fileCandidates: Array.isArray(msg.fileCandidates) ? msg.fileCandidates : [],
      // 这条消息的 files 是怎么来的：stored（写入时算的）/ derived（读时补的）/ null（没法校验）
      filesMeta: msg.filesMeta || null,
    };
    let payloadFile = null;
    try {
      payloadFile = path.join(this.payloadDir, `${msg.id}-${name}.json`);
      fs.writeFileSync(payloadFile, JSON.stringify(payload, null, 2), 'utf8');
    } catch (e) {
      this._log(`${name} 载荷写不下来：${e.message}`);
    }

    const files = Array.isArray(msg.files) ? msg.files : [];
    const cands = Array.isArray(msg.fileCandidates) ? msg.fileCandidates : [];
    const filesMeta = msg.filesMeta || null;
    const ch = channel || {};
    const env = {
      ...process.env,
      AGENT_CHAT_NAME: name,
      AGENT_CHAT_PROJECT: String(msg.project || ''),
      // 这个频道绑的项目和说明，被拉起的会话靠它知道自己进的是哪个摊子
      AGENT_CHAT_PROJECT_DIR: String(ch.dir || ''),
      AGENT_CHAT_PROJECT_NOTE: String(ch.note || ''),
      AGENT_CHAT_FROM: String(msg.from || ''),
      AGENT_CHAT_MSG_ID: String(msg.id || ''),
      AGENT_CHAT_PAYLOAD: payloadFile || '',
      // 文件路径单独给一份，被拉起的脚本可以直接拿来用，不用读载荷。
      // 只放已确认的；候选不进来，因为这里的用途是「直接 open」。
      AGENT_CHAT_FILES: files.map((f) => (f.line ? `${f.path}:${f.line}` : f.path)).join(';'),
      // 有候选或者根本没法校验的时候给个非空标记，让被拉起的会话知道
      // 「上面那份清单可能不全」，需要的话自己去读载荷里的 fileCandidates。
      AGENT_CHAT_FILES_UNVERIFIED: (!Array.isArray(msg.files) || cands.length) ? '1' : '',
      AGENT_CHAT_MENTION_ALL: msg.mentionsAll ? '1' : '',
    };
    // filesMeta.source 是 null 说明版本不认识，files 也一定是 null（成对不变量）。
    if (filesMeta && filesMeta.source === null) {
      env.AGENT_CHAT_FILES_UNVERIFIED = '1';
      this._log(`${name} 载荷里 files 无法校验（${(filesMeta.reasons || []).join(';')}），已标 unverified`);
    }

    const opts = {
      cwd: hook.cwd ? String(hook.cwd) : this.dir,
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
      env,
    };

    // 有输出文件就把 stdout 和 stderr 都导过去，出问题能看见
    let outFd = null;
    try {
      const outFile = path.join(this.outDir, `${msg.id}-${name}.log`);
      outFd = fs.openSync(outFile, 'a');
      opts.stdio = ['ignore', outFd, outFd];
    } catch (e) {
      this._log(`${name} 输出文件打不开，这轮看不到它的输出：${e.message}`);
    }

    let child;
    try {
      if (hook.command) {
        const args = Array.isArray(hook.args) ? hook.args.map(String) : [];
        child = spawn(String(hook.command), args, opts);
      } else {
        // run 走 shell。配置是用户自己写的，等同于他自己敲这条命令。
        child = spawn(String(hook.run), { ...opts, shell: true });
      }
    } catch (e) {
      this._log(`${name} 启动失败：${e.message}`);
      if (outFd !== null) { try { fs.closeSync(outFd); } catch {} }
      return false;
    }
    // 这个 child 自己结束就把记录清掉。清之前核对一下，别把后一轮的记录删了。
    const clearRunning = () => {
      const cur = this.running.get(name);
      if (cur && cur.child === child) this.running.delete(name);
    };
    child.on('error', (e) => {
      this._log(`${name} 启动失败：${e.message}`);
      clearRunning();
    });
    // 子进程结束把文件关掉。detached 之后不一定还收得到事件，关不掉也没关系，
    // 进程退出时操作系统会收。
    child.on('close', (code) => {
      if (outFd !== null) { try { fs.closeSync(outFd); } catch {} }
      if (code !== 0) this._log(`${name} 退出码 ${code}，输出在 _hook-out/${msg.id}-${name}.log`);
      clearRunning();
    });
    child.unref();
    this.running.set(name, { child, at: Date.now() });
    this._log(`${name} 已拉起（${msg.id} @ ${msg.project}，来自 ${msg.from}）`);
    return true;
  }
}
