import assert from 'node:assert/strict';
import {join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {readFileSync,writeFileSync,existsSync} from 'node:fs';
import {read,here,cases} from './run.mjs';
import {out,hash} from './verify-story.mjs';
import {ffmpeg} from './preview.mjs';
const posts=[13,11,8,39,25,12,23,10,27,28];
const shots=[13,9,23,31,40,30,17,10,42,28];
const load=path=>readFileSync(join(here,path),'utf8');
const safe=x=>JSON.stringify(x).replaceAll('<','\\u003c').replaceAll('>','\\u003e').replaceAll('&','\\u0026');
export function catalog(lite=false){
  const scenes=read(join(out,'scenes.json'));
  const candidates=read(join(out,'library.json')).images.filter(p=>p.category==='variant');
  const cameras=read(join(out,'cameras','index.json')).shots;
  const films=cases.map(({id},i)=>{
    const meta=read(join(out,'previews',id+'.play.json'));
    const row=read(join(out,'cases',id+'.json'));
    const proof=read(join(out,'previews',id+'.json'));
    assert.equal(proof.sha256,meta.sha256);
    assert.equal(row.timeline.length,meta.thumbs.length);
    assert.equal(row.id,meta.id);
    const timeline=row.timeline.map((s,n)=>{
      const view=meta.locations.find(x=>x.name===s.location).key;
      const plate=scenes.extra.find(p=>p.key===s.camera);
      const cam=cameras.find(p=>p.id===id&&p.shot===s.id);
      const variant=candidates.find(p=>p.id===id&&p.number===s.number);
      assert.equal(cam.sha256,s.camera_sha256);
      assert.equal(cam.source,'atlas/'+view+'/'+s.view+'.png');
      const thumb=meta.thumbs[n];
      assert.equal(hash(readFileSync(join(out,thumb.file))),thumb.sha256);
      const {id:shot,number,location,view:side,start,end,size,opening,action,dialogue,review}=s;
      const sc=row.scenes.findIndex(x=>x.id===s.scene);
      assert(sc>=0&&row.scenes[sc].end>=end);
      return {shot,number,sc,location,view,side,start,end,size,opening,action,dialogue,thumb:thumb.file,
        partial:cam.partial,constraints:cam.constraints,special:cam.method==='generated_view',
        mode:review.mode,score:review.score,note:review.note,...(!lite&&{
          original:s.file,prompt:review.prompt,plate:plate?.src,angle:cam.source,camera:cam.file,
          width:cam.width,height:cam.height,crop:cam.crop,variant:variant?.file
        })};
    });
    return {id,title:row.title+(row.variant?' · '+row.variant:''),focus:meta.focus,check:meta.check,genre:meta.genre,
      poster:timeline[posts[i]-1].thumb,highlight:shots[i],ratio:row.ratio,duration:proof.seconds,tracks:meta.tracks,video:row.preview,
      scenes:row.scenes.map((s,j)=>({...s,n:timeline.find(x=>x.sc===j).number})),
      timeline,art:lite?[]:meta.art.map(({name,kind,file})=>({name,kind,file}))};
  });
  const count={shots:films.reduce((t,f)=>t+f.timeline.length,0),scenes:films.reduce((t,f)=>t+f.scenes.length,0),
    minutes:films.reduce((t,f)=>t+f.duration,0)/60,plates:scenes.images,variants:candidates.length};
  return {lite,films,count};
}
export function build(){
  const main=read(join(out,'cases/09.json'));
  const hero=join(out,'previews/cover.jpg');
  if(!existsSync(hero))ffmpeg(['-y','-ss',String(main.timeline[54].start),'-i',join(out,main.preview),'-vf','scale=1200:-2:flags=area',
    '-frames:v','1','-q:v','2','-threads','2','-update','1',hero]);
  for(const lite of [false,true]){
    const data=catalog(lite);
    const html=load('site.html').replace('/* STYLE */',()=>load('site.css'))
      .replace('/* APP */',()=>load('player.js'))
      .replace('/* DATA */',()=>safe(data));
    assert(!/[A-Z]:\\\\|Bearer |sk-[a-zA-Z0-9]{16}|https?:\/\//.test(html));
    writeFileSync(join(out,lite?'screening.html':'index.html'),html);
    console.log(lite?'screening':'full',data.films.length,data.count,Buffer.byteLength(html));
  }
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url))build();
