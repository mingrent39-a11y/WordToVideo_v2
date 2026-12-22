// 只统计当前分镜对应的本地交付文件。输出不含项目名、路径、任务 ID 或提示词。
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { readdir, readFile, realpath, stat } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import '../shared/project-env.mjs';

const selected = process.argv[2] || process.env.WORKFLOW_RUN_DIR;
const root = await realpath(selected || fileURLToPath(new URL('./workflow-data', import.meta.url))).catch(error => {
  if (!selected && error.code === 'ENOENT') return null;
  throw error;
});
const report = { workspaces: 0, with_storyboard: 0, complete_video_sets: 0, shots: 0,
  camera_images: 0, first_frames: 0, video_files: 0, unique_videos: 0, unique_seconds: 0, formats: {} };
const hashes = new Set();

async function localFile(dir, path) {
  if (!path) return null;
  const file = await realpath(path).catch(() => null);
  if (!file?.startsWith(dir + sep)) return null;
  const info = await stat(file);
  return info.isFile() && info.size ? file : null;
}
async function inspectVideo(file) {
  const data = execFileSync('ffprobe', ['-v', 'error', '-protocol_whitelist', 'file', '-select_streams', 'v:0',
    '-show_entries', 'stream=codec_name,width,height:format=duration', '-of', 'json', file],
    { stdio: ['ignore', 'pipe', 'pipe'], timeout: 15000 });
  const { streams: [stream], format } = JSON.parse(data);
  if (!stream?.width || !stream.height || !(Number(format.duration) > 0)) return false;
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  const digest = hash.digest('hex');
  if (!hashes.has(digest)) {
    hashes.add(digest);
    const key = stream.codec_name + ' ' + stream.width + 'x' + stream.height;
    report.formats[key] = (report.formats[key] || 0) + 1;
    report.unique_seconds += Number(format.duration);
  }
  return true;
}
for (const entry of root ? await readdir(root, { withFileTypes: true }) : []) {
  if (!entry.isDirectory() || !/^outline-[0-9a-f]{8}$/.test(entry.name)) continue;
  const dir = join(root, entry.name);
  const snapshot = await readFile(join(dir, 'workspace_state.json'), 'utf8').catch(error => {
    if (error.code !== 'ENOENT') throw error;
  });
  if (!snapshot) continue;
  report.workspaces++;
  const ws = JSON.parse(snapshot);
  const shots = ws.storyboard_stage?.storyboard_sheet?.shots;
  if (!shots?.length) continue;
  report.with_storyboard++;
  report.shots += shots.length;
  let videos = 0;
  for (const shot of shots) {
    const result = stage => ws[stage]?.results?.find(item => item.shot_id === shot.shot_id && item.status === 'succeeded');
    if (await localFile(dir, result('camera_fallback_stage')?.camera_base_image)) report.camera_images++;
    if (await localFile(dir, result('keyframe_stage')?.first_frame_image)) report.first_frames++;
    const file = await localFile(dir, result('seedance_stage')?.video?.file_path);
    if (file && await inspectVideo(file).catch(() => false)) videos++;
  }
  report.video_files += videos;
  if (videos === shots.length) report.complete_video_sets++;
}
report.unique_videos = hashes.size;
report.unique_seconds = Number(report.unique_seconds.toFixed(2));
console.log(JSON.stringify(report, null, 2));
