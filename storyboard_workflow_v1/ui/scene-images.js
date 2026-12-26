'use strict';

// 只在用户明确点击生成时发起模型请求。关窗后任务仍在服务端运行。
function openSceneImageDialog({project,locationId,style,requestJson,mediaUrl,onAdopt}) {
  const dialog=document.createElement('dialog');
  dialog.className='scene-image-dialog';
  dialog.setAttribute('aria-labelledby','sceneImageTitle');
  dialog.innerHTML=`
    <div class="si-head">
      <div><h2 id="sceneImageTitle">生成场景四视图</h2><span data-context></span></div>
      <button type="button" data-close>关闭</button>
    </div>
    <div class="si-body">
      <div class="si-config">
        <div class="si-label">场景设定</div>
        <p data-requirements>正在读取剧本地点…</p>
        <details hidden data-exclusions><summary>由美术节点单独绘制的道具</summary><p></p></details>
        <details hidden data-notes><summary>查看本套布景补充</summary><p></p>
          <button type="button" data-reuse>填入下方继续修改</button></details>
        <label class="si-label">布景补充 <span>选填</span>
          <textarea data-brief rows="5" maxlength="800" placeholder="如清晨，左墙有一扇橘色门，中央留出两人并肩走动的空间。"></textarea>
        </label>
        <button type="button" class="btn-primary" data-generate disabled>生成一套四视图</button>
        <p>每套最多调用一次文本模型和一次生图模型，可能产生费用。关闭窗口后可回来查看。</p>
      </div>
      <div class="si-candidates">
        <div class="si-row" data-versions hidden>
          <label class="si-label">预览候选 <select data-candidates></select></label>
          <button type="button" data-edit aria-expanded="false">核对与修改说明</button>
        </div>
        <div class="si-empty" data-empty>
          <div class="si-map"><span>正面</span><span>反面</span><span>左侧</span><span>右侧</span></div>
          <p>同一地点的四个朝向。采用前，当前图集保持不变。</p>
        </div>
        <div data-review hidden>
          <p>点击查看原图。请核对地标、光向和人物残留。可对调图片，按实际画面修改说明。</p>
          <div class="si-grid"></div>
          <label class="si-label si-description">整体空间说明<textarea rows="3" maxlength="1000" data-description></textarea></label>
        </div>
      </div>
    </div>
    <div class="si-foot">
      <div><p role="status" aria-live="polite"></p>
        <p data-impact hidden>采用后存入本机图集并替换此地点的四张底图。引用旧布景的分镜及后续画面可能需要重跑。</p></div>
      <button type="button" data-refresh hidden>重新读取</button>
      <button type="button" data-adopt class="btn-primary" disabled>采用这套四视图</button>
    </div>`;
  const find=selector=>dialog.querySelector(selector);
  const status=find('[role=status]'),brief=find('[data-brief]'),generate=find('[data-generate]');
  const choose=find('[data-candidates]'),adopt=find('[data-adopt]'),reload=find('[data-refresh]');
  const edit=find('[data-edit]');
  function toggleDescriptions(open) {
    find('[data-review]').classList.toggle('si-editing',open);
    edit.setAttribute('aria-expanded',String(open));
    edit.textContent=open?'收起说明':'核对与修改说明';
  }
  edit.onclick=()=>toggleDescriptions(edit.getAttribute('aria-expanded')!=='true');
  find('[data-reuse]').onclick=()=>{brief.value=selected.brief;brief.focus();};
  const label={front:'正面',back:'反面',left:'左侧',right:'右侧'};
  const directions=Object.keys(label);
  const steps={queued:'已登记生成请求',design:'正在设计空间和地标',image:'正在生成场景四宫格',split:'正在拆分和校验四视图'};
  const query={session_id:project,location_id:locationId,style};
  let base,ready=[],timer,selected,mapping={},saving=false;
  const post=(operation,data)=>requestJson('/api/scene-images/'+operation,{
    method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({...query,base_id:base,...data}),
  });
  function message(text,error=false) {
    status.textContent=text;
    status.classList.toggle('si-error',error);
  }
  const clean=value=>value.trim().replace(/[\r\n\t\u2028\u2029]+/g,' ');
  function updateAdopt() {
    const unchanged=selected?.current && clean(find('[data-description]').value)===selected.description &&
      directions.every(d=>mapping[d]===selected.views[d].source &&
        clean(find('[data-dir="'+d+'"] textarea').value)===selected.views[d].description);
    adopt.textContent=unchanged?'当前已采用':selected?.current?'采用修订':'采用这套四视图';
    adopt.disabled=choose.disabled || !selected || !!unchanged;
  }
  find('[data-review]').oninput=updateAdopt;
  function locked(busy) {
    brief.disabled=generate.disabled=choose.disabled=find('[data-reuse]').disabled=busy;
    updateAdopt();
    for(const el of dialog.querySelectorAll('[data-review] textarea,[data-review] select'))el.disabled=busy;
  }
  function showImages() {
    for(const d of directions) {
      const card=find('[data-dir="'+d+'"]');
      const url=mediaUrl(selected.views[mapping[d]].image);
      card.querySelector('a').href=url;
      card.querySelector('img').src=url;
      card.querySelector('select').value=mapping[d];
    }
  }
  function review() {
    selected=ready.find(row=>row.id===choose.value);
    find('[data-review]').hidden=find('[data-impact]').hidden=!selected;
    find('[data-empty]').hidden=!!selected;
    find('[data-notes]').hidden=!selected?.brief;
    find('[data-notes] p').textContent=selected?.brief??'';
    if(!selected)return;
    mapping=Object.fromEntries(directions.map(d=>[d,selected.views[d].source??d]));
    find('[data-description]').value=selected.description;
    const grid=find('.si-grid');
    grid.replaceChildren();
    for(const d of directions) {
      const card=document.createElement('div');
      card.dataset.dir=d;
      card.innerHTML=`<div class="si-row"><strong>${label[d]}</strong>
        <select aria-label="${label[d]}使用的图片"></select></div>
        <a target="_blank" rel="noopener" title="查看原图"><img alt="${label[d]}场景图"></a>
        <textarea aria-label="${label[d]}地标说明" maxlength="500" rows="3"></textarea>`;
      card.querySelector('textarea').value=selected.views[d].description;
      const picker=card.querySelector('select');
      for(const source of directions)picker.add(new Option('使用'+label[source]+'图',source));
      picker.onchange=()=>{
        const other=directions.find(key=>mapping[key]===picker.value);
        [mapping[d],mapping[other]]=[mapping[other],mapping[d]];
        showImages();
        updateAdopt();
        message('已对调图片，请核对两个方向的地标说明。');
      };
      grid.append(card);
    }
    showImages();
    updateAdopt();
  }
  function failed(error) {
    if(!dialog.open)return;
    clearTimeout(timer);
    message(error.message,true);
    reload.hidden=false;
    locked(true);
  }
  async function refresh() {
    clearTimeout(timer);
    reload.hidden=true;
    try {
      const data=await requestJson('/api/scene-images?'+new URLSearchParams(query));
      if(!dialog.open)return;
      if(base && base!==data.base_id) throw Error('剧本或图集已变化，请关闭并重新打开预览。');
      base=data.base_id;
      const {visual_style,location,aspect_ratio,requirements,excluded_props}=data.input;
      find('[data-context]').textContent=[location.name,visual_style.label,aspect_ratio].join(' · ');
      find('[data-requirements]').textContent=[...requirements,visual_style.details].filter(Boolean).join(' · ') ||
        '沿用剧本地点与画风，生成没有人物和剧情道具的环境底图。';
      find('[data-exclusions]').hidden=!excluded_props.length;
      find('[data-exclusions] p').textContent=excluded_props.join('、');
      const running=data.candidates.find(item=>item.status==='running');
      const last=data.candidates[0];
      const next=data.candidates.filter(item=>item.status==='needs_review');
      if(next.map(row=>row.id).join()!==ready.map(row=>row.id).join()) {
        ready=next;
        choose.replaceChildren();
        ready.forEach((item,i)=>choose.add(new Option('第 '+(ready.length-i)+' 套 · '+
          new Date(item.created_at).toLocaleString()+(item.current?' · 当前选用':''),item.id)));
        find('[data-versions]').hidden=!ready.length;
        review();
      }
      locked(!!running);
      generate.textContent=running?'生成中…':ready.length?'再生成一套':'生成一套四视图';
      if(running) {
        message((steps[running.step]??'正在生成')+'…');
        timer=setTimeout(refresh,1800);
      } else if(last?.error) {
        message(last.error+(last.status==='unknown'?' 请核对平台记录后再决定是否重新生成。':''),true);
      } else message(selected?.current?'本套已采用，可继续核对说明。':ready.length?'四视图已就绪，请核对后采用。':'当前地点尚未生成候选。');
    } catch(error) {failed(error);}
  }
  generate.onclick=async()=>{
    locked(true);
    message('正在登记生成请求…');
    try {
      await post('generate',{request_id:crypto.randomUUID(),brief:brief.value.trim()});
      if(dialog.open)await refresh();
    } catch(error) {failed(error);}
  };
  adopt.onclick=async()=>{
    const views={};
    const description=clean(find('[data-description]').value);
    for(const d of directions)views[d]={source:mapping[d],description:clean(find('[data-dir="'+d+'"] textarea').value)};
    if(!description || directions.some(d=>!views[d].description)) {
      toggleDescriptions(true);
      return message('请补齐整体空间与四个方向的说明。',true);
    }
    if(directions.some(d=>!find('[data-dir="'+d+'"] img').naturalWidth))return message('请等待四张预览图加载完成，再采用。',true);
    locked(true);
    saving=true;
    find('[data-close]').disabled=true;
    message('正在校验并采用这套四视图…');
    try {
      const result=await post('adopt',{candidate_id:selected.id,description,views});
      dialog.close();
      await onAdopt(result);
    } catch(error) {
      saving=false;
      find('[data-close]').disabled=false;
      if(error.status===400) {locked(false);message(error.message,true);}
      else failed(error);
    }
  };
  choose.onchange=()=>{
    review();
    message(selected?.current?'本套已采用，可继续核对说明。':'四视图已就绪，请核对后采用。');
  };
  reload.onclick=()=>{
    base=undefined;
    ready=[];
    choose.replaceChildren();
    find('[data-versions]').hidden=true;
    review();
    refresh();
  };
  find('[data-close]').onclick=()=>dialog.close();
  dialog.oncancel=event=>{if(saving)event.preventDefault();};
  dialog.onclose=()=>{clearTimeout(timer);dialog.remove();};
  document.body.append(dialog);
  dialog.showModal();
  refresh();
}
