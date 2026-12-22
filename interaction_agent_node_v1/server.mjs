import {createServer} from 'node:http';
import {fileURLToPath} from 'node:url';
import {join,resolve} from 'node:path';
import {readFile,readdir,stat,mkdtemp} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {parseArgs} from 'node:util';
import {createSession,runTurn,inspectReadiness,inspectGuidance,inspectHandoff,creativeMemory,productionResources,conversationPhase} from './node.mjs';
import {classroomExample} from './example.mjs';
import {knownFacts,extraRequirements} from './guidance.mjs';
import {loadSession,saveSession,markdown,outlineDocument} from './storage.mjs';
import {createModel,readConfig} from './gateway.mjs';
import {dialogue} from './demo.mjs';
import {object} from './contracts.mjs';
import {prepareScriptHandoff} from './script-handoff.mjs';

const assets = new Map([
  ['/',['index.html','text/html']],['/app.js',['app.js','text/javascript']],
  ['/history.mjs',['../history.mjs','text/javascript']],
  ['/style.css',['style.css','text/css']],['/mark.svg',['mark.svg','image/svg+xml']],
  ['/hills.svg',['hills.svg','image/svg+xml']],['/plane.svg',['plane.svg','image/svg+xml']]
]);
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
function fail(status,message) { throw Object.assign(new Error(message),{status}); }
async function bodyOf(req) {
  if (req.headers['content-type']?.split(';')[0] !== 'application/json') fail(415,'仅支持 JSON 请求');
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 2_000_000) fail(413,'材料过大，请分次添加');
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString()); }
  catch { fail(400,'请求格式无效'); }
}

async function view(s,busy=false,report) {
  const {session_id,turn_number,revision,approved_revision,draft,messages,proposals,versions,sources} = s;
  const readiness=inspectReadiness(s);
  const approved=readiness.stage==='approved';
  const check=report??(conversationPhase(s)==='drafted'?(await prepareScriptHandoff(s)).report:null);
  return {session_id,turn_number,revision,approved_revision,draft,messages,proposals,busy,phase:conversationPhase(s),
    script_handoff:approved?check:null,script_preflight:approved?null:check,
    memory:{...creativeMemory(s),known:[...knownFacts(s).values()],extra:extraRequirements(s)},
    delivery:s.delivery?{revision:s.delivery.revision,turn:s.delivery.turn,settings:s.delivery.settings}:null,
    readiness,guidance:inspectGuidance(s,readiness),sources:sources.map(({id,name,kind,turn})=>({id,name,kind,turn})),
    versions:versions.map(({revision,turn,changed})=>({revision,turn,changed}))};
}

