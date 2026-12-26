import {createHash} from 'node:crypto';
import {mkdir,readFile,readdir} from 'node:fs/promises';
import {join} from 'node:path';
import {saveJson} from '../shared/atomic-json.mjs';
import {withCostTracking} from './state/usage.mjs';
import {nodeIssue} from '../shared/node-issue.mjs';
import {buildSceneImageInput,runSceneImage} from '../scene_image_node_v1/node.mjs';
import {directions} from '../scene_image_node_v1/contracts.mjs';
import {importLocalAtlas} from '../scene_atlas_node_v2/library/local-atlas.mjs';
import {ATLAS_DIR} from '../scene_atlas_node_v2/library/node.mjs';
import {readImage} from './state/images.mjs';
import {matchSceneAtlas} from './visual-stages.mjs';

const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const digest=value=>hash(JSON.stringify(value));
const uuid=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const fail=(statusCode,message)=>{throw Object.assign(Error(message),{statusCode});};
const pending=new Map();

function context(ws,{location_id:id,style}) {
  const stage=ws.script_stage;
  const scene=stage?.script?.packages?.scene_input;
  if(ws.session?.stage!=='confirmed' || !scene) fail(400,'请先确认大纲并完成新版剧本拆场');
  if(!stage.script.scenes?.some(s=>s.location?.id===id)) fail(400,'请选择剧本中的出镜地点');
  const packet=stage.script_input??ws.session.last_result?.script_input;
  const location=scene.locations.find(l=>l.id===id);
  const original=packet?.locations?.find(l=>l.id===id);
  // 剧本编辑可以保留 ID 改变地名，旧地点的布景不应跟到新地点。
  const renamed=original?.name && original.name!==location?.name;
  const place=renamed?undefined:original;
  const constraints=(packet?.constraints??[]).filter(c=>!c.beat_id && c.entity_ids?.length===1 &&
    !renamed && c.entity_ids[0]===id && ['style','continuity','content'].includes(c.kind));
  const requirements=[place?.description,place?.time_of_day,...(place?.requirements??[]),...constraints.map(c=>c.text)]
    .filter(s=>typeof s==='string' && s.trim());
  const props=stage.script.packages.art_input?.props??stage.script.props??[];
  let input;
  try {
    input=buildSceneImageInput(scene,id,{style:style??ws.atlas_stage?.input?.style??'auto',
      aspectRatio:packet?.production_settings?.aspect_ratio,requirements,excludedProps:props.map(p=>p.name)});
  } catch(error) { fail(400,error.message); }
  const source=digest(input);
  const base_id=digest([source,ws.script_stage.revision_id,ws.atlas_stage?.manifest_id,
    ws.atlas_stage?.input,ws.atlas_stage?.view_versions?.map(v=>v.revision_id)]);
  // 避免 64 字符地点 ID 在 Windows 的候选路径中重复两次。
  return {input,source,base_id,root:join(ws.run_dir,'scene_image_candidates',id.length<=16?id:hash(id).slice(0,16))};
}

function checkBase(ws,body) {
  const current=context(ws,body);
  if(body.base_id!==current.base_id) fail(409,'剧本或图集已更新，请重新打开场景图预览');
  return current;
}

function folder(root,id) {
  if(typeof id!=='string' || !uuid.test(id)) fail(400,'场景图候选编号无效');
  return join(root,id);
}
async function readJob(root,id) {
  try { return JSON.parse(await readFile(join(folder(root,id),'job.json'),'utf8')); }
  catch(error) { if(error.code==='ENOENT') return null; throw error; }
}
const imagePath=(root,id,location,d)=>join(folder(root,id),'result','scene_package',location,d+'.png');

function summary(root,job,atlas) {
  const {id,created_at,brief,status,step,error,location_id,description,views}=job;
  const result={id,created_at,brief,status,step,error};
  if(status==='running' && pending.get(root)!==id) {
    result.status='unknown';
    result.error='服务已中断，请先核对上次模型请求，系统不会自动重发。';
  }
  if(status==='needs_review') {
    const review=job.review;
    result.description=review?.description??description;
    result.views=Object.fromEntries(directions.map(d=>[d,{
      description:views[d].description,...review?.views[d],image:imagePath(root,id,location_id,d),
    }]));
    // 同一组像素也可能对应不同的布景说明，且单张换图后整套已不再匹配。
    if(review && atlas?.matched?.some(m=>m.location_id===location_id && m.atlas_id===review.atlas_id)) {
      const active=atlas.view_versions?.filter(v=>v.location_id===location_id)??[];
      if(!active.length || directions.every(d=>active.some(v=>v.direction===d &&
          v.image_sha===views[review.views[d].source].sha))) result.current=true;
    }
  }
  return result;
}

