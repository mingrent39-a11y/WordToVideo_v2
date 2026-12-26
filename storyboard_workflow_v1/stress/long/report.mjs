import {readFileSync,writeFileSync,existsSync} from 'node:fs';
import {join} from 'node:path';
import {read,here,track} from './run.mjs';
import {out} from './verify-story.mjs';

const a=read(join(out,'audit.json')),t=a.totals,g=a.scenes,d=a.disruption,w=a.workbench,v=a.previews;
const clock=sec=>String(Math.floor(sec/60)).padStart(2,'0')+':'+String(sec%60).padStart(2,'0');
const percent=n=>(n/t.shots*100).toFixed(1)+'%';
const sum=x=>x.reduce((n,r)=>n+r.shots,0);
const page=(id,n)=>'index.html#'+id+(n?'/'+n:'');
const esc=s=>String(s).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
const open=(id,n,label)=>'<a href="'+page(id,n)+'">'+esc(label)+'</a>';
const caption=(id,n)=>open(id,n,id+' · 第 '+n+' 镜');
const byStage=key=>d.restored_drafts.filter(r=>r.source===key);
const split=key=>a.cases.filter(c=>c[key]).map(c=>c.id+' 组 '+c[key]+' 镜').join('、');
const cols=['案例与测试重点','时长','画幅','场','动作','镜头','自动','复核','历史','补图','机位部分匹配','导出'];
const rows=a.cases.map(c=>`<tr><th scope="row"><a href="${page(c.id)}">${c.id}　${esc(c.title)}</a><small>${esc(c.focus)}</small></th>
  <td>${clock(c.seconds)}</td><td>${c.ratio}</td><td>${c.scenes}</td><td>${c.actions}</td><td><b>${c.shots}</b></td>
  <td>${c.selection.auto}</td><td>${c.selection.review}</td><td>${c.selection.checkpoint}</td><td>${c.selection.imagegen}</td>
  <td>${c.partial_cameras}</td><td><a href="previews/${c.id}.mp4">MP4</a>　<a href="cases/${c.id}.csv">CSV</a></td></tr>`).join('');
const totals=['合计',clock(t.seconds),'—',t.scenes,t.actions,t.shots,...['auto','review','checkpoint','imagegen'].map(k=>t.selection[k]),a.camera.partial,'—'];
const load=w.load.map(l=>`<tr><th scope="row">${l.concurrency}</th><td>${l.passed}</td><td>${l.errors}</td>
  <td>${l.p50_ms}</td><td>${l.p95_ms}</td><td>${l.max_ms}</td><td>${l.successful_per_sec}</td></tr>`).join('');
const score=[['auto','自动通过','自动质检给出通过结果，其中 '+t.auto_by_attempts[1]+' 镜记录一次尝试，'+t.auto_by_attempts[2]+' 镜记录两次。'],
  ['review','复核选用','Codex 检查已有候选后保留。逐镜说明列出妥协点，用户仍可自行复核。'],
  ['checkpoint','历史候选','从早期保存的候选中另选一版，用于恢复或替换后续有问题的画面。'],
  ['imagegen','单独补图','Codex 根据动作、场景、人物或相邻帧另行生成或修补，未再次走原自动质检。']];
const cards=score.map(([key,title,desc])=>`<div class="panel"><span class="mode ${key}">${title}</span>
  <h3>${t.selection[key]} 镜　<small>${percent(t.selection[key])}</small></h3><p>${desc}</p></div>`).join('');
