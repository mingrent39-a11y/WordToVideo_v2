import {existsSync, linkSync, renameSync, unlinkSync} from 'node:fs';
import {copyFile, link} from 'node:fs/promises';

const noLinks = error => ['EPERM','EACCES','ENOSYS','ENOTSUP','EOPNOTSUPP','EXDEV'].includes(error.code);

// 临时文件已在目标目录写完、同步并关闭。部分 Windows 应用容器及移动盘不允许硬链接。
// 同一地址只接收同一摘要的内容。已有对象始终留给调用方校验，禁止覆盖损坏的历史。
export function installObject(tmp, path, hardlink = linkSync) {
  let moved = false;
  try {
    try { hardlink(tmp, path); }
    catch (error) {
      if (error.code === 'EEXIST') return;
      if (!noLinks(error)) throw error;
      if (!existsSync(path)) {
        renameSync(tmp, path);
        moved = true;
      }
    }
  } finally {
    if (!moved) unlinkSync(tmp);
  }
}

// 拼接目录由此次导出独占，复制只影响这次临时拼接，不修改源片。
export async function stageClip(source, target, hardlink = link) {
  try { await hardlink(source, target); }
  catch (error) {
    if (!noLinks(error)) throw error;
    await copyFile(source, target);
  }
}
