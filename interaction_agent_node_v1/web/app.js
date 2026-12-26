import {referencedTurn} from './history.mjs';
const $ = id=>document.getElementById(id);
const paths = {
  bubble:'M20 11.5a8.5 8.5 0 0 1-8.5 8.5 10 10 0 0 1-4.1-1L3 20.5l1.4-4.4A8.5 8.5 0 1 1 20 11.5Z M8 10h7m-7 4h4',
  chat:'M5 4h14a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H9l-6 3V6a2 2 0 0 1 2-2Z M8 11h.01M12 11h.01M16 11h.01',
  doc:'M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Z M14 2v6h6M8 12h8m-8 4h6',
  clock:'M3 11a9 9 0 1 1 2.5 7.3M3 5v6h6M12 7v5l3 2',
  plus:'M5 12h14M12 5v14', up:'M12 20V4M5 11l7-7 7 7', check:'m5 12 5 5L20 7',
  x:'m6 6 12 12M18 6 6 18', arrow:'m6 18 12-12M7 6h11v11',
  book:'M12 6Q7 3 2 5v15q5-2 10 1 5-3 10-1V5q-5-2-10 1v15',
  clapper:'M3 10h18v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2zM3 10l-1-5 18-3 1 5zM7 4l4 4m2-5 4 4',
  bulb:'M9 17a8 8 0 0 0-2-4 7 7 0 1 1 10 0 8 8 0 0 0-2 4zM9 21h6M12 17v-5m-2-2 2 2 2-2',
  box:'m12 2 9 5v10l-9 5-9-5V7Zm0 20V12l9-5M3 7l9 5M7.5 4.5l9 5',
  download:'M12 3v12m-5-5 5 5 5-5M4 15v4a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-4',
  clip:'m20 12-8.6 8.5a6 6 0 0 1-8.5-8.5L13 2a4 4 0 0 1 5.7 5.7l-10 10a2 2 0 1 1-2.8-2.8L15 6',
  cloud:'M19 18a5 5 0 0 0 0-10A7 7 0 0 0 5.5 9 4.5 4.5 0 0 0 6 18h1m2-3 3 3 5-6',
  people:'M15 21v-2a5 5 0 0 0-5-5H7a5 5 0 0 0-5 5v2m10-14a3.5 3.5 0 1 1-7 0 3.5 3.5 0 0 1 7 0Zm4-3a3.5 3.5 0 0 1 0 7m1 3q5 1 5 6',
  list:'M8 5h13M8 12h13M8 19h13M3 5h.4M3 12h.4M3 19h.4',
  timer:'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0ZM12 7v5l4 2',
  brush:'M9 13 19 3a2 2 0 0 1 3 3L12 16zM9 13q-5-1-5 4l-2 4q11 1 10-5',
  summary:'M4 5h16M4 10h11M4 15h16M4 20h9',
  edit:'m14 6 4 4m-15 11 5-1L21 7q2-2-1-4t-4 0L4 16Z',
  pin:'M19 10q0 5-7 12-7-7-7-12a7 7 0 1 1 14 0Zm-5 0a2 2 0 1 1-4 0 2 2 0 0 1 4 0'
};
function icon(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg','svg');
  svg.setAttribute('viewBox','0 0 24 24');
  svg.setAttribute('aria-hidden','true');
  const path = document.createElementNS(svg.namespaceURI,'path');
  path.setAttribute('d',paths[name]);
  svg.append(path);
  return svg;
}
for (const el of document.querySelectorAll('[data-icon]')) el.prepend(icon(el.dataset.icon));
function node(tag,cls='',value='') {
  const el = document.createElement(tag);
  if (cls) el.className = cls;
  if (value) el.textContent = value;
  return el;
}
function button(label,action,cls='',glyph) {
  const el = node('button',cls,label);
  el.type = 'button';
  if (glyph) el.prepend(icon(glyph));
  el.onclick = action;
  return el;
}
function choice(title,desc,action) {
  const el = button(title,action,'choice');
  el.append(node('small','',desc));
  return el;
}
let state, model, busy = false, preview, scope, discuss = false, pending = [], notice, timer, configError;
let waitingSince,elapsedTimer;
const route = ()=>'/api/sessions/'+state.session_id;
async function api(path,data) {
  const res = await fetch(path,data === undefined ? {} : {
    method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(data)
  });
  const obj = await res.json();
  if (!res.ok) throw Object.assign(Error(obj.error),{status:res.status});
  return obj;
}
function toast(text) {
  clearTimeout(notice);
  $('toast').textContent = text;
  $('toast').hidden = false;
  notice = setTimeout(()=>$('toast').hidden=true,3200);
}
function error(e) {
  $('error').hidden = !e;
  if (!e) return;
  const x = button('',()=>error(null),'icon','x');
  x.title = '关闭提示';
  $('error').replaceChildren(node('span','',e.message || e),x);
  showDraft(false);
}
function openDialog(title,...contents) {
  $('dialogTitle').textContent = title;
  $('dialogBody').replaceChildren(...contents);
  if (!$('dialog').open) $('dialog').showModal();
}
function close() { $('dialog').close(); }
$('close').onclick = close;
$('dialog').onclick = e=>{ if (e.target === $('dialog')) {
  const r = e.target.getBoundingClientRect();
  if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) close();
}};
function showDraft(yes) {
  $('workspace').classList.toggle('reading',yes);
  $('tabChat').setAttribute('aria-pressed',!yes);
  $('tabDraft').setAttribute('aria-pressed',yes);
  if (!yes && state) resize();
}
$('tabChat').onclick = ()=>showDraft(false);
$('tabDraft').onclick = ()=>showDraft(true);

