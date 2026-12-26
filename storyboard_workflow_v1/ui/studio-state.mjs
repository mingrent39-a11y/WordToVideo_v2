import {catalog} from './catalog.mjs';

export const first = collection => Object.values(collection ?? {})[0];
export const active = job => ['running','stopping','queued'].includes(job?.status);
export const isBusy = ({ws,director}) => [director,ws?.workflow_job,ws?.latest_job,ws?.art_job,ws?.pending_outline].some(active);
const stageKeys = {script:'script_stage',art:'art_stage',action:'action_stage',atlas:'atlas_stage',
  storyboard:'storyboard_stage',camera:'camera_fallback_stage',keyframe:'keyframe_stage',seedance:'seedance_stage'};

export function currentMedia(ws={},delivery={}) {
  return {
    atlas:first(first(ws.atlas_stage?.bindings))?.image,
    art:first(ws.art_stage?.characters)?.image ?? first(ws.art_stage?.props)?.image,
    camera:first(ws.camera_fallback_stage?.results)?.camera_image?.file_path,
    keyframe:first(ws.keyframe_stage?.results)?.first_frame_image,
    seedance:first(ws.seedance_stage?.results)?.video?.file_path,
    delivery:delivery?.exported_file,
  };
}

export function monitorMedia({ws,delivery,replay}) {
  const files=currentMedia(ws,delivery);
  if (files.delivery) return {kind:'正式成片',file:files.delivery,video:true,poster:files.keyframe};
  if (files.seedance) return {kind:'待交付镜头',file:files.seedance,video:true,poster:files.keyframe};
  if (files.keyframe) return {kind:'项目首帧',file:files.keyframe};
  if (files.camera) return {kind:'机位取景 · 合成前',file:files.camera};
  if (files.atlas) return {kind:'场景图集 · 参考视图',file:files.atlas};
  return {kind:replay?'历史样片封面':'项目监看'};
}

// 根据服务端状态还原当前步骤。前端不持有审核令牌、不使用本地计数推进制作。
export function nextAction({ws={},director={},delivery={},replay=true}) {
  const flow = ws.workflow_job;
  const step = (node,action,label,heading,detail) => ({node,action,label,heading,detail});
  if (isBusy({ws,director})) {
    const stage = Object.entries(flow?.stages ?? {}).find(([,s])=>active(s))?.[0];
    const node = active(director)?'director':active(ws.pending_outline)?'outline':
      active(ws.latest_job) && ws.latest_job.node==='seedance'?'seedance':stage || 'script';
    return step(node,null,'正在运行','工作流执行中',active(director)?'导演正在读取项目状态，按授权范围调用工具。':
      '下方节点和请求记录会自动更新。关闭页面后，服务仍会继续运行。');
  }
  if (!ws.session) return replay?step('outline','create','创建项目并生成大纲','从一句创意开始',''):
    step('outline','workbench','完整工作台','选择要讲解的项目','在上方选择已有项目，或打开工作台创建项目。此页只读取当前进度、节点结果和调用记录。');
  if (!ws.session.turn_count) return step('outline','outline','生成大纲','准备创意输入','');
  if (ws.session.stage!=='confirmed') {
    if (ws.session.stage!=='ready_to_confirm' || !ws.session.node_state)
      return step('outline','workbench','前往工作台','补充创意信息','请在工作台核对未完成的需求和当前草稿。');
    return step('outline','confirm','确认大纲，获取导演计划','核对故事与台词',
      ws.session.draft_outline?.story_beats?.[0]?.summary ?? ws.session.draft_outline?.logline);
  }
  if (director.waiting) {
    if (director.waiting.kind!=='plan') return step('director','workbench','进入导演面板','导演等待人工处理',director.message);
    return step('director','direct','批准并执行剧本工具','审核导演的计划',director.message);
  }
  if (!ws.script_stage) return step('director','propose','生成导演计划',director.status==='cancelled'?'已撤销导演计划':'大纲已定稿',
    director.status==='cancelled'?'本次计划没有继续执行。已确认的大纲仍然保留，可重新发起计划。':'导演将根据当前项目提出计划，等待你授权。');
  if (['failed','interrupted','waiting'].includes(flow?.status) && !ws.keyframe_stage?.all_ready) {
    const broken = Object.entries(flow.stages ?? {}).filter(([,s])=>s.status==='failed').map(([id])=>id);
    const unknown = flow.errors?.find(e=>e.code==='SUBMISSION_UNKNOWN');
    if (unknown) return step(broken[0]||'keyframe','workbench','核对请求回执','请求受理情况待核对',
      unknown.message || '请先在工作台核对供应商记录，避免重复提交。');
    const demoFault = broken.includes('art') && flow.stages?.camera?.status==='done' &&
      flow.events?.some(e=>e.type==='graph_retry' && e.node==='action') && replay;
    if (flow.waiting) return step(broken[0]||'keyframe','workbench','在工作台处理','等待人工干预',flow.waiting.message || flow.error);
    return step(broken[0] || 'script','resume','从断点继续',demoFault?'美术暂停，机位已保存':'制作已暂停',
      demoFault?'动作服务首次返回 503，已自动重试成功。美术规划首次返回 400，需手动继续。现在可以重启演示服务，再打开本项目。':
        flow.error || '核对节点状态和未决请求，继续时将校验已保存的产物。');
  }
  if (!ws.keyframe_stage?.all_ready) return step('script','produce','启动并行制作','剧本已就绪',
    first(ws.script_stage?.script?.scenes)?.script ?? '剧本发布后，动作、场景和美术可以并行处理。');
  if (ws.pending_review) return step('reference','video','批准并提交模拟视频','核对视频参考帧',
    '确认人物、构图和首帧。批准仅绑定当前参考帧和参数，退回后原审核编号失效。');
  if (!ws.seedance_stage?.all_ready) {
    if (ws.latest_job?.node==='seedance' && ['failed','interrupted'].includes(ws.latest_job.status))
      return step('seedance','workbench','核对视频任务','视频任务待核对','在工作台查看远端任务编号，避免重复提交。');
    return step('reference','preview','发起参考图审核','首帧准备完毕',
      '预检将冻结本次选中的参考帧、时长和提示词。审核完成前不会提交视频。');
  }
  if (delivery.exported_file) return step('delivery','download','下载 MP4','成片已交付','已逐镜核验版本、输入指纹和审核回执。点击播放器可检查声音与画面。');
  if (delivery.exportable) return step('delivery','export','合成并导出 MP4','视频审核通过','所有镜头均已签收。FFmpeg 将按分镜顺序在本机合成，并在导出前后校验。');
  if (!delivery.complete && delivery.issues?.length) return step('review','workbench','查看交付问题','交付检查未通过',delivery.issues[0]?.message || '请在工作台核对镜头状态。');
  if (!ws.pending_video_review || !delivery.review?.items?.length)
    return step('review','check','检查视频并开始审核','视频已返回','检查文件、时长和依赖关系，再对照原句复核表情、挥手次数与口型。');
  const returned=delivery.review.items.find(i=>i.status==='rejected');
  return step('review','approve',returned?'复审通过当前版本':'通过当前视频',returned?'已退回，导出已锁定':'逐镜审核视频',
    returned?'上次意见为“'+(returned.reason||'未填写')+'”\n当前仍是原视频。请重新观看后决定是否通过，或在工作台重做。':
      '播放左侧视频，核对挥手次数、原句与口型。可先退回并填写意见，演示导出拦截和单镜复审。');
}

