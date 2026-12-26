import assert from 'node:assert/strict';
import {join,resolve,relative,sep} from 'node:path';
import {fileURLToPath} from 'node:url';
import {existsSync,readFileSync,writeFileSync,mkdirSync,copyFileSync,constants,readdirSync} from 'node:fs';
import {read,project,cases,track} from './run.mjs';
import {hash,out,atlas} from './verify-story.mjs';
import {ffmpeg,imageInfo,exportPreview,frameSelector} from './preview.mjs';
import {readyBench,inspectCase} from './export-case.mjs';

const pad=(s,n=2)=>String(s).padStart(n,'0');
export const asTime=(t,sep='.')=>{
  const ms=Math.round(t*1000);
  assert(Number.isSafeInteger(ms)&&ms>=0);
  return [Math.floor(ms/3600000),Math.floor(ms/60000)%60,Math.floor(ms/1000)%60].map(v=>pad(v)).join(':')+sep+pad(ms%1000,3);
};
export function cuesFrom(row,shots){
  const cues=[],lines=[];
  assert.equal(row.timeline.length,shots.length);
  for(const [i,s] of row.timeline.entries()){
    const sh=shots[i];
    assert.equal(sh.shot_id,s.id);
    let t=0;
    const spoken=[];
    for(const a of sh.video_spec.action_sequence){
      assert.equal(a.start_sec,t);
      assert(a.end_sec>t&&a.end_sec<=s.seconds);
      t=a.end_sec;
      const quote=a.dialogues.map(d=>d.speaker+': '+d.line);
      if(quote.length){
        spoken.push(...quote);
        cues.push({start:s.start+a.start_sec,end:s.start+a.end_sec,text:quote.join('\n')});
      }
    }
    assert.equal(t,s.seconds);
    assert.deepEqual(spoken,s.dialogue);
    lines.push(...spoken);
  }
  assert.deepEqual(lines,row.lines);
  const tracks=[];
  if(cues.length)tracks.push({kind:'dialogue',label:row.id==='02'?'English':'对白',lang:row.id==='02'?'en':'zh',cues});
  for(const [key,label] of [['subtitle','短字幕'],['narration','旁白稿']]){
    const items=row.scenes.filter(s=>s[key]).map(s=>({start:s.start,end:s.end,text:s[key]}));
    if(items.length)tracks.push({kind:key,label,lang:'zh',cues:items});
  }
  return tracks;
}
export function renderCaptions(cues,vtt){
  const sep=vtt?'.':',';
  let last=0;
  const parts=cues.map(({start,end,text},i)=>{
    assert(start>=last&&end>start&&text.trim().length>0&&!text.includes('\n\n'));
    last=end;
    return [String(i+1),asTime(start,sep)+' --> '+asTime(end,sep),vtt?text.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;'):text].join('\n');
  });
  return (vtt?'WEBVTT\n\n':'\ufeff')+parts.join('\n\n')+'\n\n';
}
function artFor(c,w,dir){
  const root='art/'+c.id+'/';
  const art=[];
  mkdirSync(join(out,root),{recursive:true});
  for(const [group,kind] of [['characters','character'],['props','prop']]){
    for(const asset of w.art_stage[group]){
      assert.equal(asset.status,'succeeded');
      assert(/^[\w-]+$/.test(asset.id));
      const name=w.script_stage.script[group].find(x=>x.id===asset.id)?.name??asset.name;
      assert(name);
      const remaining=relative(dir,asset.image);
      assert(remaining!==''&&remaining!=='..'&&!remaining.startsWith('..'+sep)&&!remaining.includes(':'));
      const data=readFileSync(asset.image);
      const {format,width,height}=imageInfo(data);
      const file=root+kind+'-'+asset.id+'.'+format;
      assert.equal(hash(data),asset.image_sha);
      if(!existsSync(join(out,file)))copyFileSync(asset.image,join(out,file),constants.COPYFILE_EXCL);
      assert.equal(hash(readFileSync(join(out,file))),asset.image_sha);
      art.push({kind,id:asset.id,name,file,width,height,sha256:asset.image_sha,description:asset.fixed_appearance});
    }
  }
  return art;
}
function thumbsFor(row,proof){
  const prefix='previews/thumbs/'+row.id+'/';
  const folder=join(out,prefix);
  const prev=join(track,row.id+'-thumbs.json');
  const prior=existsSync(prev)?read(prev):null;
  const w=row.ratio==='1:1'?288:row.ratio==='9:16'?216:384;
  const h=row.ratio==='1:1'?288:row.ratio==='9:16'?384:216;
  const cached=prior?.video===proof.sha256&&prior?.width===w&&prior?.items?.length===row.timeline.length&&
    prior.items.every(item=>existsSync(join(out,item.file))&&hash(readFileSync(join(out,item.file)))===item.sha256);
  if(cached)return prior.items;
  mkdirSync(folder,{recursive:true});
  const cuts=frameSelector(row.timeline.map(s=>s.start*proof.fps));
  ffmpeg(['-y','-threads','3','-i',join(out,row.preview),'-vf',cuts+',scale='+w+':'+h+':flags=area',
    '-q:v','3','-fps_mode','passthrough','-threads','1',join(folder,'%03d.jpg')]);
  const items=row.timeline.map((s,i)=>{
    const file=prefix+pad(i+1,3)+'.jpg';
    const b=readFileSync(join(out,file));
    const {width,height}=imageInfo(b);
    assert.equal(width,w);assert.equal(height,h);
    return {file,sha256:hash(b)};
  });
  assert.equal(readdirSync(folder).length,items.length);
  writeFileSync(prev,JSON.stringify({width:w,video:proof.sha256,items},null,2)+'\n');
  return items;
}
export function pageData(c){
  const id=c.id,dir=join(readyBench,project(id,readyBench));
  const w=read(join(dir,'workspace_state.json'));
  const row=read(join(out,'cases',id+'.json'));
  assert.deepEqual(JSON.parse(JSON.stringify(inspectCase(id))),row);
  const proof=exportPreview(id);
  const art=artFor(c,w,dir);
  const tracks=cuesFrom(row,w.storyboard_stage.storyboard_sheet.shots);
  for(const tr of tracks){
    mkdirSync(join(out,'previews','captions'),{recursive:true});
    for(const type of ['srt','vtt']){
      tr[type]='previews/captions/'+id+'.'+tr.kind+'.'+type;
      writeFileSync(join(out,tr[type]),renderCaptions(tr.cues,type==='vtt'));
    }
  }
  const thumbs=thumbsFor(row,proof);
  const locations=[...new Set(row.sequence)].map(name=>{
    const place=atlas.find(p=>p.name===name&&p.style===c.style);
    assert(place,name);
    return {name,key:place.key};
  });
  const view={id,genre:c.genre,focus:c.focus,check:c.check,logline:w.script_stage.script.logline,
    locations,art,tracks,thumbs,sha256:proof.sha256};
  writeFileSync(join(out,'previews',id+'.play.json'),JSON.stringify(view,null,2)+'\n');
  console.log(id,thumbs.length,'cuts',art.length,'refs',tracks.map(tr=>tr.kind+' '+tr.cues.length).join(' / '));
  return view;
}
export const available=()=>cases.filter(c=>existsSync(join(out,'previews',c.id+'.json')));
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const ids=process.argv.slice(2).filter(s=>/^\d\d$/.test(s));
  const subset=ids.length?cases.filter(c=>ids.includes(c.id)):process.argv.includes('--partial')?available():cases;
  for(const c of subset)pageData(c);
}
