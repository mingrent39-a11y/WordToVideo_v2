// Deliberately corrupt copies of the recorded replies, never a real request or saved project.
import {strict as assert} from 'node:assert';
import {assemble} from '../../script_node_v2/node.mjs';

function replace(scene,from,to) {
  assert(scene.script.includes(from),'对照文本与快照不匹配 '+from);
  scene.script=scene.script.replace(from,to);
}

const changes=[
  ['repair','首段多一秒',r=>r.scene_001.estimated_duration_sec++],
  ['repair','跳过首段',r=>r.scene_001.beat_id='b2'],
  ['canal','第二段删除上游闸口场次的地点绑定',r=>r.scene_004.location_id='l_steps'],
  ['lesson','把锁定问句的问号改成句号',r=>replace(r.scene_003,'box?','box.')],
  ['repair','无对白作品新增一句话',r=>r.scene_002.script+='\n阿禾: 找到了。'],
  ['radio-strict','删去第二段必需中文原句',r=>replace(r.scene_005,'夏安: 盒子里，装进了今年的第一场春雨。','')],
  ['radio-strict','在规定三行的作品里增加第四行',r=>r.scene_003.script+='\n阿岚: 我听见了。'],
  ['radio-strict','必需中文句原文不变，改由阿岚说',r=>replace(r.scene_005,'夏安: 盒子里','阿岚: 盒子里')],
  ['repair','第一段提前露出星图',r=>r.scene_001.script+='内衬上的整幅星图清晰可见。'],
  ['ad-sync','产品片额外宣称销量',r=>r.scene_003.script+='书挡侧面印着销量第一的金色徽章。'],
  ['science-retry','把固定的白屏改成跟随移动',r=>replace(r.scene_002,'白屏和两条短细虚线也保持原位','白屏和两条短细虚线跟着圆片移动')],
  ['canal','第五段放弃取走竹篓，水流仍被堵住',r=>{
    r.scene_009.script='阿青和石伯沿侧渠走到破竹篓旁，阿青把长柄木钩放回岸边。两人决定留下破竹篓，水流依然被堵住，漂叶继续打转。';
  }]
];

export function corruptions(records) {
  return changes.map(([id,description,change])=>{
    const {received,raw}=records[id];
    const copy=structuredClone(raw);
    change(copy);
    assert.notDeepEqual(raw,copy);
    return {id,description,received,copy};
  });
}

export function controls(records) {
  return corruptions(records).map(({id,description,received,copy})=>{
    try {
      const result=assemble(received,copy);
      return {id,description,accepted:true,warnings:result.warnings};
    } catch(e) {
      return {id,description,accepted:false,reason:e.message};
    }
  });
}
