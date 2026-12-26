// 静态盘点不载入项目模块、不打开 .env 或用户项目。模块解析由当前 Node V8 完成。
import {readFileSync,readdirSync,existsSync,writeFileSync,mkdirSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {resolve,extname,relative,sep} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import vm from 'node:vm';
import {isBuiltin} from 'node:module';
import {catalog,dependencies,titles} from './ui/catalog.mjs';

const root=resolve(import.meta.dirname,'..');
const posix=p=>relative(root,p).split(sep).join('/');
const ignored=new Set(['.git','.agents','.codex','.aws','node_modules','__pycache__','workflow-data',
  'runs','dist','outputs','review','gallery-tmp','local','tools/ffmpeg','tools/keyframe-python']);
const code=new Set(['.mjs','.js','.cjs','.py','.ps1','.bat','.command','.sh','.sql','.css','.html']);
const read=p=>readFileSync(resolve(root,p),'utf8').replace(/^\uFEFF/,'');
function* walk(dir=root) {
  for (const f of readdirSync(dir,{withFileTypes:true}).sort((a,b)=>a.name<b.name?-1:a.name>b.name?1:0)) {
    const p=resolve(dir,f.name);
    if(f.isSymbolicLink()||ignored.has(f.name)||ignored.has(posix(p))||f.name.startsWith('.env')||
       f.name.startsWith('workflow-run-')||f.name.startsWith('run-'))continue;
    if(f.isDirectory())yield* walk(p);
    else if(f.isFile() && (code.has(extname(p)) || extname(p)==='.json')) yield posix(p);
  }
}
function area(p) {
  if(!p.includes('/'))return '启动脚本';
  const [pkg,sub]=p.split('/');
  return pkg==='seedance生成节点'?sub:pkg;
}
function role(p) {
  if(/(^|\/)tests?\/|(^|\/)test\.mjs$|\.test\.mjs$|_test\.py$|\/integration\//.test(p))return '测试';
  if(/\/(stress|experiments|demo|test-support)\//.test(p)||/\/(?:demo-|audit-|production-|dual-trial|generalization-audit)/.test(p))
    return '离线样例、验收或实验';
  if(/\/(ui|web)\//.test(p)||/\.(html|css)$/.test(p))return '界面';
  if(p.includes('/compat/'))return '兼容';
  return '主代码、工具与入口';
}

function cycles(edges) {
  const ids=new Map(),low=new Map(),stack=[],open=new Set(),components=[];
  function visit(id) {
    ids.set(id,ids.size);low.set(id,ids.get(id));
    stack.push(id);open.add(id);
    for(const n of edges.get(id)??[]) {
      if(!ids.has(n)){visit(n);low.set(id,Math.min(low.get(id),low.get(n)));}
      else if(open.has(n))low.set(id,Math.min(low.get(id),ids.get(n)));
    }
    if(low.get(id)===ids.get(id)) {
      const nodes=[];
      do {const cur=stack.pop();open.delete(cur);nodes.push(cur);} while(nodes.at(-1)!==id);
      if(nodes.length>1 || edges.get(id)?.has(id))components.push(nodes.sort());
    }
  }
  for(const id of edges.keys())if(!ids.has(id))visit(id);
  return components;
}

export function audit() {
  if(!vm.SourceTextModule)throw Error('请使用 npm run audit:repo 或加 --experimental-vm-modules');
  const files=[],edges=new Map(),packages=new Set(),errors=[],graphs=[],py=[],archives=[],browserAssets=[];
  const sources=[...walk()],known=new Set(sources);
  const web=new Map();
  // 两个 Web 入口的资源由各自服务挂载在站点根路径。根据实际白名单解析浏览器导入。
  for(const base of ['storyboard_workflow_v1/ui','interaction_agent_node_v1/web']) {
    const server=read(posix(resolve(root,base,'../server.mjs')));
    const assets=new Map();
    for(const [,url,name] of server.matchAll(/['"](\/[^'"]+)['"]\s*[:,]\s*\[\s*['"]([^'"]+)['"]\s*,\s*['"]text\/javascript['"]/g))
      assets.set(url,posix(resolve(root,base,name)));
    for(const [url,path] of assets)web.set(path,{url,assets});
  }
  let scripts=0,modules=0,json=0;
  function checkModule(s,p,record=true) {
    const parsed=new vm.SourceTextModule(s,{identifier:p});
    if(!record)return;
    modules++;
    const imports=parsed.moduleRequests?.map(r=>r.specifier)??parsed.dependencySpecifiers;
    const local=new Set();
    for(const spec of imports) {
      if(isBuiltin(spec))continue;
      if(!spec.startsWith('.')){packages.add(spec);continue;}
      const mounted=web.get(p);
      const disk=posix(fileURLToPath(new URL(spec,pathToFileURL(resolve(root,p)))));
      const target=mounted?mounted.assets.get(new URL(spec,'http://localhost'+mounted.url).pathname):disk;
      if(target && known.has(target)) {
        local.add(target);
        if(mounted && target!==disk)browserAssets.push({from:p,spec,target});
      } else if(p.endsWith('/runner-original.mjs') && p.includes('/stress/')) {
        archives.push({file:p,missing:spec});
      } else errors.push([p,'找不到 '+spec]);
    }
    edges.set(p,local);
    const usesGraph=imports.some(s=>s==='@langchain/langgraph');
    if(usesGraph && role(p)!=='测试') {
      for (const m of s.matchAll(/\bnew\s+StateGraph\s*\(\s*([\w.]+)/g))
        graphs.push({file:p,line:s.slice(0,m.index).split('\n').length,state:m[1]});
    }
  }
  for(const p of sources) {
    const s=read(p),ext=extname(p);
    try {
      if(ext==='.json'){JSON.parse(s);json++;continue;}
      files.push({path:p,area:area(p),role:role(p),lines:s.split(/\r?\n/).length-Number(s.endsWith('\n'))});
      if(ext==='.mjs')checkModule(s,p);
      else if(['.js','.cjs'].includes(ext)) {
        if(/^\s*(export|import)\s/m.test(s))checkModule(s,p);
        else {new vm.Script(s,{filename:p});scripts++;}
      } else if(ext==='.html') {
        for (const m of s.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
          if(!m[2].trim()||/\bsrc\s*=/.test(m[1])||/type\s*=\s*["'](?:application\/json|importmap|text\/html)/.test(m[1]))continue;
          if(/type\s*=\s*["']module/.test(m[1]))checkModule(m[2],p,false);
          else new vm.Script(m[2],{filename:p});
          scripts++;
        }
      } else if(ext==='.py')py.push(p);
    } catch(error){errors.push([p,error.message.slice(0,165)]);}
  }
  let python=0;
  if(py.length) {
    const bundled=resolve(root,'tools/keyframe-python/Scripts/python.exe');
    const proc=spawnSync(existsSync(bundled)?bundled:process.platform==='win32'?'python':'python3',
      ['-B','-c','import ast,sys,json,pathlib; [ast.parse(pathlib.Path(p).read_text(encoding="utf-8-sig"),p) for p in json.load(sys.stdin)]'],
      {cwd:root,input:JSON.stringify(py),encoding:'utf8',windowsHide:true,timeout:60000,env:{...process.env,PYTHONUTF8:'1'}});
    if(proc.status===0)python=py.length;
    else if(proc.error?.code!=='ENOENT')errors.push(['Python',proc.stderr?.slice(-280)??'解析失败']);
  }
  const groups={};
  for(const file of files) {
    const g=groups[file.area]??={files:0,lines:0,tests:0,ui:0};
    g.files++;g.lines+=file.lines;
    if(file.role==='测试')g.tests++;
    if(file.role==='界面')g.ui++;
  }
  return {totals:{files:files.length,lines:files.reduce((sum,f)=>sum+f.lines,0),json,modules,scripts,python,pythonFiles:py.length,
    imports:[...edges.values()].reduce((n,s)=>n+s.size,0),stateGraphs:graphs.length},groups,
    external:[...packages].sort(),cycles:cycles(edges),graphs,errors,archives,browserAssets,files,edges:Object.fromEntries([...edges].map(([p,s])=>[p,[...s]]))};
}

export function inventory(report) {
  const {totals:t,groups,cycles:loops,graphs}=report;
  const link=p=>'['+p+'](../'+encodeURI(p)+')';
  const text=['# 源码与 LangGraph 清单','',
    '在仓库根目录运行 \`npm run audit:repo --prefix storyboard_workflow_v1\` 复核。追加 \`-- --write\` 可更新本页和业务节点表。脚本只解析文件，不调用模型。',
    '',
    `共 ${t.files} 个代码、界面与脚本文件，${t.lines.toLocaleString('en-US')} 行。解析 ${t.modules} 个 ES 模块、${t.scripts} 个传统或内联 JS 脚本、${t.json} 个 JSON 文件，检查 ${t.imports} 条本地静态引用。Python 语法解析覆盖 ${t.python}/${t.pythonFiles} 个文件。`,
    '',
    '统计包含当前工作树中未跟踪的源码、兼容层、实验和测试。忽略安装依赖、虚拟环境、工具二进制、密钥、个人图集、项目数据、导出物与缓存。CSS、SQL 和启动脚本计入行数。依赖图只分析静态 import 和 re-export，动态加载、路径拼装和业务数据关系由测试与人工审查补充。',
    '',
    '| 模块 | 文件数 | 物理行数 | 测试或集成夹具 | 界面文件 |','|---|---:|---:|---:|---:|',
    ...Object.entries(groups).map(([name,g])=>`| ${name} | ${g.files} | ${g.lines} | ${g.tests} | ${g.ui} |`),
    '',
    '## 模块依赖','',
    '外部模块引用包括 '+report.external.map(m=>'\`'+m+'\`').join('、')+'。','',
    ...(loops.length?loops.map((g,i)=>`- 相互引用组 ${i+1} 包含 ${g.map(link).join('、')}。`):['本次未发现相互静态引用的模块组。']),
    '',
    ...report.browserAssets.map(({from,spec,target})=>'- '+link(from)+' 经服务路由将 '+spec+' 解析至 '+link(target)+'。'),
    '',
    ...[...new Set(report.archives.map(e=>e.file))].map(p=>'- 归档实验 '+link(p)+' 保留了原执行目录的相对路径。当前路径缺少 '+
      report.archives.filter(e=>e.file===p).map(e=>e.missing).join('、')+'。这些导入记录为历史问题，未加入主程序的成功引用数。'),
    '',
    '## 代码量较大的运行文件','',
    '| 路径 | 行数 | 用途 |','|---|---:|---|',
    ...report.files.filter(f=>['主代码、工具与入口','界面'].includes(f.role)).sort((a,b)=>b.lines-a.lines).slice(0,15).map(f=>`| ${link(f.path)} | ${f.lines} | ${f.role} |`),
    '',
    '## LangGraph 构图位置','',
    `以下 ${t.stateGraphs} 个位置是源码中显式创建 StateGraph 的位置。一个构造器可能按不同的业务场景生成多个图实例。业务节点和构造器并非一一对应。`,
    '',
    '| 源码 | 行号 | 状态声明 |','|---|---:|---|',
    ...graphs.map(g=>`| ${link(g.file)} | ${g.line} | \`${g.state}\` |`),
    '',
    '## 复核边界','',
    '该表按目录和文件模式归类。一个文件只属于一个类别，内联脚本不另计文件。命令还会把逐文件角色、行数与静态依赖写入本机 \`runs/engineering-audit/repository.json\`。语法与依赖检查不能代替业务正确性、画质或供应商计费验收。',''];
  return text.join('\n');
}
export function nodeMap() {
  return ['# 可视化流程节点速查','',
    '本页与制作现场使用同一份 [节点目录](../storyboard_workflow_v1/ui/catalog.mjs)。箭头显示演示主路径。导演可以单独使用，局部重跑、场景补图和条件回退见[节点技术契约](node-contracts.md)。','',
    '\`\`\`mermaid','flowchart LR',
    ...catalog.map(n=>`  ${n.id}["${n.name}"]`),...dependencies.map(([a,b])=>`  ${a} --> ${b}`),'\`\`\`','',
    '| 业务步骤 | 直接上游 | 输入 | 输出 | 继续条件 |','|---|---|---|---|---|',
    ...catalog.map(n=>`| ${n.name} \`${n.id}\` | ${dependencies.filter(([,b])=>b===n.id).map(([a])=>titles[a]).join('、')||'用户'} | ${n.input} | ${n.output} | ${n.guard} |`),'',
  ].join('\n');
}
if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  const report=audit();
  const out=resolve(root,'runs/engineering-audit');
  mkdirSync(out,{recursive:true});
  writeFileSync(resolve(out,'repository.json'),JSON.stringify(report,null,2)+'\n');
  console.table(report.groups);
  console.log(report.totals,'相互静态引用的模块组',report.cycles.length,'历史脚本未解析引用',report.archives.length);
  if(report.errors.length){console.error(report.errors.slice(0,25));process.exitCode=1;}
  else if(process.argv.includes('--write')) {
    writeFileSync(resolve(root,'docs/code-inventory.md'),inventory(report));
    writeFileSync(resolve(root,'docs/workflow-map.md'),nodeMap());
  }
}
