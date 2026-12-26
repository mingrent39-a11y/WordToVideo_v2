import { createHash, randomUUID } from 'node:crypto';
import { closeSync, constants, copyFileSync, fsyncSync, mkdirSync, openSync,
  readSync, realpathSync, statSync, unlinkSync } from 'node:fs';
import { dirname, join, sep } from 'node:path';
import { conflict, objectPath } from './manager.mjs';
import {installObject} from './object-files.mjs';

const type = 'video/mp4';
const verified = new Map();

// 视频可能有数百 MB。分块校验，文件身份、大小或修改时间变化时重新计算。
export function fileHash(path) {
  const fd = openSync(path, 'r');
  try {
    const chunk = Buffer.allocUnsafe(1024 * 1024);
    const digest = createHash('sha256');
    let size;
    while ((size = readSync(fd, chunk, 0, chunk.length, null))) digest.update(chunk.subarray(0, size));
    return digest.digest('hex');
  } finally { closeSync(fd); }
}

export function checkedVideo(root, sha) {
  const file = objectPath(root, sha, type);
  try {
    if (!realpathSync(file).startsWith(realpathSync(root) + sep + 'objects' + sep)) return null;
    return verifiedFile(file,sha);
  } catch { return null; }
}

export function verifiedFile(file,sha) {
  try {
    const info = statSync(file, {bigint:true});
    if (!info.isFile() || !info.size) return null;
    const key = [info.dev,info.ino,info.size,info.mtimeNs,info.ctimeNs].join('/');
    if (verified.get(file) !== key + '/' + sha) {
      if (fileHash(file) !== sha) return null;
      if (verified.size >= 512) verified.clear();
      verified.set(file,key + '/' + sha);
    }
    return file;
  } catch { return null; }
}

export function storeVideo(root, source) {
  if (!source || !realpathSync(source).startsWith(join(realpathSync(root),'06_video') + sep))
    throw conflict('视频必须来自本项目的视频输出目录');
  const bytes = statSync(source).size;
  if (!bytes || !/\.mp4$/i.test(source)) throw conflict('视频文件为空或格式错误');
  const sha = fileHash(source);
  const path = objectPath(root,sha,type);
  if (!checkedVideo(root,sha)) {
    mkdirSync(dirname(path), {recursive:true});
    const tmp = path + '.' + randomUUID() + '.tmp';
    // 独立副本确保修改旧导出文件不会破坏历史。
    copyFileSync(source,tmp,constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE);
    try {
      // Windows 的 fsync 需要可写句柄。只打开临时副本，不截断内容。
      const fd=openSync(tmp,process.platform==='win32'?'r+':'r');
      try { fsyncSync(fd); } finally { closeSync(fd); }
      if (fileHash(tmp)!==sha) throw conflict('视频复制期间发生变化');
    } catch (error) { unlinkSync(tmp); throw error; }
    installObject(tmp,path);
    if (!checkedVideo(root,sha)) throw conflict('视频对象校验失败');
  }
  return {sha,bytes,type,role:'video'};
}
