import {castMentions,incidentalCastRule} from '../shared/creative-cast.mjs';
import {plateRule,supportRule} from '../shared/storyboard/plate.mjs';

// The art package is project-wide. Scene links, named actors and speakers
// establish eligibility, never a requirement to put someone on screen.
export function sceneCast(characters,context,actions){
  if(!context?.beat_id || !Array.isArray(context.entity_ids))return characters;
  const allowed=new Set(context.entity_ids);
  const mentions=castMentions(characters);
  for(const {action,dialogues} of actions){
    for(const {person} of mentions(action))allowed.add(person.id);
    for(const {speaker} of dialogues){
      const person=characters.find(c=>c.id===speaker||c.name===speaker);
      if(person)allowed.add(person.id);
    }
  }
  return characters.filter(c=>allowed.has(c.id));
}

export const subjectRules=[
  '执行原始动作时统一遵守以下绑定规则。',
  'characters 是可绑定的正式角色。visible、offscreen、首帧 characters[].name、整镜 characters[].id 仅用其中的 ID。两张状态表互斥，正式角色只露局部也算可见。关联但本场没有行动、位置或台词依据者两表都省略，不能让相似身份、同阵营或其他时期的角色代演。',
  incidentalCastRule,
  '原动作已写明的匿名执行人或局部不填上述 ID 表，也不列为道具。规划把起点、动作、落点写在 change 和 camera_intent，首帧仅把当下已可见的部分写入 content，整镜写入 scene_layout、performance_direction。仅有这些人时人物表留空仍可拍摄。不要在成图描述中解释登记状态。',
  'props 是可复用参考资产，已登记且身份、时代吻合的沿用名称。原动作明示的其他可移动物、交通工具、消耗品和附件可按原文名称与形态写入道具状态，无需单独 ID 或参考图。无参考图的主体在首帧 state 和表演中写清原文支持的时代、轮廓与识别特征，跨镜保持一致。绝不能借用不同时代、不同用途的相似资产。',
  plateRule,supportRule,
  '按原文在首帧或表演时加入烟尘及剧情引起的破损等状态变化。相对地标自行安排方向、远近和因果路径，未给出精确尺寸不阻塞。缺少必要固定地标、指定参考、独立身份或明确要求互斥仍返回 needs_input。'
].join('\n');

export function subjectFeedback(characters){
  const ids=characters.map(c=>c.id);
  return '重新核对角色与道具的绑定。'+(ids.length?'本场可用的正式角色 ID 仅有 '+ids.join('、')+'。':'本场无可绑定角色，所有人物 ID 表留空。')+
    '只修正登记方式和调度，保留原文要求的主体和全部可见结果。不要把道具、地标、匿名执行人或局部填成人物 ID，不要申请为这些内容新增 ID。固定地标、指定参考和独立身份确实缺失时仍须报告。';
}

// Retry a binding misunderstanding once with the original evidence. Never
// turn a refusal into a valid shot or reinterpret a missing set as a prop.
export function canReconcileSubjects(issues,request){
  const text=issues.join('\n');
  if(!/(?:角色\s*(?:表|库|名单|ID)|人物\s*(?:表|库|名单|ID)|资产|道具\s*(?:表|库|ID)|登记|注册|characters|entity_ids|(?:缺少|没有|补充|分配|指定).{0,8}ID)/i.test(text)
    || !/(?:缺|无|没有|未|不在|不能|无法|不含|不符|补|登记|确认|提供|指定)/.test(text))return false;
  if(/互斥|硬性|指定参考|必须使用|独立身份|实名|对白说话人|未知说话人|缺少地点|缺少视图|固定地标|固定结构|补造|扩图|补.{0,12}(?:视图|底图)|更换.{0,6}(?:视图|底图)|无法同时满足/.test(text))return false;
  const actions=request.action_sequence??(request.shots??[]).flatMap(s=>s.original_actions??s.beats??[]);
  return actions.some(a=>text.includes(a.action_id)) ||
    request.shots?.some(s=>text.includes(s.shot_id))===true;
}
