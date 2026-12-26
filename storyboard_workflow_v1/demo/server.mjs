import '../offline-test.mjs';
import {once} from 'node:events';
import {demoPort,prepareDemoRoot} from './paths.mjs';
import {execFileSync} from 'node:child_process';
import {enableReplay} from './mode.mjs';
import {origin,replayFetch} from './transport.mjs';

// 此入口在独立进程运行。先禁用 .env、外发与追踪，再载入生产服务。
enableReplay();
globalThis.fetch = replayFetch;
for (const key of Object.keys(process.env)) {
  if (/^(WORKFLOW|SEEDANCE|SEEDREAM|STORYBOARD|ART_ASSET|KEYFRAME|ACTION|SCRIPT|INTERACTION|DIRECTOR|OUTLINE|ARK)_/.test(key))
    delete process.env[key];
}
Object.assign(process.env,{
  WORKFLOW_PORT:String(demoPort()),
  WORKFLOW_RUN_DIR:await prepareDemoRoot(),
  WORKFLOW_API_URL:origin+'/chat/completions',WORKFLOW_API_KEY:'offline',WORKFLOW_MODEL:'replay-text',
  WORKFLOW_IMAGE_API_URL:origin+'/images/generations',WORKFLOW_IMAGE_API_KEY:'offline',
  WORKFLOW_IMAGE_MODEL:'replay-image',STORYBOARD_V2_RESPONSE_FORMAT:'json_schema',
  SEEDANCE_MODEL:'replay-video',SEEDANCE_API_KEY:'offline',SEEDANCE_PROTOCOL:'newapi_video',
  SEEDANCE_ENDPOINT:origin+'/videos',SEEDANCE_STATUS_ENDPOINT_TEMPLATE:origin+'/videos/{task_id}',
  SEEDANCE_TRANSCODE_DELIVERY:'false',SEEDANCE_POLL_INTERVAL:'1',SEEDANCE_TIMEOUT:'45',
});
for (const bin of ['ffmpeg','ffprobe']) {
  try { execFileSync(bin,['-version'],{stdio:'ignore',timeout:8000,windowsHide:true}); }
  catch { throw Error('离线演示需要 '+bin+'。请将两项媒体工具放入 PATH 或项目 tools/ffmpeg/bin。'); }
}
const {server} = await import('../server.mjs');
if (!server.listening) await once(server,'listening');
export const port = server.address().port;
console.log('离线演示已就绪，使用本地素材和固定应答，无新增模型费用。');
console.log('http://127.0.0.1:'+port+'/studio');
process.send?.(port);
