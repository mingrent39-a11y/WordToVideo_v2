(() => {
  const dialog=document.getElementById('dashboard');
  const body=document.getElementById('dashboardBody');
  const h=escapeHtml;
  const names={outline:'大纲',script:'剧本',action_sequence:'动作序列',scene_atlas:'场景图集',
    storyboard:'分镜',art_asset:'美术资产',camera_setup:'架设机位',keyframe:'首帧',seedance:'Seedance 视频',
    workflow:'工作台连续执行',pipeline:'批量工作流',art:'美术资产',camera_fallback:'架设机位',action:'动作序列',scene:'场景解析',
    art_plan:'美术方案',atlas_library:'图集库',video_request:'视频请求'};
  const views={workflow:'overview',action_sequence:'action',art_asset:'art',scene_atlas:'atlas',camera_setup:'camera_fallback'};
  const kinds={outline_session:'大纲',script_master:'剧本母版',action_sequence:'动作清单',action:'动作',
    scene_manifest:'图集清单',scene_view:'视图',storyboard_sequence:'镜头顺序',storyboard_shot:'镜头',
    character_image:'人物',prop_image:'道具',camera_image:'机位',keyframe_image:'首帧',video_clip:'视频'};
  const fields={first_frame:'首帧',last_frame:'尾帧',prompt:'提示词',duration:'时长',mode:'首尾帧模式',
    model:'模型',input_fingerprint:'最终输入指纹',opening_camera:'开场机位',image:'图片',camera_base_image:'机位底图',
    incoming:'镜头衔接',framing:'构图',framing_actions:'取景动作',layout:'空间布局',shot_spec:'镜头规格',
    action:'动作',dialogues:'对白',duration_sec:'时长',scene:'场次',direction_spec:'导演要求',fixed_appearance:'固定外观',
    design:'设计',visual_style:'视觉风格',script_input:'剧本输入',scene_input:'场景输入',action_input:'动作输入',
    'video_spec.camera_movement':'运镜'};
  const label=id=>h(names[id]??id);
  const title=i=>[kinds[i.kind],...i.entities].filter(Boolean).join(' · ')||'整体';
  const note=value=>value ? `<div class="dash-note">${h(value)}</div>` : '';
  const warn=value=>value ? `<div class="dash-alert">${h(value)}</div>` : '';
  const empty=value=>`<p class="dash-empty">${h(value)}</p>`;
  const flagged=n=>n.issues.length || n.items.some(i=>i.issue);
  const badge=(value,tone='')=>`<span class="dash-badge ${tone}">${h(value)}</span>`;
  const go=(id,shot)=>id==='pipeline' || id==='scene' || (id==='scene_atlas' && !state.atlasResult) || !names[id] ? '' :
    `<button data-open="${h(views[id]??id)}" data-shot="${h(shot)}">进入${label(id)} →</button>`;
  const index=new Map();
  let snapshot,tab,selected,serial=0;

  // 只建立当前发布的反向索引。固定引用指向历史版本，不挂到当前版本下。
  function linkItems(nodes) {
    index.clear();
    for(const n of nodes) for(const i of n.items) {
      i.owner=n.id;
      i.downstream=[];
      if(i.slot_id) index.set(i.slot_id,i);
    }
    for(const n of nodes) for(const i of n.items) for(const d of i.dependencies) {
      if(d.mode==='pinned') continue;
      const source=index.get(d.source_key) ??
        (d.source_key.split('/')[0]==='script' && nodes.find(node=>node.id==='script')?.items.find(s=>s.kind==='script_master'));
      if(source) {
        d.target=source.slot_id;
        source.downstream.push({target:i.slot_id,selector:d.selector,changed:d.changed,purpose:d.purpose});
      }
    }
  }

  function relation(d,reverse) {
    const target=index.get(d.target);
    const source=d.source_key?.split('/')[0];
    const purpose={generation:'生成',routing:'路由',validation:'校验'}[d.purpose]||'依赖';
    const versions=reverse?`当前 v${target.version}`:d.mode==='pinned' ? `固定 v${d.observed??'?'}` :
      [d.observed && '引用 v'+d.observed,d.active && '当前 v'+d.active].filter(Boolean).join(' · ') || '按字段校验';
    const selector=fields[d.selector.split('/')[0]]||d.selector;
    const jump=target ? `<button data-jump="${h(d.target)}">${label(target.owner)} ${h(target.entities.join(' / '))} ↗</button>` :
      `<b>${label(source)}</b>`;
    return `<li>${jump} · ${purpose} · ${h(selector)} ${d.changed?badge('已变化','attention'):''}
      ${note(versions)}${!reverse ? note(d.source_key+' · '+d.selector):''}</li>`;
  }

  function artifact(i) {
    const review={approved:'视频已通过',pending_review:'视频待审核',rejected:'已退回修改'}[i.review_status];
    const status={stale:'已失效',missing:'缺失',pending_validation:'待复核',unverified:'待验证',failed:'失败',
      fresh:'有效',succeeded:'有效',ready:'有效'}[i.status]??'已采用';
    const links=(list,reverse)=>list.length ? `<details ${!reverse && list.some(d=>d.changed)?'open':''}>
      <summary>${reverse?'下游引用':'上游依赖'} · ${list.length}</summary>
      <ul>${list.map(d=>relation(d,reverse)).join('')}</ul></details>`:note(reverse?'无下游引用':'无登记依赖');
    return `<article class="dash-row" tabindex="-1" data-slot="${h(i.slot_id)}" data-problem="${Boolean(i.issue)}">
      <div class="dash-line"><b>${h(title(i))}</b>${badge('v'+i.version,'version')}${badge(status,i.issue?'attention':'good')}
        ${review?badge(review,i.review_status==='approved'?'good':'attention'):''}</div>
      ${warn(i.issue)}<div class="dash-links">${links(i.dependencies,false)}${links(i.downstream,true)}</div>
      ${note([i.created_at && i.created_at+' UTC',i.revision_id].filter(Boolean).join(' · '))}</article>`;
  }

  function nodesPanel(nodes) {
    const node=nodes.find(n=>n.id===selected)??nodes[0];
    const nav=nodes.map((n,i)=>{
      const primary=n.items.find(item=>!item.entities.length)??(n.items.length===1?n.items[0]:null);
      const summary=primary?'v'+primary.version:n.items.length?n.items.length+' 项':n.has_stage?'未登记':'暂无';
      return `<button data-node="${h(n.id)}" aria-current="${n===node}">
        <small>${String(i+1).padStart(2,'0')}</small>${label(n.id)}
        ${flagged(n)?'<span class="dash-dot" aria-label="待处理">!</span>':''}<span>${h(summary)}</span></button>`;
    }).join('');
    const count=node.items.filter(i=>i.issue).length;
    const items=[...node.items].sort((a,b)=>Number(!!b.issue)-Number(!!a.issue));
    return `<div class="dash-layout"><nav aria-label="工作流节点">${nav}</nav>
      <section class="dash-panel"><div class="dash-line"><h3>${label(node.id)}</h3>
        ${badge(items.length+' 项已采用')}${go(node.id)}
        ${node.id==='seedance' && items.length?'<button data-open="cut">审核视频与交付 →</button>':''}</div>
        ${node.issues.map(warn).join('')}
        ${items.length?`<div class="dash-filter"><input type="search" placeholder="筛选镜头、资产或版本 ID" aria-label="筛选当前节点的产物" data-query>
          <label><input type="checkbox" data-issues ${count?'':'disabled'}>仅待处理 ${count}</label></div>`:''}
        <div class="dash-scroll">${items.map(artifact).join('')||empty(node.has_stage?'已有工作台记录，当前发布暂无登记版本。':'当前发布暂无此节点的产物。')}
        <p class="dash-empty" data-none hidden>没有匹配的产物</p></div>
      </section></div>`;
  }

  function task(t) {
    const running=t.status==='running';
    const status={running:'运行中',interrupted:'已中断',failed:'已失败'}[t.status];
    const action=running?'任务仍在运行，请等待结果。':t.node==='seedance'?'回到 Seedance 视频，选择原镜头核对参考帧。':
      t.node==='workflow'?'核对失败节点和付费请求后，在流程总览继续生成。':
      t.node==='outline'?'回到大纲继续本轮对话。':t.node==='pipeline'?
      `通过批量接口使用原输入和模型配置${t.retained?'及原请求 ID':''}恢复。`:'保持原输入和模型配置，回到原节点继续运行。';
    return `<article class="dash-card"><div class="dash-line"><b>${label(t.node)}</b>
      ${badge(status)}${running?'':t.blocked?badge('暂停恢复','attention'):badge('可尝试恢复','good')}
      ${running?'':go(t.node,t.shots?.[0])}</div>
      ${note([t.shots?.join('、'),t.id,t.thread && '线程 '+t.thread,t.base && '基准 '+t.base].filter(Boolean).join(' · '))}
      ${warn(t.error)}${running?note(action):warn(t.blocked)||note(action)}</article>`;
  }

  function request(r) {
    const kind=r.type==='image'?'图片':r.type==='call'?'模型':'视频';
    const status=r.running?'处理中':r.remote_id?'待续查':'待核对';
    const mismatch=r.matches_input===false?'当前输入与原任务不同，请核对原镜头设置，重新提交可能收费。':
      r.matches_input===null?'当前输入不可用，请先恢复原参考帧和参数。':'';
    return `<article class="dash-card"><div class="dash-line"><b>${label(r.node)} · ${h(r.shot_id||kind)}</b>
      ${badge(status,!r.running && !r.remote_id?'attention':'')}${r.running?'':go(r.node,r.shot_id)}</div>
      ${note('请求 '+r.id)}${note(r.thread && '线程 '+r.thread)}${note(r.input_fingerprint && '输入指纹 '+r.input_fingerprint)}
      ${note(r.remote_id && '远端任务 '+r.remote_id)}${warn(mismatch)}
      ${r.running?note('当前任务仍在运行，请稍后刷新。'):r.remote_id?note('在参考图审核中续查原任务。'):
        warn('尚无回执，请先核对供应商记录，避免重复付费。'+(r.shot_id?'可在参考图审核中绑定原任务。':''))}</article>`;
  }

  function render() {
    const {nodes,tasks,requests,head,warning}=snapshot;
    const studio='<a class="dash-studio" href="/studio?session='+encodeURIComponent(snapshot.sid)+'" target="_blank" rel="noopener">可视化工作流 ↗</a>';
    const sections=[['节点版本',nodes],['任务恢复',tasks],['付费请求',requests],['调用成本',{length:snapshot.usage?.total.calls??0}]];
    const content=tab===0?nodesPanel(nodes):tab===1?tasks.map(task).join(''):tab===2?requests.map(request).join(''):
      globalThis.workflowUsage.usageHtml(snapshot.usage,snapshot.sid);
    body.innerHTML=`<div class="dash-meta">${note('当前发布 · '+(head||'尚未登记'))}${studio}${note('更新于 '+snapshot.time)}</div>
      <div class="dash-tabs">${sections.map(([title,list],i)=>`<button data-section="${i}" aria-pressed="${tab===i}">${title} ${list.length}</button>`).join('')}
      ${nodes.some(flagged)?badge(nodes.filter(flagged).length+' 个节点待处理','attention'):''}</div>
      ${warn(warning)}${tab===0?content:`<div class="dash-scroll">${content||empty(warning?'记录不可用':tab===1?'暂无运行中或待恢复的任务':'暂无待核对或待续查的请求')}</div>`}`;
    body.querySelector('[aria-current="true"]')?.scrollIntoView?.({block:'nearest',inline:'nearest'});
  }

  async function refresh() {
    const token=++serial;
    const sid=state.session?.session_id;
    body.innerHTML=empty(sid?'正在读取项目状态…':'请先打开项目或创建大纲。');
    if(!sid) return;
    try {
      const data=await requestJson('/api/session/dashboard?session_id='+encodeURIComponent(sid));
      if(token!==serial) return;
      if(state.session?.session_id!==sid) return refresh();
      snapshot={...data,sid,time:new Date().toLocaleTimeString()};
      linkItems(snapshot.nodes);
      if(!snapshot.nodes.some(n=>n.id===selected))
        selected=(snapshot.nodes.find(flagged)??snapshot.nodes.find(n=>n.items.length)??snapshot.nodes[0]).id;
      render();
    } catch(error) {
      if(token===serial) body.textContent='无法读取状态，请刷新重试。'+error.message;
    }
  }

  body.addEventListener('input',()=>{
    if(!body.querySelector('[data-query]'))return;
    const query=body.querySelector('[data-query]').value.trim().toLowerCase();
    const issues=body.querySelector('[data-issues]').checked;
    let visible=0;
    for(const row of body.querySelectorAll('[data-slot]')) {
      const item=index.get(row.dataset.slot);
      row.hidden=issues && row.dataset.problem!=='true' ||
        ![title(item),item.revision_id,'v'+item.version].join(' ').toLowerCase().includes(query);
      if(!row.hidden) visible++;
    }
    body.querySelector('[data-none]').hidden=!!visible;
  });
  body.addEventListener('click',event=>{
    const button=event.target.closest('button');
    if(!button) return;
    if(snapshot.sid!==state.session?.session_id) return refresh();
    const {section,node,jump,open,shot,usagePage}=button.dataset;
    if(usagePage!==undefined) {
      const snap=snapshot;
      requestJson('/api/session/usage?session_id='+encodeURIComponent(snap.sid)+'&offset='+Number(usagePage))
        .then(usage=>{
          if(snap!==snapshot || tab!==3)return;
          snapshot.usage=usage;
          render();
          body.querySelector('.usage-title')?.scrollIntoView({block:'nearest'});
        }).catch(error=>{if(snap===snapshot)button.textContent=error.message;});
      return;
    }
    if(open) {
      dialog.close();
      switchView(open,{historyMode:'push',focus:true});
      if(shot && open==='seedance') workbench.pickVideoShot(shot);
      if(shot && open==='keyframe') workbench.pickKeyframeShot(shot);
      return;
    }
    if(section!==undefined) tab=Number(section);
    else if(node) selected=node;
    else if(jump) selected=index.get(jump).owner;
    else return;
    render();
    if(jump) {
      const row=Array.from(body.querySelectorAll('[data-slot]')).find(r=>r.dataset.slot===jump);
      row.focus();
    } else body.querySelector(node?'[aria-current="true"]':'[aria-pressed="true"]').focus();
  });
  function openDashboard(section) {
    tab=section;
    selected=Object.keys(views).find(id=>views[id]===state.activeView)??state.activeView;
    dialog.showModal();
    refresh();
  };
  document.getElementById('openDashboard').onclick=()=>openDashboard(0);
  document.getElementById('checkWorkflowPayments').onclick=()=>openDashboard(2);
  document.getElementById('refreshDashboard').onclick=refresh;
  document.getElementById('closeDashboard').onclick=()=>dialog.close();
})();
