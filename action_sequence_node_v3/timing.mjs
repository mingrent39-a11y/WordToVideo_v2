// 先汇总原句再取整。所有动作入口共用同一套口播下限。
export function speechSeconds(lines) {
  return lines.reduce((n,{line})=>n+(line.match(/[一-鿿]/g)?.length??0)/4+
    (line.match(/[a-z]+(?:['’][a-z]+)*/gi)?.length??0)/2,0);
}
export const minimumSeconds=lines=>Math.max(2,Math.ceil(speechSeconds(lines)));
const sum=values=>values.reduce((n,v)=>n+v,0);

// Each dialogue ID is indivisible. The sum alone underestimates the minimum
// when two lines cannot fit together and each chunk must use whole seconds.
export function sceneMinimum(lines) {
  const weights=[];
  for (const line of lines) {
    const duration=speechSeconds([line]);
    if (duration>15) return {issue:'对白 '+line.id+' 至少需要 '+Math.ceil(duration)+' 秒，超过单个动作 15 秒上限，请先在台词来源中分句'};
    if (duration>0) weights.push(duration);
  }
  const best=[0];
  for(let end=1;end<=weights.length;end++) {
    let seconds=0,cost=Infinity;
    for(let start=end-1;start>=0;start--){
      seconds+=weights[start];
      if(seconds>15) break;
      cost=Math.min(cost,best[start]+Math.max(2,Math.ceil(seconds)));
    }
    best.push(cost);
  }
  return {seconds:Math.max(2,best.at(-1))};
}

// Older accepted scenes have no schedule metadata. Never discard them simply
// because a newer reader can compute one. A known change is a real dependency.
export function sameActionBudget(previous,next) {
  if(previous?.timing_issue || next?.timing_issue)return false;
  return previous?.target_duration_sec==null || previous.target_duration_sec===next?.target_duration_sec;
}

// 按原有节奏分配整秒，减时只动可压缩的部分。触顶后剩余秒数按比例重新分配。
// 余数相同按原顺序取舍，因此重放、拆场复核和工作台恢复的结果一致。
function distribute(preferred,floors,total,ceiling) {
  const seconds=preferred.map((n,i)=>Math.max(n,floors[i]));
  const sign=total>=sum(seconds)?1:-1;
  let left=Math.abs(total-sum(seconds));
  while(left>0) {
    const rows=seconds.map((s,i)=>{
      const room=sign>0?ceiling-s:s-floors[i];
      return {i,room,weight:sign>0?s:room};
    }).filter(r=>r.room>0);
    const weight=sum(rows.map(row=>row.weight));
    if(!weight)throw Error('没有可分配的时长');
    const budget=left;
    for(const row of rows) {
      const exact=budget*row.weight/weight;
      const take=Math.min(row.room,Math.floor(exact));
      seconds[row.i]+=sign*take;
      left-=take;
      row.room-=take;
      row.fraction=exact-Math.floor(exact);
    }
    rows.sort((a,b)=>b.fraction-a.fraction || a.i-b.i);
    for(const row of rows)if(left && row.room) {
      seconds[row.i]+=sign;
      left--;
    }
  }
  return seconds;
}

// 只依据已审核的段落与场次绑定。每段独立处理，不从相邻段落借秒。
// 目标是生成作业参数，不改变剧本母版、手工编辑、锁句或旧版交付协议。
export function sceneBudgets(packet,bindings,jobs) {
  const budgets=new Map();
  if(packet?.schema_version!==3 || !bindings)return budgets;
  const byId=new Map(jobs.map(job=>[job.sceneKey,job]));
  const beats=new Map(packet.story_beats.map(beat=>[beat.id,beat]));
  for(const {beat_id,scene_ids} of bindings) {
    const beat=beats.get(beat_id);
    if (!beat || !scene_ids.length || scene_ids.some(id=>!byId.has(id))) throw Error('动作排期缺少段落或已审核场次 '+beat_id);
    if(beat.duration_sec==null && packet.timing?.mode!=='exact')continue;
    const group=scene_ids.map(id=>byId.get(id));
    const estimates=group.map(job=>job.input[job.sceneKey].estimated_duration_sec);
    const total=beat.duration_sec??sum(estimates);
    const limits=group.map(job=>sceneMinimum(job.lines));
    const unfit=limits.findIndex(limit=>limit.issue);
    if(unfit>=0){
      const issue=beat_id+' '+scene_ids[unfit]+' '+limits[unfit].issue;
      for(const id of scene_ids)budgets.set(id,{timing_issue:issue});
      continue;
    }
    const floors=limits.map(limit=>limit.seconds);
    const required=sum(floors);
    if(total<required) {
      for(const id of scene_ids)budgets.set(id,{timing_issue:
        beat_id+' 的 '+scene_ids.length+' 场含对白至少需要 '+required+' 秒，定稿只有 '+total+' 秒，请调整分场或段长'});
      continue;
    }
    const seconds=distribute(estimates,floors,total,total);
    scene_ids.forEach((id,i)=>budgets.set(id,{target_duration_sec:seconds[i]}));
  }
  return budgets;
}

export function fitActionTiming(job,result) {
  const total=job.target_duration_sec;
  if(total==null)return result;
  const units=result.action_sequence;
  const estimates=units.map(a=>a.duration_sec);
  const floors=units.map(a=>minimumSeconds(a.dialogues));
  const minimum=sum(floors);
  if(minimum>total) throw Error('本场定稿 '+total+' 秒，目前 '+units.length+' 个动作含口播至少需要 '+minimum+' 秒。请合并相邻动作，保持对白编号、归属及先后顺序');
  if(total>15*units.length) throw Error('本场定稿 '+total+' 秒，每段动作最多 15 秒，请按剧情拆为至少 '+Math.ceil(total/15)+' 个动作');
  if(sum(estimates)===total)return result;
  const seconds=distribute(estimates,floors,total,15);
  return {...result,action_sequence:units.map((a,i)=>({...a,duration_sec:seconds[i]})),
    timing_adjustment:{original_sec:sum(estimates),target_sec:total,original_durations:estimates}};
}