const draftMessage='请根据我们聊过的要求直接生成第一版大纲。未定的创作细节可以由你建议，请保留已确定的要求。';
const planning=()=>!preview && (state?.phase==='exploring' || state?.phase==='confirming');
const pauseHint='已开启「仅讨论」，可以继续补充想法。想起稿时，请先关闭「仅讨论」。';
function briefView(cover,sheet,block,lines) {
  const {known,extra=[]}=state.memory;
  const ready=state.phase==='confirming' && !discuss;
  const topic=known.find(k=>k.field==='theme') || known.find(k=>k.field==='product');
  cover.append(node('div','status',ready?'待你确认需求':'沟通需求中'),
    node('h2','',topic?.value || '从一个想法开始'));
  const section=block('已了解的需求','pin');
  const list=node('dl','brief-facts');
  for (const fact of [...known,...extra]) {
    list.append(node('dt','',fact.label),node('dd','',fact.value));
  }
  if (list.childElementCount) section.append(list);
  else section.append(node('p','empty','说说想拍什么、给谁看，或发来一份参考材料。聊到的要求会陆续记在这里。'));
  if (lines.length) {
    const locked=block('锁定台词','chat');
    locked.firstChild.append(node('span','grow'),button('管理台词',manageDialogue,'inline-link'));
    for (const line of lines) locked.append(node('blockquote','',line.speaker+'　'+line.text));
  }
  const g=state.guidance;
  if (g?.question && !g.confirm && !(discuss && g.kind==='draft')) {
    const next=block(g.kind==='ask'?'接下来聊聊'+g.label:g.label,'bubble');
    next.append(node('p','',g.question));
    if (g.why) next.append(node('p','brief-note',g.why));
  }
  const end=block(ready?'准备好起稿了':'什么时候生成大纲？','doc');
  end.append(node('p','',discuss?pauseHint:ready?'确认这些要求后，回复「可以」就能起稿。有想改的地方也可以继续说。':
    '我会先和你聊清楚方向，等你确认后再写。想先看一版，随时可以说「直接生成大纲」。'));
  $('preview').hidden=true;
  $('saved').replaceChildren(icon('cloud'),state.turn_number?'需求已保存到本地':'自动保存到本地');
  $('rev').textContent='';
}

