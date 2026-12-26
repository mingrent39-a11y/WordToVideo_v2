(() => {
  const kinds={text:'文本',vision:'视觉',image:'生图',video:'视频'};
  const labels={outline:'创意大纲',director:'导演',script:'剧本',action:'动作序列',atlas:'场景图集',art:'美术资产',
    storyboard:'分镜',camera:'机位',keyframe:'首帧',seedance:'视频',scene_image:'场景补图',workflow:'工作流'};
  const states={received:'已收到',sent:'待核对',incomplete:'未读完',http_error:'请求失败',transport_error:'传输异常'};
  const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const fmt=v=>Number(v||0).toLocaleString('zh-CN',{maximumFractionDigits:8});
  const money=(amount,currency)=>esc(currency)+' '+fmt(amount);
  const line=(v,caption)=>'<div><small>'+caption+'</small><b>'+v+'</b></div>';
  const table=(headers,rows)=>'<div class="usage-scroll"><table><thead><tr>'+headers.map(x=>'<th>'+x+'</th>').join('')+
    '</tr></thead><tbody>'+rows.map(row=>'<tr>'+row.map(x=>'<td>'+x+'</td>').join('')+'</tr>').join('')+'</tbody></table></div>';
  function costs(t) {
    return Object.entries(t.money).flatMap(([c,v])=>[
      ...(v.reported?[money(v.reported,c)+' 报告']:[]),...(v.estimated?[money(v.estimated,c)+' 估算']:[]),
      ...(v.reference?[money(v.reference,c)+' 参考']:[]),
      ...(!v.reported && !v.estimated && !v.reference?[money(0,c)]:[]),
    ]).join('<br>') || '金额未知';
  }
  function usageHtml(usage,session) {
    if (!usage) return '<p>尚未载入请求记录。</p>';
    const {total:t,groups,calls,warning,offset=0,limit=50}=usage;
    const info=warning?'<p class="usage-warning">'+esc(warning)+'</p>':'';
    if (!t.calls) return '<div class="usage-box">'+info+'<p>尚无模型请求记录。启用计量之前的项目不会补记历史用量。</p></div>';
    const reference=t.calls===t.replays;
    const summary=line(fmt(t.calls),'请求次数')+line(fmt(t.total_tokens),'已报告 Token')+line(fmt(t.images),'返回图片')+
      line(fmt(t.seconds)+' 秒','视频申请时长')+line(fmt(t.unpriced),'金额未知的请求')+line(costs(t),reference?'历史参考小计':'分币种小计');
    const totals=table(['节点','模型','类型','次数','异常 / 待核对','输入 / 输出 Token','图片 / 秒','金额与来源','未知金额'],
      groups.map(g=>[esc(labels[g.node]??g.node),esc(g.model),esc(kinds[g.kind]??g.kind)+(g.mode==='replay'?' · 回放':''),
        fmt(g.calls),g.errors+' / '+g.pending,fmt(g.input_tokens)+' / '+fmt(g.output_tokens),g.images+' / '+g.seconds,costs(g),g.unpriced]));
    const recent=table(['本地时间','节点','状态','耗时','Token','金额','任务 ID'],
      calls.map(c=>[new Date(c.started_at).toLocaleString('zh-CN',{hour12:false}),esc(labels[c.node]??c.node),
        esc(states[c.status]??c.status)+' '+esc(c.http_status),c.elapsed_ms==null?'—':fmt(c.elapsed_ms)+' ms',
        c.total_tokens==null?'—':fmt(c.total_tokens),c.amount==null?'未知':money(c.amount,c.currency)+(c.mode==='replay'?' 参考':c.source==='estimated'?' 估算':' 报告'),
        '<code>'+esc(c.job)+'</code>']));
    const href='/api/session/usage?session_id='+encodeURIComponent(session)+'&amp;limit=500';
    const pages=t.calls>limit?'<div class="usage-pages">'+(offset?'<button type="button" data-usage-page="'+Math.max(0,offset-limit)+'">上一页</button>':'')+
      (offset+limit<t.calls?'<button type="button" data-usage-page="'+(offset+limit)+'">下一页</button>':'')+'</div>':'';
    return '<div class="usage-box">'+info+'<div class="usage-summary">'+summary+'</div><p>'+
      (reference?'本次为离线回放，无新增模型费用。历史参考仅含与样例匹配的记录。':
        '报告取自供应商响应，估算按请求时的本地单价计算。未知金额不计入小计。')+
      ' 重试逐次记录，缓存复用和视频轮询不新增请求。计量只反映已收到的字段。</p>'+
      '<h3>按节点与模型汇总</h3>'+totals+'<div class="usage-title"><h3>请求明细 · '+(offset+1)+'–'+(offset+calls.length)+' / '+t.calls+'</h3>'+
      '<a href="'+href+'" target="_blank" rel="noopener">查看 JSON（最近 500 条）↗</a></div>'+recent+pages+'</div>';
  }
  globalThis.workflowUsage={usageHtml};
})();
