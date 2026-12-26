import {demoClient} from './demo/client.mjs';
import {title,brief,dialogue} from './demo/story.mjs';
import {catalog,dependencies,titles} from './catalog.mjs';
import {currentMedia,monitorMedia,nextAction,nodeStates,isBusy,statusLabel,sampleFor} from './studio-state.mjs';

const $=id=>document.getElementById(id);
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const media=path=>'/api/media?'+new URLSearchParams({path});
const shorten=(v,n=12)=>String(v??'').slice(0,n);
let sid=new URL(location.href).searchParams.get('session');
let context={ws:{},director:{},delivery:{}}, client, current, statuses, selected, tab='node';
let mode, locked=false, refreshId=0, timer, lastMedia, lastFocus;

function showError(error) {
  $('notice').hidden=!error;
  $('notice').textContent=error?.message??'';
  if (error) $('notice').scrollIntoView({block:'nearest'});
}
async function get(resource,params={}) {
  const r=await fetch('/api/'+resource+'?'+new URLSearchParams(params),{cache:'no-store'});
  const data=await r.json();
  if (!r.ok) throw Error(data.error||'读取项目失败');
  return data;
}
async function projects() {
  const list=await get('projects');
  const options=[new Option(mode?'选择历史演示':'选择一个项目','')];
  for (const p of list) {
    const stamp = p.updated_at ? new Date(p.updated_at).toLocaleString('zh-CN',{hour12:false}) : '';
    options.push(new Option(p.name+' · '+p.session_id.slice(-6)+' '+stamp,p.session_id));
  }
  $('projects').replaceChildren(...options);
  $('projects').value=sid??'';
}
function drawGraph() {
  $('nodes').innerHTML=catalog.map(n=>`<button data-id="${n.id}" class="node" style="grid-area:${n.row+1}/${n.col+1}">
    ${esc(n.name)}<small></small></button>`).join('');
  new ResizeObserver(drawEdges).observe($('graph'));
  $('nodes').addEventListener('click',e=>{
    const n=e.target.closest('[data-id]');
    if (!n) return;
    selected=n.dataset.id;
    renderGraph();
    inspect('node',true);
  });
}
function drawEdges() {
  const bounds=$('graph').getBoundingClientRect();
  const box=id=>$('nodes').querySelector('[data-id="'+id+'"]').getBoundingClientRect();
  const shapes=dependencies.map(([a,b])=>{
    const p=box(a),q=box(b);
    const x1=p.right-bounds.left, x2=q.left-bounds.left;
    const y1=p.top-bounds.top+p.height/2, y2=q.top-bounds.top+q.height/2;
    const m=a==='art'?x2-(box('keyframe').left-box('camera').right)*.5:(x1+x2)/2;
    const stroke=['done','reused'].includes(statuses?.[a])?'#77a58c':'#c4cfc8';
    const d=y1===y2?`M${x1},${y1} H${x2-2}`:
      `M${x1},${y1} H${m-7} Q${m},${y1} ${m},${y1+Math.sign(y2-y1)*7} V${y2-Math.sign(y2-y1)*7} Q${m},${y2} ${m+7},${y2} H${x2-2}`;
    return `<path d="${d} M${x2-6},${y2-3} l4,3 -4,3" fill="none" stroke="${stroke}" stroke-linecap="round" stroke-width="1.4"/>`;
  });
  $('edges').innerHTML=shapes.join('');
}
function renderGraph() {
  if(!current) return;
  const focus=selected||current.node;
  for(const n of $('nodes').children) {
    const id=n.dataset.id;
    n.dataset.tone=statuses[id];
    n.querySelector('small').textContent=statusLabel[statuses[id]];
    n.setAttribute('aria-pressed',String(id===focus));
  }
  if(lastFocus!==focus) {
    const n=$('nodes').querySelector('[data-id="'+focus+'"]');
    const scroll=$('flowScroll');
    const x=n.getBoundingClientRect().left-scroll.getBoundingClientRect().left;
    if(x<12 || x+n.offsetWidth>scroll.clientWidth-12)
      scroll.scrollLeft+=x-(scroll.clientWidth-n.offsetWidth)/2;
    lastFocus=focus;
  }
  drawEdges();
  const flow=context.ws.workflow_job, stats=Object.values(flow?.stages??{});
  const reused=stats.filter(s=>s.reused).length;
  $('thread').textContent=flow?.graph_thread ?
    '图线程 '+flow.graph_thread.split('/').at(-1).slice(0,17)+' · '+stats.filter(s=>s.status==='done').length+' 步完成'+
    (reused?' · '+reused+' 步复用':'')+' · 选择节点查看详情':'选择节点，查看输入、输出与实际结果';
}
function renderMedia() {
  const {ws}=context;
  const {kind,file,video:playable,poster}=monitorMedia(context);
  const src=file?media(file):mode?'/demo/poster.png':'';
  if(lastMedia!==src) {
    lastMedia=src;
    const tag=document.createElement(playable?'video':src?'img':'span');
    if(playable) {
      tag.controls=true;
      tag.playsInline=true;
      tag.preload='metadata';
      if(poster)tag.poster=media(poster);
    } else if(src) tag.alt=file?kind:'Maya 在教室黑板前微笑，历史样片封面';
    else tag.textContent='完成首帧或视频制作后，可在此预览';
    if (src) {
      tag.onerror=()=>{if(tag.isConnected) showError(Error('当前素材不可用，请刷新并核对项目版本。'));};
      tag.src=src;
    }
    $('screen').replaceChildren(tag);
  }
  $('mediaKind').textContent=kind;
  $('spec').textContent=mode?(playable?'1080p  /  24 fps':'16:9')+'  ·  5 s':
    (ws.storyboard_stage?.storyboard_sheet?.shots?.length??0)+' 个镜头';
}

