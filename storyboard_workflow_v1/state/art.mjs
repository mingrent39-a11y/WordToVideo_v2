import { join } from 'node:path';
import { conflict, hash, objectPath, storeObject } from './manager.mjs';
import { imageType, local, portable, readImage } from './images.mjs';

export const artScope = ws => ws.script_stage?.art_scope;
export const artPrefix = ws => 'art_asset/'+artScope(ws)+'/';
export const artSlot = (ws,kind,id) => artPrefix(ws)+kind+'/'+id;
export const artGroup = kind => kind==='character' ? 'characters' : kind==='prop' ? 'props' : null;
const kinds=['character','prop'];
const digest=value=>hash(JSON.stringify(value??null));

export function recordArt(store,ws,stage,baseId,requestId) {
  const items=[];
  for(const kind of kinds) {
    const group=artGroup(kind);
    for(const asset of stage?.[group]??[]) {
      if(asset.status!=='succeeded' || asset.revision_id) continue;
      const {image:path,id,...details}=asset;
      if(!id) throw conflict('美术资产缺少 ID');
      const bytes=readImage(ws.run_dir,path);
      const image=storeObject(store.root,bytes,imageType(bytes));
      const plan=stage.asset_plan?.[group]?.find(entry=>entry.id===id);
      const dependencies=[
        {source:'art_plan/'+kind+'/'+id,selector:'design',hash:digest(plan??details),purpose:'generation'},
        {source:'art_plan',selector:'visual_style',hash:digest(stage.visual_style),purpose:'generation'},
      ];
      const inputHash=digest([dependencies,stage.model]);
      items.push({slot:artSlot(ws,kind,id),kind:kind+'_image',entityIds:[id],inputHash,outputHash:image.sha,
        data:portable({kind,metadata:{id,...details},plan,style:stage.visual_style,model:stage.model,
          image:image.sha,type:image.type,input_fingerprint:inputHash},ws.run_dir),
        assets:[{...image,role:'image'}],dependencies});
    }
  }
  return items.length ? store.saveCandidates({requestId,baseId,node:'art_asset',items}).revisions : {};
}

// 保留未出图的条目及场景绑定。已发布的图片、外观和对应设计必须一起切换。
export function resolveArt(store,ws,selections,affected) {
  const previous=ws.art_stage;
  if(!artScope(ws)) return previous;
  const selected=Object.entries(selections).filter(([key,id])=>id && key.startsWith(artPrefix(ws)));
  const input=ws.script_stage.script_scope && ws.script_stage.packages?.art_input;
  if(!selected.length && (!input || !previous)) return previous;
  const stage={...previous,output_dir:join(ws.run_dir,'05_media','art'),run_dir:ws.run_dir,
    downstream_bindings:{scene_views_by_location:{},...previous?.downstream_bindings}};
  const plan={...previous?.asset_plan};
  for(const kind of kinds) {
    const group=artGroup(kind);
    const assets=new Map((previous?.[group]??[]).map(a=>[a.id,a]));
    const designs=new Map((plan[group]??[]).map(a=>[a.id,a]));
    if(input) {
      const source=new Map(input[group].map(a=>[a.id,a]));
      for(const id of new Set([...assets.keys(),...designs.keys(),...source.keys()])) {
        const slot=artSlot(ws,kind,id);
        if(selections[slot]) continue;
        const asset=assets.get(id);
        if(asset?.revision_id) {
          affected?.add(slot);
          affected?.add('art_asset/'+kind+'/'+id);
        }
        if(!source.has(id)) {assets.delete(id);designs.delete(id);continue;}
        if(!asset || asset.revision_id || asset.status==='succeeded' || asset.status==='stale') {
          assets.set(id,{id,name:source.get(id).name,status:'stale',issue:'剧本已更新，请重新生成美术资产'});
          designs.delete(id);
        }
      }
      stage.visual_style=input.visual_style;
    }
    for(const [key,revision_id] of selected) {
      if(!key.startsWith(artSlot(ws,kind,''))) continue;
      const rev=store.getRevision(revision_id);
      const data=local(rev.data,ws.run_dir);
      const {metadata,image,type}=data, {id}=metadata;
      if(assets.get(id)?.revision_id!==revision_id) {
        affected?.add(key);
        affected?.add('art_asset/'+kind+'/'+id);
      }
      const asset={...metadata,image:objectPath(ws.run_dir,image,type),image_sha:image,revision_id,version:rev.version};
      try { store.readObject(image); }
      catch { asset.status='missing'; asset.issue='美术图片缺失或损坏'; }
      assets.set(id,asset);
      if(data.plan) designs.set(id,data.plan);
      stage.visual_style??=data.style;
      stage.model??=data.model;
    }
    stage[group]=[...assets.values()];
    plan[group]=[...designs.values()];
    stage.downstream_bindings[kind+'_images']=Object.fromEntries(stage[group]
      .filter(a=>a.status==='succeeded').map(a=>[a.id,kind==='character'
        ? {id:a.id,appearance:a.fixed_appearance,images:[a.image]}
        : {id:a.id,name:a.name,image:a.image}]));
  }
  if(previous?.asset_plan || plan.characters.length || plan.props.length)
    stage.asset_plan={...plan,visual_style:stage.visual_style};
  const planned=[...stage.characters,...stage.props.filter(a=>a.needs_reference_image!==false)];
  const succeeded=planned.filter(a=>a.status==='succeeded').length;
  stage.all_ready=succeeded===planned.length;
  if(input) stage.pending_assets=planned.filter(a=>a.status!=='succeeded').map(a=>a.id);
  stage.status=stage.all_ready?'succeeded':succeeded?'partial':'failed';
  stage.summary={...stage.summary,characters:stage.characters.length,props:stage.props.length,
    total_planned_images:planned.length,succeeded_images:succeeded,failed_or_skipped_images:planned.length-succeeded};
  return stage;
}

// 兼容早期只记录了相对文件名的首帧。登记后旧文件仍在，不能用它判断当前选图。
export function artInputs(ws) {
  const inputs=new Map();
  for(const kind of kinds) {
    const bindings=ws.art_stage?.downstream_bindings?.[kind+'_images']??{};
    for(const asset of ws.art_stage?.[artGroup(kind)]??[]) {
      const {id}=asset;
      for(const key of [artSlot(ws,kind,id),'art_asset/'+kind+'/'+id]) inputs.set(key,asset);
    }
    for(const [id,binding] of Object.entries(bindings)) {
      const key='art_asset/'+kind+'/'+id;
      if(!inputs.has(key)) inputs.set(key,{id,status:'succeeded',fixed_appearance:binding.appearance,
        name:binding.name,image:binding.image??binding.images?.[0]??binding});
    }
  }
  return inputs;
}
