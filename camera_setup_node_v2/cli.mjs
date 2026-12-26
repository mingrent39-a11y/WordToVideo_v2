import '../shared/project-env.mjs';
import {readFile} from 'node:fs/promises';
import {runCameraSetup} from './node.mjs';
const [sceneFile,cameraFile,outputDir,...args]=process.argv.slice(2);
const plan=args.filter(a=>!a.startsWith('--'));
const aspect=args.filter(a=>a.startsWith('--aspect='));
if(!outputDir||plan.length>1||aspect.length>1||args.some(a=>a.startsWith('--')&&!['--live','--review',...aspect].includes(a)))
  throw Error('用法 node cli.mjs scene.json opening_camera.json 输出目录 [boxes.json] [--aspect=16:9|9:16|1:1] [--live] [--review]');
const boxes=plan.length?JSON.parse(await readFile(plan[0],'utf8')):{};
const results=await runCameraSetup({sceneFile,cameraFile,outputDir,boxes,aspectRatio:aspect[0]?.slice(9),
  live:args.includes('--live'),review:args.includes('--review')});
for(const item of results)console.log(item.shot_id,item.status,item.camera_base_image??item.preview_image??item.issue,item.transition??'');
if(results.some(r=>r.status!=='succeeded'))process.exitCode=results.some(r=>r.status==='failed')?1:2;
