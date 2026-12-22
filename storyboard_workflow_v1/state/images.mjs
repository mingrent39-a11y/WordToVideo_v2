import { readFileSync, realpathSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { conflict } from './manager.mjs';

export function readImage(root,path) {
  const resolved = realpathSync(path);
  if (relative(realpathSync(root),resolved).split(sep)[0] === '..') throw conflict('图片必须位于项目目录内');
  const bytes = readFileSync(resolved);
  if (!bytes.length) throw conflict('图片文件为空');
  return bytes;
}
export function imageType(data) {
  if (data.subarray(0,8).equals(Buffer.from('89504e470d0a1a0a','hex'))) return 'image/png';
  if (data[0]===255 && data[1]===216) return 'image/jpeg';
  if (data.toString('ascii',0,4)==='RIFF' && data.toString('ascii',8,12)==='WEBP') return 'image/webp';
  throw conflict('图片文件不是 PNG、JPEG 或 WebP');
}

// 业务引用只存内容摘要。其余本项目内的诊断路径在打开时按当前根目录还原。
export function portable(value,root) {
  return JSON.parse(JSON.stringify(value,(_,v)=>typeof v==='string' && v.startsWith(root+sep) ? 'project:/'+relative(root,v) : v));
}
export function local(value,root) {
  return JSON.parse(JSON.stringify(value),(_,v)=>{
    if (typeof v!=='string' || !v.startsWith('project:/')) return v;
    if (v.split('/').includes('..')) throw conflict('非法项目资源引用');
    return join(root,v.slice(9));
  });
}
