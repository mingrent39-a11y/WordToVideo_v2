import {readFileSync} from 'node:fs';
import {ATLAS_STYLES} from '../scene_atlas_node_v2/library/styles.mjs';
import {SCENE_TYPES} from '../scene_atlas_node_v2/library/types.mjs';

const {entries}=JSON.parse(readFileSync(new URL('../scene_atlas_node_v2/library/index.json',import.meta.url),'utf8'));
export const registry={
  scenes:Object.fromEntries(Object.entries(SCENE_TYPES).map(([key,s])=>[key,s.label])),
  styles:Object.fromEntries(Object.entries(ATLAS_STYLES).map(([key,s])=>[key,{
    label:s.label,
    scenes:[...new Set(entries.filter(e=>s.status==='ready' && e.status==='ready' && e.style===key
      && Object.hasOwn(SCENE_TYPES,e.scene_type)).map(e=>e.scene_type))]
  }])),
  relations:['teacher_of','classmate_of','friend_of','parent_of','grandparent_of','teammate_of']
};

export function resourceIssues(d){
  const style=d.visual_style.style_id;
  const scenes=d.locations.filter(x=>x.visibility==='on_screen' && x.type);
  const options=Object.entries(registry.styles).filter(([,s])=>s.scenes.length && scenes.every(l=>s.scenes.includes(l.type)));
  if(style && !options.some(([key])=>key===style)) return ['当前画风没有覆盖全部出镜地点的就绪图集，请更换画风、调整地点或等待资源补齐。'];
  if(!options.length) return ['当前出镜地点没有共同可用的图集风格。'];
  return [];
}
