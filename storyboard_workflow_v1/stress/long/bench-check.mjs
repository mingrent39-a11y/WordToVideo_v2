// Read-only probes of the verified copies. Run after publish, with no
// generation or approval operations. GET /media additionally tests the bytes
// served by the workbench, not only files found in the workspace.
import {existsSync,readFileSync,realpathSync,writeFileSync} from 'node:fs';
import {join,resolve,sep,delimiter} from 'node:path';
import {once} from 'node:events';
import assert from 'node:assert/strict';
import {cases,read,here,track,project,file} from './run.mjs';
import {out,hash,checkStory} from './verify-story.mjs';
import {readyBench} from './export-case.mjs';
const partial=process.argv.includes('--partial');
const records=cases.filter(c=>existsSync(file(c.id,'delivered')));
assert(partial?records.length>0:records.length===10);
const jobs=records.map(c=>({c,sid:project(c.id,readyBench),sheet:read(join(out,'cases',c.id+'.json'))}));
const result={at:new Date().toISOString(),scope:jobs.map(j=>j.c.id),kind:'GET session/state & media, localhost',projects:[],load:[]};
process.env.WORKFLOW_RUN_DIR=readyBench;
process.env.WORKFLOW_PORT='0';
process.env.PATH=resolve(here,'../../../tools/ffmpeg/bin')+delimiter+process.env.PATH;
const {server}=await import('../../server.mjs');
if(!server.listening)await once(server,'listening');
const origin='http://127.0.0.1:'+server.address().port+'/api/';
async function get(route){
  const r=await fetch(origin+route,{redirect:'error',signal:AbortSignal.timeout(180000)});
  assert.equal(r.status,200,route.split('?')[0]+' HTTP '+r.status);
  return r;
}
const api=async path=>(await get(path)).json();
const runBatch=async(list,n,fn)=>{
  const queue=list.slice();
  await Promise.all(Array.from({length:Math.min(list.length,n)},async()=>{
    while(queue.length)await fn(queue.shift());
  }));
};
async function checkJob({c,sid,sheet},full){
  const w=await api('session/state?session_id='+sid);
  assert.equal(w.session_id,sid);
  assert(!w.latest_job&&!w.workflow_job&&!w.art_job&&!w.seedance_stage?.results?.length);
  for(const key of ['atlas','action','storyboard','art','camera_fallback','keyframe']){
    assert(w[key+'_stage']?.all_ready,c.id+' '+key);
  }
  const shots=w.storyboard_stage.storyboard_sheet.shots,frames=w.keyframe_stage.results,angles=w.camera_fallback_stage.results;
  assert.equal(shots.length,sheet.timeline.length);
  assert.equal(frames.length,shots.length);
  assert.equal(angles.length,shots.length);
  assert.equal(shots.reduce((t,s)=>t+s.duration_seconds,0),c.target);
  const files=[];
  for(const [i,s] of sheet.timeline.entries()){
    assert.equal(shots[i].shot_id,s.id);
    assert.equal(shots[i].duration_seconds,s.seconds);
    assert.equal(shots[i].aspect_ratio,sheet.ratio);
    for(const [source,digest,field] of [[frames,s.sha256,'first_frame_image'],[angles,s.camera_sha256,'camera_base_image']]){
      const row=source.find(f=>f.shot_id===s.id);
      assert.equal(row?.freshness,'fresh',c.id+'/'+i+'/'+field);
      assert.equal(row?.status,'succeeded');
      assert.equal(row?.image_sha,digest);
      if(!full)continue;
      const absolute=realpathSync(row[field]);
      assert(absolute.startsWith(realpathSync(join(readyBench,sid))+sep),'跨项目引用');
      assert.equal(hash(readFileSync(absolute)),digest);
      if(field==='first_frame_image'){
        assert.equal(hash(readFileSync(join(out,s.file))),digest);
        if(row.manual_source)assert.equal(row.manual_source.kind,s.review.mode);
        files.push({absolute,digest});
      }
    }
  }
  if(!full)return;
  const story=checkStory(c,w);
  assert.deepEqual(story.issues,[]);
  assert.deepEqual(story.duration,sheet.duration);
  const item={id:c.id,sid,frames:files.length,seconds:c.target,cameras:angles.length,media:0,all_ready:true,bytes:0};
  await runBatch(files,3,async f=>{
    const r=await get('media?path='+encodeURIComponent(f.absolute));
    assert.match(r.headers.get('content-type'),/^image\/(png|jpeg)/);
    const bytes=Buffer.from(await r.arrayBuffer());
    assert.equal(hash(bytes),f.digest);
    item.media++;
    item.bytes+=bytes.length;
  });
  assert.equal(item.media,item.frames);
  result.projects.push(item);
  console.log(c.id,item.media+'/'+item.frames,'through GET /media');
}
const round=v=>+v.toFixed(2);
try{
  const health=await api('health');
  assert.equal(realpathSync(health.run_dir),realpathSync(readyBench));
  const online=await api('projects');
  assert(partial||online.length===jobs.length);
  for(const job of jobs){
    assert(online.some(p=>p.session_id===job.sid));
    await checkJob(job,true);
  }
  const digests=jobs.flatMap(j=>j.sheet.timeline.map(s=>s.sha256));
  assert.equal(new Set(digests).size,digests.length,'跨项目重复帧');
  const concurrency=partial?[jobs.length]:[1,2,4,jobs.length],rounds=partial?1:3;
  for(const n of concurrency){
    const values=[],fails=[];
    const started=performance.now();
    for(let i=0;i<rounds;i++){
      await runBatch(jobs.slice(i).concat(jobs.slice(0,i)),n,async job=>{
        const begin=performance.now();
        try{await checkJob(job,false);values.push(performance.now()-begin)}
        catch(e){fails.push({id:job.c.id,round:i+1,reason:String(e).slice(0,180)})}
      });
    }
    const time=performance.now()-started;
    values.sort((a,b)=>a-b);
    const q=p=>values.length?round(values[Math.ceil(values.length*p)-1]):null;
    const record={concurrency:n,rounds,passed:values.length,errors:fails.length,total_ms:round(time),p50_ms:q(.5),p95_ms:q(.95),max_ms:q(1),
      successful_per_sec:round(values.length*1000/time),failures:fails};
    result.load.push(record);
    console.log(n,record.passed,'OK',record.errors,'errors','P95',record.p95_ms);
  }
  writeFileSync(join(track,partial?'partial-check.json':'bench-check.json'),JSON.stringify(result,null,2)+'\n');
  assert(result.load.every(r=>!r.errors&&r.passed===r.rounds*jobs.length));
}finally{
  server.closeIdleConnections();
  await new Promise(done=>server.close(done));
}
