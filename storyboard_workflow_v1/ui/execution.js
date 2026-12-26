'use strict';

// 连续执行的轨迹独立于项目当前的交付包。历史成功不等于本次复用。
const executionLabels = {
  script:'剧本', atlas:'场景图集', action:'动作序列', storyboard:'分镜',
  camera:'架设机位', art:'美术资产', keyframe:'首帧', publish:'交付',
};
const executionStates = {
  pending:'待执行', running:'执行中', done:'已完成', reused:'已复用', skipped:'已跳过',
  failed:'失败', blocked:'受阻', needs_input:'待补充', interrupted:'已中断', partial:'部分交付',
};
function executionPath(job,visual) {
  const edges=[['script','action'],['script','atlas'],['action','storyboard'],['atlas','storyboard']];
  if(visual) edges.push(['script','art'],['storyboard','camera'],['atlas','camera'],
    ['storyboard','keyframe'],['camera','keyframe'],['art','keyframe'],['keyframe','publish']);
  else edges.push(['storyboard','publish']);
  const nodes={};
  for(const name of new Set(edges.flat())){
    const step=job?.stages[name];
    const event=job?.events.findLast(e=>e.node===name);
    let status=step?.status || 'pending';
    if(status==='running' && job.status!=='running')status='interrupted';
    if(status==='done' && step.reused)status='reused';
    if(!step && (job?.status==='failed' || job?.status==='interrupted'))status='blocked';
    nodes[name]={status,event};
  }
  // 画面不全时直接交付分镜，不画一条从受阻首帧通向交付的成功边。
  if(visual && job?.stages.publish && !job.stages.keyframe){
    edges.pop();
    edges.push(['camera','publish'],['art','publish']);
  }
  return {edges,nodes};
}

function executionTime(ms){
  if(!Number.isFinite(ms) || ms<0)return '';
  if(ms<1000)return ms+' ms';
  if(ms<60000)return (ms/1000).toFixed(1)+' s';
  return Math.floor(ms/60000)+' 分 '+Math.floor(ms%60000/1000)+' 秒';
}
function recoveryPlan(job,atlasReady=false) {
  const issues=job.errors || [];
  const waiting=job.waiting?.items ?? [];
  const unknown=waiting.some(i=>i.kind==='verify_receipt') || issues.some(e=>e.code==='SUBMISSION_UNKNOWN') || /停止自动重发|已付费图片校验失败/.test(job.error || '');
  const configure=waiting.some(i=>i.kind==='configure_model') || issues.some(e=>['AUTH_FAILED','CONFIG_INVALID'].includes(e.code));
  const remaining=atlasReady && Object.keys(job.stages).find(name=>name!=='atlas' &&
    name!=='publish' && ['failed','partial','needs_input'].includes(job.stages[name].status));
  const failed=job.stages.atlas?.status==='needs_input' ? remaining || 'atlas' :
    waiting[0]?.node || job.failed_node || Object.keys(job.stages).find(name=>['interrupted','running'].includes(job.stages[name].status));
  let advice='检查失败节点后继续，系统会复用当前仍就绪的结果。';
  if(job.status==='interrupted')advice='先核对中断时的付费请求，再从已采用的结果继续。';
  else if(issues.some(e=>e.retryable))advice='可稍后继续，已就绪的节点会自动复用。';
  if(failed==='atlas')advice='为缺图地点补选图集，应用后回到总览继续生成。';
  if(waiting.some(i=>i.kind==='adjust_frame'))advice='请检查对应镜头的机位和首帧摆位，调整取景后再继续。';
  if(waiting.some(i=>i.kind==='review_frame'))advice='请在首帧面板查看审核意见，人工采用候选或调整后重画，再继续。';
  if(failed==='storyboard' && job.events?.some(e=>e.type==='scene_repair_done' && e.status==='needs_input'))
    advice='请按修复记录检查对应场次的剧本、动作和底图，修改后再继续。';
  if(configure)advice='检查模型配置和访问权限，保存后再继续。';
  if(unknown)advice='回执不明，已暂停续跑。请核对供应商记录和付费请求，避免重复扣费。';
  return {failed,configure,unknown,advice};
}

