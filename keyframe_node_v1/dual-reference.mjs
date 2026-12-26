import {execFile} from 'node:child_process';
import {python} from './python.mjs';
import {promisify} from 'node:util';
import {fileURLToPath} from 'node:url';
import {randomUUID} from 'node:crypto';
import {mkdir} from 'node:fs/promises';
import {resolve} from 'node:path';
import {ratioUnits} from '../shared/creative-fields.mjs';

export function dualContext(variant, shot, previous, current) {
  const a=previous?.meta,b=current?.meta;
  const spec=shot.video_spec ?? shot.shot_spec;
  return {
    variant, previous_frame:shot.first_frame,
    previous_actions:spec?.action_sequence ?? spec?.shot?.action_sequence ?? shot.action_sequence ?? [],
    previous_camera_movement:spec?.camera_movement ?? shot.camera_movement,
    same_source:Boolean(a?.source_image && a.source_image===b?.source_image),
    previous_view:a?.reference_view_id, target_view:b?.reference_view_id,
    previous_crop:a?.crop_box, target_crop:b?.crop_box,
  };
}

export function dualRules(variant) {
  const schema = {
    placements:[{character_id:'角色ID',anchor_id:null,previous_position:'起点地标',movement:'位移或原地',relative_position:'终点相对关系',
      position:'本镜位置',pose:'姿态',occlusion:'遮挡',...(variant==='D2'&&{bbox:[120,50,300,1000],head_center:[210,170]})}],
    missing:[],continuity_locks:['具体空间关系'],conflicts:[],
  };
  return [
    '图1是本镜无人机位，图2是上镜实际首帧。previous_frame 帮助识别人。按图2实际站位，对照门框、桌角等固定物及遮挡，按 previous_actions 顺序推演到上镜结束。明确走动者只移动到结束位置，转身、抬手和改变重心不等于换位。只写本镜起始状态，不提前做下一步。',
    'same_source 为真时，两幅 crop 坐标均为同一母图像素，可辅助推算取景变化，但图2可能偏移，须以实际地标校正。取景变化不能改变站位或把所有人重新均分。优先保留相对地标位置、人物间距和前后关系，允许手脚在画外。画面无法容纳必需动作时按 missing 规则处理。',
    '在每个 placements 项中增加三项非空字符串 previous_position（图2中相对地标的位置）、movement（本次实际位移或原地）、relative_position（落点相对其他人或物件的关系）。position 明确写出图1中的落位。另在根对象输出 continuity_locks 字符串数组（必须保持的空间关系）和 conflicts 字符串数组（站位与分镜构图有冲突时指出，否则为空）。',
    ...(variant==='D2' ? ['每个 placements 项还必须给出 bbox:[左,上,右,下] 表示本镜可见身体外接框，head_center:[x,y] 为可见头部中心，头部不可见用 null。均为图1整幅画面坐标，左上为原点，横纵分别归一到 0 至 1000 的整数，头中心须在框内。画幅外部不计入框。'] : []),
    '只输出符合以下结构的 JSON。placements 中每人都必须逐项填写所有键，即使原地不动也必须写 previous_position、movement、relative_position。示例数字仅演示格式，按图重算。' + JSON.stringify(schema),
    '安排不了的必入画角色填入 missing 数组，格式为 {"character_id":"角色ID","reason":"具体原因"}，确认出画时再加 reason_code="out_of_frame"。',
  ].join('\n');
}

export function dualPerson(variant, person) {
  const extra={};
  for(const field of ['previous_position','movement','relative_position']){
    if(typeof person[field]!=='string'||!person[field].trim())throw Error(person.character_id+' 缺少 '+field);
    extra[field]=person[field].trim();
  }
  if(variant==='D2'){
    const {bbox,head_center:h}=person;
    const coords=(a,n)=>Array.isArray(a)&&a.length===n&&a.every(v=>Number.isInteger(v)&&v>=0&&v<=1000);
    if(!coords(bbox,4)||bbox[0]>=bbox[2]||bbox[1]>=bbox[3])throw Error(person.character_id+' 的 bbox 无效');
    if(h!==null && (!coords(h,2)||h[0]<bbox[0]||h[0]>bbox[2]||h[1]<bbox[1]||h[1]>bbox[3]))
      throw Error(person.character_id+' 的 head_center 应在 bbox 内，头部不可见时用 null');
    Object.assign(extra,{bbox,head_center:h});
  }
  return extra;
}

export function dualSummary(result){
  const extra={};
  for(const k of ['continuity_locks','conflicts']){
    if(!Array.isArray(result[k])||result[k].some(s=>typeof s!=='string'||!s.trim()))throw Error(k+' 需要字符串数组');
    extra[k]=result[k];
  }
  return extra;
}

const run=promisify(execFile);
export async function attachLayout(plan,placement,dir,aspectRatio){
  if(!placement.placements.length)return;
  const path=resolve(dir,'layout-'+randomUUID()+'.png');
  await mkdir(dir,{recursive:true});
  const boxes=placement.placements.map(({bbox,head_center})=>[bbox,head_center]);
  const [x,y]=ratioUnits(aspectRatio);
  const unit=Math.floor(1280/Math.max(x,y));
  await run(python,['-B',fileURLToPath(new URL('./dual_layout.py',import.meta.url)),path,JSON.stringify(boxes),
    String(x*unit),String(y*unit)],{timeout:15000});
  const number=plan.roles.length+1;
  plan.roles.push({role:'layout',image_number:number,image:path});
  plan.context.reference_roles.push({role:'layout',image_number:number,subject:'本镜人物位置示意图',
    use:'数字对应 '+placement.placements.map((p,i)=>(i+1)+'='+p.character_id).join('，')+'。按框确定可见人体范围，圆心标记头部中心。只取几何位置，不要绘制数字、线框、色块或标记。'});
  placement.layout_image=path;
}