const totalRejections=d.credits_exhausted.length;
const unitPath=join(track,'check-long.txt');
const checks=existsSync(unitPath)?readFileSync(unitPath,'utf8'):'';
const localCount=Number(checks.match(/ℹ pass (\d+)/)?.[1])||0;
if(checks&&(!localCount||Number(checks.match(/ℹ tests (\d+)/)?.[1])!==localCount||!checks.includes('ℹ fail 0')))throw Error('请先执行 long.test.mjs');
const note=(label,body)=>'<li><strong>'+label+'</strong>　'+body+'</li>';
const html=`<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>长片压力测试报告 · WordToVideo</title><style>
${readFileSync(join(here,'site.css'),'utf8')}
.report{max-width:1260px}.report p,.report li{max-width:78em}.report li{line-height:1.9;margin:8px 0}
.report .summary{background:#103b3d;color:white;padding:clamp(23px,3vw,45px);border-radius:15px;margin-bottom:30px}
.report .summary p{max-width:750px;color:#deece7;margin:14px 0 24px}
.report .summary .eyebrow{color:#ffd291}.report section{margin:36px 0}.report h2{margin-bottom:13px}
.report ul,.report ol{padding-left:1.5em}.report h3{font-weight:600}.report p+p{margin-top:10px}.report .tally{display:grid;grid-template-columns:repeat(4,1fr);gap:12px;margin:18px 0}.tally h3{font-size:24px;font-family:var(--serif);margin:9px 0}.tally h3 small{font-family:var(--num);font-size:15px}
.scroll{width:100%;overflow-x:auto;border-radius:9px;border:1px solid var(--line);margin:16px 0}
table{width:100%;border-collapse:collapse;font-size:14px;white-space:nowrap;font-variant-numeric:tabular-nums;text-align:right;background:#fffefa}
thead,tfoot{background:#e3eee8;color:#164d48}th,td{padding:11px;border-bottom:1px solid var(--line);text-align:right}
tbody tr:hover{background:#f3f9f5}th:first-child,td:first-child{text-align:left}th small{display:block;font-size:12px;font-weight:400;text-align:left;margin-top:2px}
.flag{border-left:4px solid #ce8143;background:#fff1dd;color:#693c20;padding:16px 19px;margin:20px 0}
.sub{color:#4d6368;font-size:14px}.report .callout{margin:14px 0}.process{display:grid;grid-template-columns:1fr 1fr;gap:14px;margin:14px 0}
.process p{max-width:45em}.process h3{font-size:17px}.report code{font-family:var(--num);padding:1px 5px;background:#dbe6df;border-radius:3px}
@media(max-width:850px){.report .tally{grid-template-columns:1fr 1fr}.process{grid-template-columns:1fr}.report .panel{padding:14px}}
@media(max-width:520px){.report .tally{grid-template-columns:1fr}.tally h3{display:inline;margin-left:10px;font-size:20px}.report section{margin:27px 0}.report th,.report td{padding:9px}}
@media print{header,footer,.links{display:none}.report{width:100%}.scroll{overflow:visible}.report .summary,.report .summary .eyebrow,.report .summary p,.metrics dt{color:#102928;background:white}.report .summary{padding:0}.report section{margin:18px 0}table{font-size:8pt;white-space:normal}th,td{padding:4px}th small{font-size:7pt}.report .panel,li,tr{break-inside:avoid}.report .tally{grid-template-columns:1fr 1fr}body{background:white}}
</style></head><body>
<header><div class="nav shell"><a href="index.html" class="brand"><i></i>WordToVideo <span>压测报告</span></a>
<nav><a href="#results">逐组结果</a><a href="#scenes">场景图集</a><a href="#issues">异常与恢复</a><a href="#load">并发</a><a href="audit.json">原始统计</a></nav></div></header>
<main class="shell report">
<div class="summary"><span class="eyebrow">LONG26　/　2026-12-25 UTC</span>
<h1>长片压力测试</h1><p>10 组案例都已导出 5 至 10 分钟的静音分镜预演。每个镜头按时间线保持同一张首帧。项目在补图、复核和中断恢复后通过交付检查，未调用 Seedance 生成连续动作或音轨。</p>
<dl class="metrics"><div><dt>分钟</dt><dd>${t.seconds/60}</dd></div><div><dt>场</dt><dd>${t.scenes}</dd></div><div><dt>个动作</dt><dd>${t.actions}</dd></div><div><dt>镜</dt><dd>${t.shots}</dd></div></dl></div>
<section id="results"><h2>逐组结果</h2>
<p>每组的大纲、剧本、动作、分镜和导出视频总时长一致。每个镜头持续 ${t.shot_seconds.join(' 至 ')} 秒。点击片名可跳到预演，CSV 含精确起止时间、构图、动作、对白、选用说明与首帧校验值。</p>
<div class="scroll" tabindex="0" aria-label="逐组压测数值"><table><thead><tr>${cols.map(s=>'<th scope="col">'+s+'</th>').join('')}</tr></thead>
<tbody>${rows}</tbody><tfoot><tr>${totals.map(s=>'<td>'+s+'</td>').join('')}</tr></tfoot></table></div>
<p class="sub">“自动、复核、历史、补图”按最终首帧的来源互斥计数。机位列单独统计空景的构图限制，与首帧质检可以重叠。</p>
<div class="tally">${cards}</div>
<p>${t.first_turn_ready} 组大纲首轮即可确认。01、09、10 组经过后续调整。${t.shots} 张最终首帧的 SHA-256 互不重复。相同内容的机位底图允许重复引用。</p>
<div class="flag">${t.shots-t.selection.auto} 镜依赖复核、历史候选或额外补图。自动通过占 ${percent(t.selection.auto)}，这是本次交付构成，受中断、限流与额度影响，不能当作稳定的模型通过率。分镜选用记录也不代表用户已批准正式视频。</div>
</section>
<section id="scenes"><h2>场景与机位</h2>
<p>Codex 临时生成并按现有接口导入 10 套四视图，共 ${g.views} 张独立 PNG。9 套为 3D 动漫风，旧照相馆为自然光。工作台 ${g.bindings.length} 次绑定发布了 ${g.published_views} 份方向图，逐文件核对一致。另导出 ${t.characters} 份角色参考与 ${t.props} 份道具参考。</p>
<div class="process">
<div class="panel"><h3>新地点怎样恢复</h3><p>${open('08',1,'第 08 组')} 保留原地名“旧照相馆”，工作台因缺图等待选择。补齐四个方向后显式传入图集版本并续跑。其余 16 次绑定自动匹配。另做独立查库，10 套都能按名称和风格自动命中。</p></div>
<div class="panel"><h3>四视图的构图限制</h3><p>${a.camera.records} 个机位有 ${a.camera.distinct} 张不同底图。${a.camera.cropped} 镜由标准图裁出，${a.camera.partial} 镜标为部分匹配，约占 ${percent(a.camera.partial)}。常见原因是侧边物体被裁掉或视角无法随裁切改变。未标注部分匹配也不等于逐项质检通过。</p></div>
<div class="panel"><h3>已采用的 5 张补图</h3><p>风筝工坊增加桌面俯视、竹材一侧和反向机位，服务 19 镜。潮汐邮局增加两张竖屏机位，用于 2 镜。可对照 ${caption('04',19)} 的桌面和 ${caption('10',28)} 的人物站位。</p></div>
<div class="panel"><h3>另存的 5 张复测备选</h3><p>候船厅低机位、花房竖幅、工坊方幅，以及栈桥的云影和日照两版。本轮合计 ${g.total} 张独立空景，其中 ${g.extra_options} 张只作对照，未回写，未改变原来的机位评分或 MP4。自动生成场景图集仍待项目集成。</p></div></div>
<p class="sub">完整包的预演页可展开“对照标准场景、实际机位和首帧”，按“部分匹配”筛镜头。单独的场景包提供原图、方向、目标镜号和生成提示词。轻量包只带预演、缩略图和记录。</p></section>
<section id="issues"><h2>异常与恢复</h2>
<ol>
${note('参数异常','第 03 组首次图像请求中，质量参数被序列化为 <code>[object Object]</code>。'+d.legacy_http400+' 镜返回 HTTP 400，另 '+d.legacy_blocked+' 镜因依赖受阻。更换实例后恢复处理，保留旧回执用于排查。')}
${note('回执不明','中断时记录了 '+d.unconfirmed.length+' 笔发送中请求，含 8 笔机位、4 笔分镜、5 笔图片。自动审批为防重复扣费拦下第 03 组整批重发。该组第 7、9、11、12、13 镜的图片请求没有重发，只把未发出的第 14 至 39 镜交给原接口。其余缺图使用已有候选或单独补图。无法从本地回执确定服务商实际计费。')}
${note('断点恢复','第 06 至 09 组保留 '+byStage('checkpoint').length+' 场 '+sum(byStage('checkpoint'))+' 镜的已存分镜，另在本地补写 '+byStage('local_direction').length+' 场 '+sum(byStage('local_direction'))+' 镜。保存稿与最终分镜逐字段比对一致。另外对第 01 和 06 组的早期检查点做了 29、4、5 镜的重查，这些检查范围可能重叠。')}
${note('限流与额度','保存的重试前快照中，至少 '+d.observed_rate_limited_distinct_shots+' 个不同镜头出现速率限制。按回执筛选已拒绝或从未发送的任务，分镜头批次并发设为 2。后期另有 '+totalRejections+' 镜明确收到额度用尽的 HTTP 429（'+split('credits_exhausted')+'）。停止该服务的补发，未充值。这些镜头均已另行补图。两类 429 的统计有交集。')}
${note('长片导出','第 08 组的 112 个首尾采样点触发 FFmpeg 表达式解析错误。改用平衡的加法表达式后，08 组 112 点和 09 组 132 点都通过。')}
</ol></section>
<section><h2>值得逐镜查看的片段</h2>
<ul>
${note('同名隔离',open('01',13,'01 红圆筒与金海星')+' 和 '+open('10',28,'10 蓝圆筒与银贝壳')+' 使用相同片名与地点。两份剧本和分镜的道具检查通过，两个项目之间没有重复首帧。')}
${note('道具连续性',caption('06',30)+' 的首帧道具字段漏掉扣环，按照动作与相邻镜补回。'+caption('07',13)+' 纠正了布带连到错误手臂的问题。'+caption('08',10)+' 调整摄影者和相机朝向。')}
${note('十分钟上限',caption('09',42)+' 与 '+caption('09',43)+' 对照云影移开前后的样片，'+caption('09',65)+' 与 '+caption('09',66)+' 查看五色投影。该组跨六个地点，单独补图 31 镜，最受额度不足影响。')}
${note('剩余风险','部分复核镜头仍有手型、视线、袖口、人物露出范围或道具比例偏差。自动检查覆盖文本、时长、顺序和文件一致性，不能证明帧间运动、口型、光照和所有细节都符合正式成片标准。')}
</ul></section>
<section id="load"><h2>工作台并发读取</h2>
<p>从独立进程打开 10 份验证副本，确认各阶段就绪并通过媒体接口取回 ${w.media} 张首帧，${(w.bytes/1e6).toFixed(1)} MB，全部与磁盘文件一致。预热后，每档并发按不同顺序读完十个项目，重复三轮，合计 ${w.requests} 次状态读取，${w.errors} 次出错。</p>
<div class="scroll" tabindex="0" aria-label="并发读取耗时"><table><thead><tr><th>并发</th><th>成功</th><th>失败</th><th>P50 毫秒</th><th>P95 毫秒</th><th>最大毫秒</th><th>成功次数 / 秒</th></tr></thead><tbody>${load}</tbody></table></div>
<p class="sub">数据来自本机回环接口，计时包含获取、解析和核查项目状态。媒体下载另测。上述吞吐量不能用于推算外部生图速度、远程访问表现或并发视频生成能力。</p></section>
<section><h2>视频、字幕与回归验证</h2>
<ul>
${note('视频','7 组横屏 1536 × 864，2 组竖屏 864 × 1536，1 组方屏 1024 × 1024。H.264，24 帧/秒，YUV 4:2:0，无音轨。共 '+(v.bytes/1e6).toFixed(1)+' MB，'+v.encoded_frames.toLocaleString('en-US')+' 帧，'+t.scenes+' 个场次章节。')}
${note('首尾画面','编码后完整解码，把每镜首尾帧缩小到横屏 96 × 54、竖屏 54 × 96 或方屏 72 × 72，逐通道与源图比较。'+v.boundaries_checked+' 个样本中，最高平均绝对误差 '+v.worst_mean_abs_error+'，低于本次阈值 6，像素量程为 0 至 255。交付复查重新核对视频哈希、流参数、章节和时长。')}
${note('字幕',t.dialogue_lines+' 句对白映射成 '+t.cues.dialogue+' 个动作区间，同一动作的多句合并显示。'+open('02',1,'02 的 16 句英文')+' 含重复问句与缩写，顺序和文字均与输入一致。'+open('04',1,'04 的短字幕与旁白稿')+' 各 8 条，按场次显示。共 '+t.tracks+' 轨，均提供 SRT 和 WebVTT。字幕未烧录进 MP4，也未校对配音节奏。')}
${note('项目回归','离线运行两轮 npm run test:all，各通过 '+a.regression.final.pass+' 项。最后一轮耗时 '+Math.round(a.regression.final.duration_ms/1000)+' 秒，失败、跳过、取消均为零。此项为项目级回归，不包含真实外部视频生成或浏览器兼容性验收。')}
${localCount?note('离线工具测试','另有 '+localCount+' 项长片工具测试通过。两版预演页均在模拟页面环境中执行了 441 个切点、字幕、跳镜、筛选与静帧回退逻辑。内置浏览器无法连接本机测试服务，也不支持打开本地文件，本轮未验证真实浏览器排版和播放控件。'):''}
</ul></section>
<section><h2>下轮优先改进</h2>
<ol>
<li>图集缺失时保留地点名和风格，先生成正面主图，再参考主图生成另三向。独立校验通过后按内容版本入库，恢复原等待任务。</li>
<li>机位节点在裁切前检查主体、边缘物和画幅能否同时成立。对正反打、俯视、低机位、竖屏与光照变化，优先复用专用空景，保留选用依据。</li>
<li>区分速率限制、余额不足、请求参数无效和回执未知。限流降低并发，额度不足及时停止，未知回执先查服务商记录，避免整批重发。</li>
</ol></section>
<div class="links"><a href="index.html">← 返回预演</a><a href="audit.json">机器可读统计 JSON</a></div>
</main><footer class="shell">WordToVideo　 /　 long26　 ·　 场景图及补帧由 Codex 协助生成</footer></body></html>`;
writeFileSync(join(out,'report.html'),html);
console.log('report.html',Buffer.byteLength(html),'bytes');
