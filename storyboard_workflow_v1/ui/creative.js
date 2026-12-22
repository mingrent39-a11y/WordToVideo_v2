'use strict';

function createCreativePanel({state,$,escapeHtml:h,submitOutline,showError,switchView,taskFrame}) {
  const engine='interaction_agent_node_v1';
  const enabled=()=>state.session?.outline_engine===engine ||
    (!!state.session && !state.session.turn_count && !state.session.source_text && !state.session.outline_engine);
  const blocked=()=>Boolean(state.busy || state.chainRunning || state.artJob || state.seedanceJob || state.workflowDisconnected);
  const node=()=>state.session?.node_state;
  const turn=()=>state.latestTurn;
  const report=()=>turn()?.script_handoff??turn()?.script_preflight;
  const button=(action,label,extra='')=>`<button type="button" data-creative="${action}" ${extra}>${h(label)}</button>`;
  const row=(label,value)=>value==null || value===''?'':`<div class="creative-row"><dt>${h(label)}</dt><dd>${h(value)}</dd></div>`;
  const list=values=>values.map(s=>`<li>${h(s)}</li>`).join('');
  const textMode={none:'无对白',locked_only:'只保留原句',allowed:'可新增对白'};
  const source=$('creativeSource'),sourceText=$('creativeSourceText');
  let style,styleRevision;
  function openReview() {
    if(taskFrame) window.top.location.assign('/workflow?session='+encodeURIComponent(state.session.session_id)+'#outline');
    else switchView('outline',{historyMode:'push',focus:true});
  }
  function setup() {
    const active=enabled();
    $('viewInteraction').classList.toggle('creative-dialogue',active);
    $('creativeTools').hidden=!active;
    source.hidden=!active;
    $('legacyNote').hidden=active;
    $('creativeScript').hidden=!active || turn()?.stage!=='confirmed';
    if (!active) {
      if(!turn()) {
        $('startCard').querySelector('h2').textContent='从英语课文开始';
        $('startCard').querySelector('p').textContent='这个项目沿用原来的大纲流程。';
        $('sourceTextInput').placeholder='粘贴英语课文…';
      }
      return;
    }
    if(styleRevision!==node()?.revision) {
      styleRevision=node()?.revision;
      style=null;
    }
    if(!turn()) return;
    $('composer').insertBefore(source,$('creativeTools'));
    const scope=$('creativeScope'), beats=node().draft.outline.story_beats;
    const previous=scope.value;
    scope.replaceChildren(new Option('整份大纲',''),...beats.map((b,i)=>new Option('仅第 '+(i+1)+' 段',b.id)));
    if(beats.some(b=>b.id===previous))scope.value=previous;
    scope.hidden=!beats.length;
  }
  function lock(locked) {
    if(!enabled())return;
    const pre=report();
    $('btnConfirmOutline').disabled=locked || !pre?.preview || (!pre.preflight_ok && !(pre.needs_style && style));
    document.querySelectorAll('[data-creative], #creativeStyle, #creativeScope, #creativeDiscuss, #creativeKind, #creativeSourceText, #creativeLines button, #creativeLinesText')
      .forEach(el=>el.disabled=locked);
    editor().readOnly=locked;
  }
  function guide() {
    const g=turn()?.guidance;
    const actions=[];
    const drafted=turn()?.phase==='drafted';
    const approved=turn()?.stage==='confirmed';
    const proposals=node()?.proposals??[];
    if(g?.kind==='choose') proposals.forEach((p,i)=>actions.push(button('choose',p.label,'data-index="'+i+'"')));
    else if(!approved) (g?.options??[]).forEach((label,i)=>actions.push(button('suggest',label,'data-index="'+i+'"')));
    if(!drafted && !approved) actions.push(button('compose','生成第一版大纲'));
    if(drafted && !approved) actions.push(button('review','审阅全稿'));
    if(approved) actions.push('<button type="button" data-view="script">前往剧本节点 →</button>');
    const question=approved?'大纲已确认，可以生成剧本。修改大纲后需要重新确认。':
      g?.question || (drafted?'可以继续调整段落，或到大纲页核对交付内容。':'');
    const panel=$('optionsPanel');
    panel.innerHTML=`<div class="creative-guide">
      ${question && !turn()?.assistant_reply?.includes(question)?`<strong>${h(question)}</strong>`:''}
      ${!approved && g?.summary?`<p>${h(g.summary)}</p>`:''}
      ${!approved && g?.why?`<p>${h(g.why)}</p>`:''}
      <div class="creative-buttons">${actions.join('')}</div></div>`;
    panel.style.display='flex';
    $('leftBody').scrollTop=$('leftBody').scrollHeight;
  }
  function briefHtml(d,g) {
    const b=d?.brief??{};
    const known=new Map((g?.known??[]).map(f=>[f.label,f.value]));
    for(const [k,v] of Object.entries({主题:b.theme,形式:b.format,创作目标:b.goal,受众:b.audience,
      时长:b.target_duration_sec?b.target_duration_sec+' 秒':null,基调:b.tone,语言:b.language,
      画风:d?.visual_style,镜头:d?.camera_feel,对白:textMode[b.dialogue_mode],对白句数:b.dialogue_count,
      每行字幕字数上限:b.max_subtitle_hanzi,旁白字数上限:b.max_narration_hanzi})) if(v!=null)known.set(k,v);
    return known.size?`<dl class="creative-facts">${[...known].map(([k,v])=>row(k,v)).join('')}</dl>`:'';
  }
  function beatHtml(d,b,i) {
    const people=[...d.characters,...d.locations,...d.props];
    const name=id=>people.find(p=>p.id===id)?.name??id;
    const lines=(b.line_ids??[]).map(id=>d.locked_dialogue.find(l=>l.id===id)).filter(Boolean);
    return `<li class="creative-beat">
      <div class="creative-meta">第 ${i+1} 段${b.duration_sec?' · '+h(b.duration_sec)+' 秒':''}
        ${button('edit','修改此段','data-index="'+i+'"')}</div>
      <p>${h(b.summary)}</p>
      <dl>${row('旁白',b.narration)}${row('字幕',b.subtitle)}
        ${row('原句',lines.map(l=>l.speaker+'　'+l.text).join('\n'))}
        ${row('出场要素',b.entity_ids?.map(name).join('、'))}
        ${row('对白安排',b.dialogue_slots?.map(l=>[name(l.speaker_id),l.language,l.text,l.after_action && '在「'+l.after_action+'」之后'].filter(Boolean).join(' · ')).join('\n'))}
        ${row('动作顺序',b.action_order?.join(' → '))}
        ${row('揭示内容',b.reveal_terms?.join('、'))}${row('揭示之前',b.reveal_after)}
        ${row('避免出现',b.forbidden_terms?.join('、'))}
      </dl></li>`;
  }
  function lockedUpdate(beat) {
    const draft=turn().draft_outline,slots=beat.dialogue_slots;
    if(draft.brief.dialogue_mode!=='locked_only' || !slots?.length || slots.length!==beat.line_ids?.length)return;
    const lines=beat.line_ids.map(id=>draft.locked_dialogue.find(line=>line.id===id));
    if(!slots.every((slot,i)=>lines[i] && lines[i].speaker===draft.characters.find(c=>c.id===slot.speaker_id)?.name))return;
    if(!slots.some((slot,i)=>slot.text!=null && slot.text!==lines[i].text))return;
    const dialogue_slots=slots.map((slot,i)=>slot.text==null?slot:{...slot,text:lines[i].text});
    return {scope_beat:beat.id,patch:{outline:{story_beats:{upsert:[{id:beat.id,dialogue_slots}]}}}};
  }
  function issueHtml(issue) {
    const beats=turn().draft_outline.story_beats;
    const i=beats.findIndex(b=>issue.startsWith(b.id+' '));
    if(i<0)return '<li>'+h(issue)+'</li>';
    const beat=beats[i],label='第 '+(i+1)+' 段';
    const canSync=issue.includes('对白安排') && lockedUpdate(beat);
    return '<li>'+label+' · '+h(issue.slice(beat.id.length+1))+' '+
      button(canSync?'syncLines':'edit',canSync?'将'+label+'对白同步为锁定原句':'修改'+label,'data-index="'+i+'"')+'</li>';
  }
  function checks(full) {
    const pre=report(),r=turn()?.readiness,review=node()?.review;
    if(!pre && !r)return '';
    const issues=(pre?.issues??r.issues).filter(s=>s!=='请先确认当前版本的大纲');
    const warnings=pre?.warnings??r.warnings;
    const sync=r.findings?.some(f=>f.code==='stale_copy');
    const currentReview=review?.revision===node().revision;
    const conflict=currentReview && !review.acknowledged && review.findings.some(f=>f.kind==='conflict');
    const options=Object.entries(pre?.styles??{}).map(([id,label])=>
      `<option value="${h(id)}" ${style===id?'selected':''}>${h(label)}</option>`).join('');
    return `<section class="creative-checks">
      ${currentReview?`<h3>全稿审阅</h3><p>${h(review.summary)}</p>
      ${review.findings.map(f=>`<p><b>${f.kind==='conflict'?'冲突':'建议'}</b>　${h(f.issue)} ${h(f.fix)}</p>`).join('')}`:''}
      ${conflict?button('ack','我已核对，保留当前表达'):''}
      <h3>${pre?.ready?'已确认 · 剧本输入 V3':pre?.preflight_ok?'交付预检通过':'定稿前需核对'}</h3>
      ${issues.length?`<ul class="creative-issues">${issues.map(issueHtml).join('')}</ul>`:''}
      ${sync?button('sync','同步标题和梗概中的旧文案'):''}
      ${pre?.preview?`<p>${pre.preview.beat_count} 段 · ${pre.preview.locked_count} 句原文 · ${pre.preview.narration_count} 段旁白 · ${pre.preview.subtitle_count} 段字幕</p>`:''}
      ${pre?.preview?.visual_style?`<p>制作画风　${h(pre.preview.visual_style.label)}</p>`:''}
      ${pre?.needs_style && full?`<label class="creative-label">制作画风<select id="creativeStyle"><option value="">请选择画风</option>${options}</select></label>`:''}
      ${warnings?.length?`<ul>${list(warnings)}</ul>`:''}
      ${state.scriptPending?'<p>旧剧本已保留。确认大纲后，将按交付内容检查是否需要重新生成。</p>':''}
    </section>`;
  }

  function preview(full=false) {
    const d=turn()?.draft_outline,g=turn()?.guidance;
    const drafted=turn()?.phase==='drafted';
    const facts=briefHtml(d,g);
    const approved=turn()?.stage==='confirmed';
    const assets=['characters','locations','props'].map((k,i)=>d?.[k]?.length?
      `<h3>${['角色','地点','道具'][i]}</h3><ul>${list(d[k].map(a=>a.name+
        (a.visibility==='mentioned_only'?'（仅提及）':'')+(a.description?'　'+a.description:'')))}</ul>`:'').join('');
    const sources=node()?.sources??[];
    const material=sources.length?`<details><summary>已保存的材料 · ${sources.length}</summary>
      ${sources.map((s,i)=>`<p><strong>${h(s.name)}</strong> · ${s.kind==='dialogue'?'锁定台词':'参考材料'}</p><p>${h(s.text)}</p>
        ${s.kind==='dialogue'?button('lines','修订或解锁台词','data-index="'+i+'"'):''}`).join('')}</details>`:'';
    const body=drafted?`<h2>${h(d.title||'创作大纲')}</h2><p>${h(d.logline)}</p>
      ${facts}<h3>内容安排 · ${d.story_beats.length} 段</h3>
      <ol class="creative-beats">${d.story_beats.map((b,i)=>beatHtml(d,b,i)).join('')}</ol>
      ${assets}${['constraints','open_questions','suggestions'].map((k,i)=>d[k]?.length?
        `<h3>${['创作限制','待确认','建议'][i]}</h3><ul>${list(d[k].map(a=>a.text))}</ul>`:'').join('')}
      ${material}${checks(full)}`:
      `<h2>创作需求</h2>${facts || '<p>把想法发给我，我们先聊清楚想拍什么、给谁看、希望观众记住什么。</p>'}
      ${material}${g?.missing?.length?`<h3>还可以聊聊</h3><p>${g.missing.map(m=>h(m.label)).join(' · ')}</p>`:''}
      <p class="creative-hint">${g?.confirm?'需求已经整理好。确认起草后，仍可逐段调整。':'准备好后，可以直接说「生成第一版大纲」。'}</p>`;
    return `<div class="creative-paper">
      <div class="creative-meta">${drafted?'大纲 v'+h(node().revision):'需求梳理'}
      ${full?'':drafted?'<button class="btn-primary" type="button" data-view="outline">'+(approved?'查看定稿':'审阅大纲')+' →</button>':''}</div>
      ${body}<div class="creative-buttons">
      ${full?'<button type="button" data-view="interaction">返回对话</button>':
        drafted?'<button type="button" data-view="outline">前往大纲审阅 →</button>':''}
      ${full && drafted && !approved?button('review','审阅全稿'):''}
      ${!full && approved?'<button type="button" data-view="script">查看剧本节点 →</button>':''}
      </div></div>`;
  }
  function script(result,sceneId) {
    if(result?.script_input?.schema_version!==3)return '';
    const audit=result.fidelity_review,beats=result.outline_review?.beats??[];
    const beat=beats.find(b=>b.scene_ids.includes(sceneId));
    const index=beats.indexOf(beat);
    return `<section class="creative-audit">
      <b>${audit?.passed?'忠实度审阅通过 · '+beats.length+' 段 · '+audit.repairs.length+' 次修订':'本版剧本未经自动复核'}</b>
      ${beat?`<p>第 ${index+1} 段 · ${h(beat.start_sec)}–${h(beat.end_sec)} 秒</p>
        <p>${h(beat.summary)}</p><dl>${row('段落旁白',beat.narration)}${row('段落字幕',beat.subtitle)}</dl>`:''}
      ${result.warnings?.length?`<ul>${list(result.warnings)}</ul>`:''}</section>`;
  }
  const editor=()=>$(turn()?'userInput':'sourceTextInput');
  function unsent(){
    if(!editor().value.trim() && !sourceText.value.trim())return false;
    showError('你还有未发送的内容，请先发送或清空，再进行这项操作。');
    return true;
  }
  function changeLabel(fields,draft) {
    const labels={title:'标题',logline:'梗概',visual_style:'画风',camera_feel:'镜头',characters:'角色',
      locations:'地点',props:'道具',story_beats:'内容安排',constraints:'创作限制',open_questions:'待确认事项',
      locked_dialogue:'原句',suggestions:'创作建议',brief:'创作需求'};
    const names=fields.map(field=>{
      const [key,id]=field.split(/[.\[\]]/);
      if(key==='story_beats' && id){
        const idx=draft?.story_beats?.findIndex(b=>b.id===id);
        if(idx>=0)return '第 '+(idx+1)+' 段';
      }
      return labels[key]??key;
    });
    return [...new Set(names)].join('、');
  }
  async function post(input) {
    if(blocked() || !state.session)return;
    const number=state.session.turn_count+1;
    const result=await submitOutline({session_id:state.session.session_id,turn_number:number,
      ...(number===1 && {outline_engine:engine}),turn_input:{...input,base_turn:number-1,base_revision:node()?.revision??0}});
    if(result) {
      if(input.sources) {
        sourceText.value='';
        source.open=false;
      }
      if(input.scope_beat)$('creativeScope').value='';
      if(number===1)$('sourceTextInput').value='';
    }
    return result;
  }
  function send(text) {
    const user_text=(typeof text==='string'?text:editor().value).trim();
    const kind=$('creativeKind').value;
    const material=sourceText.value;
    const scope=$('creativeScope').value;
    if(!user_text && !material.trim())return showError('请先说说创作想法，或添加一份材料。');
    if(turn()?.phase==='drafted' && !material.trim() && !scope && !$('creativeDiscuss').checked &&
        /^确认(?:(?:大纲|最终)?定稿|大纲)[。！!]*$/.test(user_text)) {
      if(turn().stage==='ready_to_confirm' && (!report()?.needs_style || style))
        return post({approve:true,script_settings:style?{style_id:style}:{}});
      // A free-form style needs an explicit choice before this turn can be approved.
      if(editor().value.trim()===user_text)editor().value='';
      openReview();
      $('creativeStyle')?.focus();
      return;
    }
    const sources=material.trim()?[{kind,text:material,name:(kind==='dialogue'?'锁定台词':'参考材料')+' '+((node()?.sources.length??0)+1)}]:null;
    return post({...(user_text && {user_text}),...(sources && {sources}),
      ...(scope && user_text && {scope_beat:scope}),...(user_text && $('creativeDiscuss').checked && {discuss_only:true})});
  }
  function confirm() {
    if(unsent() || turn()?.stage!=='ready_to_confirm')return;
    if(report()?.needs_style && !style)return showError('请选择制作画风。');
    return post({approve:true,script_settings:style?{style_id:style}:{}});
  }
  function resume(input) {
    editor().value=input.user_text??'';
    if(input.sources?.length) {
      source.open=true;
      sourceText.value=input.sources[0].text;
      $('creativeKind').value=input.sources[0].kind;
    }
    $('creativeDiscuss').checked=!!input.discuss_only;
    $('creativeScope').value=input.scope_beat??'';
  }
  const lines=$('creativeLines'),lineText=$('creativeLinesText');
  function editLines(src) {
    if(src?.kind!=='dialogue')return;
    const currentTurn=state.session.turn_count;
    $('creativeLinesTitle').textContent='修订锁定台词 · '+src.name;
    $('creativeLinesError').textContent='';
    lineText.value=src.text;
    async function apply(unlock) {
      if(blocked())return;
      if(currentTurn!==state.session.turn_count || !node().sources.includes(src)) {
        $('creativeLinesError').textContent='大纲已更新，请重新打开原文。';
        return;
      }
      if(unlock && !window.confirm('确认解锁这份原文并移除它在各段的台词绑定？'))return;
      const result=await post({source_edit:{source_id:src.id,...(unlock?{unlock:true}:{text:lineText.value})}});
      if(result)lines.close();
      else $('creativeLinesError').textContent=$('errorBanner').textContent;
    }
    $('saveCreativeLines').onclick=()=>apply(false);
    $('unlockCreativeLines').onclick=()=>apply(true);
    $('cancelCreativeLines').onclick=()=>lines.close();
    lines.showModal();
    lineText.focus();
  }
  document.addEventListener('change',event=>{
    if(event.target.id!=='creativeStyle')return;
    style=event.target.value;
    lock(blocked());
  });
  document.addEventListener('click',event=>{
    const el=event.target.closest('[data-creative]');
    if(!el || blocked() || !enabled())return;
    const action=el.dataset.creative,i=Number(el.dataset.index);
    if(action==='edit') {
      switchView('interaction',{historyMode:'push'});
      $('creativeScope').value=node().draft.outline.story_beats[i].id;
      $('creativeDiscuss').checked=false;
      editor().focus();
      return;
    }
    if(action==='suggest' || action==='choose') {
      const value=action==='choose'?'选择第'+node().proposals[i].id.split('_').at(-1)+'个方案':turn().guidance.options[i];
      editor().value=[editor().value.trim(),value].filter(Boolean).join('，');
      editor().focus();
      return;
    }
    if(unsent())return;
    if(action==='lines')return editLines(node().sources[i]);
    if(action==='syncLines') {
      const update=lockedUpdate(turn().draft_outline.story_beats[i]);
      if(update)return post(update);
      return;
    }
    if(action==='compose') {
      $('creativeDiscuss').checked=false;
      return post({user_text:'请根据我们讨论的需求直接生成第一版完整大纲。'});
    }
    if(action==='review')return post({review:true});
    if(action==='ack')return post({acknowledge_review:node().review.turn});
    if(action==='sync')return post({sync_copies:node().revision});
  });
  return {enabled,setup,lock,preview,script,send,guide,confirm,resume,openReview,changeLabel};
}
