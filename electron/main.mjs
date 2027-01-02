// Electron 主进程。
//
// 这里只干三件事：抢单实例、把服务起在本进程里、把窗口指向它。
// 服务跟窗口同生共死，不会出现「窗口关了服务还在后台乱写」的情况。
//
// 第二个实例被系统拦掉之后，会把第一个窗口拉到前面再自己退出。
// 这就是「同一台机器上不会有两个群聊在写同一份数据」的第一道闸。

import { app, BrowserWindow, Menu, Tray, shell, dialog, clipboard, nativeTheme, ipcMain } from 'electron';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import { verifyOwnedInstallation, installOwnershipGuard, classifyInstallation } from './update-install-safety.mjs';
import { createUpdateBackups } from './update-backup.mjs';
import { agentsRoot } from '../src/agentsDirs.mjs';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { startServer } from '../src/server.mjs';
import { resolveDataDirEx, isWritableDir, looksLikeChatDir, rememberDataDir } from '../src/paths.mjs';
import { reconcileChatDirs, shouldReconcile, listLegacyBackups } from '../src/data-migration.mjs';
import { checkForUpdate, downloadUpdate, readUpdateSource, verifyUpdateFile } from '../src/update.mjs';
import { createAppSettings } from './app-settings.mjs';
import { resolveCloseAction } from './window-lifecycle.mjs';
import { takeOverFromSourceServer } from './takeover.mjs';
import { installIdentityIpc } from './identity-ipc.mjs';
import { nativeUi } from './native-ui.mjs';
import { resolveLocale, translate } from '../ui/i18n.mjs';

// 从终端或更新器接管的管道启动时，父进程可能先关闭输出读端，
// 此时写日志会收到 EPIPE。只对“管道已关闭”这一外部情况静默降级，
// 不吞掉其他真实流错误（保持默认抛出），避免关闭启动终端后弹出异常框。
for (const stream of [process.stdout, process.stderr]) {
  if (stream && typeof stream.on === 'function') {
    stream.on('error', (err) => {
      if (err && (err.code === 'EPIPE' || err.code === 'ERR_STREAM_DESTROYED')) return;
      throw err;
    });
  }
}

// 内嵌 Node 服务通过这个钩子调用 Electron 原生 shell。相比后端 spawn explorer，
// shell.openPath/showItemInFolder 能返回真实错误，也不会受打包后 PATH/窗口站影响。
globalThis.__AGENTCHAT_NATIVE_SHELL__ = {
  async openPath(targetPath) {
    const error = await shell.openPath(targetPath);
    if (error) throw new Error(error);
    return { ok: true };
  },
  revealPath(targetPath, isFile) {
    if (isFile) shell.showItemInFolder(targetPath);
    else return shell.openPath(targetPath).then((error) => {
      if (error) throw new Error(error);
      return { ok: true };
    });
    return { ok: true };
  },
  async openExternal(url) {
    await shell.openExternal(url);
    return { ok: true };
  },
  isDark() {
    return nativeTheme.shouldUseDarkColors;
  },
};

const HERE = path.dirname(fileURLToPath(import.meta.url));

// 自绘标题栏。高度要跟界面那条 .titlebar 完全一致，否则拖动区和窗口按钮会错位。
const TITLEBAR_HEIGHT = 34;
const TITLEBAR_DARK = '#0d0f13';
const TITLEBAR_LIGHT = '#f6f7f9';

function hexLuminance(value) {
  const hex = String(value || '').replace('#', '');
  if (!/^[0-9a-f]{6}$/i.test(hex)) return 0;
  const channels = [0, 2, 4].map((at) => Number.parseInt(hex.slice(at, at + 2), 16) / 255)
    .map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
}

// build 号从产物里的 package.json 读，dist.mjs 打包时用 extraMetadata 写进去。
// 开发态没有这个字段，读出来是 0。
let buildNumber = 0;
try {
  const pkg = createRequire(import.meta.url)('../package.json');
  buildNumber = Number.isFinite(pkg.buildNumber) ? pkg.buildNumber : 0;
} catch {}