// A stopped run remains an immutable history entry. Only retire its recovery
// prompt after a later local job has actually filled the whole requested scope.
function goalFilledAfterRun(job,state,localJobs){
  if(!['failed','interrupted'].includes(job?.status) || job.turn_number!==state.session?.turn_count ||
     state.workflowRunning || state.workflowDisconnected || state.scriptPending ||
     state.latestTurn?.stage!=='confirmed' || !state.scriptResult?.script || !state.actionResult?.all_ready)return false;
  const {failed,unknown}=recoveryPlan(job);
  if(unknown || !failed || failed==='publish' || !Object.hasOwn(executionLabels,failed))return false;
  const finished=Date.parse(job.finished_at);
  const later=[...localJobs].some(item=>item.turn===job.turn_number && item.status==='completed' &&
    Object.hasOwn(executionLabels,item.target.node) && Date.parse(item.started)>=finished);
  const board=state.storyboardResult,shots=board?.storyboard_sheet?.shots;
  if(!later || !board?.all_ready || !shots?.length ||
     ((job.include_visual || board.uses_atlas) && !state.atlasResult?.all_ready))return false;
  if(!job.include_visual)return true;
  if(!board.uses_atlas || !state.artResult?.all_ready)return false;
  return [state.camera_fallbackResult,state.keyframeResult].every(stage=>{
    if(!stage?.all_ready || stage.results?.length!==shots.length)return false;
    const ids=new Set(stage.results.filter(r=>r.status==='succeeded' &&
      (r.freshness==null || r.freshness==='fresh')).map(r=>r.shot_id));
    return shots.every(s=>ids.has(s.shot_id));
  });
}