export function webServer({root=join(import.meta.dirname,'runs','web'),model,modelName='本地测试',configError}={}) {
  const active = new Set();
  async function read(id) {
    if (!uuid.test(id)) fail(404,'对话不存在');
    const s = await loadSession(join(root,id));
    if (!s || s.session_id !== id) fail(404,'对话不存在');
    return s;
  }
  async function listSessions() {
    const entries = await readdir(root,{withFileTypes:true}).catch(e=>{
      if (e.code === 'ENOENT') return [];
      throw e;
    });
    const sessions = [];
    for (const item of entries) {
      if (!item.isDirectory() || !uuid.test(item.name)) continue;
      const file = join(root,item.name,'session.json');
      try {
        const {mtimeMs} = await stat(file);
        const s = await read(item.name);
        sessions.push({id:s.session_id,updated:mtimeMs,turns:s.turn_number,
          title:s.draft.outline.title || s.draft.brief.theme || s.messages[0]?.user.slice(0,32) || '新对话'});
      } catch (e) {
        if (e.code !== 'ENOENT') console.warn('跳过无法读取的会话',item.name);
      }
    }
    return sessions.sort((a,b)=>b.updated-a.updated);
  }

  return createServer(async(req,res)=>{
    res.setHeader('Cache-Control','no-store');
    res.setHeader('X-Content-Type-Options','nosniff');
    res.setHeader('Content-Security-Policy',"default-src 'self'; frame-ancestors 'none'; base-uri 'none'; object-src 'none'; form-action 'none'");
    const send = (value,status=200,type='application/json')=>{
      res.writeHead(status,{'Content-Type':type+'; charset=utf-8'});
      res.end(type === 'application/json' ? JSON.stringify(value) : value);
    };
    try {
      const host = req.headers.host;
      const port = req.socket.localPort;
      if (![ '127.0.0.1:'+port, 'localhost:'+port ].includes(host) ||
        (req.headers.origin && req.headers.origin !== 'http://'+host) ||
        req.headers['sec-fetch-site'] === 'cross-site') fail(403,'请从本地创作页面访问');
      const {pathname:path,searchParams} = new URL(req.url,'http://'+host);
      const get = req.method === 'GET';
      const post = req.method === 'POST';
      if (get && assets.has(path)) {
        const [file,type] = assets.get(path);
        return send(await readFile(new URL('./web/'+file,import.meta.url)),200,type);
      }
      if (get && path === '/api/sessions') {
        return send({sessions:await listSessions(),model:model ? modelName : null,configError});
      }
      if (post && path === '/api/sessions') {
        const data = await bodyOf(req);
        object(data,['example'],'新建对话');
        let s = createSession();
        if (data.example==='classroom') s=await classroomExample(s);
        else if (data.example === true) {
          // Replay locally, leaving the draft open for subsequent edits.
          for (const [user,response] of dialogue.slice(0,5)) {
            s = (await runTurn(s,user,{complete:()=>response})).session;
          }
        }
        await saveSession(join(root,s.session_id),s);
        return send(await view(s),201);
      }
      const match = path.match(/^\/api\/sessions\/([^/]+)(?:\/(turn|script-handoff|script_input\.json|handoff|workflow\.json|source\/s\d+|version\/\d+|export\.(?:md|json)))?$/);
      if (!match) fail(404,'页面不存在');
      const [,id,action] = match;
      const s = await read(id);
      if (get && !action) return send(await view(s,active.has(id)));
      if (get && action?.startsWith('source/')) {
        const src=s.sources.find(v=>v.id===action.split('/')[1] && v.kind==='dialogue');
        if (!src) fail(404,'找不到锁定原文');
        return send(src);
      }
      if (post && (action==='handoff' || action==='script-handoff')) {
        const data=await bodyOf(req);
        object(data,['base_turn','base_revision','settings'],'交付检查');
        if (active.has(id) || s.turn_number!==data.base_turn || s.revision!==data.base_revision)
          fail(409,'当前稿已更新，请重新查看交付内容');
        if (action==='script-handoff') return send({report:(await prepareScriptHandoff(s,data.settings)).report});
        return send({report:await inspectHandoff(s,data.settings),resources:await productionResources()});
      }
      if (get && action==='script_input.json') {
        if (active.has(id)) fail(409,'大纲正在更新，请稍后重新下载');
        const {report,script_input}=await prepareScriptHandoff(s);
        if (!report.ready) fail(409,report.issues.join('；'));
        if ((searchParams.has('revision') && Number(searchParams.get('revision'))!==s.revision) ||
            (searchParams.has('turn') && Number(searchParams.get('turn'))!==report.turn) ||
            (await read(id)).turn_number!==s.turn_number || active.has(id))
          fail(409,'剧本输入已更新，请重新打开交付预览');
        res.setHeader('Content-Disposition','attachment; filename="script_input.json"');
        return send(script_input);
      }
      if (get && action==='workflow.json') {
        if (!s.delivery) fail(409,'尚未确认交付');
        if (searchParams.has('turn') && Number(searchParams.get('turn'))!==s.delivery.turn)
          fail(409,'交付包已更新，请重新打开导出窗口');
        res.setHeader('Content-Disposition','attachment; filename="workflow-v'+s.delivery.revision+'.json"');
        return send(s.delivery.input);
      }
      if (get && action?.startsWith('version/')) {
        const v = s.versions.find(v=>v.revision === Number(action.split('/')[1]));
        if (!v) fail(404,'版本不存在');
        return send(outlineDocument({...s,draft:v.draft,revision:v.revision}));
      }
      if (get && action?.startsWith('export.')) {
        if (!s.revision) fail(409,'还没有可导出的大纲');
        const ext = action.split('.')[1];
        res.setHeader('Content-Disposition','attachment; filename="outline-v'+s.revision+'.'+ext+'"');
        return ext === 'md' ? send(markdown(s),200,'text/markdown') : send(outlineDocument(s));
      }
      if (post && action === 'turn') {
        const input = await bodyOf(req);
        object(input,['base_turn','base_revision','user_text','sources','scope_beat','discuss_only','approve','restore',
          'source_edit','review','acknowledge_review','forget_preference','confirm_handoff','script_handoff','script_settings','sync_copies'],'本轮输入');
        if (active.has(id)) fail(409,'正在处理上一轮，请稍候');
        active.add(id);
        try {
          const current = await read(id);
          if (current.turn_number !== input.base_turn || current.revision !== input.base_revision)
            fail(409,'此对话已在其他页面更新，已重新读取，请核对后再发送');
          const result = await runTurn(current,input,model,{resources:productionResources});
          await saveSession(join(root,id),result.session);
          return send(await view(result.session,false,result.script_handoff??result.script_preflight));
        } finally { active.delete(id); }
      }
      fail(405,'不支持此操作');
    } catch (e) {
      const status = e.status || (e.code ? 500 : 400);
      const message = status === 500 ? '本地读写或网络请求失败，请检查服务' :
        e.name === 'TimeoutError' ? '模型响应超时，请重试' : e.message;
      if (!res.headersSent) send({error:message},status);
    }
  });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const {values} = parseArgs({options:{port:{type:'string',default:'3791'},isolated:{type:'boolean'}}});
  const port = Number(values.port);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw Error('端口无效');
  const env = readConfig();
  let model,configError;
  try { model = createModel(env); }
  catch { configError = '尚未配置文本模型，可先打开示例。配置 .env 后重启网页服务即可开始对话。'; }
  const root=values.isolated ? await mkdtemp(join(tmpdir(),'lingao-test-')) : undefined;
  if (root) console.log('临时测试会话目录',root);
  const server = webServer({root,model,modelName:env.INTERACTION_MODEL || env.WORKFLOW_MODEL,configError});
  server.listen(port,'127.0.0.1',()=>console.log('灵稿 · http://127.0.0.1:'+port));
}
