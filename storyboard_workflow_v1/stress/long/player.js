'use strict';
(() => {
  const byId=id=>document.getElementById(id);
  const {films,lite,count}=JSON.parse(byId('library').textContent);
  const main=byId('app');
  const mode={auto:'自动通过',review:'复核选用',checkpoint:'历史候选',imagegen:'单独补图'};
  const direction={front:'正面',back:'背面',left:'左侧',right:'右侧'};
  const esc=s=>String(s??'').replace(/[&<>"']/g,ch=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));
  const pad=n=>String(n).padStart(2,'0');
  const time=t=>pad(Math.floor(t/60))+':'+pad(Math.floor(t)%60);
  const link=(href,label)=>'<a href="'+esc(href)+'" target="_blank" rel="noopener">'+esc(label)+'</a>';
  const option=(value,label,sel)=>'<option value="'+esc(value)+'"'+(sel?' selected':'')+'>'+esc(label)+'</option>';
  const pic=(src,ratio,over='',alt='',lazy=true)=>{
    const attr=lazy?' loading="lazy"':'';
    const img=(cl,description)=>'<img'+attr+' class="'+cl+'" alt="'+esc(description)+'" src="'+esc(src)+'">';
    return '<span class="pic">'+(ratio==='16:9'?'':img('under',''))+img('',alt)+over+'</span>';
  };
  const badge=(key,score)=>'<span class="mode '+key+'">'+mode[key]+(Number.isFinite(score)?' · '+score+' 分':'')+'</span>';
  const nav=active=>{
    byId('nav').innerHTML=(active?'<a href="#">全部案例</a>':'')+
      (lite?'':'<a href="scenes.html">场景图集</a><a href="plates/index.html">补充机位</a>')+
      '<a href="report.html">测试报告</a>';
  };
  const home=()=>{
    document.title='长片分镜预演 · WordToVideo';
    nav(false);
    const showcase=films.find(f=>f.id==='09');
    const list=films.map(f=>'<a class="card" href="#'+f.id+'">'+pic(f.poster,f.ratio,'<span class="id">'+f.id+'</span><em>'+time(f.duration)+'</em>','',false)+
      '<h3>'+esc(f.title)+'</h3><p>'+esc(f.focus)+'</p><span class="meta">'+f.ratio+'　'+f.scenes.length+' 场　'+f.timeline.length+' 镜</span></a>').join('');
    const metrics=[[films.length,'组'],[count.minutes,'分钟'],[count.scenes,'场'],[count.shots,'镜']].map(([n,name])=>'<div><dt>'+name+'</dt><dd>'+n+'</dd></div>').join('');
    main.innerHTML='<section class="hero"><div class="intro"><span class="eyebrow">WORDTOVIDEO　 /　 05–10 MIN</span><h1>长片分镜预演</h1>'+
      '<p>逐镜查看海湾故事、手工课与静音装置。每个镜头按剧本时长展示一张首帧，可切换场次、查看动作与复核说明。</p>'+
      '<dl class="metrics">'+metrics+'</dl></div><a href="#09" class="spot"><img src="previews/cover.jpg" alt="俞安和段舟走在栈桥上，对照手里的色样册">'+
      '<span><i class="play" aria-hidden="true"></i><b>09　'+esc(showcase.title)+'</b><em>'+time(showcase.duration)+'</em></span></a></section>'+
      '<section><div class="bar"><h2>全部案例</h2><p class="muted">点击进入逐镜预演　·　静音 MP4　 /　 24 fps</p></div><div class="grid">'+list+'</div></section>'+
      (lite?'<div class="callout"><b>轻量放映包</b><span>包含视频、分镜缩略图、剧本输入及字幕。场景与原始首帧收在完整素材包里。</span><a class="pill" href="report.html">查看报告</a></div>':
      '<div class="callout"><b>场景与机位</b><span>10 个地点，共 '+count.plates+' 张标准图和实用机位，另有 '+count.variants+' 张备选图可与原裁切对照。</span><a class="pill" href="scenes.html">查看场景图集</a><a class="pill" href="scenes.html#optional">对照新旧机位</a></div>');
  };
  let viewing=null;
  function viewer(f,first){
    nav(true);
    const shots=f.timeline,chapters=f.scenes;
    const target=n=>'#'+f.id+'/'+n;
    document.title=f.title+' · 长片分镜预演';
    const art=f.art.map(a=>'<a target="_blank" rel="noopener" href="'+esc(a.file)+'"><img loading="lazy" alt="" src="'+esc(a.file)+'"><p>'+esc(a.name)+' <small>'+ (a.kind==='character'?'角色':'道具')+'</small></p></a>').join('');
    const tabs=chapters.map((s,i)=>'<a data-sc="'+i+'" href="'+target(s.n)+'"><span>'+pad(i+1)+' / '+time(s.start)+'</span>'+esc(s.location)+'</a>').join('');
    const cuts=shots.map(s=>'<a href="'+target(s.number)+'" data-cut="'+s.number+'" class="cut">'+
      pic(s.thumb,f.ratio,'<em>'+time(s.start)+'</em>','')+'<div class="meta"><b>'+pad(s.number)+'　'+esc(s.size)+'</b>'+badge(s.mode)+'</div><p>'+esc(s.location)+' · '+(s.end-s.start)+' 秒</p></a>').join('');
    const trackUI=f.tracks.length?'<div class="inline" id="captions"><label>字幕 <select id="track">'+option(-1,'关闭')+
      f.tracks.map((tr,i)=>option(i,tr.label,i===0)).join('')+'</select></label><span id="download" class="inline"></span><small>按'+(f.tracks[0].kind==='dialogue'?'动作':'场次')+'区间显示，无配音。</small></div>':'';
    const stageClass=f.ratio==='9:16'?' tall':f.ratio==='1:1'?' square':'';
    main.innerHTML='<div class="tools"><div class="inline"><a href="#">← 全部</a><span class="eyebrow">'+f.id+' / '+pad(films.length)+'</span><h1>'+esc(f.title)+'</h1></div>'+
      '<select id="film" aria-label="切换案例">'+films.map(x=>option(x.id,x.id+'　'+x.title,x.id===f.id)).join('')+'</select></div>'+
      '<p class="blurb">'+esc(f.genre)+'　·　'+time(f.duration)+'　/　'+f.ratio+'　/　'+chapters.length+' 场 '+shots.length+' 镜　　'+esc(f.check)+'</p>'+
      '<div class="viewer"><section><div class="stage'+stageClass+'"><video id="video" playsinline controls preload="metadata" poster="'+esc(shots[first-1].thumb)+'" aria-label="'+esc(f.title)+' 静音分镜预演"></video>'+
      '<img id="still" alt="所选镜头的首帧" hidden></div><p id="fallback" class="muted" hidden>当前环境无法播放此 MP4，已切换到静帧浏览。可下载视频并用本地播放器打开。</p>'+
      '<div class="controls"><div class="inline"><button id="prev" title="左方向键">← 上一镜</button><button id="next" title="右方向键">下一镜 →</button></div>'+
      '<span class="clock" id="clock"></span><a href="'+target(f.highlight)+'">看重点镜头</a></div>'+trackUI+
      '<div class="links">'+link(f.video,'打开 MP4')+link('inputs/'+f.id+'.json','测试输入')+link('cases/'+f.id+'.csv','镜头表 CSV')+
      link('cases/'+f.id+'.json','时间线 JSON')+(f.id==='01'||f.id==='10'?'<a href="#'+(f.id==='01'?'10':'01')+'">切换到同名项目</a>':'')+'</div></section>'+
      '<aside class="panel" id="info" aria-label="镜头说明"></aside></div>'+
      (lite?'':'<details id="compare" class="panel compare"><summary>对照标准场景、实际机位和首帧</summary><div id="layers"></div></details>')+
      '<section><div class="bar"><h2>场次导航</h2><span class="muted">跳到该场的第一镜</span></div><div id="tabs" class="tabs">'+tabs+'</div></section>'+
      '<section><div class="bar"><div class="inline"><h2>镜头表</h2><span id="counter" class="muted"></span></div><div class="filters">'+
      '<select id="chapter" aria-label="筛选场次">'+option('','全部场次')+chapters.map((s,i)=>option(i,pad(i+1)+'　'+s.location)).join('')+'</select>'+
      '<select id="source" aria-label="筛选选用依据">'+option('','全部选用依据')+Object.keys(mode).map(k=>option(k,mode[k]+' · '+shots.filter(s=>s.mode===k).length)).join('')+
      '</select><select id="camera" aria-label="筛选机位">'+option('','全部机位')+
      option('partial','部分匹配 · '+shots.filter(s=>s.partial).length)+option('special','补充机位 · '+shots.filter(s=>s.special).length)+
      '</select></div></div><div class="cuts" id="cuts">'+cuts+'</div><p id="empty" hidden>当前条件下没有镜头。<button id="clear">清除筛选</button></p></section>'+
      (art?'<section><div class="bar"><h2>角色与道具参考</h2></div><div class="art">'+art+'</div></section>':'');
    const video=byId('video'),still=byId('still'),info=byId('info'),prev=byId('prev'),next=byId('next');
    const shotLinks=Array.from(byId('cuts').children),sceneLinks=Array.from(byId('tabs').children);
    const chapter=byId('chapter'),source=byId('source'),chooser=byId('track'),camera=byId('camera');
    const compare=byId('compare');
    const filter=()=>{
      let total=0;
      for(const [i,a] of shotLinks.entries()){
        const s=shots[i];
        a.hidden=!!((chapter.value!==''&&Number(chapter.value)!==s.sc)||(source.value&&source.value!==s.mode)||(camera.value&&!s[camera.value]));
        if(!a.hidden)total++;
      }
      byId('counter').textContent=total+' / '+shots.length+' 镜';
      byId('empty').hidden=total!==0;
    };
    camera.onchange=chapter.onchange=source.onchange=filter;
    byId('clear').onclick=()=>{source.value=chapter.value=camera.value='';filter()};
    filter();
    byId('film').onchange=e=>location.hash=e.target.value;
    let pending=first,number=0,active=true,bad=false;
    const trackList=[];
    if(chooser){
      try{
        for(const tr of f.tracks){
          const track=video.addTextTrack('subtitles',tr.label,tr.lang);
          track.mode='hidden';
          tr.cues.forEach(c=>track.addCue(new VTTCue(c.start,c.end,c.text.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;'))));
          trackList.push(track);
        }
      }catch{chooser.disabled=true}
      chooser.onchange=()=>{
        const index=Number(chooser.value);
        trackList.forEach((track,i)=>track.mode=i===index?'showing':'disabled');
        byId('download').innerHTML=(index<0||chooser.disabled?f.tracks:[f.tracks[index]]).map(tr=>
          link(tr.srt,(index<0||chooser.disabled?tr.label+' ':'')+'SRT')+link(tr.vtt,'VTT')).join('');
      };
      chooser.onchange();
    }
    const mark=(links,i)=>links.forEach((el,j)=>{if(i===j)el.setAttribute('aria-current','true');else el.removeAttribute('aria-current')});
    function layers(){
      if(!active||!compare?.open||!number)return;
      const s=shots[number-1];
      const item=(path,label)=>'<a target="_blank" rel="noopener" href="'+esc(path)+'"><img src="'+esc(path)+'" alt=""><span>'+esc(label)+'</span></a>';
      byId('layers').innerHTML='<div class="chain">'+item(s.angle,'场景 · '+direction[s.side])+
        item(s.camera,(s.special?'补充机位':'实际裁切')+' · '+s.width+' × '+s.height)+
        item(s.original,'预演首帧 · 第 '+s.number+' 镜')+(s.variant?item(s.variant,'复测备选 · 未写回'):'')+'</div>'+
        (s.partial?'<p class="note">'+esc(s.constraints.join(' '))+'</p>':'');
    }
    if(compare)compare.ontoggle=layers;
    function current(n){
      if(!active||n===number)return;
      const s=shots[n-1],sc=chapters[s.sc];
      number=n;
      prev.disabled=n<=1;next.disabled=n>=shots.length;
      byId('clock').textContent=time(s.start)+' – '+time(s.end)+'　·　'+pad(n)+' / '+shots.length;
      if(bad)still.src=s.original||s.thumb;
      const notes=s.note?'<p class="note">'+esc(s.note)+'</p>':'';
      const say=s.dialogue.length?s.dialogue.join('\n'):[sc.subtitle,sc.narration].filter(Boolean).join('\n');
      const sources=lite?link(s.thumb,'首帧缩略图'):link(s.original,'原始首帧')+
        link('atlas/index.html#'+s.view,'场景四视图')+link(s.camera,s.plate?'补充机位':'机位底图')+
        (s.variant?link(s.variant,'新备选图'):'')+(s.prompt?link(s.prompt,'补图提示词'):'');
      info.innerHTML='<div class="row"><h2>'+pad(n)+'　'+esc(s.location)+'</h2>'+badge(s.mode,s.score)+'</div>'+
        '<p class="muted">第 '+pad(s.sc+1)+' 场　 /　 '+esc(s.size)+'　·　'+esc(direction[s.side]||s.side)+'　·　'+(s.end-s.start)+' 秒</p>'+
        '<p><b>动作　</b>'+esc(s.action)+'</p>'+(say?'<p class="say">'+esc(say)+'</p>':'')+notes+
        '<details><summary>首帧构图</summary><p>'+esc(s.opening)+'</p></details>'+
        (s.partial?'<details><summary>机位部分匹配 · '+s.constraints.length+' 条提示</summary><p>'+esc(s.constraints.join(' '))+'</p></details>':'')+
        '<details><summary>本场梗概</summary><p>'+esc(sc.summary)+'</p></details><hr><div class="links">'+sources+'</div>';
      layers();
      mark(shotLinks,n-1);mark(sceneLinks,s.sc);
    }
    function seek(n,focus=false){
      if(!active||!Number.isInteger(n)||n<1||n>shots.length)return;
      pending=n;
      current(n);
      if(!bad){
        if(video.readyState>=1){
          video.currentTime=shots[n-1].start;
          pending=0;
        }else video.poster=shots[n-1].thumb;
      }
      if(focus)video.parentElement.scrollIntoView({block:'start'});
    }
    function showFrame(){
      if(!active||pending||bad||video.seeking)return;
      const t=video.currentTime;
      const s=shots.find(x=>t<x.end)||shots.at(-1);
      current(s.number);
    }
    function go(n,focus=false){
      if(!shots[n-1])return;
      try{history.replaceState(null,'',target(n))}catch{}
      seek(n,focus);
    }
    prev.onclick=()=>go(number-1);
    next.onclick=()=>go(number+1);
    video.onloadedmetadata=()=>{if(active&&pending)seek(pending)};
    video.ontimeupdate=video.onseeked=video.onended=showFrame;
    video.onerror=()=>{
      if(!active)return;
      bad=true;
      video.hidden=true;
      byId('fallback').hidden=still.hidden=false;
      still.src=shots[number-1].original||shots[number-1].thumb;
    };
    seek(first);
    video.src=f.video;
    return {id:f.id,go,move:delta=>go(number+delta),close:()=>{
      active=false;
      video.pause();video.removeAttribute('src');video.load();
    }};
  }
  const parse=hash=>{
    const m=/^#(0[1-9]|10)(?:\/([1-9]\d?))?$/.exec(hash);
    if(!m)return null;
    const f=films.find(f=>f.id===m[1]);
    if(!f)return null;
    const n=Number(m[2]||1);
    return {f,n:n<=f.timeline.length?n:1};
  };
  const render=()=>{
    const dest=parse(location.hash);
    if(dest&&dest.f.id===viewing?.id){viewing.go(dest.n,true);return}
    viewing?.close();
    viewing=null;
    if(dest)viewing=viewer(dest.f,dest.n);
    else home();
    window.scrollTo(0,0);
  };
  main.addEventListener('click',e=>{
    const a=e.target.closest('a[href^="#"]');
    if(!a||e.button!==0||e.ctrlKey||e.metaKey||e.shiftKey||e.altKey)return;
    const dest=parse(a.hash);
    if(!dest||dest.f.id!==viewing?.id)return;
    e.preventDefault();
    viewing.go(dest.n,true);
  });
  document.addEventListener('keydown',e=>{
    if(!viewing||e.defaultPrevented||e.ctrlKey||e.altKey||e.metaKey||e.shiftKey||
      e.target.closest('input,select,video,textarea,[contenteditable]'))return;
    if(e.key==='ArrowLeft'||e.key==='ArrowRight'){e.preventDefault();viewing.move(e.key==='ArrowLeft'?-1:1)}
  });
  addEventListener('hashchange',render);
  render();
})();
