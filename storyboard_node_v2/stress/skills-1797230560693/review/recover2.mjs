import fs from 'node:fs';
import {assemble,saveStoryboard} from '../../../node.mjs';
import {unwrapJsonFence} from '../../../../shared/unwrap-json-fence.mjs';
const dir='../02-scene_001/',read=f=>JSON.parse(unwrapJsonFence(fs.readFileSync(dir+f,'utf8')));
const input=read('input.json'),plan=read('plan.json'),frames=read('frames.json'),video=read('attempt-4.txt');
const shots=plan.shots.map(s=>{
 const spec=video[s.shot_id];
 if(spec.action_sequence.length!==1)throw Error('ambiguous mapping');
 const parts=spec.characters.map(c=>c.performance_direction?c.id+' '+c.performance_direction:'');
 spec.action_sequence[0].performance_direction+=' '+parts.join(' ');
 spec.characters=spec.characters.map(({id})=>({id}));
 return {opening_camera:s.opening_camera,transition_to_next:s.transition_to_next,first_frame:frames[s.shot_id],shot_spec:spec}
});
const r=assemble(input,{status:'ready',issues:[],shots});
console.log(r.status,r.draft.status);
await saveStoryboard(r,'normalized-02');
