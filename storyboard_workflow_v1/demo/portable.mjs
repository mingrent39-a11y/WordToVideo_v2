// 在本机生成个人 Windows 演示副本。按引用和显式白名单收集运行文件，绝不打包整个工作树。
import '../offline-test.mjs';
import {constants,copyFileSync,existsSync,lstatSync,mkdirSync,mkdtempSync,readFileSync,readdirSync,realpathSync,writeFileSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {basename,dirname,extname,isAbsolute,join,relative,resolve,sep} from 'node:path';
import {pathToFileURL,fileURLToPath} from 'node:url';
import vm from 'node:vm';
import {buildKit} from './kit.mjs';

const root=realpathSync(resolve(import.meta.dirname,'../..'));
const workflow='storyboard_workflow_v1';
const library='scene_atlas_node_v2/library';
const posix=file=>file.split(sep).join('/');
const blocked=/^dist\/|(^|\/)(?:\.[^/]+|runs|workflow-data|workflow-run-[^/]*|review|outputs|agent\.md|local|gallery-tmp)(\/|$)/i;
const utf8=file=>readFileSync(file,'utf8').replace(/^\uFEFF/,'');
const json=file=>JSON.parse(utf8(file));

function checked(path) {
  const file=resolve(root,path);
  const name=posix(relative(root,file));
  // LangGraph SDK 自带 dist/client/runs 源码。仅锁定包内的同名代码目录可以通过。
  const vendor=/^(?:storyboard_workflow_v1|keyframe_node_v1)\/node_modules\//.test(name);
  if (!name || isAbsolute(name) || (vendor?/(^|\/)\./.test(name):blocked.test(name)) ||
      realpathSync(file)!==file || !lstatSync(file).isFile())
    throw Error('不允许复制该路径 '+path);
  return name;
}

// 只跟踪相对源模块和字符串形式的惰性导入。第三方包从 lockfile 另行收集。
function sources() {
  const queue=new Set([workflow+'/server.mjs',...['windows','server','run','kit'].map(n=>workflow+'/demo/'+n+'.mjs')]);
  for(const name of queue) {
    const file=resolve(root,checked(name));
    if(extname(file)==='.json') continue;
    if(extname(file)!=='.mjs') throw Error('请检查模块类型 '+name);
    const text=utf8(file);
    const parsed=new vm.SourceTextModule(text,{identifier:name});
    const deps=parsed.moduleRequests?.map(m=>m.specifier)??parsed.dependencySpecifiers;
    const lazy=Array.from(text.matchAll(/\bimport\(\s*['"](\.[^'"]+)['"]\s*\)/g),m=>m[1]);
    for(const dep of [...deps,...lazy]) {
      if(!dep.startsWith('.'))continue;
      queue.add(checked(fileURLToPath(new URL(dep,pathToFileURL(file)))));
    }
  }
  for(const file of readdirSync(join(root,workflow,'ui'))) {
    if(/\.(?:js|mjs|html|css)$/.test(file))queue.add(workflow+'/ui/'+file);
  }
  for(const file of [
    'action_sequence_node_v3/prompts/system.txt','art_asset_node_v1/prompts/plan_assets.txt',
    'camera_setup_node_v2/prompts/system.txt','interaction_agent_node_v1/prompts/system.txt',
    'outline_node_v2/prompts/system.txt','scene_image_node_v1/prompts/system.txt',
    'scene_atlas_node_v2/location_aliases.json',
    'scene_atlas_node_v2/schemas/scene_input.schema.json','scene_atlas_node_v2/schemas/scene_output.schema.json',
    'keyframe_node_v1/system_prompt.json','keyframe_node_v1/package.json',
    'script_node_v2/skills/childs-play/SKILL.md',
    ...['system','creative','repair-creative','fidelity'].map(f=>'script_node_v2/prompts/'+f+'.txt'),
    ...['shot-planning','first-frame-prompt','seedance-prompt'].map(f=>'storyboard-skills/'+f+'/SKILL.md'),
    'storyboard_node_v2/prompts/system.txt','storyboard_node_v2/prompts/continuity.txt',
    ...['input.example.json','state/schema.sql','demo/Maya.mp4','demo/Maya-first-frame.png',
      'demo/maya-character.png','demo/maya.json','demo/maya-usage.json','compat/storyboard/prompt.txt','compat/action/prompt.txt',
      'compat/script/prompts/expand_scene.txt','compat/script/prompts/plan_scenes.txt',
      'compat/outline/prompts/director_guide.txt','compat/outline/prompts/state_updater.txt'].map(f=>workflow+'/'+f),
    'tools/ffmpeg/bin/ffmpeg.exe','tools/ffmpeg/bin/ffprobe.exe','tools/ffmpeg/LICENSE','tools/ffmpeg/README.txt',
  ]) queue.add(file);
  return queue;
}

function dependencies(copy) {
  let packages=0;
  for(const project of [workflow,'keyframe_node_v1']) {
    const lock=json(join(root,project,'package-lock.json'));
    for(const [subdir,info] of Object.entries(lock.packages)) {
      if (!subdir)continue;
      if(!/^node_modules\/(?:@[\w.-]+\/)?[\w.-]+(?:\/node_modules\/(?:@[\w.-]+\/)?[\w.-]+)*$/.test(subdir))
        throw Error('锁文件包含非标准包目录');
      const path=project+'/'+subdir;
      if(json(join(root,checked(path+'/package.json'))).version!==info.version)
        throw Error('已安装依赖和锁文件不符，请检查 '+subdir);
      packages++;
      function visit(dir) {
        for(const item of readdirSync(join(root,dir),{withFileTypes:true})) {
          if(item.name.startsWith('.')||item.name==='node_modules')continue;
          if(item.isSymbolicLink())throw Error('依赖包包含文件链接');
          const name=dir+'/'+item.name;
          if(item.isDirectory())visit(name);
          else if(/\.(?:[cm]?js|json|wasm)$/i.test(item.name)||/^(?:licen[cs]e|notice|copyright)/i.test(item.name))copy(name);
        }
      }
      visit(path);
    }
  }
  return packages;
}

function assemble(dir) {
  const copy=name=>{
    const dest=join(dir,checked(name));
    mkdirSync(dirname(dest),{recursive:true});
    copyFileSync(join(root,name),dest,constants.COPYFILE_EXCL);
  };
  const write=(name,text)=>{
    const dest=join(dir,name);
    mkdirSync(dirname(dest),{recursive:true});
    writeFileSync(dest,text,{flag:'wx'});
  };
  for(const name of sources())copy(name);
  const packages=dependencies(copy);
  // 不复制真实端点、用户自定义图集、网关请求头或模型配置。
  const config='seedance生成节点/seedance-node-v1/config.newapi.example.json';
  const example=json(join(root,config));
  write(config,JSON.stringify({...example,tasks_url:'https://replay.invalid/videos',
    status_url:'https://replay.invalid/videos/{task_id}',headers:{},output_dir:'runs'}));
  const index=json(join(root,library,'index.json'));
  const entry=index.entries.find(e=>e.style==='3d_animation' && e.scene_type==='classroom' && e.default && e.status==='ready');
  if(!entry)throw Error('缺少回放所需的教室四视图');
  for(const path of [...Object.values(entry.views).map(v=>v.image),entry.scene_json]) {
    if(!/^images\/[^/\\]+\/[^/\\]+\.(?:png|json)$/i.test(path))throw Error('场景素材路径不正确');
    copy(library+'/'+path);
  }
  write(library+'/index.json',JSON.stringify({schema_version:index.schema_version,entries:[{...entry,source:'demo'}]}));
  copyFileSync(process.execPath,join(dir,'tools/node.exe'),constants.COPYFILE_EXCL);
  const launch=command=>[
    '@echo off','setlocal EnableExtensions DisableDelayedExpansion','chcp 65001 >nul','pushd "%~dp0" || exit /b 1',
    'set "WTV_DEMO_PORT=3795"','set "WTV_DEMO_DIR="','set "WTV_DEMO_FAULTS=1"',
    'if /i "%~1"=="--no-browser" set "WTV_NO_BROWSER=1"',
    'echo WordToVideo ^| 本机固定应答和历史样片，不连接模型网关。请保留这个窗口。',
    '"tools\\node.exe" "storyboard_workflow_v1\\demo\\'+command+'.mjs"',
    'set "WTV_RC=%ERRORLEVEL%"','popd',
    command==='run'?'if not defined WTV_NO_BROWSER pause':'if not "%WTV_RC%"=="0" if not defined WTV_NO_BROWSER pause',
    'exit /b %WTV_RC%','',
  ].join('\r\n');
  write('start_demo_windows.bat',launch('windows'));
  write('verify_demo.bat',launch('run'));
  write('README.txt','\uFEFF'+[
    'WordToVideo  /  Maya 的早安课堂','',
    '个人 Windows x64 离线演示副本。请先完整解压到可写的短路径，再双击 start_demo_windows.bat。',
    '请保留服务窗口，浏览器地址为 http://127.0.0.1:3795/studio 。网页里的「讲解提纲」会跟随制作进度。',
    '服务停止时可打开 backup/index.html，视频已经嵌入。独立 MP4 和自检摘要在 backup 目录。',
    '',
    '1. 确认大纲和导演计划，执行剧本工具。','2. 启动并行制作，观察动作重试和美术失败。',
    '3. 刷新后从断点继续，核对五个复用步骤。','4. 预审参考帧，提交模拟视频，播放、退回并复审。',
    '5. 导出 MP4，查看调用成本。历史金额只作参考。','',
    'verify_demo.bat 可单独执行三次服务重启的全链路自检。只操作它新建的本地示例项目。',
    '副本只含演示需要的教室图集、固定应答和历史片段。正式制作自定义内容请使用原项目。',
    '演示数据保存在 storyboard_workflow_v1/runs 下。再次打包请从原项目运行 demo:portable。',
    '',
    '仅供本机演示与个人备份。内含本机已安装的 Node.js '+process.version+' 与 '+packages+' 个锁定的 npm 依赖。',
    'Node.js 源码与许可文件见 '+process.release.sourceUrl,
    'FFmpeg 和 ffprobe 取自本机工具目录，版本与来源见 tools/ffmpeg/README.txt，许可见 tools/ffmpeg/LICENSE。',
  ].join('\r\n'));
}

export async function makePortable() {
  if(process.platform!=='win32'||process.arch!=='x64'||basename(process.execPath).toLowerCase()!=='node.exe')
    throw Error('个人离线副本需要 Windows x64 的 Node.js 运行环境');
  const dist=join(root,'dist'),runs=join(root,'runs');
  mkdirSync(dist,{recursive:true});
  mkdirSync(runs,{recursive:true});
  const dir=mkdtempSync(join(runs,'WordToVideo-Windows-'));
  console.log('准备本机演示副本',dir);
  assemble(dir);
  const dest=join(dir,workflow,'demo/run.mjs');
  const {replayProject}=await import(pathToFileURL(dest));
  const report=await replayProject(mkdtempSync(join(runs,'portable-')),{log:console.log});
  await buildKit(report,dir,{backup:true});
  const zip=join(dist,basename(dir)+'.zip');
  if(existsSync(zip))throw Error('压缩包已存在，未覆盖');
  // Windows tar 的 ZIP 文件名编码随系统语言变化。显式写入 UTF-8，再独立读取目录核验中文路径。
  const compress=[
    "$ErrorActionPreference = 'Stop'",
    'Add-Type -AssemblyName System.IO.Compression.FileSystem',
    '$root = $env:WTV_PACKAGE_SOURCE',
    '$target = $env:WTV_PACKAGE_ZIP',
    '[System.IO.Compression.ZipFile]::CreateFromDirectory($root,$target,[System.IO.Compression.CompressionLevel]::Optimal,$false,[System.Text.Encoding]::UTF8)',
    '$zip = [System.IO.Compression.ZipFile]::OpenRead($target)',
    'try {',
    '  $files = @($zip.Entries | Where-Object { $_.Name })',
    "  if ($files.Count -ne [System.IO.Directory]::GetFiles($root,'*',[System.IO.SearchOption]::AllDirectories).Length) { throw 'ZIP entry count mismatch' }",
    '  foreach ($item in $files) {',
    '    $source = [System.IO.FileInfo]::new([System.IO.Path]::Combine($root,$item.FullName))',
    "    if (!$source.Exists -or $source.Length -ne $item.Length) { throw 'ZIP path or length mismatch' }",
    '  }',
    '} finally { $zip.Dispose() }',
  ].join('\n');
  execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',compress],{
    windowsHide:true,timeout:300000,env:{...process.env,WTV_PACKAGE_SOURCE:dir,WTV_PACKAGE_ZIP:zip},
  });
  console.log('副本已完成重启与交付自检。请完整解压后运行 start_demo_windows.bat。\n'+zip);
}

if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) await makePortable();
