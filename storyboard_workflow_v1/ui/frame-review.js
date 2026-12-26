// 工作台的人工步骤。取消或按 Esc 都不会触发视频提交。
async function reviewVideoFrames(ids, sessionId, { requestJson, mediaUrl, resumeReviewId }) {
  const preview = await requestJson('/api/node/seedance', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ session_id: sessionId, shot_ids: ids, dry_run: true, resume_review_id:resumeReviewId }),
  });
  const shots = preview.shots;
  if (!preview.review_id || shots.length !== ids.length || shots.some(s =>
    !ids.includes(s.shot_id) || !s.first_frame || !s.request_parameters || (s.mode === 'continuous' && !s.last_frame))) {
    throw new Error('无法取得完整的镜头预览，请检查首尾帧。');
  }
  const dialog = document.getElementById('frameReview');
  const list = dialog.querySelector('[data-frames]');
  const approve = dialog.querySelector('[value="approve"]');
  const notice = dialog.querySelector('[role="status"]');
  const total = shots.reduce((sum, s) => sum + s.request_parameters.duration, 0);
  const waiting=shots.filter(s=>s.recovery && !s.recovery.remote_id);
  const resume=shots.filter(s=>s.recovery?.remote_id).length;
  dialog.querySelector('[data-summary]').textContent = shots.length + ' 镜 · ' + total + ' 秒 · ' +
    (resume ? resume+' 镜续查原任务。' : '') +
    (resume===shots.length ? '不重新提交。' : '新提交可能产生费用。');
  approve.disabled = true;
  approve.textContent = resume===shots.length?'确认并续查':waiting.length?'请先核对任务':'通过并提交 ' + shots.length + ' 镜';
  notice.textContent = '正在加载参考图…';
  list.replaceChildren();
  const production=preview.production_review;
  if(production){
    const panel=document.createElement('section');
    const summary=document.createElement('h3');
    summary.textContent=['全片复核',production.aspect_ratio,production.audio_mode==='silent'?'全片静音':
      production.generate_audio===false?'视频生成关闭音频':'音频按制作设置',
      production.complete?'预计 '+production.duration_sec+' 秒':'时长待核对'].filter(Boolean).join(' · ');
    panel.append(summary);
    for(const text of production.warnings){
      const line=document.createElement('p');
      line.textContent=text;
      panel.append(line);
    }
    for(const [i,b] of production.beats.entries()){
      if(!b.narration && !b.subtitle)continue;
      const line=document.createElement('p');
      line.textContent=['第 '+(i+1)+' 段',b.start_sec!=null?b.start_sec+'–'+b.end_sec+' 秒':'时间待定',
        b.subtitle && '字幕「'+b.subtitle+'」',b.narration && '旁白「'+b.narration+'」'].filter(Boolean).join(' · ');
      panel.append(line);
    }
    list.append(panel);
  }
  const images = [];
  for (const shot of shots) {
    const row = document.createElement('section');
    const title = document.createElement('h3');
    title.textContent = shot.shot_id + ' · ' + shot.request_parameters.duration + ' 秒 · ' +
      (shot.last_frame ? '首尾帧' : '仅首帧');
    row.append(title);
    if(shot.recovery?.remote_id) title.textContent+=' · 续查 '+shot.recovery.remote_id;
    else if(shot.recovery) {
      const panel=document.createElement('div');
      panel.style.gridColumn='1 / -1';
      const input=document.createElement('input');
      input.placeholder='平台任务 ID';
      input.setAttribute('aria-label',shot.shot_id+' 平台任务 ID');
      panel.append('上次提交结果未知。核对平台记录后，绑定原任务或确认未受理。',input);
      for(const [operation,label] of [['attach','绑定原任务'],['not_accepted','确认平台未受理']]) {
        const button=document.createElement('button');
        button.type='button';
        button.textContent=label;
        button.onclick=async()=>{
          if(operation==='attach' && !input.value.trim()) {input.focus();return;}
          if(operation==='not_accepted' && !confirm('已在平台确认该镜没有受理记录？再次提交可能收费。')) return;
          button.disabled=true;
          try {
            await requestJson('/api/seedance/resolve',{method:'POST',headers:{'content-type':'application/json'},
              body:JSON.stringify({session_id:sessionId,id:shot.recovery.id,shot_id:shot.shot_id,
                operation,remote_id:input.value.trim(),confirmed:true,interrupt_id:shot.recovery.interrupt_id})});
            panel.textContent='已保存。关闭后重新打开审核以继续。';
          } catch(error) {notice.textContent=error.message;button.disabled=false;}
        };
        panel.append(button);
      }
      row.append(panel);
    }
    for (const [label, path] of [['首帧', shot.first_frame], ['尾帧', shot.last_frame]]) {
      if (!path) continue;
      const figure = document.createElement('figure');
      const caption = document.createElement('figcaption');
      const image = document.createElement('img');
      caption.textContent = label;
      image.alt = shot.shot_id + ' ' + label;
      image.src = mediaUrl(path) + '&revision=' + preview.review_id;
      images.push(image);
      figure.append(image, caption);
      row.append(figure);
    }
    list.append(row);
  }
  dialog.returnValue = 'cancel';
  dialog.showModal();
  list.scrollTop = 0;
  let ready = false;
  const closed = new Promise(resolve => dialog.addEventListener('close', () => {
    resolve({ decision: dialog.returnValue === 'approve' && !ready ? 'cancel' : dialog.returnValue,
      review_id: preview.review_id });
  }, { once: true }));
  // A prior dialog can still be decoding when the user opens another review.
  Promise.all(images.map(image => image.decode())).then(() => {
    if (!dialog.open || !list.contains(images[0])) return;
    if(waiting.length) {notice.textContent='请先核对上次提交，再重新打开审核。';return;}
    ready = true;
    approve.disabled = false;
    notice.textContent = '请核对人物、场景和镜头衔接。';
  }).catch(() => {
    if (dialog.open && list.contains(images[0])) notice.textContent = '参考图加载失败，请返回检查首帧。';
  });
  const response=await closed;
  if(preview.review && response.decision!=='approve'){
    await requestJson('/api/seedance/review',{method:'POST',headers:{'content-type':'application/json'},
      body:JSON.stringify({session_id:sessionId,review_id:response.review_id,
        decision:response.decision==='revise'?'revise':'cancel'})});
  }
  return response;
}