export async function listSceneImages(ws,body) {
  const {root,input,source,base_id}=context(ws,body);
  const dirs=await readdir(root,{withFileTypes:true}).catch(error=>{
    if(error.code==='ENOENT') return [];
    throw error;
  });
  const candidates=[];
  for(const dir of dirs) {
    if(!dir.isDirectory() || !uuid.test(dir.name))continue;
    const job=await readJob(root,dir.name);
    if(job?.id===dir.name && job.source===source && job.location_id===input.location.id)
      candidates.push(summary(root,job,ws.atlas_stage));
  }
  candidates.sort((a,b)=>b.created_at.localeCompare(a.created_at));
  return {node_id:'scene_image_node_v1',input,base_id,candidates};
}

async function generate(root,job,input,models) {
  const path=join(folder(root,job.id),'job.json');
  const update=data=>saveJson(path,Object.assign(job,data));
  try {
    const {scene}=await runSceneImage(input,{...models,outputDir:join(folder(root,job.id),'result'),
      onProgress:step=>update({step})});
    const location=scene.locations[0];
    const views={};
    for(const d of directions) {
      const bytes=await readFile(imagePath(root,job.id,job.location_id,d));
      views[d]={sha:hash(bytes),description:location.views[d].description};
    }
    await update({status:'needs_review',step:'review',description:location.description,views});
  } catch(error) {
    const issue=nodeIssue(error);
    const noTextReceipt=job.step==='design' && (error.cause?.name==='TimeoutError' ||
      [408,502,503,504].includes(error.status) ||
      ['ECONNRESET','UND_ERR_SOCKET','ETIMEDOUT','UND_ERR_HEADERS_TIMEOUT','UND_ERR_BODY_TIMEOUT']
        .includes(error.code??error.cause?.cause?.code??error.cause?.code));
    const unknown=issue.code==='SUBMISSION_UNKNOWN' || error.name==='TimeoutError' || noTextReceipt;
    await update({status:unknown?'unknown':'failed',error:issue.message});
  }
}

// 先持久化请求编号，再启动模型。重放同一个请求只返回原来的记录。
export async function startSceneImage(ws,body,createModels) {
  const {root,input,source}=checkBase(ws,body);
  const {request_id:id,brief=''}=body;
  if(typeof brief!=='string' || [...brief].length>800) fail(400,'布景补充最多 800 字');
  const previous=await readJob(root,id);
  if(previous) {
    if(previous.source!==source || previous.brief!==brief) fail(409,'请求编号已用于另一份场景设计');
    return summary(root,previous,ws.atlas_stage);
  }
  if(pending.has(root)) fail(409,'这个地点正在生成场景图，请稍后查看候选');
  const models=createModels();
  pending.set(root,id);
  const job={id,source,location_id:input.location.id,brief,created_at:new Date().toISOString(),status:'running',step:'queued'};
  try {
    await mkdir(root,{recursive:true});
    await mkdir(folder(root,id));
    checkBase(ws,body);
    await saveJson(join(folder(root,id),'job.json'),job);
  } catch(error) {
    pending.delete(root);
    if(error.code==='EEXIST') fail(409,'场景图请求已登记，请检查候选记录');
    throw error;
  }
  const result=summary(root,job);
  withCostTracking(ws.run_dir,{node:'scene_image',job:id},()=>generate(root,job,{...input,brief},models))
    .catch(()=>console.error('场景图任务状态写入失败，请检查项目目录。'))
    .finally(()=>pending.delete(root));
  return result;
}

