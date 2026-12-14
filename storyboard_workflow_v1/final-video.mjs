import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { link, mkdir, mkdtemp, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import { join, sep } from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);
const pending = new Map();

export function orderedClips(shots, results) {
  const byId = new Map(results.map(item => [item.shot_id, item]));
  return shots.map(shot => byId.get(shot.shot_id))
    .filter(item => item?.status === 'succeeded' && item.video?.file_path);
}

export async function finalVideo(ws) {
  const clips = orderedClips(ws.storyboard_stage?.storyboard_sheet?.shots || [], ws.seedance_stage?.results || []);
  if (!clips.length) throw new Error('请先生成分镜视频');
  const root = await realpath(ws.run_dir);
  const files = await Promise.all(clips.map(async clip => {
    const path = await realpath(clip.video.file_path);
    if (!path.startsWith(join(root, '06_video') + sep) || !/\.mp4$/i.test(path))
      throw new Error('无效的视频路径：' + clip.shot_id);
    const { size, mtimeMs } = await stat(path);
    return { path, size, mtimeMs };
  }));
  const hash = createHash('sha256').update(JSON.stringify(files)).digest('hex').slice(0, 20);
  const dir = join(root, '07_final');
  const output = join(dir, 'final-' + hash + '.mp4');
  if (!(await stat(output).catch(() => null))?.size) {
    if (!pending.has(output)) {
      pending.set(output, concatenate(files, dir, output).finally(() => pending.delete(output)));
    }
    await pending.get(output);
  }
  return { file_path: output, shot_ids: clips.map(item => item.shot_id) };
}

async function concatenate(files, dir, output) {
  await mkdir(dir, { recursive: true });
  const cwd = await mkdtemp(join(dir, '.concat-'));
  try {
    const lines = [];
    let format;
    for (const { path } of files) {
      const name = lines.length + '.mp4';
      await link(path, join(cwd, name));
      const { stdout } = await run('ffprobe', ['-v', 'error', '-show_entries',
        'stream=codec_type,codec_name,width,height,pix_fmt,time_base,sample_rate,channels', '-of', 'json', name], { cwd });
      const streams = JSON.parse(stdout).streams.filter(s => ['video', 'audio'].includes(s.codec_type));
      if (!streams.some(s => s.codec_type === 'video')) throw new Error('第 ' + (lines.length + 1) + ' 段缺少视频轨');
      format ??= JSON.stringify(streams);
      if (format !== JSON.stringify(streams)) throw new Error('第 ' + (lines.length + 1) + ' 段音视频规格不一致，无法直接拼接');
      lines.push('file ' + name);
    }
    await writeFile(join(cwd, 'list.txt'), lines.join('\n') + '\n');
    await run('ffmpeg', ['-nostdin', '-v', 'error', '-f', 'concat', '-i', 'list.txt',
      '-map', '0:v:0', '-map', '0:a?', '-c', 'copy', '-movflags', '+faststart', 'final.mp4'], { cwd, timeout: 300000 });
    await rename(join(cwd, 'final.mp4'), output);
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
}
