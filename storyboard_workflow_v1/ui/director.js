function mountDirector({$,state,session_id,requestJson,refreshProject,openWork}) {
  const dialog=$('directorDialog'),form=$('directorForm'),scope=$('directorScope'),goal=$('directorGoal');
  const draft=$('directorAnswer'),replyMode=$('directorReplyMode'),chat=$('directorConversation');
  const mode=()=>form.elements.directorMode.value;
  const labels={generate_outline:'大纲',generate_script:'剧本',generate_action:'动作',generate_atlas:'场景图集',
    generate_art:'美术资产',generate_storyboard:'分镜',generate_camera:'机位',generate_keyframe:'首帧',
    generate_video:'视频预审',get_project_state:'查询项目',get_job_status:'查询任务'};
  const statuses={running:'进行中',stopping:'停止中',interrupted:'等待恢复',waiting:'等你处理',completed:'已完成',
    failed:'失败',blocked:'执行受阻',limit:'达到上限',cancelled:'已停止',read:'已读取',skipped:'已复用',approved:'用户已确认',needs_input:'需补充'};
  const phases={start:'正在启动',resume:'正在恢复',message:'正在接收反馈',read_project:'读取项目',decide:'导演正在规划',inspect:'查询项目资料',
    preflight:'核对依赖和范围',execute:'提交业务步骤',wait_for_job:'等待业务任务',observe:'核对结果'};
  const external={outline:'前往大纲',frame_review:'审核参考图',video_review:'逐镜审核'};
  const choices={plan:['制定计划','先查看具体节点和范围。确认后执行本段计划，范围或顺序改变时会再次询问。'],
    discuss:['询问导演','只查询当前项目并回答问题，不执行生成。'],
    execute:['开始自主执行','允许导演直接调用制作节点，文本、视觉和生图可能产生费用。']};
  let current,sequence=0,timer,busy=false,editing=false,pending,chatVersion;
  function describe(args={}) {
    const target=args.shot_ids?.join('、') || args.scene_id || (args.asset_id && (args.asset_kind==='character'?'角色 ':'道具 ')+args.asset_id) || args.view || args.job_id ||
      (args.all || args.scope==='node'?'整个节点':'');
    return [target,args.regenerate?'重做已有成果':''].filter(Boolean).join(' · ');
  }
  function renderTrail(row,status,active) {
    const steps=(row.history||[]).filter(item=>item.status!=='read');
    const show=active || steps.length || row.request?.mode!=='discuss' && row.status==='blocked';
    $('directorTrail').hidden=!show;
    if(!show)return;
    $('directorTrailTitle').textContent='导演任务 · '+status;
    $('directorTrailGoal').textContent=row.pending?.text || row.messages?.findLast(m=>m.role==='user' && m.kind!=='confirm')?.text || row.request.goal;
    const list=$('directorTrailSteps');
    list.replaceChildren();
    function add(item,result) {
      const li=document.createElement('li');
      li.textContent=[labels[item.tool],describe(item.target||item.args),result].filter(Boolean).join(' · ');
      list.append(li);
    }
    for(const item of steps)add(item,statuses[item.status]??item.status);
    if(row.status==='running' && row.plan.length && ['execute','wait_for_job'].includes(row.phase))
      add(row.plan[0],'进行中');
    $('directorDetails').textContent=active?'查看导演任务':'查看执行记录';
  }
  function fillList(id,items) {
    const list=$(id);
    list.replaceChildren();
    for(const item of items) {
      const row=document.createElement('li'),title=document.createElement('strong'),reason=document.createElement('p');
      const args=item.args??item.target??{};
      title.textContent=[labels[item.tool]??item.tool,describe(args),statuses[item.status]??item.status].filter(Boolean).join(' · ');
      reason.textContent=item.purpose;
      row.append(title,reason);
      if(item.tool==='generate_outline' && item.args) {
        const content=document.createElement('p');
        content.textContent=[args.source_text,args.user_text,args.selected_options && '选项 '+JSON.stringify(args.selected_options)]
          .filter(Boolean).join('\n');
        row.append(content);
      }
      list.append(row);
    }
  }
  function renderConversation(row) {
    const messages=row.messages?.length?[...row.messages]:[{role:'user',text:row.request.goal}];
    if(row.pending)messages.push({role:'user',kind:'pending',text:row.pending.text});
    if(row.unapplied)messages.push({role:'user',kind:'unapplied',text:row.unapplied});
    const version=JSON.stringify(messages);
    if(version!==chatVersion) {
      chatVersion=version;
      chat.replaceChildren(...messages.map((m,i)=>{
        const item=document.createElement('div'),who=document.createElement('span'),body=document.createElement('p');
        item.dataset.role=m.role;
        item.dataset.kind=m.kind;
        who.textContent=m.role==='assistant'?'导演':m.kind==='pending'?'你 · 等待处理':m.kind==='unapplied'?'你 · 未应用':'你';
        body.textContent=m.text;
        item.append(who,body);
        if(m.steps && i<messages.length-1) {
          const details=document.createElement('small');
          details.textContent='当时的计划　'+m.steps.map(s=>[labels[s.tool],describe(s.args)].filter(Boolean).join(' ')).join(' → ');
          item.append(details);
        }
        return item;
      }));
      $('directorContext').scrollTop=0;
      chat.scrollTop=chat.scrollHeight;
    }
    $('directorReply').textContent=row.pending?'已收到。核对已提交的任务后，会按新要求重新规划。':
      row.messages?.at(-1)?.text===row.message || row.status==='running'?'':row.message;
  }
  function updateDraft() {
    const writing=!$('directorAnswerBox').hidden && !!draft.value.trim();
    $('directorSend').disabled=busy || !writing;
    $('directorResume').disabled=busy || writing;
    $('directorResume').title=writing?'请先发送或清空输入框中的修改意见':'';
  }
  function fillScope() {
    const previous=scope.value;
    scope.replaceChildren(new Option('按项目需求选择',''));
    function addGroup(label,rows,toOption) {
      if(!rows?.length)return;
      const group=document.createElement('optgroup');
      group.label=label;
      for(const row of rows) {
        const [title,value]=toOption(row);
        group.append(new Option(title,JSON.stringify(value)));
      }
      scope.append(group);
    }
    addGroup('单镜头',state.storyboardResult?.storyboard_sheet?.shots,
      s=>[s.shot_id,{shot_ids:[s.shot_id]}]);
    addGroup('单场次',state.scriptResult?.script?.scenes,s=>[s.id,{scene_id:s.id}]);
    for(const [kind,label] of [['character','角色'],['prop','道具']])
      addGroup(label,state.artResult?.asset_plan?.[kind+'s']?.filter(a=>a.needs_reference_image!==false),
        a=>[(a.name||label)+' · '+a.id,{asset_kind:kind,asset_id:a.id}]);
    if(previous) {
      if(!Array.from(scope.options).some(option=>option.value===previous))
        scope.add(new Option('原范围已变更，请重新选择',previous));
      scope.value=previous;
    }
  }
  function updateForm() {
    const [label,hint]=choices[mode()];
    $('directorModeHint').textContent=hint;
    $('directorStart').textContent=label;
    for(const control of [scope,$('directorSteps'),$('directorRegenerate')])control.disabled=mode()==='discuss';
    const target=scope.value && JSON.parse(scope.value);
    $('directorScopeHint').textContent=mode()==='discuss'?'讨论时仅使用导演推理上限。':
      target?.shot_ids?'只允许制作这个镜头的机位、首帧或发起视频预审。':
      target?.scene_id?'只允许制作本场的动作和分镜。':target?.asset_id?'只允许重做选中的美术资产。':
      '如只希望处理一项，可锁定已有场次、镜头或资产。';
  }
  function edit() {
    editing=true;
    $('directorReport').hidden=true;
    $('directorBack').hidden=!current?.run_id;
    form.hidden=false;
    fillScope();
    updateForm();
    if(dialog.open)goal.focus();
  }
  function render(row) {
    const old=current;
    current=row;
    const running=['running','stopping'].includes(row.status);
    const kind=row.waiting?.kind,active=running || !!kind;
    const status=running && row.status!=='stopping' ? phases[row.phase]||'进行中':statuses[row.status];
    $('directorBadge').textContent=active?statuses[row.status]:'';
    $('directorBadge').hidden=!active;
    $('openDirector').dataset.active=String(active);
    renderTrail(row,status,active);
    if(row.status==='idle' || editing && !active && old?.run_id===row.run_id) {
      if(!editing)edit();
      return;
    }
    editing=false;
    form.hidden=true;
    $('directorReport').hidden=false;
    if(row.run_id!==old?.run_id)draft.value='';
    const request=row.request;
    if(row.run_id!==old?.run_id || request.mode!==old?.request?.mode && !draft.value)
      replyMode.value=request.mode==='discuss'?'discuss':'plan';
    $('directorState').textContent=status;
    $('directorState').dataset.status=row.status;
    const modeLabel={discuss:'只讨论',plan:'先确认计划',execute:'自主执行'}[request.mode];
    $('directorCount').textContent=[modeLabel,(request.mode!=='discuss' || row.used>0) && '业务 '+row.used+'/'+request.max_steps,
      '推理 '+row.decisions+'/'+request.max_decisions].filter(Boolean).join(' · ');
    $('directorBoundary').textContent=[request.scope && '仅限 '+describe(request.scope),
      request.allow_regenerate && '已允许重做已有成果'].filter(Boolean).join(' · ');
    $('directorPlan').hidden=!row.plan.length || !active || !!row.pending;
    $('directorPlanTitle').textContent=kind==='plan'?'待确认的计划':'当前计划';
    fillList('directorStepsList',row.plan);
    $('directorPreview').textContent=kind==='plan'?
      '首项已预检'+(row.preview?.total?'，涉及 '+row.preview.total+' 个单元':'')+'。每一步执行前都会重新检查。':'';
    $('directorLog').hidden=!row.history.length;
    fillList('directorHistory',row.history);
    $('directorAnswerBox').hidden=!(row.can_message??(kind==='question'));
    $('directorPrompt').textContent=kind==='plan'?'想调整计划？':kind==='question'?'回答导演':running?'调整后续步骤':'继续对话';
    draft.placeholder=kind==='plan'?'例如，只做第一项，其他步骤先放一放。':
      kind==='question'?'补充细节，或直接告诉导演你的新要求。':
      running?'已提交的步骤会保留。你希望接下来怎么做？':'继续追问，或说明接下来想做什么。';
    $('directorSend').textContent=kind==='plan'?'发送修改意见':kind==='question'?'发送答复':active?'发送反馈':'发送';
    $('directorSend').className=kind && kind!=='question'?'':'btn-primary';
    $('directorStop').hidden=!active || row.status==='stopping';
    $('directorNew').hidden=active;
    $('directorResume').hidden=!kind || kind==='question';
    $('directorResume').textContent=kind==='plan'?'确认并执行本段计划':
      external[kind]?'处理后继续':'继续';
    $('directorOpenWork').hidden=!(external[kind] || !active && (row.used || row.status==='blocked'));
    $('directorOpenWork').textContent=external[kind]||'刷新并查看项目';
    $('directorHelp').textContent=row.status==='interrupted'?'请先核对工作台，再恢复上次中断的任务。':
      kind==='plan'?(row.can_message?'发送修改意见会撤销原计划。':'已用完推理额度。')+'确认执行可能产生生成费用。':
      external[kind]?(row.can_message?'可选“只讨论”先提问。':'')+'请在工作台完成确认后再继续。':
      row.pending?'消息已保存，关闭面板后仍会继续处理。':
      row.status==='stopping'?'已提交的业务任务会保留。':
      !row.can_message && (row.decisions>=request.max_decisions || row.status==='limit')?'已达调用上限。继续制作请开启新对话。':
      row.unapplied?'上次留言尚未应用，请先核对任务结果。':
      running?'已提交的任务会继续。发来修改后，新的制作计划需再次确认。':
      row.can_message?'继续对话会沿用当前范围和剩余额度。导演推理可能计费。':'';
    renderConversation(row);
    updateDraft();
  }
  function lock(value) {
    busy=value;
    for(const id of ['directorStart','directorStop','directorOpenWork','directorNew','directorBack','directorAnswer','directorReplyMode'])
      $(id).disabled=value;
    updateDraft();
  }
  function error(text='') {
    $('directorError').textContent=text;
    $('directorError').hidden=!text;
    $('directorReload').hidden=!text;
  }
  function schedule() {
    clearTimeout(timer);
    if(['running','stopping'].includes(current?.status))timer=setTimeout(read,1200);
  }
  async function read() {
    if(busy)return;
    const ticket=++sequence;
    try {
      const row=await requestJson('/api/director/status?session_id='+encodeURIComponent(session_id));
      if(ticket!==sequence)return;
      // 发出消息后丢失响应，重读状态时只清除服务器已收下的那份草稿。
      if(pending?.message && row.message_request_id===pending.id) {
        if(draft.value.trim()===pending.message)draft.value='';
        pending=null;
      }
      error();
      render(row);
      schedule();
    } catch(e) {
      if(ticket===sequence)error('状态读取失败。'+e.message);
    }
  }
  async function send(action,data) {
    if(busy)return;
    ++sequence;
    clearTimeout(timer);
    lock(true);
    error();
    const signature=JSON.stringify([action,data]);
    if(pending?.signature!==signature)pending={signature,id:crypto.randomUUID(),message:data.message};
    try {
      const body={session_id,...data,...(action!=='cancel' && {request_id:pending.id})};
      const row=await requestJson('/api/director/'+action,{method:'POST',
        headers:{'content-type':'application/json'},body:JSON.stringify(body)});
      pending=null;
      if(action==='message')draft.value='';
      render(row);
      schedule();
    } catch(e) {
      error(e.status?e.message:'请求结果尚未确认。请先重新读取状态，勿重复提交。');
    } finally {lock(false);}
  }
  $('openDirector').hidden=false;
  $('directorDetails').onclick=()=>{
    editing=false;
    $('directorLog').open=true;
    render(current);
    $('openDirector').click();
  };
  $('openDirector').onclick=()=>{
    $('directorProject').textContent=$('workflowProjectName').textContent;
    if(editing){fillScope();updateForm();}
    dialog.showModal();
    chat.scrollTop=chat.scrollHeight;
    if(editing)goal.focus();
    read();
  };
  $('closeDirector').onclick=()=>dialog.close();
  $('directorReload').onclick=read;
  $('directorModes').onchange=scope.onchange=updateForm;
  form.onsubmit=e=>{
    e.preventDefault();
    if(!goal.value.trim()){goal.focus();return;}
    const discuss=mode()==='discuss';
    return send('start',{goal:goal.value.trim(),mode:mode(),max_decisions:Number($('directorDecisions').value),
      ...(!discuss && {max_steps:Number($('directorSteps').value),allow_regenerate:$('directorRegenerate').checked}),
      ...(!discuss && scope.value && {scope:JSON.parse(scope.value)})});
  };
  $('directorNew').onclick=async()=>{
    if(busy)return;
    if(current.used) {
      lock(true);
      try {await refreshProject();}
      catch(e) {error(e.message);return;}
      finally {lock(false);}
    }
    form.reset();
    $('directorLimits').open=false;
    $('directorLog').open=false;
    edit();
  };
  $('directorStop').onclick=()=>send('cancel',{run_id:current.run_id});
  $('directorBack').onclick=()=>{
    editing=false;
    render(current);
    chat.scrollTop=chat.scrollHeight;
    read();
  };
  draft.oninput=updateDraft;
  draft.onkeydown=e=>{
    if(!e.isComposing && e.key==='Enter' && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      $('directorSend').click();
    }
  };
  $('directorSend').onclick=()=>{
    const {run_id,interrupt_id,revision}=current;
    const message=draft.value.trim();
    if(!message || $('directorAnswerBox').hidden){draft.focus();return;}
    return send('message',{run_id,revision,interrupt_id,message,mode:replyMode.value});
  };
  $('directorResume').onclick=()=>{
    const {run_id,interrupt_id,waiting:{kind}}=current;
    if(kind==='question' || !$('directorAnswerBox').hidden && draft.value.trim()){draft.focus();return;}
    return send('resume',{run_id,interrupt_id,action:kind==='plan'?'confirm':'continue'});
  };
  $('directorOpenWork').onclick=async()=>{
    if(busy)return;
    lock(true);
    try {
      await refreshProject();
      dialog.close();
      openWork(current.waiting?.kind);
    } catch(e) {error(e.message);}
    finally {lock(false);}
  };
  return read();
}
