// Offline tests only. Never call pipeline/start or a generation endpoint.
import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync,readFileSync,readdirSync} from 'node:fs';
import {join,resolve,dirname,relative,sep} from 'node:path';
import {runInNewContext} from 'node:vm';
import {spawnSync} from 'node:child_process';
import {read,cases,here} from './run.mjs';

const out=resolve(here,'../../../outputs/long26');
const text=path=>readFileSync(path,'utf8');
const get=name=>read(join(out,name));
const withData={skip:existsSync(join(out,'audit.json'))?false:'压测导出文件不在当前副本中'};
const withAtlas={skip:existsSync(join(out,'atlas/manifest.json'))?false:'尚未创建图集'};
const all=cases.map(c=>c.id);
const localFfmpeg=resolve(here,'../../../tools/ffmpeg/bin/ffmpeg.exe');
const hasMedia=existsSync(localFfmpeg)||spawnSync('ffmpeg',['-version'],{windowsHide:true}).status===0;

test('10 组独立输入精确覆盖 5–10 分钟，含横竖方三种画幅',()=>{
  assert.deepEqual(all,Array.from({length:10},(_,i)=>String(i+1).padStart(2,'0')));
  assert.equal(cases.reduce((n,c)=>n+c.target,0),4200);
  assert.deepEqual([...new Set(cases.map(c=>c.ratio))].sort(),['16:9','1:1','9:16']);
  const settings=read(join(here,'places.json'));
  for(const c of cases){
    const {user_text}=read(join(here,c.id+'.json'));
    assert(c.target>=300&&c.target<=600);
    assert.equal(c.each*c.beats,c.target);
    assert(user_text.includes('《'+c.title+'》')&&user_text.includes(c.target+' 秒')&&user_text.includes(c.ratio));
    assert.equal([...user_text.matchAll(/第\d+段，/g)].length,c.beats);
    for(const p of c.places){
      const place=Object.values(settings).find(x=>x.name===p&&x.style===c.style);
      assert(user_text.includes(p));
      assert.equal(place.angles.length,4);
      assert.equal(new Set(place.angles).size,4);
    }
  }
  assert.equal(cases[0].title,cases[9].title);
  assert.notEqual(cases[0].ratio,cases[9].ratio);
  assert.equal(cases[8].places.length,6);
});
test('英文重复问句及同名项目互斥道具',()=>{
  const locked=read(join(here,'02.json')).sources[0].text.split(/\r?\n/);
  assert.equal(locked.length,16);
  assert.equal(locked[0],locked[8]);
  assert(locked.includes("Ben: I'm not sure."));
  const a=read(join(here,'01.json')).user_text,b=read(join(here,'10.json')).user_text;
  assert.match(a,/红色圆筒/);assert.match(a,/金色海星/);
  assert.match(b,/蓝色圆筒/);assert.match(b,/银色贝壳/);
});
test('时间戳进位、字幕转义与重叠拒绝',withAtlas,async()=>{
  const {asTime,renderCaptions}=await import('./site-data.mjs');
  assert.equal(asTime(3599.9996),'01:00:00.000');
  assert.equal(asTime(61.125,','),'00:01:01,125');
  assert.throws(()=>asTime(-1));
  const cues=[{start:0,end:1.25,text:'A&B: <test>\nB: ok'}];
  assert.equal(renderCaptions(cues,true),'WEBVTT\n\n1\n00:00:00.000 --> 00:00:01.250\nA&amp;B: &lt;test&gt;\nB: ok\n\n');
  assert(renderCaptions(cues,false).startsWith('\ufeff1\n00:00:00,000'));
  assert.throws(()=>renderCaptions([...cues,{start:1,end:2,text:'overlap'}],true));
  assert.throws(()=>renderCaptions([{start:1,end:1,text:'empty'}],false));
});
test('一镜多动作对齐，不允许错台词、漏动作或时间断层',withAtlas,async()=>{
  const {cuesFrom}=await import('./site-data.mjs');
  const lines=['A: hello','B: hello'];
  const row={id:'02',timeline:[{id:'a',start:8,seconds:5,dialogue:lines}],scenes:[],lines};
  const s={shot_id:'a',video_spec:{action_sequence:[{start_sec:0,end_sec:2,dialogues:[]},
    {start_sec:2,end_sec:5,dialogues:[{speaker:'A',line:'hello'},{speaker:'B',line:'hello'}]}]}};
  assert.deepEqual(cuesFrom(row,[s])[0].cues,[{start:10,end:13,text:lines.join('\n')}]);
  assert.throws(()=>cuesFrom({...row,lines:[lines[0]]},[s]));
  assert.throws(()=>cuesFrom(row,[]));
  s.video_spec.action_sequence[1].start_sec=3;
  assert.throws(()=>cuesFrom(row,[s]));
});
test('平衡采样树拒绝空集、乱序、负数、重复帧和半帧',withAtlas,async()=>{
  const {frameSelector}=await import('./preview.mjs');
  for(const invalid of [[],[1,0],[-1],[0,1,1],[0,1.2]])assert.throws(()=>frameSelector(invalid));
  assert.equal(frameSelector([0,23]),"select='eq(n,0)+eq(n,23)'");
});
test('FFmpeg 解析 112、132 和 300 项采样，逐个验证原始帧号',
  {skip:withAtlas.skip||(!hasMedia&&'缺少 FFmpeg')},async()=>{
    const {ffmpeg,frameSelector}=await import('./preview.mjs');
    const raw=['-fps_mode','passthrough','-threads','1','-c:v','rawvideo','-pix_fmt','rgb24','-f','rawvideo','pipe:1'];
    const begin=['-f','lavfi','-i','testsrc=size=32x18:rate=24:duration=25'];
    const reference=ffmpeg([...begin,...raw]);
    const stride=32*18*3;
    assert.equal(reference.length,600*stride);
    for(const n of [112,132,300]){
      const times=Array.from({length:n},(_,i)=>2*i+1);
      const data=ffmpeg([...begin,'-vf',frameSelector(times),...raw]);
      assert.equal(data.length,n*stride);
      for(const [i,source] of times.entries()){
        assert(data.subarray(i*stride,(i+1)*stride).equals(reference.subarray(source*stride,(source+1)*stride)));
      }
    }
  });
