// Windows 双击入口只连接本机已知端口，不读取项目 .env。
import {execFile} from 'node:child_process';
import {demoPort,demoRoot} from './paths.mjs';

let port=demoPort(),existing;
if(port) {
  const response=await fetch('http://127.0.0.1:'+port+'/api/health',{
    signal:AbortSignal.timeout(2500),redirect:'manual',
  }).catch(()=>null);
  if(response) {
    const health=await response.json().catch(()=>null);
    if(!health?.ok || health.replay!==true || health.run_dir!==demoRoot())
      throw Error('端口 '+port+' 正被其他服务使用，请更换 WTV_DEMO_PORT。');
    existing=true;
  }
}
if(!existing) ({port}=await import('./server.mjs'));
const url='http://127.0.0.1:'+port+'/studio';
console.log('离线演示 http://127.0.0.1:'+port+'/studio');
if(!process.env.WTV_NO_BROWSER) {
  // 端口经整数校验，URL 不含来自项目名称、路径或用户输入的字符。
  execFile('cmd.exe',['/d','/c','start','',url],{windowsHide:true},error=>{
    if(error)console.error('请在浏览器中手动打开 '+url);
  });
}
