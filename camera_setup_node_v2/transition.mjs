// "切到远景后固定" describes how this shot opens. Only an outgoing cut can
// override a continuous transition. Ignore negative instructions such as 不变焦.
function motionIntent(text) {
  const motion=text.trim()
    .replace(/^(?:(?:本镜|镜头|画面|开场|开头|起幅|先|从上镜)\s*)*(?:硬切|跳切|切)(?:至|到)(?=[^，。；,;]{1,20}后)/,'')
    .replace(/(?:禁止|避免|严禁|没有|无需|无|不(?:得|要|能|可|再|做|作|允许|进行)?)\s*(?:任何|突然|快速|大幅|镜头|光学|数字)*(?:硬切|跳切|时间跳跃|切至|切到|推近|推进|拉远|摇摄|横移|平移|变焦)(?:[、或和](?:硬切|跳切|推近|推进|拉远|摇摄|横移|平移|变焦))*/g,'');
  const fixed=/固定|锁定|静止|机位不动/.test(motion);
  const move=/推近|推进|拉远|摇摄|变焦|(?:镜头|摄影机|机位|沿光轴|画面|随后|开始)[^，。；：]{0,10}(?:横移|平移)|^(?:缓慢|匀速)?(?:平移|横移)/.test(motion);
  return {cut:/硬切|跳切|时间跳跃|切至|切到/.test(motion),fixed:fixed&&!move};
}

// Compare final pixel crops only after every shot has been rendered.
export function compare(a,b){
  if(!b)return {transition:null,reason:'场末'};
  const cut=reason=>({transition:'cut',reason});
  if(!a.ready||!b.ready)return cut('邻镜未完成');
  if(a.location!==b.location||a.source!==b.source)return cut('地点或母图不同');
  const p=a.box,q=b.box;
  const w=Math.min(p.width,q.width),h=Math.min(p.height,q.height);
  const dx=Math.abs(p.x-q.x+(p.width-q.width)/2)/w;
  const dy=Math.abs(p.y-q.y+(p.height-q.height)/2)/h;
  const center_offset=Math.hypot(dx,dy);
  const zoom_ratio=Math.max(p.width,q.width)/w;
  const overlap=(x,u,y,v)=>Math.max(0,Math.min(x+u,y+v)-Math.max(x,y));
  const overlap_ratio=overlap(p.x,p.width,q.x,q.width)*overlap(p.y,p.height,q.y,q.height)/(w*h);
  const metrics={center_offset,zoom_ratio,overlap_ratio};
  const motion=motionIntent(a.movement||'');
  if(a.forceCut||motion.cut)return {...cut('明确切镜'),...metrics};
  // Allow slight crop jitter, but keep the fixed-camera tolerance well below a real pan or zoom.
  if(motion.fixed && (center_offset>0.03 || zoom_ratio>1.04))
    return {...cut('固定机位构图变化'),...metrics};
  const ok=center_offset<=0.4&&zoom_ratio<=1.8&&overlap_ratio>=0.5;
  return {transition:ok?'continuous':'cut',reason:ok?'同图且差异在阈值内':'取景变化过大',...metrics};
}
