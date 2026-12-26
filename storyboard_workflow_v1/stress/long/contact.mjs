import {existsSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {join,resolve,relative,isAbsolute} from 'node:path';
import {fileURLToPath} from 'node:url';
import {DatabaseSync} from 'node:sqlite';
import assert from 'node:assert/strict';
import {read,track,currentBench,project,cases} from './run.mjs';
import {stateFor,hash} from './verify-story.mjs';
import {ffmpeg} from './preview.mjs';

export function montage(pictures,prefix,ratio,columns=ratio==='9:16'?5:3,rows=ratio==='9:16'?2:4) {
  assert(pictures.length);
  const width=ratio==='9:16'?252:ratio==='1:1'?330:440,height=ratio==='9:16'?448:ratio==='1:1'?330:248;
  const group=columns*rows;
  const files=[];
  for(let i=0;i<pictures.length;i+=group){
    const part=pictures.slice(i,i+group);
    const stem=prefix+String(files.length+1).padStart(2,'0');
    const output=stem+'.jpg';
    // Decoders can switch RGB/RGBA mid-list. A single concat input resets
    // the tile filter on that switch and silently drops the previous cells.
    const filter='scale='+width+':'+height+':force_original_aspect_ratio=decrease,pad='+width+':'+height+
      ':(ow-iw)/2:(oh-ih)/2:color=0x1d242a,setsar=1,format=yuvj444p';
    const inputs=part.flatMap(p=>['-threads','1','-i',p]);
    const frames=part.map((_,i)=>'['+i+':v]'+filter+'[v'+i+']');
    const coords=part.map((_,i)=>(i%columns*(width+5))+'_'+(Math.floor(i/columns)*(height+5))).join('|');
    const grid=(part.length>1?'xstack=inputs='+part.length+':layout='+coords+':fill=0x212829,':'')+
      'pad=iw+8:ih+8:4:4:color=0x212829[out]';
    frames.push(part.map((_,i)=>'[v'+i+']').join('')+grid);
    ffmpeg(['-y',...inputs,'-filter_complex_threads','2','-filter_complex',frames.join(';'),'-map','[out]',
      '-q:v','2','-frames:v','1','-update','1',output]);
    assert(existsSync(output));
    files.push(output);
  }
  return files;
}
export function contact(id,kind){
 const root=join(currentBench(id),project(id)),w=stateFor(id),shots=w.storyboard_stage.storyboard_sheet.shots;
 const dest=join(track,'proof',id);
 mkdirSync(dest,{recursive:true});
 const rows=[];
 for(const shot of shots){
   const f=w.keyframe_stage?.results?.find(r=>r.shot_id===shot.shot_id);
   const idx=shot.global_index;
   const add=(src,status,score,comment,sha)=>{
     const rel=relative(root,src);
     assert(!isAbsolute(rel)&&!rel.startsWith('..')&&existsSync(src));
     const digest=hash(readFileSync(src));
     if(sha)assert.equal(digest,sha);
     rows.push({idx,id:shot.shot_id,src,digest,status,score,comment,expected:shot.first_frame.content});
   };
   if(kind==='camera'){
     const cam=w.camera_fallback_stage?.results?.find(r=>r.shot_id===shot.shot_id);
     if(cam?.camera_base_image)add(cam.camera_base_image,cam.status,null,cam.warning,cam.image_sha);
   }else if(kind==='checkpoint'){
     const db=new DatabaseSync(join(root,'checkpoints.sqlite'),{readOnly:true});
     const files=db.prepare("select body from stage_results where key like 'quality-candidate-%' and json_extract(body,'$.frame.shot_id')=? order by rowid").all(shot.shot_id);
     db.close();
     for(const row of files){const obj=JSON.parse(row.body);add(obj.frame.first_frame_image,'saved',null,'',obj.sha)}
   }else if(kind==='versus'&&f?.status==='needs_review'){
     for(const a of f.quality_review.attempts)if(a.image)add(a.image,a.index===f.quality_review.selected?'selected':'alt',a.score,a.issues?.map(i=>i.evidence).join(' '),a.image_sha);
   }else if(kind==='pending'&&f?.status==='needs_review'){
     const q=f.quality_review;
     const a=q.attempts.find(x=>x.index===q.selected);
     add(f.candidate_image,f.status,q.score,a?.issues?.map(i=>i.evidence).join(' '),a?.image_sha);
   }else if(kind==='all'&&f?.first_frame_image){
     add(f.first_frame_image,f.status,f.quality_review?.score,null,f.image_sha);
   }
 }
 const ratio=cases.find(c=>c.id===id).ratio;
 if(!rows.length){console.log(id,kind,0);return}
 const files=montage(rows.map(r=>r.src),join(dest,kind+'-'),ratio);
 writeFileSync(join(dest,kind+'.json'),JSON.stringify(rows,null,2)+'\n');
 console.log(id,kind,files.length,'pages',rows.map(r=>r.idx+(r.score?'/'+r.score:'')).join(' '));
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 const [kind,...ids]=process.argv.slice(2);
 assert(['pending','all','camera','checkpoint','versus'].includes(kind));
 for(const id of ids)contact(id,kind);
}
