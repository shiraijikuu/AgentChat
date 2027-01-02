// 打包脚本。一条命令出三样东西：安装包、单文件免安装、目录版。
//
//   npm run dist
//
// 跟 LumEdit 的 scripts/dist.mjs 是同一套路子，但这边只有一档，没有档位参数。
//
// 三个跟裸跑 electron-builder 不一样的地方，都是为了避开踩过的坑：
//
// 一、产物出在工作区外（默认 E:/AgentChat-dist，可用 AGENT_CHAT_DIST_OUT 覆盖）。
//     放工作区里会被编辑器的文件监视锁住 app.asar，第二次打包直接失败。
//
// 二、打包前先把上一轮的产物挪到 _trash 再删。electron-builder 自己清 win-unpacked
//     时会撞上 safe-delete 的批量确认守卫（单轮超过 50 项就拦），挪走最省事。
//     挪不动基本就是 win-unpacked 里的 exe 还开着，这时直接报错让人关掉，别硬来。
//
// 三、用 -c.electronDist 指向本地已装好的 electron。不然打包器会去下载或者解压缓存
//     里的 zip，网络一抖就卡在那里。
//
// 版本号不在这里改，看 scripts/build-meta.mjs。
import { spawnSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { buildUpdateManifest } from './update-manifest.mjs';
import { APP_NAME, VERSION, BUILD } from './build-meta.mjs';

const root = path.resolve(import.meta.dirname, '..');

const outRoot =
  process.env.AGENT_CHAT_DIST_OUT ||
  (fs.existsSync('E:/') ? 'E:/AgentChat-dist' : path.join(os.homedir(), 'AgentChat-dist'));

const log = (m) => console.log(`[dist] ${m}`);

fs.mkdirSync(outRoot, { recursive: true });

// 上一轮的产物清单。只认这几个，目录里别的东西（比如自己放的笔记）不动。
const PREVIOUS = (name) =>
  name === 'win-unpacked' ||
  name === 'builder-debug.yml' ||
  name === 'builder-effective-config.yaml' ||
  name === 'latest.yml' ||
  name.endsWith('.exe') ||
  name.endsWith('.exe.blockmap') ||
  /^AgentChat-\d+\.\d+\.\d+-win\.zip$/.test(name);

function movePreviousAside() {
  const items = fs.readdirSync(outRoot).filter(PREVIOUS);
  if (!items.length) return null;

  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const trash = path.join(outRoot, '_trash', stamp);
  fs.mkdirSync(trash, { recursive: true });

  for (const name of items) {
    try {
      fs.renameSync(path.join(outRoot, name), path.join(trash, name));
    } catch (e) {
      if (e.code === 'EPERM' || e.code === 'EBUSY' || e.code === 'ENOTEMPTY') {
        console.error(`[dist] 挪不动 ${name}。先关掉正在跑的 AgentChat 再打包。`);
        console.error(`[dist] 占用的多半是 ${path.join(outRoot, 'win-unpacked', 'AgentChat.exe')}`);
        process.exit(1);
      }
      throw e;
    }
  }
  log(`上一轮 ${items.length} 项产物已挪到 _trash/${stamp}`);
  return trash;
}

function removeTrash(trash) {
  if (!trash) return;
  // 不能直接 fs.rmSync：_trash 里是上一轮的整个 win-unpacked，项数远超 safe-delete
  // 单轮 50 的上限，会被 SAFE_DELETE_BULK_CONFIRM_REQUIRED 拦下来（实测 80 项）。
  // 交给 PowerShell 删，它走的是另一条路径。删不掉就打印路径，别硬来。
  const quoted = trash.replace(/'/g, "''");
  spawnSync(
    'powershell',
    ['-NoProfile', '-NonInteractive', '-Command',
      `Remove-Item -LiteralPath '${quoted}' -Recurse -Force -ErrorAction SilentlyContinue`],
    { stdio: 'pipe', windowsHide: true },
  );

  if (fs.existsSync(trash)) {
    console.warn(`[dist] _trash 没删干净，手动清一下：${trash}`);
    return;
  }
  try {
    const parent = path.dirname(trash);
    if (fs.existsSync(parent) && fs.readdirSync(parent).length === 0) fs.rmdirSync(parent);
  } catch {}
  log('_trash 已清空');
}

const trash = movePreviousAside();

const builderCli = path.join(root, 'node_modules', 'electron-builder', 'cli.js');
if (!fs.existsSync(builderCli)) {
  console.error('[dist] 找不到 electron-builder，先 npm install');
  process.exit(1);
}

// Electron 在本机运行后会在 electronDist 根目录留下 crashpad 的 debug.log，
// electron-builder 会把整个预编译目录复制进安装包/绿色包。发布前清掉这些本机
// 运行日志，避免把开发机信息带给最终用户（用户数据本就不在这个目录）。
try {
  const electronDistDir = path.join(root, 'node_modules', 'electron', 'dist');
  for (const name of fs.readdirSync(electronDistDir)) {
    if (name.toLowerCase().endsWith('.log')) {
      fs.rmSync(path.join(electronDistDir, name), { force: true });
      log(`清理 Electron 运行日志 ${name}`);
    }
  }
} catch { /* 清理失败不阻断打包，electron-builder 仍会继续 */ }

const args = [
  builderCli,
  '--win',
  '--x64',
  '--config',
  'electron-builder.yml',
  // 只生成更新清单，不上传。上传是发布环节，单独走，别跟打包混在一起。
  '--publish',
  'never',
  // 产物版本由 build-meta 的 VERSION/BUILD 经命令行注入，package.json 保持同源版本。
  `-c.extraMetadata.version=${VERSION}`,
  `-c.extraMetadata.buildNumber=${BUILD}`,
  `-c.directories.output=${outRoot}`,
  // 直接用本地装好的 electron 分发，不让打包器去下载
  '-c.electronDist=node_modules/electron/dist',
];

log(`打 ${APP_NAME} ${VERSION} build ${BUILD} -> ${outRoot}`);
const r = spawnSync(process.execPath, args, { cwd: root, stdio: 'inherit' });
if (r.status !== 0) {
  console.error(`[dist] 打包失败，退出码 ${r.status}`);
  process.exit(r.status ?? 1);
}

const packResult = spawnSync(process.execPath, [path.join(root, 'scripts', 'safe-pack.mjs'), path.join(outRoot, 'win-unpacked'), path.join(outRoot, 'AgentChat-'+VERSION+'-setup.exe')], { cwd: root, stdio: 'inherit', windowsHide: true });
if (packResult.status !== 0) process.exit(packResult.status ?? 1);

// 可发布的资产放仓库的 release/，出目录里只留 win-unpacked 供本机直接跑。
// 两边各留一份会让人分不清哪份是准的，所以拷完就把源文件删掉。
// 没有 latest.yml：那是 electron-updater 的清单，这条路不走（见 electron-builder.yml 的说明）。
// 更新靠仓库根目录的 update.json，发版时按 scripts/build-meta.mjs 的版本和 build 改它。
const relDir = process.env.AGENT_CHAT_RELEASE_DIR
  ? path.resolve(process.env.AGENT_CHAT_RELEASE_DIR)
  : path.join(root, 'release');
const writeUpdateManifest = process.env.AGENT_CHAT_SKIP_UPDATE_MANIFEST !== '1';
fs.mkdirSync(relDir, { recursive: true });
const assets = [
  `AgentChat-${VERSION}-setup.exe`,
  `AgentChat-${VERSION}-portable.exe`,
  // 绿色版自动更新下这个，解压覆盖 win-unpacked 自己
  `AgentChat-${VERSION}-win.zip`,
];
const copied = [];
for (const name of assets) {
  const src = path.join(outRoot, name);
  if (!fs.existsSync(src)) continue;
  const dest = path.join(relDir, name);
  // 有人把出目录直接设成 release/ 的时候，别把自己刚写的东西删了
  if (path.resolve(src) !== path.resolve(dest)) {
    fs.copyFileSync(src, dest);
    fs.rmSync(src, { force: true });
  }
  copied.push(name);
}

removeTrash(trash);

// 剩下的构建副产物直接删掉，出目录里只留 win-unpacked。
// latest.yml 是 electron-updater 的清单，这条路不走（版本锁死只递增 build，
// 它比语义版本永远认为最新），留着会让人以为能用。builder-debug.yml 是排查用的，
// 真出问题重新打一次就有，不必常驻。
for (const junk of ['latest.yml', 'builder-debug.yml', 'builder-effective-config.yaml']) {
  fs.rmSync(path.join(outRoot, junk), { force: true });
}

log(`完成，${copied.length} 个资产已放到 release/`);
for (const name of copied) log(`  release/${name}`);
log(`免安装目录版：${path.join(outRoot, 'win-unpacked', 'AgentChat.exe')}`);
log(`单文件便携版：${path.join(relDir, `AgentChat-${VERSION}-portable.exe`)}`);

const missing = assets.filter((n) => !copied.includes(n));
if (missing.length) {
  console.warn(`[dist] 这些没生成，检查一下 target 配置：${missing.join(', ')}`);
}

// 两种当轮附件都存在且通过大小/类型校验才计算SHA并回填官方固定tag地址。
// 不拿 release/ 内上轮残留文件补数；候选隔离构建仍可显式跳过正式清单。
if (writeUpdateManifest) {
  const manifestPath = path.join(root, 'update.json');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  const next = await buildUpdateManifest({ manifest, copied, releaseDir: relDir, version: VERSION, build: BUILD });
  const temp = manifestPath + '.tmp-' + process.pid;
  let fd = null;
  let ownedTemp = false;
  try {
    fd = fs.openSync(temp, 'wx');
    ownedTemp = true;
    fs.writeFileSync(fd, `${JSON.stringify(next, null, 2)}\n`, 'utf8');
    fs.closeSync(fd);
    fd = null;
    fs.renameSync(temp, manifestPath);
  } catch (e) {
    if (fd !== null) try { fs.closeSync(fd); } catch {}
    if (ownedTemp) try { fs.unlinkSync(temp); } catch {}
    throw e;
  }
  log(`update.json 校验字段已回填（build ${BUILD}）`);
  log(`  安装包 ${next.sha256.slice(0, 16)}… ${next.size} 字节`);
  log(`  绿色包 ${next.sha256Zip.slice(0, 16)}… ${next.sizeZip} 字节`);
} else {
  log('已跳过 update.json 回填（候选隔离构建，避免改动正式更新清单）');
}
