import {check,patch,defaults,emptyDraft,relationKey as keyOf} from './contracts.mjs';
import {isDeepStrictEqual as equal} from 'node:util';

const plain=v=>v!=null && Object.getPrototypeOf(v)===Object.prototype;
export {validateRelations} from './contracts.mjs';
const symmetric=new Set(['friend_of','teammate_of','classmate_of']);
export function relationsFor(d,personId){
  return d.relationships.flatMap(({subject_id:a,relation,object_id:b})=>{
    if(a===personId)return [{relation,target_id:b}];
    if(b!==personId)return [];
    const reverse={teacher_of:'student_of',parent_of:'child_of',grandparent_of:'grandchild_of'};
    return [{relation:reverse[relation]??relation,target_id:a}];
  });
}
// 已保存的旧会话按旧版约定把列出的实体作为出镜实体，绝不原地改写档案。
function legacyRelations(people){
  const map=new Map();
  const names=new Map([['学生','teacher_of'],['老师','teacher_of'],['爷爷','grandparent_of'],
    ['孙子','grandparent_of'],['同学','classmate_of'],['同班同学','classmate_of'],['项目搭档','teammate_of'],['朋友','friend_of']]);
  for(const c of people) for(const r of c.relationships??[]){
    const relation=names.get(r.relation);
    if(!relation) throw Error('旧关系方向需手动核对 '+r.relation);
    let [a,b]=[c.id,r.target_id];
    if(['老师','爷爷'].includes(r.relation)) [a,b]=[b,a];
    const edge={subject_id:a,relation,object_id:b};
    const prior=map.get(keyOf(edge));
    if(prior && !symmetric.has(relation) && prior.subject_id!==a) throw Error('旧关系方向冲突');
    if(!prior) map.set(keyOf(edge),edge);
  }
  return [...map.values()];
}
export function upgrade(previous){
  const s=structuredClone(previous);
  if(s.schema_version===2) return s;
  const old=s.draft;
  s.draft=emptyDraft();
  old.relationships??=legacyRelations(old.characters??[]);
  for(const c of old.characters??[]) delete c.relationships;
  for(const k of Object.keys(defaults)) for(const x of old[k]??[]) x.visibility??='on_screen';
  s.draft=normalizeUpdates(s.draft,old);
  s.draft={...emptyDraft(),...s.draft};
  s.schema_version=2;
  return s;
}

// 传输可以只发送本轮出现的字段。状态和交付始终保留全套键。
export function normalizeUpdates(draft,updates){
  if(!plain(updates)) throw Error('更新应为对象');
  const normalized=structuredClone(updates);
  for(const [k,v] of Object.entries(normalized)){
    if(Object.hasOwn(defaults,k) && Array.isArray(v)){
      normalized[k]=v.map(item=>{
        if(!plain(item)) throw Error(k+' 成员格式错误');
        const old=draft[k].find(x=>x.id===item.id);
        return {...structuredClone(defaults[k]),...old,...item};
      });
    }else if(Object.hasOwn(draft,k) && plain(draft[k]) && plain(v)){
      normalized[k]={...draft[k],...v};
    }
  }
  check(patch,normalized);
  return normalized;
}

export function apply(s,updates,source){
  const values=normalizeUpdates(s.draft,updates);
  for(const [k,v] of Object.entries(values)){
    const old=s.draft[k];
    if(equal(old,v))continue;
    if(Object.hasOwn(defaults,k)){
      for(const item of old){
        const next=v.find(x=>x.id===item.id);
        if(!next) throw Error('禁止覆盖时丢失实体或更改 ID '+item.id+'，删除请单独指定 remove_ids');
        if(item.name!==next.name && source!=='user') throw Error('更名请手动确认 '+item.id);
        if(v.some(x=>x.id!==item.id && x.name===item.name)) throw Error('禁止调换 ID');
      }
    }
    s.draft[k]=v;
    s.provenance[k]=source;
  }
}

export function removeEntities(s,ids){
  if(!Array.isArray(ids)||new Set(ids).size!==ids.length)throw Error('删除 ID 无效');
  for(const id of ids){
    const key=Object.keys(defaults).find(k=>s.draft[k].some(x=>x.id===id));
    if(!key) throw Error('未知删除对象 '+id);
    s.draft[key]=s.draft[key].filter(x=>x.id!==id);
    s.draft.relationships=s.draft.relationships.filter(r=>r.subject_id!==id && r.object_id!==id);
    s.provenance[key]='user';
  }
}
