import assert from 'node:assert/strict';
import {join} from 'node:path';
import {writeFileSync,readFileSync,readdirSync,existsSync} from 'node:fs';
import {cases,read,file,here} from './run.mjs';
import {hash,out,atlas,stateFor} from './verify-story.mjs';
import {ffmpeg,imageInfo} from './preview.mjs';

const dir=join(out,'plates'),records=[];
const used=new Set(atlas.flatMap(p=>p.files.map(f=>f.sha256)));
assert.equal(used.size,40);
for(const loc of atlas){
  for(const f of loc.files){
    assert.equal(hash(readFileSync(join(out,'atlas',loc.key,f.image))),f.sha256);
    const input=read(join(out,'atlas',loc.key,f.prompt));
    for(const ref of input.refs??[])assert(existsSync(join(out,'atlas',loc.key,ref)));
  }
}
for(const name of readdirSync(dir).filter(name=>name.endsWith('.png'))){
  const key=name.slice(0,-4);
  assert(/^[a-z-]+$/.test(key));
  const packet=read(join(dir,key+'.json'));
  const path=join(dir,name),bytes=readFileSync(path);
  const info=imageInfo(bytes);
  const sha=hash(bytes);
  assert.equal(sha,packet.sha256);
  assert.equal('plates/'+name,packet.image);
  assert.equal(info.width,packet.width);
  assert.equal(info.height,packet.height);
  assert.equal(info.format,'png');
  assert.equal(packet.source,'built-in image_gen');
  assert(!used.has(sha));
  used.add(sha);
  ffmpeg(['-i',path,'-f','null','-']);
  const location=atlas.find(p=>packet.name.startsWith(p.name+' '));
  const references=packet.reference_images.map(ref=>{
    assert(/^(atlas|plates)\/[a-z/-]+\.png$/.test(ref));
    return {file:ref,sha256:hash(readFileSync(join(out,ref)))};
  });
  const shots=[];
  for(const c of cases){
    for(const [n,value] of Object.entries(read(join(here,'reframe.json'))[c.id]??{})){
      if(value!==key)continue;
      const r=read(join(out,'cases',c.id+'.json')).timeline[Number(n)-1];
      assert.equal(r.location,location.name);
      assert.equal(r.camera_sha256,sha);
      shots.push({id:c.id,number:r.number,shot:r.id});
    }
    if(!existsSync(file(c.id,'offline')))continue;
    const entry=read(file(c.id,'offline'));
    if(entry.node!=='camera')continue;
    const selected=entry.saved.filter(f=>f.source===key);
    if(!selected.length)continue;
    const w=stateFor(c.id);
    for(const f of selected){
      assert.equal(f.sha256,sha);
      const shot=w.storyboard_stage.storyboard_sheet.shots.find(s=>s.shot_id===f.scene);
      assert.equal(shot.location.name,location.name);
      const camera=w.camera_fallback_stage.results.find(r=>r.shot_id===f.scene);
      assert.equal(hash(readFileSync(camera.camera_base_image)),sha);
      shots.push({id:c.id,number:shot.global_index,shot:shot.shot_id});
    }
  }
  records.push({key,name:packet.name,location:location.key,src:packet.image,width:info.width,height:info.height,
    sha256:sha,prompt:'plates/'+key+'.json',references,shots});
}
records.sort((a,b)=>b.shots.length-a.shots.length);
const count=records.reduce((s,p)=>s+p.shots.length,0);
assert(records.length>=4&&count>=20);
const full={standard:40,plates:records.length,images:used.size,applications:count,locations:atlas,extra:records};
writeFileSync(join(out,'scenes.json'),JSON.stringify(full,null,2)+'\n');
const links=records.map(p=>{
  const title=p.name.split(' · ')[1];
  const groups=Object.groupBy(p.shots,s=>s.id);
  const uses=Object.entries(groups).map(([id,list])=>'<div><b>'+id+'　'+cases.find(c=>c.id===id).title+'</b><br>第 '+list.map(s=>s.number).join('、')+' 镜</div>').join('');
  const refs=p.references.map((r,i)=>'<a href="../'+r.file+'">参考图 '+(i+1)+'</a>').join('');
  return '<article id="'+p.key+'"><a class="pic" href="../'+p.src+'"><img src="../'+p.src+'" alt="'+p.name+'"></a><section>'+
    '<small>'+p.name.split(' · ')[0]+'　/　'+p.width+' × '+p.height+'</small><h2>'+title+'</h2>'+uses+
    '<footer><a href="../'+p.src+'" download>原图 ↓</a><a href="../'+p.prompt+'">提示词</a>'+refs+
    '<a href="../atlas/index.html#'+p.location+'">四向图 ↗</a></footer></section></article>';
}).join('');
const page=`<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>补充机位 · 海湾场景图集</title><style>
*{box-sizing:border-box}body{background:#f5f4ee;margin:0;color:#193630;font:15px/1.7 "Microsoft YaHei UI","PingFang SC",sans-serif}
main{margin:auto;width:min(1180px,92%);padding:42px 0 80px}a{color:#126354;text-underline-offset:5px}
header,footer{display:flex;gap:15px;flex-wrap:wrap;align-items:center}header b{margin-right:auto;color:#126354;letter-spacing:.1em}
h1{font-size:clamp(28px,4vw,48px);margin:28px 0 0;font-weight:650}p,small{color:#526d66}p{margin:0 0 28px}
.grid{display:grid;grid-template-columns:1fr 1fr;gap:20px}
article{background:#fffdf8;border:1px solid #dddfd5;border-radius:12px;overflow:hidden;display:flex;flex-direction:column}
.pic{height:min(48vw,440px);display:block;text-align:center;background:#e6e9df}.pic img{height:100%;width:100%;object-fit:contain;display:block}
section{padding:20px 24px;display:flex;flex-direction:column;flex:1}h2{margin:3px 0 10px;line-height:1.4}
section div{margin-bottom:16px;color:#526d66}section b{color:#193630}footer{margin-top:auto;padding:12px 0 3px;border-top:1px solid #e1e5dc;font-size:14px}
@media(max-width:760px){.grid{grid-template-columns:1fr}.pic{height:min(90vw,485px)}main{padding-top:25px}}
</style><main><header><b>WTV / 02</b><a href="../atlas/index.html">返回四向图集</a><a href="../scenes.json">图片与镜号清单</a></header>
<h1>补充机位</h1><p>${records.length} 张专用空景，覆盖 ${count} 个镜头。点击图片可看原图。下方的镜号按每条片子的播放顺序编号。</p><div class="grid">${links}</div></main></html>`;
writeFileSync(join(dir,'index.html'),page);
console.log('checked',used.size,'original PNGs and',count,'special camera references');
