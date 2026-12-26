import {mkdir,mkdtemp,readFile,writeFile} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {catalog,titles} from '../ui/catalog.mjs';
import {title,dialogue} from './story.mjs';

const esc=value=>String(value).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const stages=['script','action','atlas','storyboard','camera','art','keyframe'];
const word=stage=>stage?.reused?'已复用':({done:'已完成',failed:'需处理',partial:'部分完成'})[stage?.status]||'未启动';
const counts=usage=>Object.fromEntries(stages.map(node=>[node,
  usage.groups.filter(g=>g.node===node).reduce((n,g)=>n+g.calls,0)]));

// 附件只取经过自检的演示产物。页面不使用外部脚本、字体或网络，媒体使用 data URL 内嵌。
// 明确选取可以展示的字段，排除磁盘绝对路径、任务标识、请求明细与工作区快照。
export async function buildKit(report,parent=resolve(import.meta.dirname,'../../dist'),{backup=false}={}) {
  const {replay,automated_review,restarted,recovery,usage,media}=report;
  if(!replay || !automated_review || !restarted || !usage.total.calls || usage.total.calls!==usage.total.replays ||
     !recovery?.additional_calls || !report.observed?.includes('download'))
    throw Error('请用经过完整重启和交付自检的离线项目生成讲解材料。');
  const summary={example:title,replay:true,automated_review:true,restarted:true,
    stages:stages.map(node=>({node,initial:word(report.first[node]),resumed:word(report.resumed[node]),
      additional_calls:recovery.additional_calls[node]})),
    same_graph_thread:recovery.same_graph_thread,requests_by_stage:counts(usage),usage:usage.total,media};
  const [poster,movie]=await Promise.all([
    readFile(new URL('Maya-first-frame.png',import.meta.url),'base64'),readFile(report.file_path),
  ]);
  const html=handout(summary,poster,movie.toString('base64'));
  await mkdir(parent,{recursive:true});
  const dir=backup ? join(parent,'backup') : await mkdtemp(join(parent,'WordToVideo-Maya-'));
  if(backup)await mkdir(dir);
  await Promise.all([
    writeFile(join(dir,'index.html'),html,{flag:'wx'}),
    writeFile(join(dir,'Maya.mp4'),movie,{flag:'wx'}),
    writeFile(join(dir,'report.json'),JSON.stringify(summary,null,2)+'\n',{flag:'wx'}),
  ]);
  return dir;
}

