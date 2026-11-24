// 修 codex 反复掉沙箱配置的问题。
// 应用自更新会重写 config.toml，把 [windows] sandbox 改掉。
// 这个脚本只改那一行，不重排文件，也不碰 Electron 的状态库。
//
// 用法：
//   node codex-permissions.mjs              只体检，输出报告，不改文件
//   node codex-permissions.mjs --fix        修回配置，并唤醒停掉的 WSL
//   node codex-permissions.mjs --fix --log <文件>   同时把报告追加到文件
//   node codex-permissions.mjs --fix --no-wake-wsl  修回配置，但**绝不唤醒 WSL**
//
// ## 为什么需要 --no-wake-wsl（2026-11-24 加）
//
// 用户报「停止服务关不到 WSL」：japan-travel-planner 的 stop-local.ps1 明明
// 执行了 `wsl --shutdown` 并确认 vmmemWSL 已退出，可过一会儿 WSL 又活了
// （占 1–3.4 GB）。
//
// 查日志看到这个脚本**每 30 分钟唤醒一次 WSL**，一条不落：
//   [08:11:37] [fix] 唤醒 WSL，之后状态 Running
//   [08:41:52] [fix] 唤醒 WSL，之后状态 Running
//   ...（08:41 / 09:12 / 09:42 / 10:12 / 10:42 / 11:13 / 11:43 共 8 次）
//
// 调用方是启动文件夹里的 `Codex-Guard.vbs`（每 30 分钟跑一次）。
//
// 所以给一个开关：定时任务用 `--no-wake-wsl`，只体检不唤醒；
// 需要人工唤醒时仍可手动跑带 `--fix` 的版本。
//
// 退出码：配置修好了或者本来就是好的，返回 0。脚本自己出错返回 2。

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';

const HOME = process.env.CODEX_HOME || path.join(os.homedir(), '.codex');
const CONFIG = path.join(HOME, 'config.toml');
const WANT_SANDBOX = 'elevated';
const WSL_DISTRO = 'Ubuntu-24.04';
const FIX = process.argv.includes('--fix');

/**
 * 是否允许唤醒 WSL。
 *
 * 关掉之后**连状态探测都不能用 `wsl.exe`** —— 实测 `wsl.exe -l -v` 本身
 * 就会把 WSL 拉起来（关掉后跑一条 `wsl -d ... -e true` 直接吃掉 3.4 GB）。
 * 所以这个开关要同时管住 `wslState()` 和 `fixWsl()` 两处。
 */
const NO_WAKE_WSL = process.argv.includes('--no-wake-wsl');

let logPath = null;
const li = process.argv.indexOf('--log');
if (li >= 0 && process.argv[li + 1]) logPath = process.argv[li + 1];

const lines = [];
function log(tag, msg) {
  const line = `[${new Date().toISOString()}] [${tag}] ${msg}`;
  lines.push(line);
  console.log(line);
}

function pad2(n) { return String(n).padStart(2, '0'); }
function stamp() {
  const d = new Date();
  return `${d.getFullYear()}${pad2(d.getMonth() + 1)}${pad2(d.getDate())}-${pad2(d.getHours())}${pad2(d.getMinutes())}`;
}

// 只在 [windows] 节里找 sandbox，别把别处的同名键改了。
function findSandbox(text) {
  const arr = text.split(/\r?\n/);
  let inWindows = false;
  let windowsHeader = -1;
  for (let i = 0; i < arr.length; i++) {
    const t = arr[i].trim();
    if (/^\[[^\]]+\]/.test(t)) {
      inWindows = t === '[windows]';
      if (inWindows) windowsHeader = i;
      continue;
    }
    if (inWindows && /^sandbox\s*=/.test(t)) {
      const m = t.match(/=\s*"([^"]*)"/);
      return { arr, index: i, windowsHeader, value: m ? m[1] : null };
    }
  }
  return { arr, index: -1, windowsHeader, value: null };
}

function fixConfig() {
  if (!fs.existsSync(CONFIG)) {
    log('error', `找不到 ${CONFIG}`);
    return false;
  }
  const original = fs.readFileSync(CONFIG, 'utf8');
  const found = findSandbox(original);
  const current = found.value;

  if (current === WANT_SANDBOX) {
    log('ok', `config.toml [windows] sandbox = ${current}，无需改动`);
    return true;
  }

  if (!FIX) {
    log('warn', `sandbox 当前是 ${current === null ? '缺失' : current}，目标 ${WANT_SANDBOX}，加 --fix 才会改`);
    return false;
  }

  const backup = `${CONFIG}.bak-${stamp()}`;
  fs.copyFileSync(CONFIG, backup);
  log('fix', `已备份到 ${path.basename(backup)}`);

  let arr = found.arr;
  let idx = found.index;
  if (idx >= 0) {
    arr[idx] = arr[idx].replace(/sandbox\s*=\s*"[^"]*"/, `sandbox = "${WANT_SANDBOX}"`);
  } else if (found.windowsHeader >= 0) {
    arr.splice(found.windowsHeader + 1, 0, `sandbox = "${WANT_SANDBOX}"`);
  } else {
    arr.push('', '[windows]', `sandbox = "${WANT_SANDBOX}"`);
  }

  // 保留原文件的换行风格，别把整个文件刷一遍。
  const nl = original.includes('\r\n') ? '\r\n' : '\n';
  fs.writeFileSync(CONFIG, arr.join(nl), 'utf8');
  log('fix', `sandbox 从 ${current === null ? '缺失' : current} 改为 ${WANT_SANDBOX}`);
  return true;
}

