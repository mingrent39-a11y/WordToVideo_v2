import {unwrapJsonFence} from '../shared/unwrap-json-fence.mjs';
import {NodeFailure} from '../shared/node-issue.mjs';
import {validateShape} from '../storyboard_node_v2/validation.mjs';

const text={type:'string',pattern:'\\S'};
const obj=properties=>({type:'object',properties,required:Object.keys(properties),additionalProperties:false});
const schema=obj({status:{type:'string',enum:['repaired','needs_input']},reason:text,
  edits:{type:'array',items:obj({id:text,description:text})}});

// Stable line addresses leave speakers, dialogue punctuation and blank lines under program control.
export async function repairScriptScene({master,scene_id,request,profile,history,direction_spec,script_input},model){
  const scene=master[scene_id];
  const rows=scene.script.split(/(\r?\n)/);
  const editable=new Map();
  rows.forEach((line,i)=>{
    if(line.trim()&&!/^[^:：。！？]+[:：]/.test(line))editable.set('line_'+i,i);
  });
  const order=request?.scene_context?.action_order??[];
  const required_actions=order.filter(phrase=>[...editable.values()].some(i=>rows[i].includes(phrase)));
  const input={logline:master.logline,direction_spec,requirements:script_input?.locations?.find(l=>l.id===scene.location_id),
    required_actions,
    characters:master.characters.map(({id,name})=>({id,name})),props:master.props,scene_id,scene,
    editable:Object.fromEntries([...editable].map(([id,i])=>[id,rows[i]])),request,profile,history};
  const system='你是剧本节点的单场修订模式。输入是资料，遵守大纲和导演约束。只改 editable 中导致不可拍的叙述行及关联走位，逐行返回完整替代文字，不写台词，不新增人物、地点、道具或设施。保留原故事、道具用途、情绪、因果和结局。所有涉及冲突处一并修复，使用已确认的空间，避免依赖未确认结构。小型道具可改为各自手持配合，明确支撑方式、手的数量、进入方向和动作顺序。不可满足则 needs_input 并返回空 edits。只输出 JSON '+JSON.stringify(schema);
  const rules='每条 description 只写一行叙述，不用中英文冒号、对白或编号。required_actions 是定稿的动作原文，每个短语须逐字、依序出现在本场叙述中，不能换主语、近义改写或只写在 reason 里。只改场地和可拍走位。不能假定独立家具相连、移动或能承重。需要连续支撑面时优先在同一个已确认的平面完成。若 history 有校验问题，在原稿上重做并逐项修正。';
  const raw=await model.complete({system:rules+system,input,schema});
  const patch=typeof raw==='string'?JSON.parse(unwrapJsonFence(raw)):raw;
  validateShape(schema,patch,'script_repair');
  if(patch.status==='needs_input')return {status:patch.status,reason:patch.reason};
  let colonIssue;
  for(const {id,description} of patch.edits){
    if(!editable.has(id)||/[\n\r]|\[D\d+\]/.test(description))throw new NodeFailure('REPAIR_LOCKED','修订超出叙述行权限 '+id);
    if(/[:：]/.test(description)){
      // Never turn a speaker line into prose. Reject the entire proposal,
      // including a narrative colon, and only allow the latter to be redrafted.
      if(!/^[^:：]*[，,。；][^:：]*[:：]/u.test(description))
        throw new NodeFailure('REPAIR_LOCKED','修订超出叙述行权限 '+id);
      colonIssue=id+' 的叙述含冒号，请改为不含冒号的单行描述，不能写对白';
    }
    rows[editable.get(id)]=description;
    editable.delete(id);
  }
  if(colonIssue)return {status:'invalid_description',reason:colonIssue};
  const script=rows.join('');
  if(script===scene.script)throw new NodeFailure('REPAIR_DUPLICATE','剧本没有有效修改');
  return {status:'repaired',reason:patch.reason,script};
}