// ---------------- 落盘位置 ----------------
// Electron 默认把 userData 写到 C:\Users\<用户名>\AppData\Roaming\AgentChat，
// Chromium 的 Cache、GPUCache、Code Cache 全在它下面，用一阵子就是几百兆。
// 这里统一挪到程序目录下的 data，绿色版整个文件夹拷走时缓存和配置跟着走，也不占系统盘。
//
// 安装版如果装在 Program Files 这种只读位置，写不进去就保持默认，别因为挪不了起不来。
const DEFAULT_USER_DATA = app.getPath('userData');
const appRoot = app.isPackaged ? path.dirname(app.getPath('exe')) : path.join(HERE, '..');
const exeDir = app.isPackaged ? path.dirname(app.getPath('exe')) : appRoot;
const isPortableBuild = Boolean(process.env.PORTABLE_EXECUTABLE_DIR);
const installationMode = classifyInstallation({ exeDir, isPackaged: app.isPackaged, isPortable: isPortableBuild });
const isInstalledBuild = ['safe', 'legacy', 'uncertain'].includes(installationMode);
const isGreenBuild = installationMode === 'green';
const exeDataDir = path.join(appRoot, 'data');
const exeChatDir = path.join(exeDataDir, 'chat');

// 绿色/便携版要整包拷走，或开发态在源码仓库里运行：userData 放在程序旁 data，
// 缓存、设置、更新源跟着文件夹走。
//
// NSIS 安装版刻意不沿用 exe 旁 data：旧版本（build25 及以前）曾把数据放在那里，
// 但 electron-builder 覆盖安装会先静默卸载旧版并 RMDir /r 整个安装目录，exe 旁
// 聊天/身份会被一起清掉。安装版统一使用系统用户目录（%APPDATA%/AgentChat），
// 程序文件与用户数据分离；exe 旁旧 data/chat 仅作为一次性迁移源（见 boot），
// 安装器脚本也会在卸载前先抢救一份到用户目录。
const keepDataBesideExe = !isInstalledBuild && (
  !app.isPackaged
  || isPortableBuild
  || isGreenBuild
  || fs.existsSync(exeDataDir)
);

const forcedUserDataDir = process.env.AGENT_CHAT_ELECTRON_USER_DATA
  ? path.resolve(process.env.AGENT_CHAT_ELECTRON_USER_DATA)
  : null;
let userDataDir = forcedUserDataDir || DEFAULT_USER_DATA;
if (forcedUserDataDir) {
  fs.mkdirSync(forcedUserDataDir, { recursive: true });
  app.setPath('userData', forcedUserDataDir);
} else if (keepDataBesideExe && isWritableDir(exeDataDir)) {
  app.setPath('userData', exeDataDir);
  userDataDir = exeDataDir;
}

// 聊天数据的兜底目录：
//  - 绿色/便携/开发：exe 旁 data/chat 有旧记录就原地沿用，否则随本次 userData；
//  - 安装版：固定用户目录下的 chat，旧 exe 旁数据由迁移步骤复制进来。
// AGENT_CHAT_DIR 与 agentchat.local.json / 用户 config 的优先级仍在 resolveDataDirEx 内。
const chatFallback = !isInstalledBuild && looksLikeChatDir(exeChatDir)
  ? exeChatDir
  : path.join(userDataDir, 'chat');

// 下载的更新包也放程序目录下，不用系统临时目录（那在 C 盘）。
// 留着不删，下次重装或者回退时还能拿到。
const updateCacheDir = path.join(userDataDir, 'cache', 'updates');

// 默认关掉硬件加速。
//
// 这个工具本质就是显示一个网页，GPU 加速没有任何收益。而这台机器上硬件加速一崩，
// 表现就是窗口出来了但里面全空，日志里连着刷 GPU process exited unexpectedly，
// 然后 FATAL 退出。用户双击 exe 时不会去设环境变量，所以每次都是白窗口。
//
// 真要开硬件加速，设 AGENT_CHAT_SOFTWARE_GL=0。这个变量名是历史遗留，
// 现在含义反过来了：不设就关，设成 0 才开。
if (process.env.AGENT_CHAT_SOFTWARE_GL !== '0') {
  app.disableHardwareAcceleration();
  // 光 disableHardwareAcceleration 压不住：Electron 44 里 GPU 进程照样会起来然后崩。
  // 这几个开关是实测能过的组合，走 ANGLE 的软件后端。
  app.commandLine.appendSwitch('use-gl', 'angle');
  app.commandLine.appendSwitch('use-angle', 'swiftshader');
  app.commandLine.appendSwitch('enable-unsafe-swiftshader');
  app.commandLine.appendSwitch('no-sandbox');
}

