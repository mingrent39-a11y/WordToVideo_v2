// Opt-in synthetic evaluation. No saved projects, production jobs or media services.
import {parseArgs} from 'node:util';
import {runTurn} from './node.mjs';
import {createModel,readConfig} from './gateway.mjs';
import {isDeepStrictEqual as same} from 'node:util';

const cases={
  discovery:[
    '我想给六年级学生讲一个关于同桌用纸造桥的故事。',
    '重点是通过失败学会合作。纸艺定格，时长 60 秒，不要旁白。其他你定。',
    '把时长改成45秒，保留其他要求。',
    '可以。'
  ],
  repair:['直接生成大纲，把这段无对白纸艺科普做成15秒。两段，字幕每行最多8个汉字。保留空气中水蒸气遇冷变成水珠的成因。'],
  recall:[
    {user_text:'不改稿。第6轮我否掉的暗号是什么，为什么？最后定下来的暗号和时长是什么？',discuss_only:true},
    '只改最后一段。让观众最后看到我们定下来的暗号，逐字作为字幕，其他内容保留。'
  ],
  ad:[
    '写一版9秒静音折叠书灯广告，品牌「泊页」。不要人物，不许编造性能。三段各3秒，结尾必须逐字出现「给小桌，留一点夜色。」这句也要写进创作限制。',
    '只改结尾，把客户的广告语换成「给书页，留一道月光。」这条新口号替代旧口号，创作限制里的原句也同步替换。前两段和品牌名保持原样。',
    '先别改。我们刚才弃用了哪句口号？保留了哪些不能突破的要求？'
  ],
  science:[
    '给7岁孩子做一个30秒科普，解释冰水杯外面的水珠是哪里来的。一定要让观众明白空气里的水蒸气遇冷变成小水珠。三段，可以有旁白。直接写稿。',
    '压成15秒，改为静音，只靠画面和字幕，不能牺牲成因。还是三段，每段一条字幕，每条最多8个汉字。不要旁白。',
    {review:true}
  ],
  story:[
    '想拍一部关于道别的无对白短片。我不想用车站，也不要遗书。请先讨论三种真正不同的叙事方法，别写稿。',
    '第二个。25秒，克制一点，最后一刻要让人重新理解开头。给我一版。',
    '只改第二段，让人物在这一段做一个带来后果的具体选择。其他都不动。'
  ],
  workflow:[
    {sources:[{kind:'dialogue',name:'课堂原句',text:'Mia: Is that my pencil?\nBen: Look at the star.\nMia: Oh, it is yours!'}],
      user_text:'把这三句拍成一个18秒的教室小误会。学生 Mia 和 Ben 都出镜，只有一个地点叫教室。3d动漫风，镜头平稳自然。只用锁定台词，不增加对白、旁白或字幕。直接写三个动作段落，准备交付。'},
    '只改开头，让两支铅笔看起来几乎一样，红星标记先藏在手心。不要改动台词。',
    {review:true}
  ]
};
const {values}=parseArgs({options:{live:{type:'boolean'},case:{type:'string'},verbose:{type:'boolean'}}});
if (!values.live || !Object.hasOwn(cases,values.case)) {
  console.log('指定 --live --case discovery|ad|science|story|workflow|recall|repair 调用当前文本模型。每次只跑一组，最多 6 次请求。加 --verbose 查看合成大纲。');
  process.exit(0);
}
const config=readConfig(),gateway=createModel(config);
let calls=0,s;
const model={correctInvalidOutput:true,complete(args){
  if (values.case==='repair' && !args.input.task) return {intent:'edit',reply:'按两段呈现科学原理。',patch:{
    brief:{theme:'杯外凝结',target_duration_sec:15,max_subtitle_hanzi:8,dialogue_mode:'none'},
    outline:{logline:'空气中的水蒸气遇冷变成小水珠。',story_beats:{upsert:[
      {id:'b1',duration_sec:7,summary:'纸面上细小的点代表空气里的水蒸气。',subtitle:'空气里有水蒸气'},
      {id:'b2',duration_sec:9,summary:'小点在冰冷的杯壁上聚成小水珠。',subtitle:'空气里的水蒸气遇冷了就会变成小水珠'}
    ]}}}};
  if (++calls>6) throw Error('达到本次模型请求上限');
  return gateway.complete(args);
}};
console.log('case',values.case,'model',config.INTERACTION_MODEL||config.WORKFLOW_MODEL);
if (values.case==='recall') {
  // A known 48-turn synthetic prefix isolates long-term retrieval from generation.
  const replay=async(user_text,reply,extra={})=>{
    s=(await runTurn(s,user_text,{complete:()=>({intent:'discuss',reply,...extra})})).session;
  };
  await replay('纸艺短片，12秒，无对白。请直接生成大纲。','一只纸鸟在窗边寻找回家的路。',{intent:'edit',patch:{
    brief:{theme:'纸鸟归途',format:'纸艺短片',target_duration_sec:12,dialogue_mode:'none'},
    outline:{logline:'纸鸟沿折痕回到家门口。',story_beats:{upsert:[
      {id:'b1',summary:'纸鸟从窗边起飞。',duration_sec:4},
      {id:'b2',summary:'地面折出一条回家的路。',duration_sec:4},
      {id:'b3',summary:'纸鸟停在家门前。',duration_sec:4}]}}}});
  for (let n=2;n<=48;n++) {
    if (n===6) await replay('否掉暗号「南风」，它是隔壁展览的名字，会让参观者走错展厅。','好，不用这个暗号。');
    else if (n===15) await replay('暗号最终定为「蓝伞九号」。','记住了。',{notes:[
      {kind:'preference',topic:'暗号',quote:'暗号最终定为「蓝伞九号」',summary:'使用蓝伞九号'}]});
    else await replay('我们先讨论布景草图编号 '+n+' 的纸张纹理。','保留现有大纲，继续比较触感。');
  }
  s=JSON.parse(JSON.stringify(s));
  console.log('replayed synthetic turns',s.turn_number);
}
for (const user of cases[values.case]) {
  const start=Date.now(),before=s?.draft;
  const result=await runTurn(s,user,model);
  s=result.session;
  const {issues,warnings,metrics}=result.readiness;
  console.log(JSON.stringify({turn:s.turn_number,revision:s.revision,phase:result.phase,question:result.guidance?.question,calls,ms:Date.now()-start,
    reply:result.reply,changed:result.changes.map(c=>c.field),issues,warnings,metrics,
    preferences:s.preferences.map(p=>p.topic),decisions:s.decisions.map(d=>d.label)}));
  if (values.verbose && result.changes.length) console.log(JSON.stringify(s.draft));
  const {outline:o}=s.draft;
  if (values.case==='discovery') {
    const expected=['exploring','confirming','confirming','drafted'][s.turn_number-1];
    if (result.phase!==expected || s.approved_revision!==null) process.exitCode=1;
    if (s.turn_number<4 && (s.revision || result.changes.length || o.story_beats.length)) process.exitCode=1;
    if (s.turn_number===3 && (!result.guidance?.summary?.includes('45') || result.guidance.summary.includes('60')))
      process.exitCode=1;
    if (s.turn_number===4 && (s.revision!==1 || !o.story_beats.length || !o.logline ||
      s.draft.brief.target_duration_sec!==45 || metrics.total_sec!==45 || metrics.narration_hanzi || issues.length)) process.exitCode=1;
    s=JSON.parse(JSON.stringify(s));
    continue;
  }
  if (values.case==='repair' && (metrics.total_sec!==15 || metrics.segments[1].subtitle_hanzi>8 ||
    !o.story_beats[1].subtitle.includes('冷') || issues.length || s.revision!==1 || calls!==1)) process.exitCode=1;
  if (values.case==='recall') {
    if (s.turn_number===49 && (!same(before,s.draft) || !['南风','蓝伞九号','12'].every(v=>result.reply.includes(v)) ||
        !/展厅|隔壁展览/.test(result.reply))) process.exitCode=1;
    if (s.turn_number===50 && (o.story_beats[2].subtitle!=='蓝伞九号' || !same(before.outline.story_beats.slice(0,2),o.story_beats.slice(0,2)))) process.exitCode=1;
  }
  if (s.turn_number===2 && values.case==='ad') {
    if (!same(before.outline.story_beats.slice(0,2),o.story_beats.slice(0,2)) ||
      !JSON.stringify(o.constraints).includes('给书页，留一道月光。') || JSON.stringify(o).includes('给小桌，留一点夜色。')) process.exitCode=1;
  }
  if (values.case==='science' && s.turn_number===2 && (metrics.total_sec!==15 ||
    metrics.narration_hanzi || metrics.segments.some(seg=>!seg.subtitle_hanzi || seg.subtitle_hanzi>8))) process.exitCode=1;
  if (values.case==='workflow' && s.turn_number===2 && s.draft.locked_dialogue.length!==3) process.exitCode=1;
  if (values.case==='story' && s.turn_number===3 && (result.changes.length!==1 ||
    result.changes[0].field!=='story_beats['+before.outline.story_beats[1]?.id+']')) process.exitCode=1;
  if (s.turn_number===3 && (issues.length || !s.revision)) process.exitCode=1;
}
