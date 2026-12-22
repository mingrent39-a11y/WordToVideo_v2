import {readFile} from 'node:fs/promises';
import {runTurn} from './node.mjs';

// A frozen, synthetic example from a real model run. Replays entirely offline.
export async function classroomExample(previous=null) {
  const {brief,outline,locked_dialogue}=JSON.parse(await readFile(new URL('./fixtures/pencil.json',import.meta.url),'utf8'));
  const text=locked_dialogue.map(l=>l.speaker+': '+l.text).join('\n');
  const patch={brief,outline:Object.fromEntries(Object.entries(outline).map(([k,v])=>[k,Array.isArray(v)?{upsert:v}:v]))};
  const {session}=await runTurn(previous,{user_text:'课堂误会，18秒，用这三句锁定台词写一版。',
    sources:[{text,kind:'dialogue',name:'课堂原句'}]},
    {complete:()=>({intent:'edit',reply:'这是离线示例，三个动作段落按顺序各用一句原文。可继续改稿、审稿或检查交付。',patch})});
  return session;
}
