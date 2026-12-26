import {resolve,join} from 'node:path';
import {writeFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import {here,cases,read} from './run.mjs';

const folder=resolve(here,'../../../outputs/long26/atlas');
const keys=Object.keys(read(join(here,'places.json')));
const places=keys.map(key=>({key,...read(join(folder,key,'manifest.json'))}))
  .sort((a,b)=>cases.findIndex(c=>c.places.includes(a.name))-cases.findIndex(c=>c.places.includes(b.name)));
const directions=['front','back','left','right'];
const prompts=read(join(folder,'prompts.json'));
for(const p of places){
  assert.deepEqual(p.files.map(f=>f.dir),directions);
  assert.equal(p.selected,'ready');
  for(const f of p.files){
    const original=prompts.find(o=>o.image===p.key+'/'+f.image);
    assert.equal(original.sha256,f.sha256);
    assert.equal(original.prompt,read(join(folder,p.key,f.prompt)).prompt);
  }
}
assert.equal(new Set(prompts.map(p=>p.sha256)).size,places.length*4);
writeFileSync(join(folder,'manifest.json'),JSON.stringify(places,null,2)+'\n');

function view(places,films) {
  const get = id=>document.getElementById(id);
  const title = c=>c.id+'　'+c.title+(c.variant?' '+c.variant:'');
  const directions = {front:'正面',back:'反面',left:'左视',right:'右视'};
  const labels = {minimal_soft:'自然光', '3d_animation':'3D 动漫风'};
  let here, angle=0;
  const filter=get('film'), nav=get('rail'), dialog=get('zoom');
  films.forEach(c=>filter.add(new Option(title(c),c.id)));
  function openAngle(index) {
    angle=(index+4)%4;
    const f=here.files[angle];
    const image=here.key+'/'+f.image;
    get('large').src=image;
    get('large').alt=f.description;
    get('save').href=image;
    get('save').download=here.name+'_'+f.dir+'.png';
    get('prompt').href=here.key+'/'+f.prompt;
    get('caption').textContent=here.name+'  /  '+directions[f.dir]+'　'+(angle+1)+' / 4';
    get('hint').textContent=f.description;
    if(!dialog.open)dialog.showModal();
  }
  function draw() {
    const film=films.find(c=>c.id===filter.value);
    const list=places.filter(p=>!film||film.places.includes(p.name));
    here=list.find(p=>p.key===location.hash.slice(1))||list[0];
    nav.innerHTML=list.map(p=>`<a href="#${p.key}" ${p===here?'aria-current="page"':''}><span class="tile" style="background-image:url(${p.key}/sheet.jpg)"></span><span>${p.name}<small>${labels[p.style]}</small></span></a>`).join('');
    get('index').textContent=String(places.indexOf(here)+1).padStart(2,'0')+' / '+places.length;
    get('name').textContent=here.name;
    get('notes').textContent=here.description;
    get('spec').textContent=labels[here.style]+'　·　PNG　'+here.files[0].width+' × '+here.files[0].height;
    get('used').textContent='用于 '+films.filter(f=>f.places.includes(here.name)).map(f=>'#'+f.id).join('　');
    get('manifest').href=here.key+'/manifest.json';
    get('sheet').href=here.key+'/sheet.jpg';
    const grid=get('grid');
    grid.innerHTML=here.files.map(f=>`<button><img src="${here.key}/${f.image}" width="${f.width}" height="${f.height}" alt="${f.description}"><span><b>${directions[f.dir]}</b><i>${f.dir.toUpperCase()}</i><em>↗</em></span></button>`).join('');
    [...grid.children].forEach((btn,i)=>{btn.onclick=()=>openAngle(i)});
    document.title=here.name+' · 海湾场景图集';
  }
  get('prev').onclick=()=>openAngle(angle-1);
  get('next').onclick=()=>openAngle(angle+1);
  get('done').onclick=()=>dialog.close();
  dialog.addEventListener('keydown',ev=>{
    if(['ArrowLeft','ArrowRight'].includes(ev.key)){ev.preventDefault();openAngle(angle+(ev.key==='ArrowLeft'?-1:1))}
  });
  dialog.addEventListener('click',ev=>{if(ev.target===dialog)dialog.close()});
  filter.onchange=()=>{location.hash='';draw()};
  window.onhashchange=()=>{if(dialog.open)dialog.close();draw()};
  draw();
}

const page=`<!doctype html>
<html lang="zh-CN">
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>海湾场景图集</title>
<style>
*{box-sizing:border-box}body{margin:0;background:#f5f4ee;color:#193630;font:15px/1.6 "Microsoft YaHei UI","PingFang SC",sans-serif;--teal:#126354;--line:#d7dbd2;--dim:#5c7169}
a,button,select{color:inherit;font:inherit;cursor:pointer}a{text-decoration:none}button{padding:0;border:0;background:none;text-align:left}
a:hover{text-decoration:underline;text-underline-offset:4px}:focus-visible{outline:3px solid #da8830;outline-offset:2px}header,.tools,.bar,header>div,.head,.bottom,.top,button span{display:flex;align-items:center;gap:18px}
header{background:#123830;color:#f6f6ed;min-height:68px;justify-content:space-between;padding:12px 3.5vw;flex-wrap:wrap}
header strong{font:600 21px/1.4 "Microsoft YaHei UI",sans-serif;letter-spacing:2px}header b{font:700 13px Consolas,monospace;color:#f1b763;letter-spacing:2px}
header small,.tools{font-size:13px}.tools{gap:22px;color:#e0ebe6}
main{display:grid;grid-template-columns:220px 1fr;gap:clamp(22px,3vw,60px);max-width:1670px;margin:0 auto;padding:26px 3.5vw}
aside{min-width:0}label,#index,button i{font:600 12px/1.5 Consolas,monospace;letter-spacing:1px;color:var(--dim)}
select{width:100%;padding:10px 9px;border:1px solid #c9d2ca;border-radius:6px;background:#fffefa;font-size:14px;margin:0 0 12px}
nav{display:grid;gap:4px;overflow-y:auto;max-height:calc(100vh - 192px);padding:2px}
nav a{display:flex;gap:12px;align-items:center;border-radius:6px;padding:7px;font-size:14px;font-weight:600;white-space:nowrap}
nav a:hover,nav a[aria-current]{background:#e3e9df;text-decoration:none}nav a[aria-current]{background:var(--teal);color:white}
nav small{display:block;opacity:.76;font-size:11px;font-weight:400}.tile{display:block;width:74px;aspect-ratio:16/9;border-radius:4px;background-size:200% 200%;flex:none}
section{max-width:calc(154vh - 242px);width:100%;min-width:0}h1{margin:0;font-size:clamp(25px,2.1vw,40px);letter-spacing:1px;line-height:1.4}
.head{justify-content:space-between;flex-wrap:wrap;gap:10px}#spec,.bottom,#notes{color:var(--dim);font-size:14px}#notes{margin:8px 0 19px;max-width:78em}
#grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:16px 18px}#grid button{border-radius:7px;overflow:hidden;box-shadow:0 1px 3px #132a2418;background:#fffefa;transition:box-shadow .16s}
#grid button:hover{box-shadow:0 0 0 2px var(--teal)}#grid img{width:100%;height:auto;display:block;background:#deddd1}
#grid span{padding:8px 14px;gap:10px}#grid em{font-style:normal;color:var(--teal);margin-left:auto}
.bottom{flex-wrap:wrap;margin:22px 0 12px;padding-top:15px;border-top:1px solid var(--line);gap:16px}.bottom a{color:var(--teal);font-weight:600}#used{margin-right:auto}
dialog{background:#102421;color:white;border:0;padding:0;max-width:96vw;width:max-content;border-radius:9px;max-height:97vh}dialog::backdrop{background:#061815ee}
#large{display:block;width:auto;max-height:76vh;max-width:95vw;margin:auto}dialog .bar,dialog .top{padding:12px 17px;flex-wrap:wrap;gap:12px 20px}
#caption,#hint{margin-right:auto}#hint{font-size:14px;color:#cfdbd4}dialog button,dialog a{font-size:14px;color:#f5c888}
@media(max-width:960px){main{display:block}nav{display:flex;overflow-x:auto;padding-bottom:8px;margin:0 -2px 14px}select{max-width:340px;margin:0 0 6px}section{max-width:100%}header small{display:none}.tile{width:61px}}
@media(max-width:670px){#grid{grid-template-columns:1fr}header{gap:9px}header strong{font-size:18px}main{padding-top:14px}#notes{margin-bottom:12px}#grid span{padding:5px 12px}}
</style>
<header><div><b>WTV / 01</b><strong>海湾场景图集</strong><small>10 个地点　·　40 张四向空景</small></div>
<div class="tools"><a href="../plates/index.html">补充机位 ↗</a><a href="prompts.json">生成提示词</a><a href="manifest.json">四向清单</a></div></header>
<main><aside><select id="film" aria-label="按片名筛选"><option value="">全部测试片</option></select>
<nav id="rail" aria-label="选择地点"></nav></aside>
<section><div class="head"><div class="bar"><span id="index"></span><h1 id="name"></h1></div><span id="spec"></span></div>
<p id="notes"></p><div id="grid"></div><div class="bottom"><span id="used"></span><a id="sheet" target="_blank">四宫格预览 ↗</a><a id="manifest">本组清单 ↗</a></div></section></main>
<dialog id="zoom" aria-labelledby="caption"><div class="top"><b id="caption"></b><button id="prev">← 上一张</button><button id="next">下一张 →</button><button id="done">关闭 ×</button></div><img id="large" alt=""><div class="bar"><span id="hint"></span><a id="prompt" target="_blank">查看提示词</a><a id="save" download>保存原图 ↓</a></div></dialog>
<script>(${view.toString()})(${JSON.stringify(places).replaceAll('<','\\u003c')},${JSON.stringify(cases).replaceAll('<','\\u003c')})</script>
</html>`;
writeFileSync(join(folder,'index.html'),page);
console.log('图集',places.length,'组',prompts.length,'张',prompts.reduce((n,p)=>n+places.find(pl=>pl.name===p.location).files.find(f=>f.dir===p.view).bytes,0),'bytes');

