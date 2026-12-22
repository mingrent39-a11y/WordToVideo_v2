import {tool} from '@langchain/core/tools';
import {z} from 'zod';

// 同一份严格契约用于模型工具和本地 HTTP。项目、密钥、上游输入和所有批准凭证都不属于模型参数。
const id=z.string().min(1).max(200).regex(/^[^\s/\\\x00-\x1f]+$/);
const stateId=z.string().regex(/^[0-9a-f]{64}$/);
const shot_ids=z.array(id).min(1).max(200).describe('项目中的镜号列表，单镜也传数组');
const generation={
  mode:z.enum(['preview','execute']).optional().describe('省略时仅预检。execute 需要 state_id 和唯一 request_id'),
  state_id:stateId.optional().describe('从 get_project_state 获取，修改后重新读取'),
  request_id:id.optional().describe('一次操作一个 ID，重试沿用同一 ID 和相同参数'),
};
const all=z.literal(true).optional().describe('明确要求整个节点时传 true，不可与局部范围混用');
const scenes={all,scene_id:id.optional()};
const shots={all,shot_ids:shot_ids.optional()};
const regenerate=z.boolean().optional().describe('明确重做已可复用的目标时传 true');
const nodes={
  outline:['generate_outline','起草或修改一轮大纲，定稿由用户确认',{
    source_text:z.string().min(1).max(60000).optional().describe('仅第一轮可传原文'),
    user_text:z.string().min(1).max(12000).optional(),
    selected_options:z.record(id,z.number().int().min(0)).optional().describe('本轮用户所选的选项，以组名映射到从 0 开始的序号'),
  }],
  script:['generate_script','根据已确认的大纲生成剧本及动作、美术、场景输入包',{regenerate}],
  action:['generate_action','拆解动作序列，指定 scene_id 或 all',{...scenes,regenerate}],
  atlas:['generate_atlas','按当前剧本的地点和项目风格匹配场景图集，优先保留项目选择',{regenerate}],
  art:['generate_art','生成美术资产，指定 asset_kind 和 asset_id 重画单项，或 all',{
    all,asset_kind:z.enum(['character','prop']).optional(),asset_id:id.optional(),regenerate,
  }],
  storyboard:['generate_storyboard','根据动作和图集生成分镜，指定 scene_id 或 all',{...scenes,regenerate}],
  camera:['generate_camera','为指定 shot_ids 或全部镜头 all 架设机位',{...shots,regenerate}],
  keyframe:['generate_keyframe','为指定 shot_ids 或全部镜头 all 生成首帧，沿用已采用的参考和修订要求',{...shots,regenerate}],
  seedance:['generate_video','按 shot_ids 发起视频生成前的人工预审，等待用户确认后由工作台提交。不能批准或付费',{shot_ids,regenerate}],
};
export const directorNodes=Object.keys(nodes);
export const generationTools=Object.fromEntries(Object.entries(nodes).map(([node,[name]])=>[node,name]));
const definitions=[
  {name:'get_project_state',description:'只读项目概览。按 view 分页查询大纲、场次、镜头、角色道具、地点、当前版本及依赖、增量计划和任务。指定 slot_id 查已发布历史。',
    schema:z.strictObject({
      view:z.enum(['overview','outline','scenes','shots','assets','locations','versions','plan','jobs']).optional(),
      node:z.enum(directorNodes).optional().describe('仅用于 plan 或 versions'),
      scene_id:id.optional().describe('仅用于 scenes 或 shots'),shot_id:id.optional().describe('仅用于 shots'),
      asset_id:id.optional().describe('仅用于 assets'),slot_id:z.string().min(1).max(500).optional().describe('仅用于 versions'),
      offset:z.number().int().min(0).optional(),limit:z.number().int().min(1).max(50).optional(),
    })},
  {name:'get_job_status',description:'按 job_id 查询本项目任务，运行中不能当作完成',schema:z.strictObject({job_id:id})},
  ...Object.entries(nodes).map(([node,[name,description,fields]])=>({
    name,node,description:description+'。默认只预检，执行需 mode=execute、state_id、request_id。',
    schema:z.strictObject({...generation,...fields}),
  })),
];

export const badInput=message=>Object.assign(Error(message),{statusCode:400});
export function parseDirectorCall(name,args={}) {
  const entry=definitions.find(item=>item.name===name);
  if(!entry) throw badInput('未知的导演工具');
  const result=entry.schema.safeParse(args);
  if(!result.success) throw badInput('工具参数无效，请检查 '+[...new Set(result.error.issues.map(i=>i.path[0]??'参数名或多余字段'))].join('、'));
  return {name,node:entry.node,args:result.data};
}
export function directorCatalog() {
  return definitions.map(({name,node,description,schema})=>({
    name,node,description,input_schema:z.toJSONSchema(schema,{io:'input'}),read_only:!node,
  }));
}

// 独立进程复用工作台的项目和任务锁。地址只由宿主配置，模型不能指定网关或跳转目标。
function workbenchClient(port) {
  if(!Number.isInteger(port) || port<1 || port>65535) throw badInput('工作台端口无效');
  return async input=>{
    const response=await fetch('http://127.0.0.1:'+port+'/api/director/tools/call',{
      method:'POST',redirect:'error',headers:{'content-type':'application/json'},body:JSON.stringify(input),
    });
    const data=await response.json();
    if(!response.ok) throw Object.assign(Error(data.error??'工作台请求失败'),{statusCode:response.status});
    return data;
  };
}

// 由宿主绑定项目。同进程传入 call 即可直接调用，不回环 HTTP。
export function createDirectorTools({session_id,port=Number(process.env.WORKFLOW_PORT||3790),call=workbenchClient(port)}) {
  if(!/^outline-[a-f0-9]{8}$/.test(session_id) || typeof call!=='function')throw badInput('请绑定有效项目和调用入口');
  return definitions.map(({name,description,schema})=>tool(
    args=>call({session_id,name,args}),{name,description,schema},
  ));
}
