import assert from 'node:assert/strict';
import {resolve,dirname,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';
import {existsSync,mkdirSync,writeFileSync,readFileSync,statSync,constants,copyFileSync,unlinkSync} from 'node:fs';
import {here,track,read,save} from './run.mjs';
import {hash,out} from './verify-story.mjs';

const bin=name=>{const path=resolve(here,'../../../tools/ffmpeg/bin',name+'.exe');return existsSync(path)?path:name};
function run(name,args){
  const r=spawnSync(bin(name),args,{windowsHide:true,maxBuffer:24*1024*1024,timeout:1200000});
  if(r.status!==0||r.error||r.stderr.length)throw Error(name+' '+(r.error||r.stderr.toString('utf8').slice(-1000)));
  return r.stdout;
}
export const ffmpeg=args=>run('ffmpeg',['-nostdin','-hide_banner','-loglevel','error','-xerror','-filter_threads','2',...args]);
export const probe=src=>JSON.parse(run('ffprobe',['-v','error','-show_format','-show_streams','-show_chapters','-of','json',src]));
// FFmpeg's expression parser can reject a long left-deep sum with an
// allocation error, even for a tiny frame. Keep the parse tree balanced.
export function frameSelector(times) {
  assert(times.length&&times.every((t,i)=>Number.isSafeInteger(t)&&t>=0&&(!i||times[i-1]<t)));
  function sum(lo,hi){
    if(hi-lo<=12)return times.slice(lo,hi).map(n=>'eq(n,'+n+')').join('+');
    const mid=Math.floor((lo+hi)/2);
    return '('+sum(lo,mid)+')+('+sum(mid,hi)+')';
  }
  return "select='"+sum(0,times.length)+"'";
}
const fit=(w,h)=>'scale='+w+':'+h+':force_original_aspect_ratio=decrease:force_divisible_by=2:flags=lanczos,pad='+w+':'+h+':(ow-iw)/2:(oh-ih)/2:color=black,setsar=1';
export function imageInfo(b){
  if(b.readUInt32BE(0)===0x89504e47&&b.readUInt32BE(4)===0x0d0a1a0a)return {format:'png',width:b.readUInt32BE(16),height:b.readUInt32BE(20),bits:b[24],type:b[25]};
  if(b.readUInt16BE(0)===0xffd8){
    for(let i=2;i+10<b.length&&b[i]===255;){
      if([0xc0,0xc1,0xc2,0xc3].includes(b[i+1]))return {format:'jpg',width:b.readUInt16BE(i+7),height:b.readUInt16BE(i+5),bits:b[i+4],type:b[i+9]};
      i+=2+b.readUInt16BE(i+2);
    }
  }
  throw Error('预期 PNG 或 JPEG');
}
export function makePreview(row,dir,output,{width,height}){
  const {timeline,scenes,target,title,id,ratio}=row;
  assert(timeline?.length&&scenes?.length&&target>0);
  const [rx,ry]=ratio.split(':').map(Number);
  assert(width%2===0&&height%2===0&&width*ry===height*rx);
  const fps=24,frames=target*fps;
  let current=0;
  const entries=timeline.map((shot,i)=>{
    assert.equal(shot.start,current);
    current+=shot.seconds;
    assert.equal(shot.end,current);
    assert(Number.isSafeInteger(current*fps)&&shot.seconds>0);
    const src=resolve(shot.file);
    assert(!src.includes("'")&&!src.includes('\n'));
    const data=readFileSync(src);
    assert.equal(hash(data),shot.sha256);
    const file="file '"+src.replaceAll('\\','/')+"'";
    return {file,stamp:file+'\noption framerate 24\nduration '+shot.seconds,source:imageInfo(data),src,index:i};
  });
  assert.equal(current,target);
  mkdirSync(dir,{recursive:true});
  mkdirSync(dirname(output),{recursive:true});
  const list=join(dir,'shots.ffconcat'),chapters=join(dir,'scenes.ffmeta');
  // Mixed formats would make concat reinitialize its input codec or filter
  // graph. Make a temporary lossless, uniform video input only in that case.
  const common=new Set(entries.map(e=>JSON.stringify(e.source)));
  if(common.size>1||entries[0].source.format!=='png'){
    for(const item of entries){
      const name='frame-'+String(item.index+1).padStart(3,'0')+'.png';
      ffmpeg(['-y','-i',item.src,'-vf',fit(width,height)+',format=rgb24','-frames:v','1','-threads','1','-update','1',join(dir,name)]);
      item.file="file '"+name+"'";
      item.stamp=item.file+'\noption framerate 24\nduration '+timeline[item.index].seconds;
    }
  }
  writeFileSync(list,['ffconcat version 1.0',...entries.map(e=>e.stamp),entries.at(-1).file,'option framerate 24',''].join('\n'));
  const esc=x=>x.replace(/[\\=;#\n]/g,c=>'\\'+c);
  writeFileSync(chapters,[';FFMETADATA1','title='+esc(title+(row.variant?' '+row.variant:'')+' · 静音分镜预演'),
    'comment=每镜按核定时长展示首帧，供核对分镜和节奏',
    ...scenes.map((s,i)=>['[CHAPTER]','TIMEBASE=1/1000','START='+Math.round(s.start*1000),'END='+Math.round(s.end*1000),
      'title='+esc(String(i+1).padStart(2,'0')+'　'+s.location)].join('\n')),''].join('\n'));
  const input=['-f','concat','-safe','0','-i',list];
  const keytimes=timeline.map(s=>s.start).join(',');
  const temp=join(dir,'encoding.mp4');
  const filter=fit(width,height)+',format=yuv420p';
  ffmpeg(['-y',...input,'-f','ffmetadata','-i',chapters,'-map','0:v:0','-map_metadata','1','-map_chapters','1','-an',
    '-vf',filter+',fps=24:start_time=0','-frames:v',String(frames),'-t',String(target),
    '-c:v','libx264','-threads','3','-crf','17','-preset','veryfast','-tune','stillimage',
    '-force_key_frames',keytimes,'-g','240','-pix_fmt','yuv420p','-movflags','+faststart',temp]);
  const data=probe(temp);
  const videos=data.streams.filter(s=>s.codec_type==='video');
  assert.equal(videos.length,1);
  const v=videos[0];
  assert.equal(v.codec_name,'h264');
  assert.equal(v.width,width);
  assert.equal(v.height,height);
  assert.equal(v.pix_fmt,'yuv420p');
  assert.equal(v.avg_frame_rate,'24/1');
  assert.equal(Number(v.nb_frames),frames);
  assert.equal(Number(v.duration),target);
  assert.equal(Number(data.format.duration),target);
  assert(!data.streams.some(s=>s.codec_type==='audio'));
  assert.equal(data.chapters.length,scenes.length);
  for(const [i,c] of data.chapters.entries()){
    assert.equal(Number(c.start_time),scenes[i].start);
    assert.equal(Number(c.end_time),scenes[i].end);
  }
  // Decode all frames, compare the first and last frame of each shot with the
  // intended source. A duration-only check would miss a shifted or lost cut.
  const small=rx>ry?[96,54]:rx<ry?[54,96]:[72,72];
  const down='scale='+small.join(':')+':flags=area,format=rgb24';
  const raw=['-fps_mode','passthrough','-threads','1','-c:v','rawvideo','-f','rawvideo','pipe:1'];
  const sources=ffmpeg([...input,'-vf',filter+','+down,'-frames:v',String(timeline.length),...raw]);
  const times=timeline.flatMap(s=>[s.start*fps,s.end*fps-1]);
  const picks=frameSelector(times);
  const cuts=ffmpeg(['-threads','3','-i',temp,'-vf',picks+','+down,...raw]);
  const stride=small[0]*small[1]*3;
  assert.equal(cuts.length,stride*times.length);
  assert.equal(sources.length,stride*timeline.length);
  const errors=times.map((t,i)=>{
    let ae=0;
    for(let p=0;p<stride;p++)ae+=Math.abs(cuts[i*stride+p]-sources[Math.floor(i/2)*stride+p]);
    return +(ae/stride).toFixed(3);
  });
  const peak=Math.max(...errors);
  assert(peak<6,'片段首尾图与源帧差异过大 '+errors.map((e,i)=>e>=6?times[i]+'='+e:'').filter(Boolean).join(' '));
  const digest=hash(readFileSync(temp));
  if(existsSync(output))assert.equal(hash(readFileSync(output)),digest,'存在另一版预演，请先核实');
  else copyFileSync(temp,output,constants.COPYFILE_EXCL);
  assert.equal(hash(readFileSync(output)),digest);
  unlinkSync(temp);
  return {id,codec:'h264',format:'yuv420p',width,height,fps,frames,seconds:Number(v.duration),chapters:data.chapters.length,
    audio:false,decoded:true,checkedFrames:times.length,maxMeanError:peak,bytes:statSync(output).size,sha256:digest,
    sources:hash(JSON.stringify(timeline.map(s=>[s.sha256,s.start,s.end])))};
}

export function exportPreview(id){
  const row=read(join(out,'cases',id+'.json'));
  assert.equal(id,row.id);
  assert.equal(row.issues.length,0);
  const output=join(out,'previews',id+'.mp4'),receipt=join(out,'previews',id+'.json');
  const data={...row,timeline:row.timeline.map(s=>({...s,file:join(out,s.file)}))};
  if(existsSync(receipt)){
    const result=read(receipt);
    assert.equal(result.sha256,hash(readFileSync(output)));
    assert.equal(result.sources,hash(JSON.stringify(row.timeline.map(s=>[s.sha256,s.start,s.end]))));
    return result;
  }
  const dims={'16:9':[1536,864],'9:16':[864,1536],'1:1':[1024,1024]};
  const [width,height]=dims[row.ratio];
  const summary=makePreview(data,join(track,'encode',id),output,{width,height});
  writeFileSync(receipt,JSON.stringify(summary,null,2)+'\n');
  return summary;
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  for(const id of process.argv.slice(2)){
    assert(/^(0[1-9]|10)$/.test(id));
    console.log(new Date().toISOString(),'preview',id);
    console.log(exportPreview(id));
  }
}
