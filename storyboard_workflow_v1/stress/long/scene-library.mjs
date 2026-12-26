import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,readdirSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {here,read,cases} from './run.mjs';
import {hash,out} from './verify-story.mjs';
import {imageInfo,ffmpeg} from './preview.mjs';

const esc=s=>String(s).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
export function library(){
  const base=read(join(out,'scenes.json'));
  const camera=read(join(out,'cameras/index.json'));
  const images=[],before=new Map();
  const info=(p)=>({width:p.width,height:p.height,sha256:p.sha256});
  const dim=p=>p.width+' × '+p.height;
  const link=(url,label)=>'<a href="'+esc(url)+'">'+esc(label)+'</a>';
  const readImage=(file,sha)=>{
    const bytes=readFileSync(join(out,file));
    assert.equal(hash(bytes),sha);
    return bytes;
  };
  for(const place of base.locations){
    for(const f of place.files)images.push({category:'standard',key:place.key,location:place.name,style:place.style,dir:f.dir,
      atlas_id:place.atlas_id,file:'atlas/'+place.key+'/'+f.image,prompt:'atlas/'+place.key+'/'+f.prompt,...info(f)});
  }
  for(const p of base.extra)images.push({category:'plate',key:p.key,location:p.name,file:p.src,prompt:p.prompt,...info(p),applied:true,shots:p.shots});
  for(const filename of readdirSync(join(out,'variants')).filter(n=>n.endsWith('.json')).sort()){
    const prompt='variants/'+filename,p=read(join(out,prompt));
    assert.equal(p.source,'built-in image_gen');
    assert.equal(p.applied,false);
    const cam=camera.shots.find(c=>p.case_id===c.id&&p.number===c.number);
    assert(cam.partial&&p.name.startsWith(cam.location));
    const {width,height}=imageInfo(readImage(p.image,p.sha256));
    assert.equal(p.width,width);
    assert.equal(p.height,height);
    assert(Math.abs(width/height*cam.height/cam.width-1)<.01);
    ffmpeg(['-i',join(out,p.image),'-f','null','-']);
    const key=filename.slice(0,-5);
    before.set(key,cam);
    images.push({category:'variant',key,file:p.image,prompt,...info(p),location:p.name,
      applied:false,id:p.case_id,number:p.number,shot:cam.shot,reason:p.reason,previous_sha256:cam.sha256,references:p.reference_images});
  }
  const unique=new Set(images.map(item=>item.sha256));
  assert.equal(unique.size,images.length);
  for(const p of images){
    readImage(p.file,p.sha256);
    const task=read(join(out,p.prompt));
    assert(task.prompt.length>80);
    for(const path of p.references??[])assert(images.some(r=>r.file===path));
  }
  const variants=images.filter(p=>p.category==='variant');
  assert.equal(variants.length,5);
  const index={total:images.length,standard:base.standard,plates:base.plates,applied_shots:base.applications,variants:variants.length,images};
  writeFileSync(join(out,'library.json'),JSON.stringify(index,null,2)+'\n');
  const cards=base.locations.map(p=>`<a class="card" href="atlas/index.html#${p.key}">
    <img src="atlas/${p.key}/sheet.jpg" alt="${esc(p.name)}四向预览">
    <h3>${p.name}</h3><p>${p.style==='minimal_soft'?'自然光':'3D 动漫风'}　 ·　${cases.filter(c=>c.places.includes(p.name)).map(c=>c.id).join(' / ')}</p></a>`).join('');
  const plates=base.extra.map(p=>`<a class="card" href="plates/index.html#${p.key}">
    <img loading="lazy" src="${p.src}" alt="${esc(p.name)}"><h3>${p.name}</h3><p>${dim(p)}　 ·　使用 ${p.shots.length} 镜</p></a>`).join('');
  const comparison=variants.map(p=>{
    const c=before.get(p.key);
    const uri='data:image/png;base64,'+readImage(c.file,c.sha256).toString('base64');
    return `<article id="${p.key}" class="panel">
      <div class="row"><h3>${esc(p.location)}</h3><small>案例 ${p.id}　 /　 第 ${p.number} 镜</small></div>
      <div class="pair ${c.width<c.height?'tall':c.width===c.height?'equal':''}">
        <figure><img loading="lazy" src="${uri}" alt="本轮使用的原裁切"><figcaption>预演项目机位　·　${dim(c)}</figcaption></figure>
        <figure><a href="${p.file}"><img loading="lazy" src="${p.file}" alt="新增备选图"></a><figcaption>备选图　·　${dim(p)}</figcaption></figure>
      </div>
      <p>${esc(p.reason)}</p>
      <details><summary>查看原机位提示</summary><ul>${c.constraints.map(x=>'<li>'+esc(x)+'</li>').join('')}</ul></details>
      <div class="links">${link(p.file,'备选原图')}${link(c.source,'原始四视图方向')}${link(p.prompt,'备选提示词')}</div>
    </article>`;
  }).join('');
  const style=readFileSync(join(here,'site.css'),'utf8');
  const html=`<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
  <title>海湾场景库 · WordToVideo</title><style>${style}
  .shelf{padding:32px 0}.shelf p{max-width:820px;margin-top:12px}.shelf .eyebrow{margin:0 0 8px}
  .shelf+.bar{margin-top:2px}.card img{width:100%;aspect-ratio:16/9;object-fit:contain;background:#102f35;border-radius:9px}
  .special img{aspect-ratio:1/1}.pair{display:grid;grid-template-columns:1fr 1fr;gap:15px;margin:20px auto 0}
  .pair img{width:100%;display:block;border-radius:7px}.pair.tall{max-width:680px}.pair.equal{max-width:1020px}
  .pair figcaption{font-size:13px;color:#51655c;padding:6px 0}.panel{margin:18px auto;max-width:1180px}
  article:target{border-color:var(--teal)}.panel ul{padding:10px 20px}footer a{float:right}
  @media(max-width:640px){.pair{gap:8px}.pair:not(.tall){grid-template-columns:1fr}.shelf{padding:15px 0 20px}.pair figcaption{font-size:12px}.brand span{display:inline}}
  </style><body>
  <header id="top"><div class="shell nav"><a href="#top" class="brand"><i></i>WordToVideo <span>海湾场景库</span></a>
  <nav><a href="#atlas">标准视图</a><a href="#used">补充机位</a><a href="#optional">备选对比</a><a href="library.json">完整清单</a></nav></div></header>
  <main class="shell"><div class="shelf"><span class="eyebrow">SCENE LIBRARY　 /　 ${images.length} PNG</span>
  <h1>十个地点的场景图集</h1><p>每个地点有正、背、左、右四张独立空景图。40 张标准图已入库，另有 5 张专用机位用于 21 个镜头。最后 5 张是复盘后新画的备选，仅供下轮试用。</p></div>
  <div class="bar" id="atlas"><h2>标准四视图</h2>${link('atlas/index.html','按案例筛选 →')}</div><div class="grid">${cards}</div>
  <div class="bar" id="used"><h2>实际使用的补充机位</h2>${link('plates/index.html','按镜号查看 →')}</div><div class="grid special">${plates}</div>
  <div class="bar" id="optional"><h2>原裁切和新备选</h2><small>点击右侧图查看原尺寸，备选图未写回项目</small></div>
  <p class="muted">前一张是本轮机位节点保存的底图，后一张是根据取景问题另行生成的空景。空景只用于指导构图，最终首帧里的角色、道具与光照可能不同。</p>
  ${comparison}</main><footer class="shell"><a href="#top">返回顶部 ↑</a>WordToVideo　 /　 ${images.length} 张独立空景　 ·　 缩略图与原裁切样本不重复计数</footer></body></html>`;
  writeFileSync(join(out,'scenes.html'),html);
  console.log(images.length,'empty scenes,',base.applications,'used special views,',variants.length,'additional options');
  return index;
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url))library();
