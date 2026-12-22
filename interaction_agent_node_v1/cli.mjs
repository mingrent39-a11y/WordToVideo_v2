#!/usr/bin/env node
import {createInterface} from 'node:readline';
import {parseArgs} from 'node:util';
import {basename,join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {readFile} from 'node:fs/promises';
import {createSession,runTurn,inspectHandoff,inspectScriptHandoff,productionResources,creativeMemory,guidedReply,inspectGuidance} from './node.mjs';
import {ensure} from './contracts.mjs';
import {loadSession,saveSession,exportOutline,markdown} from './storage.mjs';
import {createModel} from './gateway.mjs';

const help = [
  '用法  node cli.mjs --live [--session 目录] [--message "想法"]',
  '      node cli.mjs --session 目录 --input 本轮输入.json',
  '      node demo.mjs   离线回放，无需密钥',
  '仅 --live 开启自然语言模型。默认会话保存在本节点 runs/default。',
  '/show [版本号]      查看当前大纲或旧稿',
  '/history            列出版本与段落 ID',
  '/chat               查看对话历史',
  '/options            查看待选方案',
  '/source 文件路径    添加 UTF-8 参考材料',
  '/lock 文件路径      逐行锁定“说话人: 台词”',
  '/lines              列出锁定材料的 ID',
  '/revise s1 文件路径 修订指定原文',
  '/unlock s1          将一份锁定台词转为参考材料',
  '/memory             查看当前项目记忆',
  '/guide              查看下一步可以补充什么',
  '/forget 主题        移除偏好，大纲内容不变',
  '/discuss 问题       只讨论，不改稿',
  '/edit 段落ID 要求   只修改指定段落',
  '/restore 版本号 [段落ID]   恢复整稿或一个段落',
  '/approve [画风ID]    确认大纲，传入画风时要求 V3 预检通过',
  '/sync-copy          同步标题与梗概中可唯一替换的旧文案',
  '/review             调用文本模型审稿，保留大纲',
  '/ack 审稿轮次       核对冲突后保留当前表达',
  '/check [画风ID]     本地检查剧本 V3 输入，可试选制作画风',
  '/script 版本号 [画风ID]  为已确认大纲生成并导出 script_input.json',
  '/export [目录]      导出大纲和可用的 V3 剧本输入',
  '/workflow-check [设置文件]  仅检查旧版工作流兼容性',
  '/handoff 版本号 [设置文件]  仅导出旧版工作流兼容包',
  '/help  /quit        帮助、退出'
].join('\n');

export async function runCli(args, {model,write=console.log} = {}) {
  const {values} = parseArgs({args,options:{
    session:{type:'string'},live:{type:'boolean'},message:{type:'string'},input:{type:'string'},help:{type:'boolean'}
  }});
  if (values.help) return write(help);
  ensure(values.message === undefined || !values.input,'请选择 --input 或 --message');
  const root = resolve(values.session ?? fileURLToPath(new URL('./runs/default',import.meta.url)));
  let s = await loadSession(root) ?? createSession();
  if (!model && values.live) model = createModel();
  async function commit(input) {
    const result = await runTurn(s,input,model,{resources:productionResources});
    await saveSession(root,result.session);
    s = result.session;
    write('\nAgent · '+guidedReply(result.reply,result.guidance));
    if (result.changes.length || result.readiness.stage === 'approved') write('\n'+markdown(s));
    if (result.script_preflight && !result.readiness.issues.length && !result.script_preflight.preflight_ok)
      write('交付预检 · '+result.script_preflight.issues.filter(i=>!i.startsWith('请先确认')).join(' / '));
  }
  async function handle(line) {
    const user = line.trim();
    if (!user) return;
    if (!user.startsWith('/')) return commit(user);
    const [cmd,...rest] = user.split(/\s+/);
    const arg = user.slice(cmd.length).trim();
    switch (cmd) {
      case '/quit': return 'exit';
      case '/help': return write(help);
      case '/guide': return write(guidedReply('',inspectGuidance(s)).trim() || '先说说你想创作什么。');
      case '/show': {
        if (!arg) return write(markdown(s));
        const v = s.versions.find(v=>v.revision === Number(arg.replace(/^v/,'')));
        ensure(v,'找不到指定版本');
        return write(markdown({...s,revision:v.revision,draft:v.draft}));
      }
      case '/chat': return write(s.messages.map(m=>'第 '+m.turn+' 轮　你 · '+m.user+'\nAgent · '+m.reply+
        (m.follow_up?.question && !m.reply.includes(m.follow_up.question)?'\n'+m.follow_up.question:'')).join('\n\n') || '暂无对话');
      case '/options': return write(s.proposals.map(p=>p.id.split('_')[1]+'. '+p.label+'　'+p.description).join('\n') || '暂无候选');
      case '/history': return write(s.versions.map(v=>'v'+v.revision+'　第 '+v.turn+' 轮　'+v.changed.join('、')+
        '\n  '+v.draft.outline.story_beats.map(b=>b.id+' '+b.summary.slice(0,22)).join(' / ')).join('\n') || '暂无版本');
      case '/approve':
        ensure(rest.length<=1,'用法 /approve [画风ID]');
        return commit({approve:true,...(arg?{script_settings:{style_id:arg}}:{})});
      case '/sync-copy': ensure(!arg,'/sync-copy 不附带修改'); return commit({sync_copies:s.revision});
      case '/lines': return write(s.sources.filter(v=>v.kind==='dialogue').map(v=>v.id+'  '+v.name).join('\n') || '暂无锁定材料');
      case '/unlock': return commit({source_edit:{source_id:arg,unlock:true}});
      case '/revise': {
        ensure(rest.length>=2,'用法 /revise 材料ID 文件路径');
        const raw=await readFile(resolve(arg.slice(rest[0].length).trim()),'utf8');
        return commit({source_edit:{source_id:rest[0],text:raw}});
      }
      case '/memory': return write(JSON.stringify(creativeMemory(s),null,2));
      case '/forget': return commit({forget_preference:arg});
      case '/review': return commit({review:true});
      case '/ack': return commit({acknowledge_review:Number(arg)});
      case '/check': return write(JSON.stringify(await inspectScriptHandoff(s,arg?{style_id:arg}:{}),null,2));
      case '/script': {
        ensure(rest.length===1 || rest.length===2,'用法 /script 版本号 [画风ID]');
        const revision=Number(rest[0].replace(/^v/,''));
        await commit({script_handoff:{revision,settings:rest[1]?{style_id:rest[1]}:{}}});
        const folder=await exportOutline(s,join(root,'exports'),{requireScript:true});
        return write('剧本输入已保存到 '+join(folder,'script_input.json'));
      }
      case '/workflow-check':
      case '/handoff': {
        if (cmd==='/handoff') ensure(rest.length,'用法 /handoff 版本号 [设置文件]');
        const file=cmd==='/workflow-check'?arg:arg.slice(rest[0].length).trim();
        const settings=file?JSON.parse(await readFile(resolve(file),'utf8')):{};
        if (cmd==='/workflow-check') return write(JSON.stringify(await inspectHandoff(s,settings),null,2));
        await commit({confirm_handoff:{revision:Number(rest[0].replace(/^v/,'')),settings}});
        return write('旧版工作流输入已保存到 '+await exportOutline(s,join(root,'exports'),{legacyWorkflow:true}));
      }
      case '/export': return write('已导出到 '+await exportOutline(s,arg ? resolve(arg) : join(root,'exports')));
      case '/source':
      case '/lock': {
        ensure(arg,'请指定材料文件路径');
        const raw = await readFile(resolve(arg),'utf8');
        return commit({sources:[{name:basename(arg),kind:cmd === '/lock' ? 'dialogue':'reference',text:raw}]});
      }
      case '/discuss': return commit({user_text:arg,discuss_only:true});
      case '/edit':
        ensure(rest.length >= 2,'用法 /edit 段落ID 修改要求');
        return commit({user_text:arg.slice(rest[0].length).trim(),scope_beat:rest[0]});
      case '/restore':
        ensure(rest.length && rest.length <= 2,'用法 /restore 版本号 [段落ID]');
        return commit({restore:{revision:Number(rest[0].replace(/^v/,'')),beat_id:rest[1]}});
      default: throw Error('未知命令，输入 /help 查看帮助');
    }
  }
  if (values.input) await commit(JSON.parse(await readFile(resolve(values.input),'utf8')));
  else if (values.message !== undefined) await handle(values.message);
  else {
    write('创作 Agent · '+(model ? '对话模式' : '本地管理模式，聊天需加 --live')+'\n'+root);
    if (s.turn_number) {
      write('已恢复第 '+s.turn_number+' 轮 · v'+s.revision+'\n'+guidedReply(s.messages.at(-1).reply,inspectGuidance(s)));
      if (s.proposals.length) await handle('/options');
    } else write('你想做一个什么样的视频？输入 /help 查看命令。');
    const rl = createInterface({input:process.stdin,output:process.stdout,prompt:'\n你 › ',crlfDelay:Infinity});
    if (rl.terminal) rl.prompt();
    try {
      for await (const line of rl) {
        try { if (await handle(line) === 'exit') break; }
        catch (e) {
          if (!rl.terminal) throw e;
          write('本轮未保存 · '+e.message);
        }
        if (rl.terminal) rl.prompt();
      }
    } finally { rl.close(); }
  }
  return s;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runCli(process.argv.slice(2)).catch(e=>{ console.error(e.message); process.exitCode = 1; });
}