function renderCue() {
  const {node,label,action,heading,detail}=current;
  const {ws,delivery,director}=context;
  $('cue').dataset.tone=statuses[node];
  $('cue').setAttribute('aria-busy',String(locked || !action));
  $('step').textContent=titles[node]+'  /  '+(statusLabel[statuses[node]]||'项目进度');
  $('headline').textContent=heading;
  const start=['create','outline'].includes(action);
  $('detail').textContent=mode&&start?brief:detail||'';
  let caption='',body='';
  if(mode && (start || ['confirm','check','approve'].includes(action))) {
    caption='Maya · 原句锁定';body=dialogue;
  } else if(action==='direct') {
    caption='将调用 '+(director.plan?.[0]?.tool ?? '导演工具');
    body=director.plan?.[0]?.purpose ?? '执行当前计划';
  } else if(action==='resume') {
    caption='已保存的业务节点';
    body=Object.entries(ws.workflow_job.stages??{}).filter(([id,s])=>titles[id]&&s.status==='done').map(([id])=>titles[id]).join(' · ');
  } else if(action==='video') {
    caption='审核编号 '+shorten(ws.pending_review.review_id);
    body=mode?'1 个镜头 · 5 秒 · 当前首帧':'请在工作台核对镜头范围和参数。';
  } else if(action==='produce' && mode) {
    caption='演示设置';body=context.faults?'首次执行将模拟动作服务暂时不可用和美术规划失败。':'本次未启用故障演练。';
  } else if(['export','download'].includes(action)) {
    caption='交付编号 '+shorten(delivery.delivery_id);
    body=delivery.review.approved_shot_ids.length+' 个镜头已通过审核';
  }
  $('excerpt').innerHTML=body?`<blockquote><strong>${esc(caption)}</strong>${esc(body)}</blockquote>`:'';
  const main=(text,id)=>`<button class="primary" data-do="${id}">${esc(text)} <span class="arrow" aria-hidden="true">→</span></button>`;
  const work=`<a class="primary" href="${esc($('workbench').getAttribute('href'))}">进入完整工作台 ↗</a>`;
  if(!mode || action==='workbench') $('actions').innerHTML=work;
  else if (action==='download') $('actions').innerHTML=`<a class="primary" href="${esc(media(delivery.exported_file))}" download="Maya-早安课堂.mp4">下载 MP4 ↓</a><button data-do="usage">查看成本</button>`;
  else $('actions').innerHTML=main(label,action||'wait')+
    (action==='direct'?'<button data-do="cancel">撤销本次计划</button>':'')+
    (action==='video'?'<button data-do="revise">退回参考图</button>':'')+
    (['approve','export'].includes(action)?'<button data-do="return">退回视频</button>':'');
  if(!action && mode) $('actions').querySelector('button').disabled=true;
  $('hint').textContent=!mode?'此页只读，所有生成和审核操作均在工作台完成。':
    start?'本机运行真实工作流。模型使用固定应答，画面来自已有样片。':
    action==='resume'?'已成功的分支会核对版本后复用。':
    action==='download'?'模拟生成请求均在本机处理，本次无新增模型费用。':
    '进度自动保存。刷新页面或重启后，可从项目列表找回。';
  disable(locked);
}
function disable(value) {
  for(const el of document.querySelectorAll('#actions button,#refresh,#projects,#new'))
    el.disabled=value||el.dataset.do==='wait';
}
function renderPanel() {
  const {ws,director,usage,delivery}=context;
  if (tab==='usage') {
    $('panel').innerHTML=globalThis.workflowUsage.usageHtml(usage,sid);
    return;
  }
  if(tab==='events') {
    const records=[];
    const add=(time,name,text,tone)=>{if(text) records.push({time:time?new Date(time):null,name,text,tone});};
    for(const ev of ws.workflow_job?.events??[]) add(ev.timestamp,titles[ev.node]??ev.node??'工作流',ev.message??ev.type,
      ev.type==='graph_retry'?'waiting':ev.status==='failed'?'failed':ev.reused?'reused':'done');
    for(const r of usage?.calls??[]) add(r.started_at,titles[r.node]??r.node,
      [r.mode==='replay'?'回放':'请求',r.model,r.http_status?'HTTP '+r.http_status:r.status,r.elapsed_ms!=null?r.elapsed_ms+' ms':''].filter(Boolean).join(' · '),
      r.status==='received'?'done':r.status==='sent'?'waiting':'failed');
    for(const r of delivery.review?.items??[]) if(r.reviewed_at) add(r.reviewed_at,'视频审核',r.shot_id+' · '+(r.reason||'审核通过'),r.status==='rejected'?'failed':'done');
    records.sort((a,b)=>b.time-a.time);
    const info=ws.workflow_job?.graph_thread || director.run_id || ws.outline_graph?.thread_id;
    $('panel').innerHTML=`<p class="meta">${esc(info?'线程或运行编号 '+info+' · ':'')}最近一次制作事件、已载入的模型请求与当前审核结果</p>
      <ol class="trace">${records.map(r=>`<li data-tone="${r.tone}"><time>${r.time?.toLocaleTimeString('zh-CN',{hour12:false})??'—'}</time><b>${esc(r.name)}</b><span>${esc(r.text)}</span></li>`).join('')||'<li>暂无事件</li>'}</ol>`;
    return;
  }
  const node=selected||current.node;
  const spec=catalog.find(n=>n.id===node);
  const value=sampleFor(node,context);
  const count=(usage?.groups??[]).filter(g=>g.node===node).reduce((n,g)=>n+g.calls,0);
  const photo=currentMedia(ws,delivery)[node];
  const img=photo&&!['delivery','seedance'].includes(node)?`<img loading="lazy" src="${esc(media(photo))}" alt="${spec.name}的首个结果">`:'';
  $('panel').innerHTML=`<h3 data-tone="${statuses[node]}">${spec.name}<small>${statusLabel[statuses[node]]}</small></h3>
    <div class="contract">${[['输入',spec.input],['输出',spec.output],['检查与干预',spec.guard]].map(([title,desc])=>
      `<div><h4>${title}</h4><p>${esc(desc)}</p></div>`).join('')}</div>
    <div class="meta"><span class="tag">${node}</span><span>${esc(spec.source)}</span><span>已记录 ${count} 次模型请求</span></div>
    ${value?`<details ${selected?'open':''}><summary>本项目结果节选</summary><div class="payload">${img}<pre>${esc(JSON.stringify(value,null,2).slice(0,6000))}</pre></div></details>`:''}`;
}
function inspect(key,scroll) {
  tab=key;
  for (const el of document.querySelectorAll('[data-tab]')) el.setAttribute('aria-pressed',String(el.dataset.tab===key));
  renderPanel();
  if(scroll) $('inspect').scrollIntoView({block:'nearest'});
}
function render() {
  current=nextAction(context);
  statuses=nodeStates(context);
  const {ws,usage}=context;
  $('title').textContent=ws.project?.name ?? (mode?title:'项目工作流');
  document.title=$('title').textContent+' · WordToVideo';
  $('session').textContent=sid||'';
  $('new').hidden=!mode||!sid;
  $('workbench').href=sid?'/workflow?session='+encodeURIComponent(sid):'/?projects=1';
  $('count').textContent=usage?.total.calls??0;
  $('summary').textContent=usage?.total.calls?(usage.total.total_tokens.toLocaleString('zh-CN')+' Token · '+usage.total.errors+' 次异常'):'';
  renderMedia();renderCue();renderGraph();renderPanel();
}