test('压测副本核对场景包、收据、实际镜数与分层来源',withData,()=>{
  const a=get('audit.json'),bank=get('library.json'),cam=get('cameras/index.json');
  assert.deepEqual([a.totals.cases,a.totals.seconds,a.totals.scenes,a.totals.actions,a.totals.shots],[10,4200,80,560,441]);
  assert.equal(a.previews.boundaries_checked,2*a.totals.shots);
  assert.equal(a.previews.encoded_frames,24*4200);
  assert.equal(a.previews.seedance_submissions,0);
  assert.equal(a.workbench.media,a.totals.shots);
  assert.deepEqual([a.workbench.requests,a.workbench.errors],[120,0]);
  assert.deepEqual([bank.total,bank.standard,bank.plates,bank.variants],[50,40,5,5]);
  assert.equal(cam.shots.filter(x=>x.partial).length,272);
  assert.equal(cam.shots.filter(x=>x.method==='generated_view').length,21);
  assert.equal(a.scenes.bindings.filter(b=>b.manual).length,1);
  assert.deepEqual(a.disruption.unconfirmed.filter(x=>x.stage==='keyframe').map(x=>x.number).sort((a,b)=>a-b),[7,9,11,12,13]);
  for(const c of a.cases){
    assert(Object.values(c.stages).every(t=>t===c.seconds));
    assert.equal(Object.values(c.selection).reduce((n,v)=>n+v,0),c.shots);
    assert.equal(c.video.checkedFrames,2*c.shots);
    assert.equal(c.video.encodedFrames,24*c.seconds);
    assert.deepEqual(get('cases/'+c.id+'.json').issues,[]);
  }
});
function localFile(file,mode,base=out){
  if(!file||file.startsWith('#')||file.startsWith('data:image/png;base64,'))return;
  const s=file.split('#')[0];
  assert.match(s,/^[\w./-]+$/);
  const dest=resolve(base,s);
  const local=relative(out,dest).split(sep).join('/');
  assert(!local.startsWith('..')&&existsSync(dest),'缺少 '+file+' in '+mode);
  if(mode==='lite')assert.match(local,/^(?:previews\/|cases\/|inputs\/|(?:report|index)\.html$|audit\.json$)/);
  if(mode==='scenes')assert.match(local,/^(?:(?:atlas|plates|variants)\/|(?:scenes|library)\.json$)/);
}
function validateLinks(markup,mode,base=out){
  for(const m of markup.matchAll(/\b(?:href|src)="([^"]*)"/g))localFile(m[1],mode,base);
}
test('轻量包、场景包与完整包的静态入口只引用包内文件',withData,()=>{
  for(const [name,mode] of [['report.html','lite'],['scenes.html','scenes'],['plates/index.html','scenes'],['atlas/index.html','scenes']]){
    const path=join(out,name);
    const html=text(path);
    validateLinks(html.split('<script>')[0],mode,dirname(path));
    assert(!html.includes('undefined 镜'));
    assert(!html.replace(/data:image\/png;base64,[^"]+/g,'[PNG]').includes('NaN'));
  }
  const str=text(join(out,'scenes.html'));
  assert.equal([...str.matchAll(/src="data:image\/png;base64,/g)].length,5);
  for(const area of ['art','atlas','plates','variants','supplement','inputs','cases','previews','cameras']){
    for(const item of readdirSync(join(out,area),{recursive:true})){
      if(!/\.(json|html|csv|srt|vtt)$/.test(item))continue;
      assert(!/(?:[a-z]:[\\/]|Bearer\s+[a-z0-9_-]{8}|sk-[a-z0-9]{16}|https?:\/\/)/i.test(text(join(out,area,item))),item);
    }
  }
});

// The tiny fake DOM below exercises the local player as JavaScript. It does
// not emulate layout, a browser's native media controls or codec support.
function page(mode){
  const html=text(join(out,mode==='lite'?'screening.html':'index.html'));
  const data=html.match(/<script id="library" type="application\/json">([\s\S]*?)<\/script>/)[1];
  const code=html.match(/<script>([\s\S]*?)<\/script>/)[1];
  assert.equal(code.trim(),text(join(here,'player.js')).trim());
  const model=JSON.parse(data),events={},location={hash:''},registry={};
  const register=(node,k,fn)=>{events[k]=fn};
  const make=(id='')=>{
    const obj={id,open:false,hidden:false,value:'',children:[],attrs:{},textContent:'',addEventListener(k,fn){register(this,k,fn)},
      setAttribute(k,v){this.attrs[k]=v},removeAttribute(k){delete this.attrs[k]},tracks:[],readyState:0,currentTime:0,
      addTextTrack(kind,label,lang){const t={kind,label,lang,cues:[],addCue(c){this.cues.push(c)}};this.tracks.push(t);return t},
      scrollIntoView(){},parentElement:{scrollIntoView(){}},load(){},pause(){this.paused=true},closest(){return null}};
    Object.defineProperty(obj,'innerHTML',{set(s){
      this.content=s;
      validateLinks(s,mode);
      if(id!=='app')return;
      for(const key of Object.keys(registry))if(!['nav','app','library'].includes(key))delete registry[key];
      for(const m of s.matchAll(/<[\w-]+\b[^>]*\bid="([\w-]+)"[^>]*>/g)){
        registry[m[1]]=make(m[1]);
        registry[m[1]].hidden=m[0].includes(' hidden');
      }
      if(registry.track)registry.track.value='0';
      if(registry.tabs)registry.tabs.children=Array.from(s.matchAll(/data-sc="\d+"/g),()=>make());
      if(registry.cuts)registry.cuts.children=Array.from(s.matchAll(/data-cut="\d+"/g),()=>make());
    },get(){return this.content??''}});
    return obj;
  };
  for(const k of ['app','nav','library'])registry[k]=make(k);
  registry.library.textContent=data;
  const ctx={document:{getElementById:k=>registry[k]??null,addEventListener(k,f){register(this,k,f)}},
    location,window:{scrollTo(){}},history:{replaceState(a,b,h){location.hash=h}},
    addEventListener(k,f){register(this,k,f)},VTTCue:class{constructor(start,end,text){Object.assign(this,{start,end,text})}}};
  runInNewContext(code,ctx,{timeout:5000});
  return {model,r:registry,hash:h=>{location.hash=h;events.hashchange()},location,
    jump:h=>events.click({target:{closest:()=>({hash:h})},button:0,preventDefault(){}}),
    key:k=>events.keydown({key:k,preventDefault(){},target:registry.app})};
}

for(const mode of ['full','lite']){
  test(mode+' 播放逻辑覆盖所有 441 个切点、章跳转、筛选、字幕与本地资源',withData,()=>{
    const {model,r,hash,jump,key}=page(mode);
    assert.equal(model.lite,mode==='lite');
    assert.equal((r.app.innerHTML.match(/class="card"/g)??[]).length,10);
    for(const f of model.films){
      const row=get('cases/'+f.id+'.json');
      assert.equal(f.timeline.length,row.timeline.length);
      hash('#'+f.id);
      const screen=r.video;
      localFile(screen.src,mode);
      assert.equal(screen.src,row.preview);
      assert.equal(screen.tracks.length,f.tracks.length);
      for(const [i,t] of screen.tracks.entries()){
        assert.equal(t.cues.length,f.tracks[i].cues.length);
        r.track.value=String(i);r.track.onchange();
        assert.equal(t.mode,'showing');
        assert(r.download.innerHTML.includes(f.tracks[i].srt));
        assert(r.download.innerHTML.includes(f.tracks[i].vtt));
      }
      if(r.track){r.track.value='-1';r.track.onchange();assert(screen.tracks.every(t=>t.mode==='disabled'))}
      assert.equal(r.cuts.children.length,row.count.shots);
      assert.equal(r.tabs.children.length,row.count.scenes);
      assert.equal(!!r.compare,mode==='full');
      if(r.compare){r.compare.open=true;r.compare.ontoggle()}
      screen.readyState=1;screen.onloadedmetadata();
      for(const [i,s]of f.timeline.entries()){
        assert.equal(s.shot,row.timeline[i].id);
        screen.currentTime=s.start;screen.ontimeupdate();
        assert.equal(r.cuts.children[i].attrs['aria-current'],'true');
        assert.equal(r.tabs.children[s.sc].attrs['aria-current'],'true');
        assert.equal(r.prev.disabled,i===0);
        assert.equal(r.next.disabled,i===f.timeline.length-1);
        if(mode==='full'){
          for(const p of [s.angle,s.original,s.camera])assert(r.layers.innerHTML.includes(p));
          if(s.variant)assert(r.layers.innerHTML.includes(s.variant));
        }else assert(!s.original&&!s.plate&&!s.camera&&!s.prompt);
        screen.currentTime=s.end-1/24;screen.onseeked();
        assert.equal(r.cuts.children[i].attrs['aria-current'],'true');
      }
      screen.currentTime=f.duration;screen.onended();
      assert(r.next.disabled);
      for(const c of f.scenes){
        jump('#'+f.id+'/'+c.n);
        assert.equal(screen.currentTime,c.start);
      }
      jump('#'+f.id+'/1');
      r.next.onclick();assert.equal(screen.currentTime,f.timeline[1].start);
      key('ArrowRight');assert.equal(screen.currentTime,f.timeline[2].start);
      key('ArrowLeft');r.prev.onclick();assert.equal(screen.currentTime,0);
      for(const k of ['auto','checkpoint','review','imagegen']){
        r.source.value=k;r.source.onchange();
        assert.equal(r.cuts.children.filter(x=>!x.hidden).length,row.count.selection[k]);
      }
      r.clear.onclick();r.camera.value='partial';r.camera.onchange();
      assert.equal(r.cuts.children.filter(x=>!x.hidden).length,f.timeline.filter(s=>s.partial).length);
      r.chapter.value='0';r.chapter.onchange();
      assert.equal(r.cuts.children.filter(x=>!x.hidden).length,f.timeline.filter(s=>s.sc===0&&s.partial).length);
      r.clear.onclick();
      screen.onerror();
      assert(screen.hidden&&!r.still.hidden&&!r.fallback.hidden);
      r.next.onclick();
      assert.equal(r.still.src,f.timeline[1].original||f.timeline[1].thumb);
      localFile(r.still.src,mode);
      hash('#');
      assert(screen.paused&&!r.video);
    }
    hash('#09/42');
    r.next.onclick();
    r.video.readyState=1;r.video.onloadedmetadata();
    assert.equal(r.video.currentTime,model.films[8].timeline[42].start);
    hash('#09/99');assert.equal(r.video.currentTime,0);
    hash('#weird');assert(!r.video);
  });
}