// ---------------- 自动更新 ----------------
//
// 走 update.json 比对 build，不用 electron-updater。原因在 src/update.mjs 开头写了。
//
// 流程：检查 → 下载安装包到临时目录 → 校验 → 起一个独立进程，等本进程退出后静默装 →
// 装完把新版拉起来。
//
// 三个开关：
//   AGENT_CHAT_UPDATE_URL      覆盖清单地址（本地测试就指这里）
//   AGENT_CHAT_UPDATE_PREFIX   限制下载域名，不设就只认 github.com
//   AGENT_CHAT_NO_UPDATE=1     彻底关掉，自检和截图时用
function createUpdater({ quit = () => app.quit(), backups, confirmBackupDelete, openBackupFolder, ownershipCheck } = {}) {
  const sourceFile = path.join(app.getPath('userData'), 'update-source.json');
  // 便携版是自解压的单文件，运行在临时目录里，没法原地替换
  const isPortable = Boolean(process.env.PORTABLE_EXECUTABLE_DIR);
  // 绿色版：解压出来直接双击跑的那种（win-unpacked）。NSIS 安装版目录里会有卸载程序，
  // 没有就是绿色版。这种更新要下整个目录包解压覆盖自己，不能跑安装程序，
  // 否则会在别处凭空装一份，手里这个文件夹还是旧的。
  const exeDir = path.dirname(app.getPath('exe'));
  const isGreen = installationMode === 'green';

  const state = {
    phase: 'idle', // idle | checking | downloading | ready | installing | error | disabled
    localVersion: app.getVersion(),
    localBuild: buildNumber,
    remote: null,
    percent: 0,
    message: '',
    checkedAt: '',
    file: '',
  };

  const snapshot = () => ({
    ...state,
    portable: isPortable,
    green: isGreen,
    packaged: app.isPackaged,
    canInstall: installationMode === 'safe' || installationMode === 'legacy',
  });

  // readiness 是一次成功下载的私有凭证，不来自文件是否存在。任何新的检查或下载都会失效旧凭证，
  // 旧物理缓存保留，避免误删用户文件；实际安装只能绑定当前清单和本轮校验通过的指定附件。
  let ready = null;
  const invalidateReady = () => {
    ready = null;
    state.file = '';
    state.percent = 0;
  };
  const busy = () => ['checking', 'downloading', 'installing'].includes(state.phase);
  const failed = (e) => {
    invalidateReady();
    state.phase = 'error';
    state.message = e.message || String(e);
  };
  function currentAsset() {
    const r = state.remote;
    const url = isGreen ? r?.zipUrl : r?.downloadUrl;
    const sha256 = isGreen ? r?.sha256Zip : r?.sha256;
    const size = isGreen ? r?.sizeZip : r?.size;
    const ext = isGreen ? 'zip' : 'exe';
    if (!url || !r || !/^\d+\.\d+\.\d+$/.test(r.version) || !Number.isSafeInteger(r.build) || r.build < 0 ||
        typeof sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(sha256) ||
        !Number.isSafeInteger(size) || size < 1) {
      throw new Error(isGreen ? '没有可校验的绿色版目录包' : '没有可校验的安装包');
    }
    return Object.freeze({
      version: r.version, build: r.build, ext, url, sha256, size, expectMagic: isGreen ? 'PK' : 'MZ',
      file: path.resolve(updateCacheDir, `AgentChat-${r.version}-build${r.build}-${sha256}.${ext}`),
    });
  }
  const sameAsset = (a, b) => Boolean(a && b && JSON.stringify(a) === JSON.stringify(b));

  async function check() {
    // 一个事务独占更新状态。并行检查不能替换正在下载的清单，重复调用直接读当前状态。
    if (busy()) return snapshot();
    invalidateReady();
    state.remote = null;
    if (process.env.AGENT_CHAT_NO_UPDATE === '1') {
      state.phase = 'disabled';
      state.message = '更新已关闭（AGENT_CHAT_NO_UPDATE=1）';
      return snapshot();
    }
    if (!app.isPackaged) {
      state.phase = 'disabled';
      state.message = '开发态没有更新能力，要测请用打包版';
      return snapshot();
    }
    state.phase = 'checking';
    state.message = '';
    try {
      const source = readUpdateSource(sourceFile);
      if (!source) {
        state.phase = 'disabled';
        state.message = '更新源读不出来，内置地址也没生效';
        return snapshot();
      }
      const r = await checkForUpdate({
        localVersion: state.localVersion, localBuild: state.localBuild, source,
      });
      state.checkedAt = new Date().toISOString();

      if (r.kind === 'newer' || r.kind === 'rebuilt') {
        state.phase = 'idle';
        state.remote = r;
        state.message = r.kind === 'rebuilt'
          ? `同版本修复包 build ${r.build}` : `新版本 ${r.version} build ${r.build}`;
      } else if (r.kind === 'latest') {
        state.phase = 'idle';
        state.message = '已经是最新';
      } else if (r.kind === 'disabled') {
        state.phase = 'disabled';
        state.message = '更新源不可用';
      } else {
        failed(new Error(r.message || '检查失败'));
      }
    } catch (e) { failed(e); }
    return snapshot();
  }

  async function download() {
    if (busy()) throw new Error('已有更新事务正在进行');
    invalidateReady();
    try {
      if (process.env.AGENT_CHAT_NO_UPDATE === '1' || !app.isPackaged) throw new Error('更新已关闭或不可用');
      if (isPortable) throw new Error('便携版不能自动替换，请下载新包手动换掉');
      const asset = currentAsset();
      state.phase = 'downloading';
      state.message = '';
      const r = await downloadUpdate({
        url: asset.url, dest: asset.file, expectedSha256: asset.sha256,
        expectedSize: asset.size, expectMagic: asset.expectMagic,
        onProgress: (p) => { state.percent = p; },
      });
      if (!sameAsset(asset, currentAsset()) || state.phase !== 'downloading' ||
          path.resolve(r.file) !== asset.file || r.sha256 !== asset.sha256 || r.bytes !== asset.size) {
        throw new Error('下载结果已不对应当前更新附件');
      }
      ready = asset;
      state.file = asset.file;
      state.percent = 100;
      state.phase = 'ready';
      state.message = '下载完成，可以安装了';
    } catch (e) {
      failed(e);
      throw e;
    }
    return snapshot();
  }

  function install() {
    if (busy()) throw new Error('已有更新事务正在进行');
    let asset, ownership;
    try {
      if (process.env.AGENT_CHAT_NO_UPDATE === '1' || !app.isPackaged || isPortable ||
          state.phase !== 'ready' || !ready || state.file !== ready.file) {
        throw new Error('没有本轮已校验的安装附件，请重新检查和下载');
      }
      asset = currentAsset();
      if (!sameAsset(ready, asset) || path.dirname(asset.file) !== path.resolve(updateCacheDir) ||
          fs.realpathSync(path.dirname(asset.file)) !== fs.realpathSync(updateCacheDir)) {
        throw new Error('安装附件不对应当前更新');
      }
      // 调用安装前复验实际缓存文件，不信任下载后保留的状态。
      verifyUpdateFile({ file: asset.file, expectedSha256: asset.sha256,
        expectedSize: asset.size, expectMagic: asset.expectMagic });
      if (isGreen) throw new Error('Green update must use a separate fresh folder');
      if (!ownershipCheck) throw new Error('Unsafe installation layout; automatic update blocked');
      ownership = ownershipCheck(asset);
      if (!backups) throw new Error('Update backup unavailable');
      backups.create();
    } catch (e) { failed(e); throw e; }

    // 锁住一次安装；同一操作不能重复触发下载、检查或安装。
    invalidateReady();
    state.remote = null;
    state.phase = 'installing';
    state.message = '正在启动安装';
    const exePath = app.getPath('exe');
    const file = asset.file;
    const q = (s) => s.replace(/'/g, "''");
    const logFile = path.join(updateCacheDir, 'install.log');
    try {
      fs.mkdirSync(updateCacheDir, { recursive: true });
      fs.writeFileSync(path.join(updateCacheDir, 'install-called.txt'),
        `${new Date().toISOString()} file=${file} green=${isGreen} dest=${exeDir}\n`, 'utf8');

      // 独立子进程仍走原有 NSIS/绿色包路线。等父进程退出后，动手之前再次核验缓存，
      // 不中途执行有误的文件，也不把 NSIS 非零退出当成安装成功。
      const guard = [
        `$f = Get-Item -LiteralPath '${q(file)}' -ErrorAction Stop`,
        `if ($f.PSIsContainer -or ($f.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $f.Length -ne ${asset.size}) { throw 'update file size or type changed' }`,
        // 标准.NET在Windows PowerShell的模块路径变化时仍可用；长度、magic与SHA取同一个文件流。
        `$stream = [IO.File]::Open('${q(file)}',[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::Read); $algo = [Security.Cryptography.SHA256]::Create(); try { if ($stream.Length -ne ${asset.size}) { throw 'update file size changed' }; $magic = [string][char]($stream.ReadByte()) + [string][char]($stream.ReadByte()); if ($magic -cne '${asset.expectMagic}') { throw 'update file type changed' }; $stream.Position = 0; $h = [BitConverter]::ToString($algo.ComputeHash($stream)).Replace('-',''); if ($h -ne '${asset.sha256}') { throw 'update SHA256 changed' } } finally { $algo.Dispose(); $stream.Dispose() }`,
        ownership.workerGuard,
      ].join('; ');
      const work = `$installer = Start-Process -FilePath '${q(file)}' -ArgumentList '/S' -Wait -PassThru; if ($installer.ExitCode -ne 0) { throw ('installer exit ' + $installer.ExitCode) }; Start-Process -FilePath '${q(exePath)}'`;
      const ps = [
        `$ErrorActionPreference='Stop'`,
        `'start ' + (Get-Date -Format o) | Out-File -FilePath '${q(logFile)}' -Encoding utf8`,
        'Start-Sleep -Seconds 2',
        `try { if (Get-Process -Id ${process.pid} -ErrorAction SilentlyContinue) { Wait-Process -Id ${process.pid} -Timeout 20 -ErrorAction Stop }; ${guard}; ${work}; 'ok' | Out-File -FilePath '${q(logFile)}' -Encoding utf8 -Append }` +
          ` catch { ('fail: ' + $_.Exception.Message) | Out-File -FilePath '${q(logFile)}' -Encoding utf8 -Append }`,
      ].join('; ');
      // 直接调用 PowerShell；UTF-16LE EncodedCommand 避免路径或脚本文本再经过 cmd 的元字符解释。
      const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand',
        Buffer.from(ps, 'utf16le').toString('base64')],
        { detached: true, stdio: 'ignore', windowsHide: true });
      child.once?.('error', (e) => { failed(e); });
      child.unref();
    } catch (e) { failed(e); throw e; }
    // 仍让HTTP回应先送达，再走正常退出；spawn失败时不退出。
    setTimeout(() => { if (state.phase === 'installing') quit(); }, 3000);
    return { ok: true };
  }

  return { snapshot, check, download, install,
    backupList: () => ({ location: backups.location(), items: backups.list() }),
    backupCreate: () => { if(busy()) throw new Error('Update in progress'); return backups.create(); },
    backupOpen: async (id) => { await openBackupFolder(backups.location(id,true)); return {ok:true}; },
    backupDelete: async (id) => { if(busy()) throw new Error('Update in progress'); const item=backups.list().find(x=>x.id===id); if(!item) throw new Error('Backup not recognized'); if(!await confirmBackupDelete(item)) return {ok:false,cancelled:true}; if(busy()) throw new Error('Update in progress'); backups.remove(id); return {ok:true}; }
  };
}

