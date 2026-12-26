import {isDeepStrictEqual as equal} from 'node:util';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ATLAS_DIR,INDEX_PATH, resolveAtlasPath } from '../../scene_atlas_node_v2/library/node.mjs';
import {localEntries} from '../../scene_atlas_node_v2/library/local-atlas.mjs';
import { VIEW_DIRECTIONS } from '../../scene_atlas_node_v2/library/types.mjs';
import { hash, conflict, objectPath, storeObject } from './manager.mjs';
import { imageType, readImage } from './images.mjs';

export const atlasScope=ws=>ws.script_stage?.atlas_scope;
export const atlasPrefix=ws=>'scene_atlas/'+atlasScope(ws)+'/';
export const atlasManifest=ws=>atlasPrefix(ws)+'manifest';
export const atlasSlot=(ws,location,direction)=>atlasPrefix(ws)+encodeURIComponent(location)+'/'+direction;
const digest=value=>hash(JSON.stringify(value));
export const readyAtlas=stage=>stage?.all_ready && Object.keys(stage.bindings??{}).length>0;
export const viewOf=(stage,id)=>stage?.view_versions?.find(v=>v.view_id===id);

export function atlasImageHashes(stage,location) {
  const views=stage?.view_versions?.filter(view=>view.location_id===location);
  if(views?.length) return Object.fromEntries(views.map(view=>[view.view_id,view.image_sha]));
}

// 增量补配保留未选地点的手动视角。图集匹配器仍返回完整场景包。
export function retainLocations(previous,stage,locationIds) {
  const retain=new Set();
  if(!locationIds || !previous?.scene) return retain;
  for(const [id,views] of Object.entries(previous.bindings)) {
    if(locationIds.includes(id) || !stage.bindings[id]) continue;
    stage.bindings[id]=views;
    stage.matched=stage.matched.map(m=>m.location_id===id?previous.matched.find(old=>old.location_id===id):m);
    stage.scene.locations=stage.scene.locations.map(l=>l.id===id?previous.scene.locations.find(old=>old.id===id):l);
    retain.add(id);
  }
  return retain;
}

function catalog() {
  const {entries}=JSON.parse(readFileSync(INDEX_PATH,'utf8'));
  entries.push(...localEntries(ATLAS_DIR));
  return new Map(entries.filter(e=>e.status==='ready').map(e=>[e.atlas_id,e]));
}

const layout=views=>views?.map(({id,angle,adjacent_view_ids})=>({id,angle,adjacent_view_ids}));
export function boardAtlasChange(input,stage) {
  const id=input.location_id;
  if(!equal(layout(input.atlas?.bindings?.[id]),layout(stage?.bindings?.[id]))) return 'atlas.layout';
  const hashes=input.atlas?.image_hashes;
  if(hashes && !equal(hashes,atlasImageHashes(stage,id))) return 'atlas.images';
}

function atlasLayout(stage) {
  return Object.fromEntries(Object.entries(stage.bindings).map(([id,views])=>[id,layout(views)]));
}
export const layoutHash=stage=>digest(atlasLayout(stage));

function imageItem(store,ws,location,direction,entry,file,atlasId) {
  if(!VIEW_DIRECTIONS.includes(direction)) throw conflict('无效的图集视角');
  const source=entry?.views[direction];
  const registered=source && resolveAtlasPath(source.image);
  // 旧图集可能引用库内原图。只允许读取已登记的该方向原图或项目内的文件。
  const bytes=registered && file===registered
    ? readFileSync(registered) : readImage(ws.run_dir,file);
  const type=imageType(bytes);
  if(type==='image/png' && (bytes.length<45 || bytes.toString('ascii',bytes.length-8,bytes.length-4)!=='IEND'))
    throw conflict('图集图片损坏或截断');
  const image=storeObject(store.root,bytes,type);
  const profile=entry?.framing_aliases && {aliases:entry.framing_aliases,anchors:source.framing_anchors??{},
    seats:entry.framing_seats,faces:source.framing_faces,direction:{front:0,right:90,back:180,left:-90}[direction]};
  const dependencies=[{source:'atlas_library/'+atlasId,selector:direction,hash:image.sha,purpose:'generation'}];
  const data={location_id:location,direction,view_id:location+'-'+direction,atlas_id:atlasId,
    image:image.sha,type,profile};
  return {slot:atlasSlot(ws,location,direction),kind:'scene_view',entityIds:[location,direction],
    inputHash:digest(data),outputHash:image.sha,data,assets:[{...image,role:'image'}],dependencies};
}

