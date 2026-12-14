import {runTurn,savePackages} from './node.mjs';
import {pathToFileURL} from 'node:url';
export const source_text="Mike: What's the matter?\nJohn: I'm worried about our school project.";
const choice=(field,title,a,b)=>({field,title,options:[a,b].map(([label,value])=>({label,value}))});
const characters=[{id:'mike',name:'Mike',visibility:'on_screen'},{id:'john',name:'John',visibility:'on_screen'}];
const relationship=[{subject_id:'mike',relation:'classmate_of',object_id:'john'}];
const replies=[
  {updates:{title:'学校项目',logline:'Mike 询问 John 遇到了什么问题，John 表示自己正为学校项目担忧。',characters},
    assistant_reply:'课文没有交代人物关系和地点，请确认这两项设定。',
    option_groups:[choice('relationships','两人是什么关系？',['同学',relationship],['暂不指定',[]]),choice('locations','故事发生在哪里？',
      ['教室',[{id:'classroom',name:'教室',type:'classroom',visibility:'on_screen'}]],['走廊',[{id:'hallway',name:'走廊',type:'corridor',visibility:'on_screen'}]])]},
  {updates:{},assistant_reply:'地点已确定，请选择画风和镜头风格。',option_groups:[
    choice('visual_style','希望采用什么画风？',['温暖3D',{style_id:'3d_animation',label:'温暖3D'}],['极简自然光',{style_id:'minimal_soft',label:'极简自然光'}]),
    choice('camera_feel','希望镜头给人什么感受？',['自然纪实',{label:'自然纪实'}],['电影感',{label:'电影感'}])]},
  {updates:{},assistant_reply:'请选择目标时长。',option_groups:[
    choice('target_duration_range','整片多长？',['15–25秒',{min_sec:15,max_sec:25}],['30–45秒',{min_sec:30,max_sec:45}])]},
  {updates:{},assistant_reply:'请核对原文台词、人物关系、地点和创作要求，确认后定稿。',option_groups:[]}
];
export const mock={complete:({input})=>replies[input.turn_number-1]};
export const turns=[{source_text},{selected_options:{locations:0,relationships:0}},
  {selected_options:{visual_style:0,camera_feel:0}},{selected_options:{target_duration_range:0}}];
export async function demo(){
  let state;
  for(const turn of turns) state=await runTurn(state?.session,turn,mock);
  return runTurn(state.session,{confirm:true});
}
if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href){
  const result=await demo();
  if(process.argv[2]) await savePackages(result.session,process.argv[2]);
  console.log(JSON.stringify(result.packages,null,2));
}