function verifiedViews(ws,root,job,edits) {
  if(edits!==undefined && (!edits || typeof edits!=='object' || Object.keys(edits).length!==4 ||
      !directions.every(d=>Object.hasOwn(edits,d)))) fail(400,'请核对四个视角');
  const views={},used=new Set();
  for(const d of directions) {
    const edit=edits?.[d];
    if(edits!==undefined && (!edit || typeof edit!=='object' ||
        Object.keys(edit).some(key=>key!=='source' && key!=='description')))
      fail(400,'视角只能指定候选图方向和地标说明');
    const src=edits===undefined?d:edit?.source;
    if(!directions.includes(src) || used.has(src))fail(400,'每个方向必须选择一张不同的候选图');
    used.add(src);
    const description=edits===undefined?job.views[d].description:edit.description;
    if(typeof description!=='string'||!description.trim())fail(400,'请填写视角说明');
    // 不接受浏览器传入的路径、图片字节或 URL，只读取该项目生成过的文件。
    const path=imagePath(root,job.id,job.location_id,src);
    let image;
    try { image=readImage(ws.run_dir,path); }
    catch {fail(409,'候选图片已丢失或损坏，请重新检查');}
    if(hash(image)!==job.views[src].sha)fail(409,'候选图片已变化，请重新检查');
    views[d]={image,description:description.trim()};
  }
  return views;
}

// 对已登记的图集只替换指定地点。其他地点保持原始单张版本，即使尚有别的地点缺图。
async function selectedStage(ws,id,entry,atlasDir) {
  const previous=ws.atlas_stage;
  const scene=ws.script_stage.script.packages.scene_input;
  const saved=previous?.input;
  const style=saved?.style??'auto';
  const atlasByLocation={...saved?.atlasByLocation,[id]:entry.atlas_id};
  const scoped=Boolean(ws.script_stage.atlas_scope && previous?.scene);
  const selected=await matchSceneAtlas({sceneInput:scoped?{...scene,locations:scene.locations.filter(l=>l.id===id)}:scene},
    {style,atlasByLocation:scoped?{[id]:entry.atlas_id}:atlasByLocation,atlasDir,runDir:join(ws.run_dir,'staging','atlas')});
  if(!scoped) return selected;
  if(!selected.all_ready) fail(409,'候选四视图未能完成图集校验');
  const locations=scene.locations.map(l=>l.id===id?selected.scene.locations[0]:previous.scene.locations.find(p=>p.id===l.id)).filter(Boolean);
  const matched=locations.map(l=>l.id===id?selected.matched[0]:previous.matched.find(p=>p.location_id===l.id));
  const unmatched=(previous.unmatched??[]).filter(l=>l.location_id!==id);
  const bindings=Object.fromEntries(locations.map(l=>[l.id,l.id===id?selected.bindings[id]:previous.bindings[l.id]]));
  return {...selected,input:{...saved,atlasByLocation},scene:{locations},bindings,matched,unmatched,
    styles_used:[...new Set([...(previous.styles_used??[]),entry.style])],
    all_ready:!unmatched.length,status:unmatched.length?'needs_input':'ready',
    issues:previous.issues?.filter(issue=>issue.location_id!==id)??[],
    errors:unmatched.map(l=>l.message??'请补选场景图集 '+l.name)};
}

export async function adoptSceneImage(ws,body,{atlasDir=ATLAS_DIR,check=()=>{},publish}) {
  const {root,input,source}=checkBase(ws,body);
  const job=await readJob(root,body.candidate_id);
  if(!job || job.id!==body.candidate_id || job.source!==source || job.location_id!==input.location.id)
    fail(409,'候选与当前地点、画风或空间要求不符');
  if(job.status!=='needs_review') fail(409,'请等待四视图生成并校验完成');
  const edits=body.views===undefined?job.review?.views:body.views;
  const views=verifiedViews(ws,root,job,edits);
  const description=body.description??job.review?.description??job.description;
  if(typeof description!=='string'||!description.trim())fail(400,'请填写空间说明');
  check();
  checkBase(ws,body);
  const entry=await importLocalAtlas({name:input.location.name,style:input.visual_style.style_id,
    description,views},{atlasDir});
  const stage=await selectedStage(ws,input.location.id,entry,atlasDir);
  check();
  checkBase(ws,body);
  const result=await publish(stage,input.location.id);
  // 将上次核对过的文字和换向保存在本项目，不改写模型原稿，也不复制图片。
  job.review={atlas_id:entry.atlas_id,description:description.trim(),
    views:Object.fromEntries(directions.map(d=>[d,{source:edits?.[d].source??d,description:views[d].description}]))};
  await saveJson(join(folder(root,job.id),'job.json'),job)
    .catch(()=>console.error('场景图已采用，未能在候选中记录本次修订。'));
  return {...result,atlas_id:entry.atlas_id};
}