function handout({usage,stages,media,same_graph_thread},poster,movie) {
  const video=media.streams.find(s=>s.codec_type==='video');
  const reused=stages.filter(s=>s.resumed==='已复用').length;
  const money=usage.money.CNY?.reference;
  const fmt=v=>Number(v).toLocaleString('zh-CN',{maximumFractionDigits:8});
  return `<!doctype html>
<html lang="zh-CN"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; media-src data:; base-uri 'none'">
<title>WordToVideo ｜ ${esc(title)} · 讲解版</title>
<style>
*{box-sizing:border-box}html{scroll-padding:12px}body{margin:0;background:#f6f7f2;color:#143a30;font:16px/1.75 system-ui,"Microsoft YaHei UI",sans-serif}
main{width:min(1120px,92vw);margin:auto}header,nav,footer,.steps{display:flex;align-items:center;justify-content:space-between;gap:16px;flex-wrap:wrap}
header{padding:20px 0;border-bottom:1px solid #d1dbd2;font-size:22px;letter-spacing:-.8px}nav{gap:18px;font-size:14px;letter-spacing:0}a{color:inherit;text-underline-offset:5px}
h1,h2,h3,p,figure{margin:0}h1{font-size:clamp(26px,3vw,40px);line-height:1.25;letter-spacing:-.02em;margin:8px 0 14px}h2{font-size:24px;margin-bottom:12px}
.hero{display:grid;grid-template-columns:1.4fr 1fr;gap:4%;align-items:center;padding:30px 0}video{display:block;width:100%;background:#09271e;aspect-ratio:16/9;border-radius:16px}
small,figcaption,footer{color:#547065;font-size:13px}figcaption{margin-top:8px}small{font-weight:700;letter-spacing:2px}blockquote{margin:18px 0 12px;padding-left:14px;border-left:4px solid #91c76b;font-weight:650}
section{margin-bottom:28px}article,.panel,details{background:white;border:1px solid #d9e2d9;border-radius:14px;padding:22px}
.steps{padding:20px 28px;background:#0d4436;border-radius:14px;color:#eaffd3;margin-bottom:32px}
.steps b{font-size:24px;margin-right:12px;color:#d4fc86}.steps span{white-space:nowrap}
.pair{display:grid;grid-template-columns:1fr 1fr;gap:18px}.pair p+p,article p+p{margin-top:12px}
article strong{color:#24613e}h3{font-size:18px;margin-bottom:6px}
table{width:100%;border-collapse:collapse;margin:12px 0}th,td{padding:6px 8px;text-align:left;border-bottom:1px solid #e6ebe5;font-size:14px}
td:last-child,th:last-child{text-align:right}th{background:#eff4ef} .ok{color:#26704f}.warn{color:#a4501e}
details{margin-top:9px;padding:0 21px}summary{cursor:pointer;padding:12px 0;font-weight:600}
summary em{color:#6a806d;font:13px ui-monospace,monospace;margin-left:12px}details p{margin-bottom:12px;font-size:15px}details b{margin-right:12px}
footer{padding:18px 0 40px;border-top:1px solid #d1dbd2}.muted{font-size:14px;color:#557066}
@media(max-width:790px){.hero,.pair{display:block}.hero figure{margin-bottom:18px}.steps{display:grid;grid-template-columns:1fr 1fr;gap:5px;padding:15px}.steps b{font-size:18px;margin-right:5px}.steps span{font-size:13px}.pair article+article{margin-top:12px}.panel{padding:13px}th,td{font-size:12px;padding:5px 3px}}
@media print{details,article{break-inside:avoid}.steps{background:white}.steps,.steps b{color:#143a30}nav{display:none}}
</style></head><body>
<main><header id="top"><strong>WordToVideo</strong><nav><a href="#recovery">重启与恢复</a><a href="#reviews">人工审核</a><a href="#usage">用量记录</a><a href="#nodes">节点契约</a></nav></header>
<div class="hero">
<figure><video controls preload="metadata" playsinline poster="data:image/png;base64,${poster}" src="data:video/mp4;base64,${movie}">请打开同目录中的 Maya.mp4</video>
<figcaption>已导出样片　${fmt(video.width)} × ${fmt(video.height)}　·　${fmt(media.format.duration)} 秒　·　含英语原声</figcaption></figure>
<div><small>VIDEO AGENT　 /　 离线讲解版</small><h1>${esc(title)}</h1>
<p>在教室里只拍 Maya 老师。她面对镜头微笑，抬右手挥一次，说完英语原句后再放下。</p>
<blockquote>${esc(dialogue)}</blockquote><p class="muted">本页内嵌历史样片和自动验收结果。模型使用固定应答，LangGraph 调度、检查点、审批校验和视频导出在本机实际执行。可离线播放。</p></div></div>
<div class="steps"><span><b>13</b>制作环节</span><span><b>3</b>次服务重启</span><span><b>${reused}</b>项结果复用</span><span><b>${usage.calls}</b>次模拟请求</span></div>
<section class="pair"><article><h3>从创意到授权</h3><p>先锁定原句、动作顺序和时间，确认大纲。导演读取项目，在允许的工具中提议生成剧本，获得确认后执行，再读回结果。</p></article>
<article><h3>哪些工作可以并行</h3><p>剧本拆场后，动作、场景图集和美术同时准备。分镜只等动作与图集，机位接着取景。首帧才需要美术和机位汇合。</p></article></section>
<section id="recovery" class="panel"><h2>失败后，哪些结果可以保留？</h2>
<p>模拟动作服务首次返回 503，系统退避后重试成功。美术规划首次返回 400，暂停等待处理。关闭并重启服务，再按项目中已保存的版本继续制作。</p>
<table><thead><tr><th>制作节点</th><th>暂停时</th><th>恢复后</th><th>恢复新增请求</th></tr></thead>
<tbody>${stages.map(({node,initial,resumed,additional_calls})=>`<tr><td>${esc(titles[node])}</td><td class="${initial==='需处理'?'warn':''}">${initial}</td><td class="ok">${resumed}</td><td>${additional_calls}</td></tr>`).join('')}</tbody></table>
<p class="muted">${same_graph_thread?'本次延续原图线程。':'本次根据新的增量计划建立图线程，保留已经发布的结果。'}新增请求仅计算点击继续到首帧就绪这段时间。重试增加次数，复用不会再调用模型。</p></section>
<section id="reviews"><h2>两次审核分别保护什么？</h2><div class="pair">
<article><h3>提交前 · 确认参考图和参数</h3><p>自检先退回参考图，验证旧批准被拒绝。重新预审后重启服务，读取原等待点再批准。视频只提交一次。</p></article>
<article><h3>交付前 · 签收视频版本</h3><p>自检先尝试未经审核的导出，验证被拦截。再退回视频并写入意见，重启后核对原因、复审当前版本并导出。正式工作台由人决定。</p></article>
</div></section>
<section id="usage" class="panel"><h2>本次回放无新增模型费用</h2>
<p>${fmt(usage.calls)} 次请求中，${fmt(usage.received)} 次收到响应，${fmt(usage.errors)} 次为预设异常。已报告 ${fmt(usage.total_tokens)} Token、${fmt(usage.images)} 张图片、${fmt(usage.seconds)} 秒申请时长。</p>
<p class="muted">匹配到的历史金额小计为 ${money==null?'未知':'CNY '+fmt(money)}，另有 ${fmt(usage.unpriced)} 次请求金额未知。仅作历史参考，不能据此推断完整报价。</p></section>
<section id="nodes"><h2>节点输入与输出</h2><p class="muted">选择任一节点查看条件。程序实际运行时还包括分支、循环和人工等待。</p>
${catalog.map((n,i)=>`<details><summary>${String(i+1).padStart(2,'0')}　${esc(n.name)}<em>${esc(n.id)}</em></summary><p><b>输入</b>${esc(n.input)}</p><p><b>输出</b>${esc(n.output)}</p><p><b>检查</b>${esc(n.guard)}</p></details>`).join('\n')}</section>
<footer>WordToVideo　·　完整交互请在项目根目录运行 start_demo_windows.bat<a href="#top">返回样片 ↑</a></footer>
</main></body></html>`;
}
