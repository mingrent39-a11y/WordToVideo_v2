import {randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {setTimeout as delay} from 'node:timers/promises';
import {currentUsageScope} from '../../shared/model-usage.mjs';
import {usageReport} from '../state/usage.mjs';
import {title,dialogue} from './story.mjs';

// 历史样片的选定业务应答。V3 大纲、导演、剧本忠实度与新增的首帧审核使用固定示例。
// 所有返回值均重新经过实际节点校验、版本发布、审核和媒体解码。
const sample = JSON.parse(await readFile(new URL('maya.json',import.meta.url)));
export const still = new URL('Maya-first-frame.png',import.meta.url);
export const movie = new URL('Maya.mp4',import.meta.url);
const character = new URL('maya-character.png',import.meta.url);
const greeting = {
  intent:'edit',reply:'大纲写好了。镜头固定在黑板前，保留一句英语问候，时长 5 秒。请核对原句和动作。',
  patch:{
    brief:{goal:'用英语问好并自然地开始上课',dialogue_mode:'allowed',language:'英文',target_duration_sec:5},
    outline:{title,logline:'Maya 老师在教室里微笑着向大家问早，邀请大家开始上课。',
      visual_style:'温暖的3d动漫',camera_feel:'固定平视中景，单个镜头',
      characters:{upsert:[{id:'maya',name:'Maya'}]},locations:{upsert:[{id:'classroom',name:'教室'}]},
      story_beats:{upsert:[{id:'b1',summary:'明亮教室中只有 Maya 老师。她微笑着抬起右手，问早时轻挥一个来回，说完整句后放下手。',
        line_ids:['s1_l1'],entity_ids:['maya','classroom'],duration_sec:5}]},
    },
  },
};
const review = {score:94,checks:{identity:'pass',pose:'pass',props:'pass',layout:'pass',background:'pass',
  framing:'pass',concealment:'pass'},issues:[]};

// 仅保留历史验收第 2–12 项的用量、币种和金额，第 12 项已扣退款。
// 固定应答无对应账单时留空。演示目录独立于原始账单和请求标识。
const history = JSON.parse(await readFile(new URL('maya-usage.json',import.meta.url)));
const usage = number => history[number] ?? {};

function director(input) {
  if (input.mode === 'discuss') return {action:'finish',message:'这是离线回放。先核对大纲原句，确认后运行剧本工具，画面与视频分开审核。'};
  if (!input.project?.counts?.scenes && !input.history?.length) {
    return {action:'plan',message:'先将定稿拆成一场，保留锁定原句，核对动作顺序和 5 秒时长。',
      steps:[{tool:'generate_script',args:{},purpose:'生成单场剧本，复核 Maya 的原话和收手时机'}]};
  }
  return {action:'finish',message:input.project?.counts?.scenes ?
    '已读回剧本和场次。下一步可并行制作动作、场景和美术。' : '当前还没有可用剧本，请检查大纲和任务状态。'};
}

function respond(reply, n, stream) {
  const content = JSON.stringify(reply);
  const tokens = usage(n);
  if (!stream) return Response.json({choices:[{message:{content},finish_reason:'stop'}],usage:tokens});
  return new Response([{choices:[{index:0,delta:{content},finish_reason:'stop'}]},{choices:[],usage:tokens}]
    .map(e=>'data: '+JSON.stringify(e)+'\n\n').join('')+'data: [DONE]\n\n',
    {headers:{'content-type':'text/event-stream'}});
}

const refuse = (message,status=400) => Response.json({error:{message}},{status});
export const origin = 'https://replay.invalid';

export async function replayFetch(url,init={}) {
  const {node,root} = currentUsageScope() ?? {};
  const {origin:host,pathname:path} = new URL(url);
  if (host !== origin || !root) throw Error('离线模式已阻止外部请求或未归属项目的请求');
  const wait = process.env.WTV_DEMO_FAST === '1' ? 0 : 350;
  if (wait) await delay(wait);
  if (init.method === 'GET' && /^\/videos\/demo-[a-f0-9-]+$/.test(path))
    return new Response(await readFile(movie),{headers:{'content-type':'video/mp4'}});
  if (init.method !== 'POST') return refuse('此操作不在离线样例中');
  if (path === '/videos' && node === 'seedance') {
    const request = JSON.parse(init.body);
    if (request.duration !== 5) return refuse('离线片段仅支持原样例的 5 秒请求');
    return Response.json({task_id:'demo-'+randomUUID(),usage:usage(12)});
  }
  if (['/images/generations','/images/edits'].includes(path) && ['art','keyframe'].includes(node)) {
    const data = await readFile(node === 'art' ? character : still,'base64');
    return Response.json({data:[{b64_json:data}],usage:usage(node === 'art'?6:11)});
  }
  if (path !== '/chat/completions') return refuse('未配置的离线请求');
  const body = JSON.parse(init.body);
  const answer = (result,n) => respond(result,n,body.stream);
  const msg = body.messages[1].content;
  const system = body.messages[0].content;
  // 仅首次注入。查询持久化账本使重启后的恢复与进程内一致。
  if (['action','art'].includes(node) && process.env.WTV_DEMO_FAULTS !== '0') {
    const prior = usageReport(root,{limit:0}).groups.find(g=>g.node===node && g.kind==='text');
    if (prior?.calls === 1) return node === 'art' ?
      refuse('演示故障：首次美术规划被拒，保留并行分支成果。请点击断点续跑。') :
      refuse('演示：动作服务暂不可用，等待自动重试。',503);
  }
  switch (node) {
    case 'outline': return answer(greeting);
    case 'director': return answer(director(JSON.parse(msg)));
    case 'script': {
      const input = JSON.parse(msg);
      if (input.task === 'review_script') return answer({beats:[{beat_id:'b1',evidence:dialogue,issues:[]}]});
      return answer(sample.script,2);
    }
    case 'art': return answer(sample.art,3);
    case 'action': return answer(sample.action,4);
    case 'storyboard': {
      const request = JSON.parse(msg[0].text);
      if (!request.shots) return answer(sample.plan,5);
      return request.first_frames ? answer(sample.video,8) : answer(sample.frames,7);
    }
    case 'camera':
      return JSON.parse(msg[0].text).review ? answer({accepted:true,reason:'板面中央留白，双手有活动空间。'}) : answer(sample.camera,9);
    case 'keyframe': return system.includes('首帧成图审核') ? answer(review) : answer(sample.placement,10);
    default: return refuse('当前离线样例不支持该节点');
  }
}