function reportDesktop() {
  try {
    const text = fs.readFileSync(CONFIG, 'utf8');
    const m = text.match(/runCodexInWindowsSubsystemForLinux\s*=\s*(\w+)/);
    log('info', `[desktop] runCodexInWindowsSubsystemForLinux = ${m ? m[1] : '未设置'}（只报告，不自动改）`);
  } catch {
    // 上面已经报过错
  }
}

function checkOldBuild() {
  const old = path.join(os.homedir(), '.local', 'bin', 'codex.exe');
  if (fs.existsSync(old)) {
    log('warn', `旧构建 ${old} 还在 PATH 上，可能抢入口并写回配置`);
  } else {
    log('ok', 'PATH 上的旧 0.160.0 已移开，终端统一走 codex-launch.mjs');
  }
}

// PowerShell 一次查完服务、用户、防火墙。查不了就标 skip，不阻断修复。
function checkWindowsBits() {
  const ps = [
    '$s = Get-Service -Name "CodexSandboxService.OpenAI.Codex" -ErrorAction SilentlyContinue',
    '$svc = "missing"; if ($s) { $svc = $s.Status.ToString() }',
    '$u = @(Get-LocalUser -ErrorAction SilentlyContinue | Where-Object { $_.Name -like "CodexSandbox*" })',
    '$f = @(Get-NetFirewallRule -ErrorAction SilentlyContinue | Where-Object { $_.DisplayName -like "codex_sandbox_*" })',
    '[pscustomobject]@{ service = $svc; users = $u.Count; firewall = $f.Count } | ConvertTo-Json -Compress',
  ].join('; ');
  try {
    const out = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], {
      encoding: 'utf8', timeout: 30000, windowsHide: true,
    });
    const d = JSON.parse(out.trim());
    log(d.service === 'Running' ? 'ok' : 'warn', `沙箱服务 ${d.service}`);
    log(d.users >= 2 ? 'ok' : 'warn', `沙箱本地用户 ${d.users} 个`);
    log(d.firewall >= 4 ? 'ok' : 'warn', `沙箱防火墙规则 ${d.firewall} 条`);
  } catch (e) {
    log('skip', `Windows 组件体检没跑成：${String(e.message).slice(0, 120)}`);
  }
}

function decodeWsl(buf) {
  let s = '';
  try { s = buf.toString('utf16le').replace(/^\uFEFF/, ''); } catch { s = buf.toString('utf8'); }
  if (!/Ubuntu|Running|Stopped/.test(s)) s = buf.toString('utf8');
  return s;
}

function wslState() {
  /*
   * --no-wake-wsl 时**不能调 `wsl.exe -l -v`**。
   *
   * 这条命令看起来是「只读查询」，实测会把关掉的 WSL 拉起来并吃掉 3.4 GB。
   * 所以这时直接返回 'unchecked'，让调用方知道「没查」而不是「没运行」。
   */
  if (NO_WAKE_WSL) return 'unchecked';
  try {
    const buf = execFileSync('wsl.exe', ['-l', '-v'], { timeout: 20000, windowsHide: true });
    const m = decodeWsl(buf).match(new RegExp(`${WSL_DISTRO.replace('.', '\\.')}\\s+(\\w+)`));
    return m ? m[1] : 'unknown';
  } catch (e) {
    return `unknown (${String(e.message).slice(0, 80)})`;
  }
}

function fixWsl() {
  if (NO_WAKE_WSL) {
    // 只报告，不探测也不唤醒（见文件头那段说明）
    log('ok', `WSL 检查已跳过（--no-wake-wsl，定时任务用这个避免把 WSL 拉起来）`);
    return;
  }
  const state = wslState();
  if (state === 'Running') {
    log('ok', `WSL ${WSL_DISTRO} 是 Running`);
    return;
  }
  if (!FIX) {
    log('warn', `WSL ${WSL_DISTRO} 当前 ${state}，加 --fix 会唤醒`);
    return;
  }
  try {
    execFileSync('wsl.exe', ['-d', WSL_DISTRO, '-e', 'true'], {
      timeout: 40000, stdio: 'ignore', windowsHide: true,
    });
    const after = wslState();
    log(after === 'Running' ? 'fix' : 'warn', `唤醒 WSL，之后状态 ${after}`);
  } catch (e) {
    log('warn', `唤醒 WSL 失败：${String(e.message).slice(0, 120)}`);
  }
}

function main() {
  log('info', `开始体检 CODEX_HOME=${HOME} mode=${FIX ? 'fix' : 'check'}`);
  const ok = fixConfig();
  reportDesktop();
  checkOldBuild();
  checkWindowsBits();
  fixWsl();

  if (logPath) {
    try {
      fs.mkdirSync(path.dirname(logPath), { recursive: true });
      fs.appendFileSync(logPath, lines.join('\n') + '\n', 'utf8');
    } catch (e) {
      console.error(`写日志失败：${e.message}`);
    }
  }
  if (!ok) process.exitCode = 1;
}

try {
  main();
} catch (e) {
  console.error(`脚本出错：${e.stack || e.message}`);
  process.exit(2);
}
