import {existsSync} from 'node:fs';
import {delimiter, join, resolve} from 'node:path';

// npm、直接启动和双击启动器使用相同的本地媒体工具。只修改子进程环境。
const media = resolve(import.meta.dirname, '../tools/ffmpeg/bin');
const suffix = process.platform === 'win32' ? '.exe' : '';
if (['ffmpeg','ffprobe'].every(bin => existsSync(join(media, bin + suffix))) &&
    !process.env.PATH?.split(delimiter).includes(media)) {
  process.env.PATH = media + delimiter + (process.env.PATH ?? '');
}
