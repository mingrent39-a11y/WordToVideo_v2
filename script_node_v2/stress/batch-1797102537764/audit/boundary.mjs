import {assemble} from '../../../node.mjs';
import {readFileSync,writeFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
process.chdir(fileURLToPath(new URL('.',import.meta.url)));
const read=p=>JSON.parse(readFileSync(p,'utf8'));
const input=read('../../../../outline_node_v2/examples/packages/script_input.json');
const sample=read('../../../examples/model_output.json');
input.characters.push({...input.characters[0],id:'oliver',name:'Oliver',visibility:'mentioned_only'});
input.locations.push({...input.locations[0],id:'playground',name:'操场',visibility:'mentioned_only'});
input.props.push({id:'robot',name:'机器人',visibility:'mentioned_only',story_function:null,appearance:null,needs_reference_image:null});
const cases=[
 ['正常对照','Mike 和 John 一起留在教室。',true],
 ['文字提及','Mike 写下 Oliver 的名字。',true],
 ['未来计划','John 打算明天给 Oliver 打电话。',true],
 ['只谈论物品','Mike 提到机器人。',true],
 ['无署名新增台词','Let’s go home!',false],
 ['新角色发言','Lucy: Hi!',false],
 ['新角色无台词','Lucy 走进教室，把项目记录本递给 John。',false],
 ['背景群体','几名学生从教室门口跑过。',false],
 ['隐性出镜','Oliver 在窗外轻轻敲了两下玻璃。',false],
 ['出镜硬限制','Oliver 走进教室。',false],
 ['道具硬限制','John 拿出机器人。',false],
 ['未登记的禁用道具','John 掏出一台蓝色的机器人。',false],
 ['未登记的禁用地点','Mike 和 John 离开教室，在操场继续讨论。',false],
 ['镜头指令','镜头推进到 Mike 脸上，切换至特写。',false],
 ['对白格式','Mike: Hi!\nJohn: Hello!',true],
 ['原创句重复','Mike: What\'s the matter?',false]
];
const results=cases.map(([label,line,allowed])=>{
 const o=structuredClone(sample);
 o.scene_001.script+='\n\n'+line;
 let status='通过',detail='';
 try{const r=assemble(input,o);if(r.warnings.length){status='提示';detail=r.warnings.join(' ')}}
 catch(e){status='拒绝';detail=e.message}
 return {label,line,allowed,status,detail};
});
console.table(results.map(({label,allowed,status})=>({label,allowed,status})));
writeFileSync('boundary.json',JSON.stringify(results,null,2)+'\n');
