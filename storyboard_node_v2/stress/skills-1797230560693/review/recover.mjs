import fs from 'node:fs';
import {assemble,saveStoryboard} from '../../../node.mjs';
import {unwrapJsonFence} from '../../../../shared/unwrap-json-fence.mjs';
const dir='../03-scene_001/',read=f=>JSON.parse(unwrapJsonFence(fs.readFileSync(dir+f,'utf8')));
const input=read('input.json'),plan=read('plan.json'),frames=read('frames.json'),video=read('attempt-4.txt');
const shots=plan.shots.map(s=>({opening_camera:s.opening_camera,transition_to_next:s.transition_to_next.split('：')[0],first_frame:frames[s.shot_id],shot_spec:video[s.shot_id]}));
const r=assemble(input,{status:'ready',issues:[],shots});
console.log(r.status,r.draft.status);
await saveStoryboard(r,'normalized-03-1');