function createExecutionPanel({state,$,switchView,runWorkflow,workflowKey,workbench}){
  const graph=$('runGraph'),svg=graph.querySelector('svg'),trace=$('runTrace');
  const run=$('runOverview'),resume=$('resumeWorkflow'),fix=$('fixWorkflow');
  const open=name=>switchView(name==='publish'?'review':workflowKey(name),{historyMode:'push',focus:true});
  const current=()=>state.workflow?.turn_number===state.session?.turn_count ? state.workflow : null;
  const ready=()=>state.latestTurn?.stage==='confirmed';
  const text=(tag,value)=>{const el=document.createElement(tag);el.textContent=value;return el;};
  const cards={};
  const localJobs=new Map();
  function recordLocal(job){
    const target=job.target;
    if(target.node!=='seedance' && !Object.hasOwn(cards,target.node))return;
    const key=target.node==='art'?'art':'main';
    localJobs.set(key,{target,status:job.status,started:job.started_at,error:job.error,
      turn:state.session.turn_count,duration:job.events?.findLast(e=>e.type==='graph_step')?.duration_ms});
  }
  function renderLocal(job){
    const rows=[];
    for(const item of localJobs.values()){
      if(item.turn!==state.session?.turn_count || (job && item.started<=job.started_at))continue;
      const {node,shot_ids,asset_id,scene_id}=item.target;
      const row=document.createElement('div');
      const status={completed:'已完成',running:'执行中',failed:'失败',interrupted:'已中断'}[item.status];
      const label=node==='seedance'?'视频':executionLabels[node];
      row.append(text('span',[node==='seedance'?'已通过审核':'单节点',label,scene_id || asset_id || shot_ids?.join('、'),
        status,executionTime(item.duration),item.error].filter(Boolean).join(' · ')));
      const button=text('button','查看'+label+' →');
      button.type='button';
      button.onclick=()=>{
        if(node==='keyframe' && shot_ids?.length)workbench.pickKeyframeShot(shot_ids[0]);
        open(node);
      };
      row.append(button);
      rows.push(row);
    }
    $('localExecution').hidden=!rows.length;
    $('localExecution').replaceChildren(...rows);
  }
  let path,traceKey;
  for(const [name,label] of Object.entries(executionLabels)){
    const button=document.createElement('button');
    button.type='button';
    button.dataset.step=name;
    button.style.gridArea=name;
    button.append(text('strong',label),text('span',''),text('small',''));
    button.onclick=()=>open(name);
    graph.append(button);
    cards[name]=button;
  }
  const discussing=()=>state.latestTurn?.phase && state.latestTurn.phase!=='drafted';
  run.onclick=()=>ready()?runWorkflow(null,{stay:true}):open(state.latestTurn && !discussing()?'outline':'interaction');
  resume.onclick=()=>runWorkflow(null,{resume:current(),stay:true});
  $('runResult').onclick=()=>open('publish');
  fix.onclick=()=>{
    const {configure,failed}=recoveryPlan(current(),state.atlasResult?.all_ready);
    if(configure)$('btnConfig').click();
    else open(failed);
  };

  function draw(){
    if(!path || !graph.offsetWidth)return;
    const vertical=getComputedStyle(graph).getPropertyValue('--vertical').trim()==='1';
    const lines=[];
    for(const [from,to] of path.edges){
      const a=cards[from],b=cards[to];
      const x=a.offsetLeft+a.offsetWidth*(vertical ? 0.5 : 1);
      const y=a.offsetTop+a.offsetHeight*(vertical ? 1 : 0.5);
      const u=b.offsetLeft+b.offsetWidth*(vertical ? 0.5 : 0);
      const v=b.offsetTop+b.offsetHeight*(vertical ? 0 : 0.5);
      const line=document.createElementNS(svg.namespaceURI,'path');
      const bypass=to==='publish' && ['camera','art'].includes(from);
      // 部分交付从上下两支绕开未执行的首帧。
      const bend=from==='storyboard' && to==='keyframe' ? 0.88 : 0.5;
      let d=vertical ? 'V'+(y+(v-y)*bend)+' H'+u+' V'+v : 'H'+(x+(u-x)*bend)+' V'+v+' H'+u;
      if(bypass) d=vertical ? 'V'+(y+9)+' H'+(graph.clientWidth+6)+' V'+(v-9)+' H'+u+' V'+v :
        'H'+(x+10)+' V'+(graph.clientHeight+6)+' H'+(u-12)+' V'+v+' H'+u;
      line.setAttribute('d','M'+x+' '+y+' '+d);
      line.dataset.status=path.nodes[to].status;
      lines.push(line);
    }
    svg.replaceChildren(...lines);
  }
  new ResizeObserver(draw).observe(graph);
  function renderTrace(job){
    trace.hidden=!job?.events.length;
    const key=job?.job_id+'/'+job?.events.length;
    if(key===traceKey)return;
    traceKey=key;
    const rows=[];
    for(const event of job?.events || []){
      const item=document.createElement('li');
      const status=event.reused?'reused':event.status || 'running';
      const detail=event.errors?.map(e=>[e.code,e.scene_id,e.shot_id,e.asset_id,e.location_id,e.message].filter(Boolean).join(' · ')).join('\n');
      const recovery={graph_retry:'自动重试',graph_correction:'条件纠错',scene_repair:'场次修订',
        scene_repair_step:'场次修复',scene_repair_done:event.status==='needs_input'?'待人工处理':'修订复核',
        art_plan_retry:'美术方案纠错',graph_recovery_done:event.recovered?'已恢复':'已停止'}[event.type];
      item.append(text('time',new Date(event.timestamp).toLocaleTimeString('zh-CN',{hour12:false})),
        text('strong',executionLabels[event.node] || event.node),
        text('span',recovery || (event.type==='stage_start'?'开始运行':executionStates[status])),
        text('span',executionTime(event.duration_ms)));
      if(recovery){
        item.dataset.recovery='true';
        item.append(text('p',[event.scene_id,event.shot_id,event.shot_ids?.join('、'),event.message].filter(Boolean).join(' · ')));
      }
      if(detail && event.node!=='publish')item.append(text('p',detail));
      rows.push(item);
    }
    trace.querySelector('ol').replaceChildren(...rows);
  }
  function render(locked){
    const job=current(), visual=job?.include_visual ?? $('includeVisual').checked;
    const stopped=['interrupted','failed'].includes(job?.status);
    const filled=goalFilledAfterRun(job,state,localJobs.values());
    const goal=$('includeVisual').checked?'首帧':'分镜';
    const matching=Boolean(workbench.matchingAtlas());
    const sameGoal=visual===$('includeVisual').checked;
    run.textContent=!ready()?(discussing()?'继续创作对话':state.latestTurn?'查看大纲':'开始交互'):state.workflowRunning?'执行中…':'生成至'+goal+' →';
    run.disabled=locked || matching || needsReview();
    const resolved=stopped && recoveryPlan(job).unknown && !needsReview();
    run.hidden=stopped && sameGoal && !resolved;
    $('currentExecution').hidden=Boolean(job);
    const progress=$('workflowProgress');
    progress.hidden=!job;
    if(job){
      const time=new Date(job.started_at);
      progress.textContent=[filled?'上次连续执行已停止':job.resume_from?'续跑':'最近一次连续执行',job.job_id.slice(9,17),
        !job.topology && '旧记录，连线按当前流程显示',
        '至'+(visual?'首帧':'分镜'),time.toLocaleString('zh-CN',{hour12:false}),
        executionTime((job.finished_at?Date.parse(job.finished_at):job.status==='running'?Date.now():NaN)-time)]
        .filter(Boolean).join('  ·  ');
      progress.title=job.job_id;
    }
    const status=$('runState');
    const label=filled?'当前已就绪':state.workflowDisconnected?'连接中断':({running:'执行中',completed:'已完成',failed:'待处理',interrupted:'已中断'})[job?.status] || (ready()?'可执行':'待定稿');
    if(status.textContent!==label)status.textContent=label;
    status.dataset.status=filled?'completed':state.workflowDisconnected?'failed':job?.status || 'idle';
    graph.hidden=filled;
    graph.dataset.visual=String(visual);
    path=executionPath(job,visual);
    const counts={};
    for(const [name,card] of Object.entries(cards)){
      const step=path.nodes[name];
      card.hidden=!step;
      if(!step)continue;
      const {status,event}=step;
      counts[status]=(counts[status] || 0)+1;
      card.dataset.status=status;
      const active={graph_retry:'自动重试',graph_correction:'纠错中',scene_repair:'场次修订中',scene_repair_step:'场次修复中',art_plan_retry:'方案纠错中'}[event?.type];
      card.querySelector('span').textContent=status==='running' && active ? active : executionStates[status];
      const started=job?.events.find(e=>e.node===name && e.type==='stage_start');
      const ms=status==='running'?Date.now()-Date.parse(started?.timestamp):event?.duration_ms;
      card.querySelector('small').textContent=status==='reused'?'已采用版本':executionTime(ms);
      card.title=event?.errors?.[0]?.message || '查看'+executionLabels[name];
      card.disabled=name==='publish' && !state.storyboardResult?.storyboard_sheet;
    }
    draw();
    const emptyHint=state.scriptResult ? '本轮暂无连续执行记录。下方可查看已有成果，开始生成时会复用仍就绪的节点。' :
      visual?'分镜和机位无需等待美术。缺图时美术仍会生成，可能产生费用。':'仅生成分镜表，不生成画面。';
    const retries=job?.events.filter(e=>e.type==='graph_retry').length;
    const corrections=job?.events.filter(e=>['graph_correction','scene_repair','art_plan_retry'].includes(e.type)).length;
    $('runSummary').textContent=filled
      ? '已通过单节点补齐至'+(visual?'首帧':'分镜')+'，共 '+state.storyboardResult.storyboard_sheet.shots.length+' 镜。上次中断详情保留在执行记录中。'
      : job ? [
      ...['done','reused','running','skipped','blocked','failed','interrupted','needs_input','partial']
        .filter(k=>counts[k]).map(k=>executionStates[k]+' '+counts[k]),
      retries && '自动重试 '+retries+' 次',corrections && '纠错 '+corrections+' 次',
      !visual && '不含美术、机位和首帧', job.result?.shots && job.result.shots+' 镜',
    ].filter(Boolean).join('　·　') : emptyHint;
    $('runResult').hidden=!job || !state.storyboardResult?.storyboard_sheet;
    $('runRecovery').hidden=!stopped || resolved || filled;
    if(stopped){
      const {failed,configure,unknown,advice}=recoveryPlan(job,state.atlasResult?.all_ready);
      const title=job.status==='interrupted'?'执行中断':failed==='atlas'?'等待补选图集':job.waiting?'等待人工处理':'生成未完成';
      const info=$('recoveryInfo');
      const messages=job.events.filter(e=>e.node!=='publish' && e.errors?.length && !(e.node==='atlas' && state.atlasResult?.all_ready))
        .flatMap(e=>e.errors.map(i=>[executionLabels[e.node],i.scene_id,i.shot_id,i.asset_id,i.location_id,i.message].filter(Boolean).join(' · ')));
      const message=messages.length?messages.join('\n'):job.error;
      const corrected=failed==='atlas' && state.atlasResult?.all_ready && messages.every(m=>m.startsWith(executionLabels.atlas));
      const key=job.job_id+failed+String(corrected);
      if(info.dataset.job!==key){
        info.dataset.job=key;
        if(corrected)info.replaceChildren(text('strong','图集已补齐'),text('p','可以继续生成，已就绪的结果会自动复用。'));
        else info.replaceChildren(text('strong',title),text('p',message),text('p',advice));
      }
      fix.hidden=corrected || (!configure && !cards[failed]);
      fix.textContent=configure?'模型配置':failed==='atlas'?'补选图集':'查看'+executionLabels[failed];
      resume.hidden=unknown || !sameGoal;
      resume.disabled=locked || matching || !ready() || (failed==='atlas' && !state.atlasResult?.all_ready);
      resume.textContent='继续生成至'+goal+' →';
    }
    $('runConnection').hidden=!state.workflowNotice;
    $('runConnection').querySelector('span').textContent=state.workflowNotice || '';
    renderLocal(job);
    renderTrace(job);
  }
  function needsReview(){
    const job=current();
    if(!job || !['failed','interrupted'].includes(job.status) || !recoveryPlan(job).unknown)return false;
    // 已通过单节点核对并重新交付时，允许从当前版本发起新任务。
    const affected=job.events.filter(e=>e.node!=='publish' && e.errors?.some(i=>i.code==='SUBMISSION_UNKNOWN')).map(e=>e.node);
    if(!affected.length && job.failed_node)affected.push(job.failed_node);
    return !affected.length || affected.some(node=>{
      const result=state[workflowKey(node)+'Result'];
      return !result || result.all_ready===false || (node==='script' && state.scriptPending);
    });
  }
  return {render,recordLocal,needsReview};
}
