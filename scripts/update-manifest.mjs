// 仅在当轮确实生成两个配套资产并通过本地校验后生成更新清单；不访问网络、不发布。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

async function digest(file, expectedMagic) {
  const info = fs.lstatSync(file);
  if (!info.isFile() || info.isSymbolicLink() || info.size < 1) throw new Error('更新附件不存在或类型无效: ' + file);
  const hash = crypto.createHash('sha256');
  let size = 0;
  let head = Buffer.alloc(0);
  for await (const chunk of fs.createReadStream(file)) {
    if (head.length < 2) head = Buffer.concat([head, chunk.subarray(0, 2 - head.length)]);
    hash.update(chunk);
    size += chunk.length;
  }
  if (size !== info.size || head.toString('ascii') !== expectedMagic) throw new Error('更新附件大小或类型不符: ' + file);
  return { sha256: hash.digest('hex'), size };
}

export async function buildUpdateManifest({ manifest, copied, releaseDir, version, build }) {
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest) ||
      typeof version !== 'string' || !/^\d+\.\d+\.\d+$/.test(version) || !Number.isSafeInteger(build) || build < 0) {
    throw new Error('更新清单版本或格式无效');
  }
  const setup = `AgentChat-${version}-setup.exe`;
  const zip = `AgentChat-${version}-win.zip`;
  if (!copied.includes(setup) || !copied.includes(zip)) throw new Error('本轮缺少安装包或绿色包，不更新清单');
  const a = await digest(path.join(releaseDir, setup),'MZ');
  const b = await digest(path.join(releaseDir, zip),'PK');
  const root = `https://github.com/shiraijikuu/AgentChat/releases/download/V${version}/`;
  const next = {
    ...manifest, version, build,
    downloads: {...manifest.downloads,windows:root+setup,windowsZip:root+zip},
    sha256:a.sha256,size:a.size,sha256Zip:b.sha256,sizeZip:b.size,
  };
  if (Object.hasOwn(manifest,'download_url')) next.download_url = next.downloads.windows;
  return next;
}