async function refresh() {
  const id=++refreshId;
  clearTimeout(timer);
  if(!sid) {render();return;}
  const q={session_id:sid};
  const [ws,director,usage]=await Promise.all([get('session/state',q),get('director/status',q),get('session/usage',q)]);
  const view={ws,director,usage,replay:mode,faults:context.faults,delivery:{}};
  if (!isBusy(view) && ws.seedance_stage?.results?.length) {
    view.delivery=await get('session/delivery',q);
    if(ws.pending_video_review && view.delivery.review)
      view.delivery.review.interrupt_id=ws.pending_video_review.interrupt_id;
  }
  if(id!==refreshId) return;
  context=view;
  render();
  if(isBusy(context))timer=setTimeout(()=>refresh().catch(showError),750);
}
async function perform(action,reason) {
  if(locked || !mode || !client) return;
  if(action==='usage')return inspect('usage',true);
  if(action==='return')return $('returnDialog').showModal();
  if(action==='reject' && !reason)return;
  clearTimeout(timer);
  refreshId++;
  locked=true;
  disable(true);
  showError(null);
  $('cue').setAttribute('aria-busy','true');
  $('hint').textContent='正在提交本机工作流，请稍候…';
  selected=null;
  const {ws,director,delivery}=context;
  let problem;
  try {
    switch(action) {
      case 'create':
        await client.create();
        sid=client.sid;
        history.replaceState(null,'','/studio?session='+encodeURIComponent(sid));
        await client.outline();
        await projects();
        break;
      case 'outline':await client.outline();break;
      case 'confirm':await client.confirm(ws.session);await client.propose();break;
      case 'propose':await client.propose();break;
      case 'direct':await client.direct(director);break;
      case 'cancel':await client.cancel(director);break;
      case 'produce':await client.produce(ws.session);break;
      case 'resume':await client.produce(ws.session,ws.workflow_job);break;
      case 'preview':await client.preview();break;
      case 'revise':await client.revise(ws.pending_review.review_id);break;
      case 'video':await client.video(ws.pending_review.review_id);break;
      case 'check':await client.check();break;
      case 'approve':await client.review(delivery.review);break;
      case 'reject':await client.review(delivery.review,reason);break;
      case 'export':await client.export(delivery.delivery_id);break;
    }
  } catch(error) {problem=error;}
  try {await refresh();} catch(error) {problem??=error;}
  locked=false;
  disable(false);
  if(current)renderCue();
  if(problem)showError(problem);
}
async function init() {
  const health=await get('health');
  mode=health.replay===true;
  context.replay=mode;context.faults=health.demo_faults;
  $('mode').textContent=mode?'离线回放 · 无新增费用':'正式项目 · 只读';
  $('mode').classList.toggle('live',!mode);
  $('eyebrow').textContent=mode?'VIDEO AGENT   /   DEMO 01':'VIDEO AGENT   /   PROJECT';
  $('new').hidden=!mode||!sid;
  $('footer-note').textContent=mode?'固定示例仅用于演练，不连接模型网关。':'使用工作台生成内容前，请先核对供应商及计费配置。';
  if(mode)client=await demoClient('',sid);
  drawGraph();
  await projects();
  await refresh();
}
$('projects').onchange=e=>{location.href=e.target.value?'/studio?session='+encodeURIComponent(e.target.value):'/studio';};
$('new').onclick=()=>{location.href='/studio';};
$('talk').onclick=()=>{
  if(!current)return;
  const {ws,usage}=context;
  const count=usage?.total?.calls??0;
  const reused=Object.values(ws.workflow_job?.stages??{}).filter(s=>s.reused).length;
  const notes={
    create:'先说明输入与验收标准。我们要拍一个 5 秒单镜头，锁定英文原句和先后动作。回放只替换模型和视频服务，图调度、状态写入和媒体处理都会实际执行。',
    confirm:'创意被分解为可检查的故事节拍，台词与原文建立了引用。只有人确认当前版本，才允许向下游交付剧本输入。',
    propose:'导演读取已确认的大纲和当前项目，只能调用工具目录中允许的能力。当前模式会等待人确认计划。',
    direct:'指出计划中的工具名和用途。导演选择下一步，LangGraph 控制检查、等待、执行和重新观察。计划确认不会授权视频付费。',
    produce:'剧本给出了场次、地点和时长。动作与场景图集共同支撑分镜，美术可以并行。到首帧时才需要汇合。',
    resume:'打开执行记录，找出动作的 503 和美术的 400。一个能自动重试，一个交给人决定。刷新页面后仍可继续，先核对已保存的分支。',
    preview:'本次有 '+reused+' 个步骤复用了已完成的结果。可以点选美术、机位和首帧，展示三种不同的图片以及它们的输入依赖。',
    video:'指出审核编号。先退回参考图，再重新预审，编号会变化。正式流程必须用有效凭证提交，回执不明时先核对，不能直接重发。',
    check:'镜头返回还要检查媒体和版本。成片交付图会核对片段能否读取、顺序和所用参考帧，随后等待审核。',
    approve:'播放视频，比较挥手次数、口型和原句。退回并填写原因，验证导出被锁定。只有重新审看并明确签收，才允许交付当前版本。',
    export:'输入版本已冻结，全部镜头均获批准。导出前后都核对交付编号和审核记录，再由 FFmpeg 生成文件。',
    download:'展示 MP4 和调用成本。本项目共记录 '+count+' 次模型请求。重试增加次数，复用和轮询不增加。金额按来源与币种分栏，未知金额不能当成零。',
  };
  $('talkTitle').textContent='当前环节 · '+titles[current.node];
  const intro=mode?'本机固定应答与历史样片，无新增模型费用。':'正式项目只读视图，生成与审批请回完整工作台。';
  const focus=mode?notes[current.action]:null;
  $('talkContent').innerHTML='<p>'+esc(intro)+'</p><h3>现场说明</h3><p>'+esc(focus||current.detail||current.heading)+'</p>'+
    '<h3>五分钟顺序</h3><ol><li>创意与大纲确认</li><li>导演选工具，人工批准</li><li>并行分支、故障与断点恢复</li><li>预审参考图，再逐镜签收</li><li>交付视频，核对成本</li></ol>'+
    '<p>点击流程中的任一节点，可查看输入、输出、校验条件与本项目样例。</p>';
  $('talkDialog').showModal();
};
$('refresh').onclick=async()=>{showError(null);try {if(!current)location.reload();else {await projects();await refresh();}}catch(e){showError(e);}};
$('actions').onclick=e=>{const action=e.target.closest('[data-do]')?.dataset.do;if(action)perform(action).catch(showError);};
$('cancelReturn').onclick=()=>$('returnDialog').close();
$('returnForm').onsubmit=e=>{
  e.preventDefault();
  const reason=$('reason').value.trim();
  if(!reason){$('reason').focus();return;}
  $('returnDialog').close();
  perform('reject',reason).catch(showError);
};
$('eventsLink').onclick=()=>inspect('events',true);
$('costLink').onclick=()=>inspect('usage',true);
for(const el of document.querySelectorAll('[data-tab]')) el.onclick=()=>inspect(el.dataset.tab);
$('panel').onclick=async e=>{
  const page=e.target.closest('[data-usage-page]')?.dataset.usagePage;
  if(page===undefined)return;
  try {
    const data=await get('session/usage',{session_id:sid,offset:page});
    if(tab!=='usage')return;
    context.usage=data;
    renderPanel();
    $('panel').querySelector('.usage-title')?.scrollIntoView({block:'nearest'});
  } catch(error) {showError(error);}
};
init().catch(showError);
