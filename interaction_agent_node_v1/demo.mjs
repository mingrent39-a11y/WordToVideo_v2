import {mkdir,mkdtemp} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {runCli} from './cli.mjs';

export const dialogue = [
  ['我想做个关于告别的短片，还没想好故事。',{
    intent:'discuss',reply:'可以拍照相馆最后一天营业，也可以拍父亲送女儿搬家。你想从哪一个开始？',
    proposals:[{label:'照相馆',description:'最后一位客人来取照片。'},{label:'搬家',description:'父亲送女儿搬家。'}]
  }],
  ['第二个。30 秒，没有对白。',{
    intent:'discuss',reply:'父亲反复把一盏旧台灯塞进行李，女儿每次都拿出来。要把原因留到最后吗？',
    notes:[{topic:'对白',kind:'preference',summary:'用动作表达，不写对白',quote:'没有对白'}],
    proposals:[{label:'台灯',description:'父女反复取放旧台灯，最后揭示原因。'}]
  }],
  ['先别改，给我两个结尾比较一下。',{
    intent:'discuss',reply:'A，女儿把灯留在父亲床边，照亮他摊开的书。B，父亲打开箱子，里面是女儿买的新灯。A 更克制，B 更意外。',
    proposals:[{label:'A 留下旧灯',description:'女儿把灯留给父亲。'},{label:'B 新灯',description:'父亲收到一盏新灯。'}]
  }],
  ['用 A，别煽情，其余你定，出一版。',{
    intent:'edit',reply:'我把告别放在最后一次开灯的动作里，父女都没有回头。',selected:['p3_1'],
    notes:[{topic:'情绪',kind:'rejection',summary:'避免煽情',quote:'别煽情'}],
    patch:{brief:{theme:'父女告别',target_duration_sec:30,dialogue_mode:'none',tone:'克制'},outline:{
      title:'那盏旧台灯',logline:'搬家时，父女都想把家里唯一的台灯留给对方。',
      characters:{upsert:[{id:'father',name:'父亲'},{id:'daughter',name:'女儿'}]},
      props:{upsert:[{id:'lamp',name:'旧台灯'}]},
      story_beats:{upsert:[
        {id:'b1',summary:'父亲抱着台灯，看女儿把最后一件外套塞进行李箱。',entity_ids:['father','daughter','lamp']},
        {id:'b2',summary:'父亲把灯塞进箱子，女儿拿出来。他又腾出一个角落。'},
        {id:'b3',summary:'女儿把灯放在父亲床头，摁亮开关。光落在摊开的书上，门轻轻合上。'}
      ]},suggestions:{upsert:[{id:'style',text:'把场景放在傍晚，保留屋里的自然光。'}]}
    }}
  }],
  ['只改开头，父亲别一上来就出现。',{
    intent:'edit',reply:'开头留给女儿独自收拾，后两段沿用。',
    patch:{outline:{story_beats:{upsert:[{id:'b1',summary:'女儿独自在窗边叠好外套，箱里只剩一个角落。',entity_ids:['daughter']}]}}}
  }],
  ['还是用上一版开头。',{
    intent:'restore',reply:'已恢复上一版开头。',restore:{revision:1,beat_id:'b1'}
  }]
];

export async function demo(root,write=console.log) {
  await mkdir(root,{recursive:true,mode:0o700});
  const dir = await mkdtemp(join(root,'demo-'));
  write('离线演示 · 使用预设模型答复，逐轮从磁盘恢复会话');
  for (const [user,response] of dialogue) {
    write('\n你 · '+user);
    await runCli(['--session',dir,'--message',user],{model:{complete:()=>response},write});
  }
  const s = await runCli(['--session',dir,'--message','/approve'],{write});
  await runCli(['--session',dir,'--message','/export'],{write});
  write('会话目录 '+dir);
  return {s,dir};
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await demo(fileURLToPath(new URL('./runs',import.meta.url)));
}