function draftView() {
  if (!state) return;
  const doc = preview || {...state.draft,revision:state.revision,...state.readiness};
  const {outline:o,brief:b,stage,revision,locked_dialogue:lines} = doc;
  const label=planning()?'创作需求':'实时大纲';
  $('paperLabel').textContent=label;
  $('tabDraft').textContent=label;
  const cover = node('div','cover');
  const sheet = node('div','sheet');
  $('paper').replaceChildren(cover,sheet);
  if (planning()) return briefView(cover,sheet,block,lines);
  const status = {draft:'草稿',review:'待确认',approved:'已确认'}[stage];
  cover.append(node('div','status '+(stage==='approved'?'approved':''),status),
    node('h2','',o.title || b.theme || '未命名作品'));
  $('rev').textContent = revision ? 'v'+revision : '';
  const meta = node('div','metadata');
  sheet.append(meta);
  function info(glyph,label,value) {
    const el = node('span');
    el.append(icon(glyph),label,node('b',value?'':'empty',value || '待定'));
    meta.append(el);
  }
  info('clapper','类型',b.format);
  info('timer','时长',b.target_duration_sec ? b.target_duration_sec+' 秒' : null);
  info('brush','风格',o.visual_style || b.tone);
  if (revision) auditView(sheet,doc);
  function block(label,glyph) {
    const el = node('section','block');
    const title = node('h3','row-title',label);
    title.prepend(icon(glyph));
    el.append(title);
    sheet.append(el);
    return el;
  }
  const summary = block('内容梗概','summary');
  summary.append(node('p',o.logline?'':'empty',o.logline || '根据对话提炼主题与核心内容'));
  const attrs = [
    ['主题',b.theme],['创作目标',b.goal],['受众',b.audience],['语言',b.language],
    ['对白',({none:'无对白',allowed:'可创作对白',locked_only:'只保留原句'})[b.dialogue_mode]],
    ['全片对白',b.dialogue_count!=null?b.dialogue_count+' 句':''],
    ['基调',o.visual_style && b.tone],['镜头气质',o.camera_feel],
    ['字幕',b.max_subtitle_hanzi===0?'不使用字幕':b.max_subtitle_hanzi?'每行最多 '+b.max_subtitle_hanzi+' 个汉字':''],
    ['旁白',b.max_narration_hanzi===0?'不使用旁白':b.max_narration_hanzi?'总计最多 '+b.max_narration_hanzi+' 个汉字':'']
  ].filter(([,v])=>v);
  if (attrs.length) {
    const section = block('创作设定','clapper');
    for (const [k,v] of attrs) section.append(node('p','',k+'　'+v));
  }
  const entities = [...o.characters,...o.locations,...o.props];
  if (!revision || entities.length || !o.story_beats.length) {
    const section = block(o.props.length?'角色、场景与道具':'角色与场景','people');
    if (!entities.length) section.append(node('p','empty','随创作逐步补充角色和场景设定'));
    for (const rows of [o.characters,o.locations,o.props]) {
      for (const item of rows) {
        const line = node('p');
        line.append(node('strong','',item.name),item.visibility==='mentioned_only'?'（仅提及）':'',item.description?'　'+item.description:'');
        section.append(line);
      }
    }
  }
  const beats = block('段落结构','list');
  if (lines.length && !preview) {
    const manage=button('管理台词',manageDialogue,'inline-link','edit');
    manage.disabled=busy;
    beats.firstChild.append(node('span','grow'),manage);
  }
  if (o.story_beats.length) summary.after(beats);
  if (!o.story_beats.length) {
    const empty = node('div','empty-beats');
    for (const label of ['开场','展开','收尾']) empty.append(node('div','',label));
    beats.append(empty);
  }
  const used = new Set();
  function quote(parent,line) {
    used.add(line.id);
    parent.append(node('blockquote','',line.speaker+'　'+line.text));
  }
  for (const [i,beat] of o.story_beats.entries()) {
    const el = node('div','beat');
    el.dataset.beat = beat.id;
    const desc = node('div');
    const metric=doc.metrics?.segments?.[i];
    if (beat.duration_sec && metric?.start_sec!=null)
      desc.append(node('span','beat-time',metric.start_sec+'–'+metric.end_sec+' 秒'));
    desc.append(beat.summary);
    for (const [field,label] of [['subtitle','字幕'],['narration','旁白']]) {
      if (!beat[field]) continue;
      const line=node('p','copy-line');
      const length=metric?.[field+'_hanzi'];
      line.append(node('span','',label+(length?' · '+length+' 汉字':'')),node('span','',beat[field]));
      desc.append(line);
    }
    showBeatRules(desc,beat,o.characters);
    el.append(node('span','num',String(i+1).padStart(2,'0')),desc);
    for (const id of beat.line_ids || []) quote(desc,lines.find(l=>l.id===id));
    if (!preview && model) {
      const edit = button('',()=>{
        scope = beat.id;
        setDiscussion(false);
        showDraft(false);
        controls();
        $('text').focus();
      },'icon','edit');
      edit.disabled = busy || !!pending.length;
      edit.title = '只修改第 '+(i+1)+' 段';
      edit.setAttribute('aria-label',edit.title);
      el.append(edit);
    }
    if (preview && state.draft.outline.story_beats.some(b=>b.id===beat.id)) {
      const restore=button('恢复此段',()=>submit({restore:{revision,beat_id:beat.id}}),'inline-link');
      restore.title='从 v'+revision+' 恢复第 '+(i+1)+' 段';
      restore.setAttribute('aria-label',restore.title);
      el.append(restore);
    }
    beats.append(el);
  }
  if (used.size < lines.length) {
    const el = block('未安排的锁定台词','chat');
    for (const line of lines) if (!used.has(line.id)) quote(el,line);
  }
  for (const [title,list,glyph] of [['创作限制',o.constraints,'pin'],['暂定建议',o.suggestions,'bulb'],['待解决',o.open_questions,'chat']]) {
    if (list.length) {
      const el = block(title,glyph);
      for (const row of list) el.append(node('p','','· '+row.text));
    }
  }
  $('preview').hidden = !preview;
  if (preview) {
    $('preview').replaceChildren('预览 v'+revision,node('span','grow'),
      button('返回当前稿',()=>{preview=null;draftView();controls();}),
      button('恢复此版',()=>submit({restore:{revision}}),'primary'));
  }
  $('saved').replaceChildren(icon('cloud'),state.script_handoff?.ready && !preview?'剧本输入已就绪':state.turn_number?'已保存到本地':'自动保存到本地');
  $('handoff').replaceChildren(icon('box'),stage==='approved'?'剧本输入 V3':'检查交付');
  $('handoff').classList.toggle('primary',stage==='approved');
  $('handoff').classList.toggle('outline',stage!=='approved');
  $('approve').replaceChildren(icon('check'),stage === 'approved' ? '已确认' : '确认大纲');
  $('approve').title = state.readiness.issues.join('，');
}
function response(text,thinking=false) {
  const row = node('div','response');
  const img = node('img');
  img.src='/mark.svg';
  img.alt='灵稿';
  const answer = node('div',thinking?'answer thinking':'answer');
  // Formatting uses text nodes only. Do not turn model text into HTML.
  for (const [i,line] of text.split('\n').entries()) {
    if (i) answer.append('\n');
    const heading=/^#{1,6}\s+/.test(line);
    const value=line.replace(/^#{1,6}\s+/,'').replace(/^\s*[-*]\s+/,'• ');
    if (heading) answer.append(node('strong','',value.replaceAll('**','')));
    else for (const [j,part] of value.split('**').entries()) answer.append(j%2?node('strong','',part):part);
  }
  row.append(img,answer);
  $('messages').append(row);
  return answer;
}
function scrollEnd() { $('chatScroll').scrollTop = $('chatScroll').scrollHeight; }
// A hint only prepares a reply. Keep unsent edits, discussion mode and scope.
function insertReply(text) {
  const input=$('text');
  if (busy || preview || scope || !model) return;
  const next=input.value.trim() ? input.value.trimEnd()+'\n'+text : text;
  if (next.length>input.maxLength) return toast('内容太长，请先精简输入框中的内容。');
  input.value=next;
  resize();
  input.focus();
  input.setSelectionRange(next.length,next.length);
}

function showCurrentDraft() {
  showDraft(true);
  const audit=$('paper').querySelector('.audit');
  if (audit && state.readiness.issues.length) {
    audit.open=true;
    audit.scrollIntoView({block:'nearest'});
  } else $('paperScroll').scrollTop=0;
}

function guideView(answer,g) {
  if (discuss && planning() && g.kind==='draft')
    g={...g,label:'已记录需求',question:pauseHint,why:''};
  const card=node('section','guide '+g.kind);
  card.setAttribute('aria-label','创作引导');
  const head=node('div','guide-head');
  head.append(node('strong','',g.kind==='ask'?'建议补充 · '+g.label:g.label));
  const rest=g.missing.filter(v=>v.field!==g.field).map(v=>v.label);
  if (rest.length) head.append(node('span','','稍后可补充　'+rest.join('、')));
  if (g.remaining) head.append(node('span','','另有 '+g.remaining+' 项待处理'));
  card.append(head);
  if (g.summary) card.append(node('p','guide-recap',g.summary));
  if (g.question && !answer.textContent.includes(g.question)) card.append(node('p','guide-question',g.question));
  if (g.why) card.append(node('p','guide-why',g.why));
  const actions=node('div','guide-actions');
  const offer=(label,text=label,cls='')=>{
    if (!model) return;
    const b=button(label,()=>insertReply(text),cls);
    b.title='填入对话框，编辑后发送';
    actions.append(b);
  };
  for (const option of g.options) offer(option);
  if (g.kind==='ask') {
    if (g.field==='material') actions.append(button('添加材料',()=>$('attach').click()));
    offer('暂时跳过','这个先跳过。','later');
    if (planning() && g.known.some(v=>['product','theme','material','direction'].includes(v.field)))
      offer('直接生成大纲',draftMessage,'draft-now later');
  }
  if (g.kind==='draft') {
    if (g.command==='summarize') offer('补齐梗概','请根据已有段落补齐梗概，其他内容保持原样。','draft-now');
    else offer('生成大纲',draftMessage,'draft-now');
    offer('再聊聊方向','我们先聊聊，你推荐怎样展开？');
  }
  if (g.kind==='resolve') {
    if (g.command==='attach') actions.append(button('添加材料',()=>$('attach').click()));
    if (g.command==='lines' && state.draft.locked_dialogue.length) actions.append(button('管理台词',manageDialogue));
    if (g.command==='fix') offer('帮我调整','请只解决检查发现的冲突，其他内容保持原样。若需要我取舍，先问我。','draft-now');
    if (g.command==='review' || g.remaining) actions.append(button('查看检查结果',showCurrentDraft));
  }
  if (g.kind==='review') actions.append(button('查看当前大纲',showCurrentDraft));
  if (g.kind==='approved' || g.kind==='delivered') actions.append(button(state.script_handoff?.ready?'查看剧本输入包':'检查剧本交付',()=>handoffDialog()));
  if (actions.childElementCount) card.append(actions);
  if (!g.confirm && g.known.length && ['ask','choose','draft','source'].includes(g.kind)) {
    const supplied=g.known.filter(v=>v.source!=='draft');
    const drafts=g.known.filter(v=>v.source==='draft');
    const values=rows=>rows.map(v=>v.label+' · '+v.value);
    const known=button('',memoryDialog,'guide-known','pin');
    known.title=[...values(supplied),...values(drafts).map(v=>'草稿设定 · '+v),'查看项目记忆'].join('\n');
    const brief=supplied.length?'已了解　'+values(supplied).slice(-3).join('　'):'草稿设定　'+values(drafts).slice(0,2).join('　');
    const count=supplied.length && drafts.length?'草稿设定 '+drafts.length+' 项':g.known.length+' 项';
    known.append(node('span','',brief),node('small','',count));
    card.append(known);
  }
  answer.append(card);
}
function chatView(waiting) {
  clearInterval(elapsedTimer);
  if (!waiting) waitingSince=null;
  $('welcome').hidden = !!(state.messages.length || waiting);
  $('messages').replaceChildren();
  $('round').textContent = state.turn_number ? '·  '+state.turn_number+' 轮' : '';
  for (const msg of state.messages) {
    const me = node('div','me',msg.user);
    me.dataset.turn=msg.turn;
    for (const src of state.sources.filter(src=>src.turn === msg.turn)) {
      me.append(node('div','small',(src.kind === 'dialogue' ? '锁定台词 · ':'参考材料 · ')+src.name));
    }
    $('messages').append(me);
    const answer = response(msg.reply);
    if (msg.changed.length) {
      const label = node('span','change','v'+msg.revision+' · '+changeLabel(msg.changed,msg.revision));
      label.prepend(icon('check'));
      answer.append(label);
    }
    if (msg===state.messages.at(-1) && !waiting && state.guidance) guideView(answer,state.guidance);
    else if (msg.follow_up?.question && !msg.reply.includes(msg.follow_up.question))
      answer.append(node('p','past-question',msg.follow_up.question));
  }
  if (waiting) {
    if (waiting.user_text) $('messages').append(node('div','me',waiting.user_text));
    waitingSince??=Date.now();
    const answer=response(waiting.review?'正在核对当前大纲和创作要求…':waiting.user_text ? '正在构思…' : '正在处理…',true);
    const duration=node('span','small');
    answer.append(duration);
    elapsedTimer=setInterval(()=>{
      const seconds=Math.floor((Date.now()-waitingSince)/1000);
      if (seconds>=3) duration.textContent='　'+seconds+' 秒';
    },1000);
  } else if (model) {
    for (const p of state.proposals) {
      const index = p.id.split('_')[1];
      const el = choice(index+'. '+p.label,p.description,()=>insertReply('选第'+index+'个。'));
      el.className='proposal';
      $('messages').append(el);
    }
  }
  scrollEnd();
}
function controls() {
  const frozen = busy || !state;
  const blocked = frozen || !!preview;
  const gathering=planning();
  for (const name of ['review','handoff','approve','export']) $(name).hidden=gathering;
  $('versions').hidden=gathering && !state?.revision;
  $('draftRequest').hidden=!gathering || discuss || !model || !state?.turn_number;
  $('draftRequest').disabled=blocked;
  for (const btn of document.querySelectorAll('#paper .inline-link')) btn.disabled=blocked;
  for (const name of ['create','sessions','example','versions','export']) $(name).disabled = frozen;
  $('versions').disabled = frozen || !state.revision;
  $('export').disabled = blocked || !state.revision;
  $('approve').disabled = blocked || !state.readiness.can_approve;
  $('review').disabled = blocked || !model || !state.draft.outline.story_beats.length;
  $('handoff').disabled = blocked || !state.revision;
  $('memory').disabled = blocked || !state.turn_number;
  $('send').disabled = blocked || (!$('text').value.trim() && !pending.length) || (!model && !!$('text').value.trim());
  $('text').disabled = blocked;
  $('text').placeholder = preview ? '请先返回当前稿' : scope ? '你想怎样调整这一段？' : discuss ? '只讨论想法，暂不修改大纲…' :
    gathering ? (state.phase==='confirming'?'回复「可以」开始写，也可以继续补充…':'先聊聊你的想法，或说「直接生成大纲」…') : '说说你的创作想法，或提出修改意见…';
  $('attach').disabled = blocked || !!scope;
  $('discuss').disabled = blocked || !!scope;
  $('discuss').setAttribute('aria-pressed',discuss);
  for (const btn of document.querySelectorAll('.guide button,.proposal')) btn.disabled = blocked || !!scope;
  for (const btn of document.querySelectorAll('.guide .draft-now')) btn.hidden = discuss;
  for (const btn of document.querySelectorAll('.beat button')) btn.disabled = frozen || !!pending.length;
  $('chips').replaceChildren();
  function chip(label,remove) {
    const el=button('',()=>{remove();controls();},'','x');
    el.append(node('span','',label));
    el.disabled=blocked;
    el.title='移除 '+label;
    $('chips').append(el);
  }
  if (scope) chip('仅修改第 '+(state.draft.outline.story_beats.findIndex(b=>b.id===scope)+1)+' 段',()=>scope=null);
  pending.forEach((f,i)=>chip((f.kind==='dialogue'?'锁定 · ':'')+f.name,()=>pending.splice(i,1)));
}
function resize() {
  $('text').style.height='auto';
  if ($('text').scrollHeight) $('text').style.height=$('text').scrollHeight+'px';
  controls();
}
function display(next,reset=false) {
  state=next;
  busy=!!state.busy;
  preview=null;
  if (reset) {
    scope=null;pending=[];
    discuss=sessionStorage.getItem('lingao.discuss.'+state.session_id)==='yes';
    $('text').value='';
    $('paperScroll').scrollTop=0;
  }
  localStorage.setItem('lingao.session',state.session_id);
  clearTimeout(timer);
  if (busy) timer=setTimeout(resume,1300);
  chatView(busy);
  draftView();
  resize();
}
async function resume() {
  try { display(await api(route())); }
  catch (e) { error(e);busy=false;chatView();controls(); }
}
async function submit(input) {
  if (busy || !state) return;
  const fromComposer = !!(input.user_text || input.sources);
  const before = state.revision;
  error(null);
  busy=true;
  preview=null;
  draftView();
  controls();
  chatView(input);
  try {
    const next=await api(route()+'/turn',{...input,base_turn:state.turn_number,base_revision:before});
    if (fromComposer) {
      $('text').value='';
      pending=[];
    }
    scope=null;
    display(next);
    const answer=$('messages').querySelector('.response:last-of-type');
    if (answer && answer.getBoundingClientRect().top<$('chatScroll').getBoundingClientRect().top)
      answer.scrollIntoView({block:'start'});
    if (next.revision !== before) {
      const fields = next.messages.at(-1).changed;
      const changedBeat = [...document.querySelectorAll('.beat')].find(el=>fields.includes('story_beats['+el.dataset.beat+']'));
      if (changedBeat && fields.length===1) changedBeat.scrollIntoView({block:'nearest'});
      else $('paperScroll').scrollTop=0;
      if (matchMedia('(max-width:800px)').matches) toast('大纲已更新 · v'+next.revision);
    }
    if (input.review) showDraft(false);
    if (['approve','script_handoff'].includes(next.messages.at(-1)?.action)) await handoffDialog();
  } catch (e) {
    busy=false;
    if (e.status===409) await resume();
    else { chatView();draftView();controls(); }
    error(e);
  }
  if (fromComposer && !busy && !$('dialog').open && !matchMedia('(max-width:800px)').matches) $('text').focus();
}
async function switchSession(id,example=false) {
  if (busy) return;
  close();error(null);
  busy=true;
  controls();
  try {
    const next = await api('/api/sessions'+(id?'/'+id:''),id?undefined:{example});
    showDraft(false);
    display(next,true);
    if (example) toast(model ? '已打开离线示例，后续发送会使用当前模型' : '已打开离线示例');
    if (!model) error(configError || '未配置模型，请先打开示例');
  } catch(e) { busy=false;controls();error(e); }
}
function change(id,example=false) {
  if (state && id === state.session_id) return close();
  if (pending.length || $('text').value.trim()) {
    return openDialog('切换对话',node('p','','还有未发送的内容，切换后会丢弃。'),
      button('丢弃并切换',()=>switchSession(id,example),'primary'));
  }
  switchSession(id,example);
}
$('create').onclick = ()=>change(null);
$('example').onclick = ()=>openDialog('选择离线示例',
  choice('铅笔上的星星','课堂短片 · 锁定三句原文，体验审稿、确认和交付预览',()=>change(null,'classroom')),
  choice('那盏旧台灯','无对白短片 · 体验多轮构思、局部修改和版本恢复',()=>change(null,true)));
$('sessions').onclick = async ()=>{
  try {
    const {sessions}=await api('/api/sessions');
    openDialog('历史对话',...sessions.map(s=>{
      const el=choice(s.title,s.turns+' 轮 · '+new Date(s.updated).toLocaleString('zh-CN'),()=>change(s.id));
      if (s.id===state.session_id) el.classList.add('current');
      return el;
    }));
  } catch (e) {error(e);}
};
$('versions').onclick = ()=>{
  openDialog('版本历史',...[...state.versions].reverse().map(v=>{
    const current=v.revision===state.revision;
    const el=choice('v'+v.revision+' · 第 '+v.turn+' 轮'+(current?' · 当前稿':''),
      changeLabel(v.changed,v.revision)+' · '+state.messages[v.turn-1].user.slice(0,96),async()=>{
        try {
          preview=current ? null : await api(route()+'/version/'+v.revision);
          close();draftView();controls();$('paperScroll').scrollTop=0;
        } catch(e) {close();error(e);}
      });
    if (current) el.classList.add('current');
    return el;
  }));
};
$('export').onclick = ()=>{
  openDialog('导出大纲 · v'+state.revision,...[
    ['md','Markdown 文档','适合阅读与继续编辑'],['json','JSON 数据','包含创作设定、段落和锁定原句']
  ].map(([ext,label,desc])=>{
    const a=node('a','choice',label);
    a.href=route()+'/export.'+ext;
    a.download='outline-v'+state.revision+'.'+ext;
    a.append(node('small','',desc));
    a.onclick=()=>setTimeout(close,100);
    return a;
  }));
  if (state.script_handoff?.ready) $('dialogBody').prepend(scriptLink(state.script_handoff));
  else if (state.script_handoff) $('dialogBody').append(choice('检查剧本输入 V3',state.script_handoff.issues.join('；'),()=>handoffDialog()));
  if (state.delivery) $('dialogBody').append(deliveryLink());
};
$('attach').onclick = ()=>{
  const kind=node('select');
  kind.setAttribute('aria-label','材料类型');
  kind.add(new Option('参考材料 · 可以改编','reference'));
  kind.add(new Option('锁定台词 · 逐字保留','dialogue'));
  const area=node('textarea');
  area.rows=6;
  area.maxLength=200000;
  area.placeholder='粘贴参考文本，或选择本地文本文件';
  const file=node('input');
  file.type='file';
  file.accept='.txt,.md,text/plain,text/markdown';
  const warning=node('p','warning');
  file.onchange=async()=>{
    const f=file.files[0];
    if (!f) return;
    try {
      if (f.size>800000) throw Error('文本太长，请拆分后再添加');
      area.value=await f.text();
      warning.textContent='';
    } catch(e) {warning.textContent=e.message;file.value='';}
  };
  kind.onchange=()=>area.placeholder=kind.value==='dialogue'?'每行一人。例如\n小林: 我回来了。\n小雨: 欢迎回家。':'粘贴参考文本，或选择本地文本文件';
  const add=button('添加到对话',()=>{
    if (!area.value.trim() || area.value.length>200000) return warning.textContent='请输入 1 至 200000 个字符的正文';
    if (pending.length>=10) return warning.textContent='每轮最多添加 10 份材料';
    pending.push({kind:kind.value,text:area.value,name:file.files[0]?.name || '材料 '+(state.sources.length+pending.length+1)});
    close();controls();$('text').focus();
  },'primary');
  openDialog('添加材料',kind,area,file,node('p','','发送后材料将保存在此对话中，供模型参考。锁定台词请每行填写“说话人: 台词”。'),warning,add);
};
function setDiscussion(value) {
  discuss=value;
  const key='lingao.discuss.'+state.session_id;
  if (value) sessionStorage.setItem(key,'yes');
  else sessionStorage.removeItem(key);
}
$('discuss').onclick = ()=>{
  setDiscussion(!discuss);
  if (planning()) { chatView();draftView(); }
  controls();$('text').focus();
};
$('approve').onclick = ()=>state.script_preflight?.available?handoffDialog():submit({approve:true});
$('draftRequest').onclick = ()=>{showDraft(false);insertReply(draftMessage);};
$('text').oninput = resize;
$('text').onkeydown = e=>{
  if (e.key==='Enter' && !e.shiftKey && !e.isComposing && e.keyCode!==229) {
    e.preventDefault();
    if (!$('send').disabled) $('composer').requestSubmit();
  }
};
$('composer').onsubmit = e=>{
  e.preventDefault();
  if ($('send').disabled) return;
  const text=$('text').value.trim();
  submit({...(text?{user_text:text}:{}),...(pending.length?{sources:pending}:{}),
    ...(scope?{scope_beat:scope}:{}),...(discuss && text?{discuss_only:true}:{})});
};
for (const idea of document.querySelectorAll('.ideas button')) {
  idea.append(icon('arrow'));
  idea.onclick = ()=>{
      $('text').value=idea.textContent;
    resize();$('text').focus();
  };
}
async function boot() {
  controls();
  try {
    const data=await api('/api/sessions');
    model=data.model;
    configError=data.configError;
    $('model').textContent=model || '未配置模型';
    $('model').title=model?'已配置文本模型，发送对话时调用':'可打开离线示例';
    $('model').classList.toggle('offline',!model);
    const last=localStorage.getItem('lingao.session');
    const id=data.sessions.find(s=>s.id===last)?.id || data.sessions[0]?.id;
    await switchSession(id);
  } catch(e) {error('本地服务暂时不可用，请刷新页面重试');}
}

const fieldNames={theme:'主题',goal:'目标',audience:'受众',format:'形式',tone:'基调',language:'语言',
  target_duration_sec:'时长',dialogue_mode:'对白方式',dialogue_count:'对白总数',max_subtitle_hanzi:'字幕字数',max_narration_hanzi:'旁白字数',
  title:'片名',logline:'梗概',visual_style:'画风',camera_feel:'镜头气质',story_beats:'段落',characters:'人物',
  locations:'地点',props:'道具',constraints:'创作限制',open_questions:'待解决事项',suggestions:'建议',locked_dialogue:'锁定台词'};
function fieldName(field) {
  const id=field.match(/^story_beats\[([\w]+)\]/)?.[1];
  const index=id?state.draft.outline.story_beats.findIndex(b=>b.id===id):-1;
  if (index>=0) return '第 '+(index+1)+' 段';
  const key=field.replace(/^brief\./,'').split(/[.[]/)[0];
  return (fieldNames[key]??key)+(field.endsWith('.order')?'顺序':'');
}
function changeLabel(fields,revision) {
  const labels=[...new Set(fields.map(f=>fieldName(revision===state.revision?f:f.replace(/^story_beats\[.*\]$/,'story_beats'))))];
  return labels.length>4 ? '已更新'+labels.slice(0,3).join('、')+'等 '+labels.length+' 项':'已更新'+labels.join('、');
}

function suggest(text) {
  if (busy) return;
  close();
  showDraft(false);
  if ($('text').value.trim()) $('text').value+='\n';
  $('text').value+=text;
  setDiscussion(false);
  scope=null;
  resize();
  $('text').focus();
}

function auditView(sheet,doc) {
  const {issues=[],warnings=[],metrics,review}=doc;
  const panel=node('details','audit'+(issues.length?' needs-work':''));
  const heading=node('summary');
  const fragments=[];
  if (metrics?.total_sec) fragments.push('合计 '+metrics.total_sec+' 秒');
  if (metrics?.subtitle_hanzi) fragments.push('字幕 '+metrics.subtitle_hanzi+' 字');
  if (metrics?.narration_hanzi) fragments.push('旁白 '+metrics.narration_hanzi+' 字');
  const status=issues.length?issues.length+' 项待解决':warnings.length?warnings.length+' 条核对建议':'基础检查通过';
  heading.append(node('strong','',status),node('span','',fragments.join(' · ')));
  panel.append(heading);
  panel.open=issues.length>0;
  if (issues.length) for (const v of issues) panel.append(node('p','issue','• '+v));
  if (!preview && !busy && doc.findings?.some(f=>f.code==='stale_copy' && f.paths.some(p=>['title','logline'].includes(p)))) {
    panel.append(button('同步标题与梗概中的旧文案',()=>submit({sync_copies:doc.revision}),'inline-link','edit'));
  }
  if (!preview && !issues.length && state.script_preflight?.available && !state.script_preflight.preflight_ok) {
    const pre=state.script_preflight;
    panel.open=true;
    for (const issue of pre.issues.filter(i=>!i.startsWith('请先确认'))) panel.append(node('p','issue','交付预检 · '+issue));
    if (!busy) panel.append(button(pre.needs_style?'选择制作画风':'查看交付预检',()=>handoffDialog(),'inline-link','box'));
  }
  if (warnings.length) for (const v of warnings) panel.append(node('p','','• '+v));
  if (metrics?.subtitle_hanzi || metrics?.narration_hanzi) panel.append(node('p','small','字数按汉字统计，不含标点、数字和英文。'));
  if (!issues.length && !warnings.length) panel.append(node('p','','已核对可识别的时长、文字限制与锁定台词。内容逻辑和创意可另请模型审阅。'));
  if (review) {
    panel.append(node('strong','',review.acknowledged?'已核对审稿意见':'本版审稿意见'),node('p','',review.summary));
    for (const f of review.findings) panel.append(node('p','',f.issue+'　'+f.fix));
    if (!review.acknowledged && review.findings.some(f=>f.kind==='conflict') && !preview) {
      const ack=button('我已核对，保留当前表达',()=>submit({acknowledge_review:review.turn}),'inline-link');
      ack.disabled=busy;
      panel.append(ack);
    }
  }
  if (!preview && model && issues.length && !busy)
    panel.append(button('带着问题继续修改',()=>suggest('请只解决当前检查发现的冲突，保留已明确的创作目标和其他内容。若需要我做取舍，先问我。'),'inline-link','edit'));
  if (!preview && !busy && state.draft.locked_dialogue.length && issues.length)
    panel.append(button('管理台词',manageDialogue,'inline-link'));
  sheet.append(panel);
}

function manageDialogue() {
  const rows=state.sources.filter(x=>x.kind==='dialogue');
  if (rows.length===1) return editSource(rows[0]);
  openDialog('管理台词',...rows.map(s=>choice(s.name,s.id+' · 修订原文或转为参考材料',()=>editSource(s))));
}
async function editSource(src) {
  const url=route(),turn=state.turn_number;
  try {
    const source=await api(url+'/source/'+src.id);
    if (url!==route() || turn!==state.turn_number || busy) return;
    const area=node('textarea');
    area.setAttribute('aria-label','锁定台词原文');
    area.maxLength=200000;
    area.rows=8;
    area.value=source.text;
    const warning=node('p','warning');
    const save=button('保存修订',()=>{
      if (area.value===source.text) return warning.textContent='还没有修改台词。';
      if (!area.value.trim() || area.value.split(/\r?\n/).some(l=>l.trim() && !/^[^:：]{1,100}[:：]\s*\S/.test(l)))
        return warning.textContent='请每行填写说话人和原句。';
      close();
      submit({source_edit:{source_id:src.id,text:area.value}});
    },'primary');
    const unlock=button('转为参考材料',()=>openDialog('解除逐字锁定',
      node('p','','保留「'+src.name+'」的原文作为参考，移除这份材料的台词绑定。旧版大纲会保留，此操作不调用模型。'),
      button('返回',()=>editSource(src),'outline'),
      button('确认解锁',()=>{ close();submit({source_edit:{source_id:src.id,unlock:true}}); },'primary')),'outline');
    openDialog('管理台词 · '+src.name,node('p','','每行一位说话人和一句原文。更换说话人、调整顺序或行数后，需要重新安排这份材料的台词。'),area,warning,unlock,save);
  } catch (e) {close();error(e);}
}

function searchConversation() {
  const search=node('div','conversation-search');
  const input=node('input');
  input.type='search';
  input.placeholder='查找这段对话的原话或轮次，如「第 3 轮」';
  input.setAttribute('aria-label','查找这段对话');
  const results=node('div');
  results.setAttribute('aria-live','polite');
  input.oninput=()=>{
    const q=input.value.trim().toLowerCase();
    results.replaceChildren();
    if (!q) return;
    const turn=referencedTurn(q,true);
    const matches=[];
    for (const m of [...state.messages].reverse()) {
      const line=[m.user,m.reply,m.follow_up?.question].find(text=>text?.toLowerCase().includes(q));
      if (!(turn ? m.turn===turn : line)) continue;
      const text=line||m.user;
      const start=Math.max(0,text.toLowerCase().indexOf(q)-22);
      const snippet=(start?'…':'')+text.slice(start,start+90)+(text.length>start+90?'…':'');
      matches.push(choice('第 '+m.turn+' 轮 · '+(text===m.user?'你':'灵稿'),snippet,()=>{
        close();
        showDraft(false);
        const target=$('messages').querySelector('[data-turn="'+m.turn+'"]');
        target?.scrollIntoView({block:'start'});
        target?.classList.add('located');
        setTimeout(()=>target?.classList.remove('located'),2200);
      }));
      if (matches.length===8) break;
    }
    results.append(...(matches.length?matches:[node('p','small','这段对话中没有找到匹配的文字。')]));
  };
  search.append(input,results);
  return search;
}

function memoryDialog() {
  const {facts,preferences,adopted}=state.memory;
  const parts=[node('p','','本机已保存这段对话的 '+state.turn_number+' 轮记录。可以从「历史对话」回来接着聊，新建对话会单独记忆。'),
    node('p','small','回答时会参考当前大纲、有效偏好、最近 8 轮和相关的早期记录。你也可以直接问「第 3 轮我说了什么」。'),
    searchConversation()];
  if (preferences.length) parts.push(node('h3','subheading','有效偏好'));
  for (const p of [...preferences].reverse()) {
    const wrap=node('div','fact');
    const forget=button('忘记',()=>openDialog('移除这条偏好',node('p','','仅移除有效偏好「'+p.topic+'」，历史和稿件中的限制会保留。'),
      button('返回',memoryDialog,'outline'),button('确认移除',()=>{close();submit({forget_preference:p.topic});},'primary')),'inline-link');
    wrap.append(node('strong','',p.topic+' · 第 '+p.turn+' 轮'),forget,node('p','',p.summary),node('small','','原话　'+p.quote));
    parts.push(wrap);
  }
  if (facts.length) parts.push(node('h3','subheading','当前设定'));
  for (const f of facts) {
    const source={user_quote:'用户原话',manual:'手动编辑',draft:'当前大纲'}[f.source];
    const m={none:'无对白',allowed:'可创作对白',locked_only:'只用原句'};
    const value=f.field==='brief.dialogue_mode'?m[f.value]:f.value;
    parts.push(node('p','fact',fieldName(f.field)+'　'+value+'\n'+source+(f.turn?' · 第 '+f.turn+' 轮':'')));
  }
  if (adopted.length) parts.push(node('h3','subheading','历次选择'));
  for (const p of [...adopted].reverse()) parts.push(node('p','','第 '+p.turn+' 轮 · '+(p.status==='selected'?'选用':'否决')+'「'+p.label+'」'));
  if (!facts.length && !preferences.length && !adopted.length) parts.push(node('p','','还没有明确的创作偏好或决定。'));
  openDialog('项目记忆',...parts);
}
function deliveryLink() {
  const v=state.delivery.revision;
  const a=node('a','choice','历史工作流兼容包 · v'+v);
  a.href=route()+'/workflow.json?turn='+state.delivery.turn;
  a.download='workflow-v'+v+'.json';
  a.append(node('small','',state.revision!==v || state.readiness.stage!=='approved'?'上次交付的历史版本，请复核当前大纲':'包含已确认的大纲、剧本输入和导演要求'));
  return a;
}

function scriptLink(report) {
  const a=node('a','choice script-download','下载剧本输入包 · V3');
  a.href=route()+'/script_input.json?revision='+report.revision+'&turn='+report.turn;
  a.download='script_input.json';
  a.append(node('small','','script_input.json · 可直接用于独立剧本 Agent'));
  return a;
}

function showBeatRules(parent,b,characters) {
  if (b.dialogue_slots) {
    const rows=b.dialogue_slots.map(slot=>(characters.find(c=>c.id===slot.speaker_id)?.name??slot.speaker_id)+(slot.language?'（'+slot.language+'）':'')+(slot.after_action?'〔'+slot.after_action+'后〕':'')+(slot.text?'「'+slot.text+'」':''));
    parent.append(node('p','small','发言顺序　'+(rows.join(' → ')||'无对白')));
  }
  for (const [key,label] of [['action_order','动作顺序'],['reveal_terms',b.reveal_after?'「'+b.reveal_after+'」后首次揭示':'首次揭示'],['forbidden_terms','本段禁用']])
    if (b[key]?.length) parent.append(node('p','small',label+'　'+b[key].join(key==='action_order'?' → ':'、')));
}

function scriptPreview(report) {
  const {outline:o,locked_dialogue:lines}=state.draft;
  const p=report.preview;
  const panel=node('section','handoff-preview');
  for(const c of p?.requirement_checks??[]) if(c.strength==='must')
    panel.append(node('p','small','第 '+c.source_turn+' 轮 · '+c.quote+' · '+(c.status==='mapped'?'已对应':'待核对')));
  for(const place of p?.atlas?.selections??[]) if(!place.atlas_id)
    panel.append(node('p','small',place.message));
  const seconds=p?.timing.target_duration_sec??state.draft.brief.target_duration_sec??state.readiness.metrics.total_sec;
  const meta=[o.story_beats.length+' 段',seconds?seconds+' 秒':'时长待分配',lines.length+' 句锁定台词'];
  if (p?.narration_count) meta.push(p.narration_count+' 段旁白');
  if (p?.subtitle_count) meta.push(p.subtitle_count+' 段字幕');
  panel.append(node('strong','',o.title||'创作大纲'),node('p','',meta.join(' · ')),node('p','',o.logline));
  if (p) {
    const mode={none:'无对白',locked_only:'仅用锁定原句',allowed:'可新增对白'}[p.dialogue_policy.mode];
    const language=({'zh-CN':'中文',en:'英语','zh-en':'中英双语'})[p.dialogue_policy.language]||p.dialogue_policy.language;
    if (p.mentioned_only?.length) panel.append(node('p','small','仅提及，不出镜　'+p.mentioned_only.join('、')));
    const count=p.dialogue_policy.exact_lines;
    panel.append(node('p','small',[mode,language,count!=null?'全片 '+count+' 句对白':'',p.character_count?p.character_count+' 个人物':'无人物',
      p.location_count?p.location_count+' 个地点':'地点待编剧补齐',
      p.prop_count+' 件道具'].filter(Boolean).join(' · ')));
  }
  const detail=node('details','asset-list');
  detail.append(node('summary','','查看完整段落与原句'));
  const byId=new Map(lines.map(l=>[l.id,l]));
  for (const [i,b] of o.story_beats.entries()) {
    const row=node('div','script-beat');
    const duration=state.readiness.metrics.segments[i]?.duration_sec;
    row.append(node('strong','','第 '+(i+1)+' 段'+(duration?' · '+duration+' 秒':'')),node('p','',b.summary));
    if(b.purpose)row.append(node('p','small','段落目的　'+b.purpose));
    for (const id of b.line_ids??[]) {
      const l=byId.get(id);
      if (l) row.append(node('blockquote','',l.speaker+'　'+l.text));
    }
    if (b.narration) row.append(node('p','small','旁白　'+b.narration));
    if (b.subtitle) row.append(node('p','small','字幕　'+b.subtitle));
    showBeatRules(row,b,o.characters);
    detail.append(row);
  }
  panel.append(detail);
  if (o.constraints.length) {
    const rules=node('details','asset-list');
    rules.append(node('summary','','创作限制 · '+o.constraints.length+' 项'));
    for (const rule of o.constraints) rules.append(node('p','','· '+rule.text));
    panel.append(rules);
  }
  return panel;
}

async function handoffDialog() {
  const turn=state.turn_number,base=state.revision,url=route();
  openDialog('检查剧本输入',node('p','','正在核对本地 V3 协议…'));
  try {
    const {report:r}=await api(url+'/script-handoff',{base_turn:turn,base_revision:base});
    if (!$('dialog').open || turn!==state.turn_number || url!==route()) return;
    const valid=r.ready||r.preflight_ok;
    const status=node('div','readiness'+(valid?' ready':''));
    status.setAttribute('role','status');
    const showStatus=()=>{
      status.classList.toggle('ready',valid);
      status.replaceChildren(node('strong','',r.ready?'完整大纲已通过剧本输入校验':r.approved?'大纲已确认，剧本输入待补充':valid?'预检通过，请核对后确认大纲':'交付前检查'));
      for (const text of r.issues.filter(t=>!t.startsWith('请先确认'))) status.append(node('p','','· '+text));
    };
    showStatus();
    const parts=[status];
    const download=r.ready?scriptLink(r):null;
    if (download) parts.push(download);
    if (r.available && (r.approved || state.readiness.can_approve) && (valid || (r.needs_style && r.preview))) {
      const row=node('div','settings script-settings');
      const label=node('label','','制作画风');
      const select=node('select');
      select.add(new Option('请选择制作画风',''));
      for (const [id,name] of Object.entries(r.styles)) select.add(new Option(name,id));
      select.value=r.settings.style_id||'';
      const apply=button(r.approved?'保存制作画风':'确认大纲并准备 V3',()=>{
        if (turn!==state.turn_number || url!==route()) return close();
        const settings={style_id:select.value};
        close();
        submit(r.approved?{script_handoff:{revision:base,settings}}:{approve:true,script_settings:settings});
      },'primary','check');
      select.onchange=()=>{
        const changed=select.value!==(r.settings.style_id||'');
        apply.disabled=!select.value || (r.approved && !changed);
        if (download) download.hidden=changed;
        if (changed && select.value) {
          status.classList.add('ready');
          status.replaceChildren(node('strong','',r.approved?'画风已选择，请保存后下载':'预检通过，请核对后确认大纲'),
            node('p','','将使用「'+r.styles[select.value]+'」，原稿画风描述会完整保留。'));
        } else if (changed) {
          status.classList.remove('ready');
          status.replaceChildren(node('strong','','请选择制作画风'));
        } else showStatus();
      };
      select.onchange();
      label.append(select);
      row.append(label,apply);
      parts.push(row);
      const original=state.draft.outline.visual_style;
      if (original) parts.push(node('p','small','原稿画风　'+original));
    }
    if (!r.approved && !r.preview && state.readiness.can_approve && r.available)
      parts.push(node('p','small','请在对话中修正上面的问题，再确认并准备剧本输入。'));
    if (model && r.issues.some(t=>/logline.*150/.test(t))) {
      parts.push(button('只精简梗概',()=>suggest('请只把梗概精简到150个字符以内，完整保留每段正文和其他所有设定。'),'inline-link','edit'));
    }
    parts.push(scriptPreview(r));
    for (const warning of r.warnings) parts.push(node('p','small','提示　'+warning));
    parts.push(node('p','small','输入包仅在本地准备。下载不会启动剧本生成或工作流。修改大纲后需重新确认。'));
    openDialog('剧本输入 V3 · 大纲 v'+base,...parts);
    $('dialogBody').scrollTop=0;
  } catch(e) {
    close();
    if (e.status===409) await resume();
    error(e);
  }
}
$('memory').onclick=memoryDialog;
$('review').onclick=()=>submit({review:true});
$('handoff').onclick=()=>handoffDialog();

boot();