export function manifestItem(ws,stage) {
  const {input,matched,styles_used,style_requested,node_id,scene}=stage;
  const data={input,matched,styles_used,style_requested,node_id,scene,bindings:atlasLayout(stage)};
  const layoutDigest=layoutHash(stage);
  if(stage.unmatched?.length) data.unmatched=stage.unmatched;
  return {slot:atlasManifest(ws),kind:'scene_manifest',entityIds:[],inputHash:digest(data),
    outputHash:layoutDigest,data,assets:[],dependencies:[
      {source:'script',selector:'scene_input',hash:digest(input??null),purpose:'generation'}]};
}

export function recordAtlas(store,ws,stage,requestId,retain=new Set(),base=store.openSnapshot()) {
  const items=[],index=catalog();
  const {matched}=stage;
  const manifest=manifestItem(ws,stage);
  // 重新匹配同一套原图不会增加空版本。
  function include(item) {
    const current=base.selections[item.slot];
    if(!current || digest(store.getRevision(current).data)!==item.inputHash) items.push(item);
  }
  include(manifest);
  for(const [location,views] of Object.entries(stage.bindings)) {
    if(retain.has(location)) continue;
    const atlasId=matched?.find(m=>m.location_id===location)?.atlas_id;
    if(views.length!==4) throw conflict('每个地点必须具备完整四视图');
    for(const direction of VIEW_DIRECTIONS) {
      const binding=views.find(v=>v.id===location+'-'+direction);
      if(!binding?.image) throw conflict('缺少场景图 '+location+'-'+direction);
      include(imageItem(store,ws,location,direction,index.get(atlasId),binding.image,atlasId));
    }
  }
  return items.length ? store.saveCandidates({baseId:base.id,requestId,node:'scene_atlas',items}).revisions : {};
}

export function candidateView(store,ws,{request_id,base_id,location_id,direction,atlas_id}) {
  const entry=catalog().get(atlas_id);
  const view=viewOf(ws.atlas_stage,location_id+'-'+direction);
  if(!entry || !view || !VIEW_DIRECTIONS.includes(direction)) throw conflict('未找到该地点、视角或已入库图集');
  const item=imageItem(store,ws,location_id,direction,entry,resolveAtlasPath(entry.views[direction].image),atlas_id);
  if(ws.atlas_stage.scene && item.data.type!=='image/png') throw conflict('场景包需要 PNG 图片');
  if(store.head!==base_id) throw conflict('项目已有新版本，请刷新');
  return store.saveCandidates({baseId:base_id,requestId:request_id,node:'scene_atlas',items:[item]}).revisions[item.slot];
}

export function resolveAtlas(store,ws,selections,affected,override) {
  const manifest=selections[atlasManifest(ws)];
  if(!atlasScope(ws) || !manifest) return ws.atlas_stage;
  const data=override??store.getRevision(manifest).data;
  const unmatched=data.unmatched??[];
  const stage={...data,status:unmatched.length?'needs_input':'ready',all_ready:!unmatched.length,unmatched,
    issues:[],errors:unmatched.map(p=>p.message??'请为「'+p.name+'」补选场景图集'),view_versions:[],manifest_id:manifest};
  if(stage.scene) {
    stage.sceneRoot=join(ws.run_dir,'01_scene_atlas','current');
    stage.sceneFile=join(stage.sceneRoot,'scene.json');
  }
  const verified=new Map();
  for(const [location,bindings] of Object.entries(stage.bindings)) {
    for(const binding of bindings) {
      const direction=binding.id.slice(location.length+1);
      const slot=atlasSlot(ws,location,direction);
      const rev=store.getRevision(selections[slot]);
      const {image,type,view_id,atlas_id,profile}=rev.data;
      if(view_id!==binding.id || slot!==rev.slot_id) throw conflict('场景视角引用不匹配');
      binding.image=objectPath(ws.run_dir,image,type);
      if(!verified.has(image)) {
        try {store.readObject(image);verified.set(image,true);}
        catch {verified.set(image,false);}
      }
      const valid=verified.get(image);
      if(!valid) {
        stage.all_ready=false;
        stage.status='missing';
        stage.errors.push(view_id+' 图片丢失或损坏');
      }
      const previous=viewOf(ws.atlas_stage,view_id);
      if(affected && previous?.revision_id!==rev.id) affected.add(view_id);
      stage.view_versions.push({view_id,location_id:location,direction,atlas_id,slot,profile,
        image:binding.image,image_sha:image,version:rev.version,revision_id:rev.id,status:valid?'succeeded':'missing'});
    }
  }
  return stage;
}