export function nodeStates({ws={},director={},delivery={},replay}) {
  const result = Object.fromEntries(catalog.map(n=>[n.id,'idle']));
  const flow = ws.workflow_job;
  result.outline=ws.session?.stage==='confirmed'?'done':ws.session?.turn_count?'waiting':'idle';
  result.director=active(director)?'running':director.waiting?'waiting':director.status==='completed'?'done':
    director.status==='failed'?'failed':ws.script_stage?'skipped':'idle';
  for (const [key,prop] of Object.entries(stageKeys)) {
    const stage = ws[prop];
    const step = flow?.stages?.[key];
    if (stage && stage.all_ready!==false) result[key]='done';
    if (step?.reused && stage) result[key]='reused';
    if (step?.status==='failed' || stage?.all_ready===false) result[key]='failed';
    if (step?.status==='skipped' && !stage) result[key]='skipped';
    if (active(flow) && active(step)) result[key]='running';
  }
  if (ws.pending_review) result.reference='waiting';
  else if (ws.seedance_stage || ws.latest_job?.node==='seedance') result.reference='done';
  if (active(ws.latest_job) && ws.latest_job.node==='seedance') result.seedance='running';
  if (delivery.exportable) result.review='done';
  else if (ws.pending_video_review || delivery.review?.items?.length)
    result.review=delivery.status==='rejected'?'rejected':'waiting';
  if (delivery.exported_file) result.delivery='done';
  const next=nextAction({ws,director,delivery,replay});
  if (result[next.node]==='idle') result[next.node]=isBusy({ws,director})?'running':'ready';
  return result;
}

export const statusLabel={idle:'未开始',ready:'就绪',done:'已完成',waiting:'待确认',running:'执行中',
  reused:'已复用',failed:'失败',rejected:'已退回',skipped:'已跳过'};

// 只摘取首场或首镜的业务内容。避免将系统提示、二进制或整份工作区序列化到页面。
export function sampleFor(node,{ws={},director={},delivery={}}) {
  const camera=first(ws.camera_fallback_stage?.results);
  const frame=first(ws.keyframe_stage?.results);
  const video=first(ws.seedance_stage?.results);
  const art=first(ws.art_stage?.characters)??first(ws.art_stage?.props);
  const view=first(first(ws.atlas_stage?.bindings));
  const shot=first(first(ws.storyboard_stage?.storyboard_results)?.shots);
  const data={
    outline:ws.session?.draft_outline,
    director:director.run_id && {message:director.message,plan:director.plan,waiting:director.waiting,decisions:director.decisions,used:director.used},
    script:first(ws.script_stage?.script?.scenes),
    action:first(ws.action_stage?.action_results)?.action_sequence,
    atlas:view && {id:view.id,angle:view.angle,views:first(ws.atlas_stage.bindings)?.length,manifest_id:ws.atlas_stage.manifest_id},
    art:art && {id:art.id,status:art.status,fixed_appearance:art.fixed_appearance,version:art.version},
    storyboard:shot,
    camera:camera && {shot_id:camera.shot_id,reference_view_id:camera.meta?.reference_view_id,crop_box:camera.meta?.crop_box,transition:camera.transition},
    keyframe:frame && {shot_id:frame.shot_id,route:frame.used_route,image_size:frame.image_size,quality_review:frame.quality_review,revision_id:frame.revision_id},
    reference:ws.pending_review??video?.frame_inputs,
    seedance:video && {shot_id:video.shot_id,task_id:video.task_id,status:video.status,mode:video.mode,duration_seconds:video.duration_seconds,input_fingerprint:video.input_fingerprint},
    review:delivery.review?.items??ws.pending_video_review,
    delivery:delivery.delivery_id && {delivery_id:delivery.delivery_id,exportable:delivery.exportable,approval_id:delivery.approval_id,status:delivery.exported_file?'delivered':delivery.status},
  };
  return data[node] || undefined;
}
