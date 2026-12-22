(() => {
  const dialog=$('incrementalPlan'), body=$('incrementBody'), hint=$('incrementHint'), apply=$('applyIncrement');
  const names={outline:'大纲',...executionLabels,seedance:'视频'};
  const groups={run:'需要生成',recheck:'等上游更新后复核',review:'等待审核参考图',blocked:'需先处理',reuse:'可复用'};
  let current,visual,serial=0;
  function line(tag,parent,text) {
    const el=document.createElement(tag);
    el.textContent=text;
    parent.append(el);
    return el;
  }
  const updating=p=>p.counts.run>0 || p.history_count>0;
  function render(p) {
    current=p;
    body.replaceChildren();
    const {generation_calls,video_submissions,video_resumes}=p.estimate;
    line('strong',body,'预计首轮生成约 '+generation_calls+' 次'+(visual?' · 审核后新提交视频 '+video_submissions+' 镜'+
      (video_resumes?'，续查 '+video_resumes+' 镜':''):''));
    line('p',body,'按已确定的生成范围估算，不含待复核项、辅助调用和重试。'+
      (p.history_count?'可恢复 '+p.history_count+' 个匹配的历史版本。':'')+
      (p.base_id?'基准版本 '+p.base_id.slice(0,8):'尚未发布'));
    for(const [decision,label] of Object.entries(groups)){
      if(!p.counts[decision])continue;
      const group=line('details',body,'');
      group.open=decision!=='reuse' || p.history_count>0;
      line('summary',group,label+' · '+p.counts[decision]);
      for(const item of p.items.filter(i=>i.decision===decision)){
        const row=line('div',group,'');
        const scope=item.shot_id || item.scene_id || item.asset_id;
        line('b',row,names[item.node]+(scope?' · '+scope:''));
        line('span',row,item.reason+(item.field?'（'+item.field+'）':'')+
          (item.tail_shot_id?' · 尾帧来自 '+item.tail_shot_id:''));
      }
    }
    const update=updating(p);
    hint.textContent=update?'只更新到'+(visual?'首帧':'分镜')+'，更新后重新核对范围。':
      p.review_shot_ids.length?'仅审核列出镜头的参考图，通过后才会提交视频生成。':
      p.counts.blocked || p.counts.recheck?'请先处理上游问题，再刷新计划。':'当前结果均可复用。';
    apply.textContent=update?'按计划更新':'审核参考图（'+p.review_shot_ids.length+' 镜）';
    apply.hidden=!update && !p.review_shot_ids.length;
    apply.disabled=state.latestTurn?.stage!=='confirmed' || state.busy || state.artJob || state.chainRunning ||
      state.workflowDisconnected || execution.needsReview() || workbench.matchingAtlas();
    if(!apply.hidden && apply.disabled) hint.textContent='请先定稿、等待当前任务完成或处理总览里的异常。';
  }
  async function preview() {
    if(!state.session?.session_id)throw Error('请先打开项目。');
    if(state.keyframeRouteSave)await state.keyframeRouteSave;
    return requestJson('/api/pipeline/plan',{method:'POST',headers:{'content-type':'application/json'},
      body:JSON.stringify({session_id:state.session.session_id,turn_number:state.session.turn_count,
        include_visual:visual,scene_atlas:workbench.sceneOptions()})});
  }
  async function show(includeVisual) {
    const id=++serial;
    visual=includeVisual;
    current=null;
    $('incrementalTitle').textContent='增量计划 · 至'+(visual?'首帧及参考图审核':'分镜');
    if(!dialog.open)dialog.showModal();
    body.textContent='正在核对版本和文件…';
    hint.textContent='';
    apply.hidden=true;
    try {
      const p=await preview();
      if(id===serial && p.session_id===state.session?.session_id)render(p);
    } catch(e) { if(id===serial)body.textContent=e.message; }
  }
  $('previewIncrement').onclick=()=>show($('includeVisual').checked);
  $('dashboardIncrement').onclick=()=>show(true);
  $('refreshIncrement').onclick=()=>show(visual);
  $('closeIncrement').onclick=()=>dialog.close();
  dialog.onclose=()=>{serial++;};
  apply.onclick=async()=>{
    const p=current,id=serial;
    if(!p || apply.disabled)return;
    apply.disabled=true;
    try {
      const latest=await preview();
      if(!dialog.open || serial!==id || latest.session_id!==state.session?.session_id)return;
      if(p.plan_id!==latest.plan_id){
        render(latest);
        hint.textContent='项目有变化，已刷新计划，请重新确认。';
        return;
      }
      dialog.close();
      if($('dashboard').open)$('dashboard').close();
      if(updating(p)){
        const job=await runWorkflow(null,{plan:p,stay:true});
        if(job?.status==='completed' && state.session?.session_id===p.session_id)await show(p.include_visual);
      } else if(p.review_shot_ids.length)await runSeedanceShots(p.review_shot_ids);
    } catch(e) { if(id===serial)hint.textContent=e.message; }
  };
})();