const gotLock = app.requestSingleInstanceLock();

if (!gotLock) {
  app.quit();
} else {
  let win = null;
  let server = null;
  let url = null;
  let updater = null;
  let appSettings = null;
  let tray = null;
  let menuLocale = null;
  function nativeSystemLocale() {
    let languages=[];
    try { languages=app.getPreferredSystemLanguages(); } catch { /* native API may not be ready */ }
    if(!languages.length){try{languages=[app.getLocale()];}catch{}}
    return resolveLocale('system',languages);
  }
  function nativeLocale() {
    return resolveLocale(appSettings?.snapshot().locale || 'system',[nativeSystemLocale()]);
  }
  function currentNativeUi() {
    return nativeUi(nativeLocale(),{openBrowser:()=>{
      const grant=server?.identityAdmin?.grantBrowser();
      return shell.openExternal(grant?.ok ? url+'#identity-restore='+grant.grant : url);
    },copyAddress:()=>clipboard.writeText(url),requestQuit,showWindow});
  }
  function refreshLocalizedMenus(force=false) {
    const locale=nativeLocale();if(!force&&locale===menuLocale)return;
    const ui=currentNativeUi();Menu.setApplicationMenu(Menu.buildFromTemplate(ui.menu));
    if(tray)tray.setContextMenu(Menu.buildFromTemplate(ui.tray));
    menuLocale=locale;
  }
  let quitRequested = false;
  let closePromptOpen = false;
  let identityNavigationEpoch = 0;
  installIdentityIpc({ipcMain, getWindow:()=>win, getUrl:()=>url,
    getAuthority:()=>server?.identityAdmin, getEpoch:()=>identityNavigationEpoch,
    confirmRecovery:async (owner,identity)=>{
      const r=await dialog.showMessageBox(owner,currentNativeUi().recover(identity));
      return r.response===1;
    }});

  // Windows 任务栏靠这个把窗口和 exe 认成同一个程序，否则图标会变成默认的
  app.setAppUserModelId('cn.codex.agentchat');

  const log = (m) => console.log(`[agent-chat] ${m}`);

  function showWindow() {
    if (!win && url) createWindow();
    if (!win) return;
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
  }

  function requestQuit() {
    if (quitRequested) return;
    quitRequested = true;
    app.quit();
  }

  app.on('second-instance', () => {
    showWindow();
  });

  async function boot() {
    // 优先级：AGENT_CHAT_DIR → agentchat.local.json / 用户 config → 上面算好的
    // 安装版/绿色版兜底目录。首次为新用户选定后写进用户 config，供 CLI 与更新后复用。
    const { dir, source: dirSource } = resolveDataDirEx(chatFallback);
    if (dirSource === 'default') {
      // 安装版使用用户数据目录时，与旧 exe 旁数据、NSIS 抢救快照做非破坏和解：
      // 独有消息/身份合并，同名身份或频道绑定冲突不覆盖，完整备份并写迁移报告。
      // 仅在默认兜底目录执行；env/config 显式数据目录由 resolveDataDirEx 优先，不介入。
      if (shouldReconcile({
        installed: installationMode === 'legacy',
        source: dirSource,
        dir,
        fallback: chatFallback,
      })) {
        try {
          const backupRoot = path.join(userDataDir, 'migration-backup');
          const sources = [exeChatDir, ...listLegacyBackups(backupRoot)];
          const result = reconcileChatDirs({ target: dir, sources, backupRoot });
          if (result.action === 'copied') {
            log(`已把旧版程序目录数据迁移到用户数据目录：${result.selected} -> ${dir}`);
          } else if (result.action === 'merged') {
            log(`已合并旧数据：新增消息 ${result.addedMessages}、频道 ${result.addedChannels}、身份 ${result.addedAgents}，冲突 ${result.conflicts.length}，备份 ${result.backupDir}`);
            for (const c of result.conflicts) log(`  迁移冲突[${c.type}] ${c.name}：保留 ${c.kept}，另一份已备份`);
          } else if (result.action === 'error') {
            log(`旧数据迁移异常：${result.error}`);
          }
        } catch (e) {
          log(`旧数据迁移异常：${e?.message || e}`);
        }
      }
      const remembered = rememberDataDir(dir, { source: dirSource });
      if (remembered.written) log(`已把数据目录写入用户配置：${remembered.file}`);
    }
    const port = Number(process.env.AGENT_CHAT_PORT || 7788);
    log(`程序目录 ${appRoot}`);
    log(`数据目录 ${dir}（来源 ${dirSource}）`);
    log(`缓存目录 ${updateCacheDir}${userDataDir === DEFAULT_USER_DATA ? '（程序目录不可写，退回了系统默认位置）' : ''}`);

    // 先看一眼端口上是不是蹲着源码态服务。是的话收掉，免得桌面版贴过去之后
    // 既没有更新能力，跑的还是那份旧代码。
    await takeOverFromSourceServer({ dir, port, log });

    // 更新器交给服务，界面上点「更新」走的是 HTTP 接口，跟其它能力一个路子，
    // 不用为了这一个功能加 preload 和 IPC 通道。
    appSettings = createAppSettings({ dir: userDataDir, onLog: log });
    const backupHome=process.env.AGENT_CHAT_HOME || os.homedir();
    const backups=createUpdateBackups({root:path.join(backupHome,'.agentchat-backups'),dataDir:dir,
      memoryRoot:agentsRoot(dir),version:app.getVersion(),protectedDirs:[exeDir,userDataDir,updateCacheDir],
      configs:[
        {label:'user',file:path.join(backupHome,'.agentchat','config.json')},
        {label:'installation',file:path.join(exeDir,'agentchat.local.json')},
        {label:'desktop',file:path.join(userDataDir,'app-settings.json')},
        {label:'update',file:path.join(userDataDir,'update-source.json')}
      ]});
    updater = createUpdater({ quit: requestQuit, backups,
      ownershipCheck: (asset)=>{
        const underTarget=p=>{const rel=path.relative(exeDir,path.resolve(p));return !rel||(!path.isAbsolute(rel)&&rel!=='..'&&!rel.startsWith('..'+path.sep));};
        if([dir,userDataDir,agentsRoot(dir)].some(underTarget))throw new Error('Unsafe installation layout; automatic update blocked');
        const inventory=verifyOwnedInstallation(exeDir);
        const workerGuard=installOwnershipGuard(exeDir,inventory,asset.expectMagic==='PK'?asset.file:null);
        if(asset.expectMagic==='PK'){
          const probe=spawnSync('powershell.exe',['-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from("$ErrorActionPreference='Stop';"+workerGuard,'utf16le').toString('base64')],{windowsHide:true,stdio:'ignore'});
          if(probe.status!==0)throw new Error('Unsafe installation layout; automatic update blocked');
        }
        return {workerGuard};
      },
      openBackupFolder: async (folder)=>{const err=await shell.openPath(folder);if(err)throw new Error('Backup folder could not be opened');},
      confirmBackupDelete: async (item)=>{
        const locale=nativeLocale(), tr=(key)=>translate(locale,key);
        const result=await dialog.showMessageBox({
          type:'warning',title:tr('backup.delete'),message:tr('backup.confirmDelete'),
          detail:item.date+' | '+item.version,buttons:[tr('common.cancel'),tr('backup.delete')],
          defaultId:0,cancelId:0,noLink:true
        });return result.response===1;
      }
    });

    server = await startServer({
      dir,
      port,
      host: '127.0.0.1',
      onLog: log,
      reuse: true,
      updater,
      appSettings,
      // 设置一改就把新的外观推给标题栏，不用重启窗口
      onAppSettings: (next) => { applyTitleBarTheme(next?.appearance); if(app.isReady())refreshLocalizedMenus(); },
    });
    url = `http://127.0.0.1:${server.port}/`;
    if(server.reused&&!server.identityAdmin)log('当前复用另一运行实例；本进程不具备新版本桌面身份恢复权限。请在原运行实例完成维护或重启到当前版本。');
    log(`界面地址 ${url}`);
    return url;
  }

  // 标题栏跟着外观设置走。浅色模式下留一条黑边太跳，所以这里要能换。
  // 界面那边改完外观会 POST /api/app-settings，服务把新值回传到这里。
  function applyTitleBarTheme(appearance) {
    if (!win || win.isDestroyed()) return;
    const mode = appearance?.mode || 'system';
    let dark = true;
    if (mode === 'light') dark = false;
    else if (mode === 'dark') dark = true;
    else if (mode === 'custom') dark = hexLuminance(appearance?.background) < 0.5;
    else dark = nativeTheme.shouldUseDarkColors;
    try {
      win.setTitleBarOverlay({
        color: dark ? TITLEBAR_DARK : TITLEBAR_LIGHT,
        symbolColor: dark ? '#e6e8eb' : '#1c1f24',
        height: TITLEBAR_HEIGHT,
      });
    } catch (e) {
      log(`标题栏配色没跟上：${e.message}`);
    }
  }

  function createWindow() {
    win = new BrowserWindow({
      width: 1120,
      height: 780,
      minWidth: 820,
      minHeight: 560,
      title: 'AgentChat',
      icon: path.join(HERE, 'icon.ico'),
      backgroundColor: '#0d0f13',
      autoHideMenuBar: true,
      // 系统标题栏会被 Windows 的强调色染色，粉的紫的都有，跟应用配色完全不合。
      // 改成隐藏标题栏，窗口按钮交给 titleBarOverlay 画，左边留一条自己画的深色条。
      // 这样按钮的悬停和贴边行为还是系统的，只是颜色归我们管。
      titleBarStyle: 'hidden',
      titleBarOverlay: {
        color: TITLEBAR_DARK,
        symbolColor: '#e6e8eb',
        height: TITLEBAR_HEIGHT,
      },
      webPreferences: {
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        spellcheck: false,
        preload: path.join(HERE,'identity-preload.cjs'),
        additionalArguments: ['--agentchat-system-locale='+nativeSystemLocale()],
      },
    });

    win.webContents.on('did-start-navigation', () => {
      // Any document navigation invalidates a pending native confirmation.
      identityNavigationEpoch++;
    });
    win.webContents.on('will-navigate',(e,target)=>{
      if(target===url)return;
      e.preventDefault();
      if(/^https?:\/\//i.test(target))shell.openExternal(target).catch(()=>{});
    });
    win.loadURL(url);
    applyTitleBarTheme(appSettings?.snapshot().appearance);

    win.on('close', async (event) => {
      const action = resolveCloseAction({
        preference: appSettings?.snapshot().closeAction,
        explicitQuit: quitRequested,
        trayAvailable: !!tray,
      });
      if (action === 'quit') {
        if (!quitRequested) {
          event.preventDefault();
          requestQuit();
        }
        return;
      }

      event.preventDefault();
      if (action === 'tray') {
        win.hide();
        return;
      }
      if (closePromptOpen) return;

      closePromptOpen = true;
      try {
        const canHide = !!tray;
        const result = await dialog.showMessageBox(win,currentNativeUi().close(canHide));
        if (canHide && result.response === 0) win?.hide();
        else if ((canHide && result.response === 1) || (!canHide && result.response === 0)) requestQuit();
      } finally {
        closePromptOpen = false;
      }
    });

    // 站内链接走窗口，站外链接交给系统浏览器
    //
    // file: 单独处理：界面上引用的文件路径点一下要能打开，但只放行能看的东西。
    // 直接 shell.openExternal(file://) 等于「谁在消息里写个 exe 路径，点一下就运行」，
    // 所以按扩展名白名单来，白名单外的只复制路径不打开。
    const OPENABLE_EXT = new Set([
      '.txt', '.md', '.log', '.json', '.jsonl', '.csv', '.tsv', '.yml', '.yaml', '.toml', '.ini', '.conf',
      '.mjs', '.cjs', '.js', '.jsx', '.ts', '.tsx', '.vue', '.svelte', '.html', '.htm', '.css', '.scss', '.less',
      '.py', '.ps1', '.sh', '.bat', '.cmd', '.rs', '.go', '.java', '.c', '.h', '.cpp', '.sql',
      '.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp', '.svg', '.avif',
      '.pdf', '.doc', '.docx', '.xls', '.xlsx', '.ppt', '.pptx', '.rtf',
      '.mp4', '.webm', '.mp3', '.wav',
    ]);

    win.webContents.setWindowOpenHandler(({ url: target }) => {
      // Do not create an Electron child with an opener into the privileged
      // desktop renderer. Local web links still open in the system browser.

      if (target.startsWith('file:')) {
        try {
          let p = decodeURIComponent(new URL(target).pathname);
          // file:///E:/a.txt 解析出来是 /E:/a.txt，去掉前导斜杠
          if (/^\/[A-Za-z]:/.test(p)) p = p.slice(1);
          const ext = path.extname(p).toLowerCase();
          if (OPENABLE_EXT.has(ext) && fs.existsSync(p)) {
            shell.openPath(p).catch(() => {});
          } else {
            log(`不打开这个文件（扩展名不在白名单或文件不存在）：${p}`);
          }
        } catch (e) {
          log(`file: 链接解析失败 ${e.message}`);
        }
        return { action: 'deny' };
      }

      shell.openExternal(target);
      return { action: 'deny' };
    });

    win.on('closed', () => { win = null; });

    // 自检用：设 AGENT_CHAT_SHOT=<png 路径> 就截一张图然后退出，不干别的
    if (process.env.AGENT_CHAT_SHOT) {
      win.webContents.once('did-finish-load', () => {
        setTimeout(async () => {
          try {
            const img = await win.webContents.capturePage();
            const fs = await import('node:fs');
            fs.writeFileSync(process.env.AGENT_CHAT_SHOT, img.toPNG());
            log(`截图已存 ${process.env.AGENT_CHAT_SHOT}`);
          } catch (e) {
            log(`截图失败 ${e.message}`);
          }
          try { if (server) await server.close(); } catch {}
          app.exit(0);
        }, 1500);
      });
    }

    refreshLocalizedMenus(true);
  }

  function createTray() {
    try {
      tray = new Tray(path.join(HERE, 'icon.ico'));
      tray.setToolTip('AgentChat');
      tray.setContextMenu(Menu.buildFromTemplate(currentNativeUi().tray));
      tray.on('double-click', showWindow);
    } catch (e) {
      tray = null;
      log(`托盘创建失败，关闭时改为询问：${e.message}`);
    }
  }

  app.whenReady().then(async () => {
    try {
      await boot();
      createWindow();
      createTray();
    } catch (e) {
      let dir = chatFallback;
      try { dir = resolveDataDirEx(chatFallback).dir; } catch { /* 显式目录不可创建时保留兜底路径用于提示 */ }
      const error=currentNativeUi().startup(e.message,dir);dialog.showErrorBox(error.title,error.detail);
      requestQuit();
    }

    app.on('activate', () => {
      refreshLocalizedMenus();
      showWindow();
    });

    // 启动十秒后安静查一次。没配更新源、网络不通都不打扰用户，状态里记一笔就行。
    // 想立刻看结果就点界面上的「更新」，那条路是强制的。
    setTimeout(() => { updater?.check().catch(() => {}); }, 10000);
  });

  app.on('window-all-closed', () => {});

  let closing = false;
  app.on('before-quit', async (e) => {
    quitRequested = true;
    if (closing) return;
    closing = true;
    e.preventDefault();
    try { tray?.destroy(); } catch {}
    tray = null;
    try { if (server) await server.close(); } catch {}
    app.exit(0);
  });
}
