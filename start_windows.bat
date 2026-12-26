@echo off
setlocal EnableExtensions DisableDelayedExpansion
chcp 65001 >nul
if /i "%~1"=="--no-browser" set "WTV_NO_BROWSER=1"
if /i "%~2"=="--no-browser" set "WTV_NO_BROWSER=1"
pushd "%~dp0" || goto :badpath

echo [WordToVideo] 正在检查 Windows 运行环境...
if not exist "storyboard_workflow_v1\server.mjs" (
    echo [错误] 请将启动文件放在 WordToVideo 项目根目录。
    goto :failed
)
where.exe node.exe >nul 2>&1 || goto :badnode
node.exe -e "const [major,minor]=process.versions.node.split('.').map(Number); if (major<22 || (major===22 && minor<16)) process.exit(1)"
if errorlevel 1 goto :badnode
if /i "%~1"=="--demo" goto :demo

rem Use the server's own .env loader and pass only a validated port to cmd.
set "PORT_NUMBER="
for /f "delims=" %%P in ('node.exe --input-type=module -e "import './shared/project-env.mjs'; const p=process.env.WORKFLOW_PORT || '3790'; if (/^\d+$/.test(p) && Number(p)<=65535) console.log(Number(p))"') do set "PORT_NUMBER=%%P"
if not defined PORT_NUMBER (
    echo [错误] 请检查 .env 和 WORKFLOW_PORT，端口应为 0 至 65535 的整数。
    goto :failed
)
set "WORKFLOW_PORT=%PORT_NUMBER%"
if "%PORT_NUMBER%"=="0" goto :setup
set "WTV_URL=http://127.0.0.1:%PORT_NUMBER%/"
node.exe --input-type=module -e "import './shared/project-env.mjs'; import {resolve} from 'node:path'; const r=await fetch('%WTV_URL%api/health',{signal:AbortSignal.timeout(1800),redirect:'manual'}).catch(()=>null); if (!r) process.exit(1); const h=await r.json().catch(()=>null); const root=resolve(process.env.WORKFLOW_RUN_DIR || 'storyboard_workflow_v1/workflow-data'); process.exit(h?.ok && h.run_dir===root && h.workflow_nodes?.includes('script_node_v2') ? 0 : 2)"
if errorlevel 2 (
    echo [错误] 端口 %PORT_NUMBER% 已由其他服务占用。请在 .env 中更换 WORKFLOW_PORT。
    goto :failed
)
if not errorlevel 1 (
    echo [WordToVideo] 工作台已在运行 %WTV_URL%
    if not defined WTV_NO_BROWSER start "" "%WTV_URL%"
    goto :done
)
goto :setup

:demo
echo [WordToVideo] 离线演示使用本地素材和固定应答，不读取模型密钥。
call :dependencies keyframe_node_v1 || goto :failed
call :dependencies storyboard_workflow_v1 || goto :failed
echo [WordToVideo] 请保留此窗口，按 Ctrl+C 停止。重复启动会打开已有演示。
node.exe storyboard_workflow_v1\demo\windows.mjs
if errorlevel 1 goto :failed
goto :done

:setup
call :dependencies keyframe_node_v1 || goto :failed
call :dependencies storyboard_workflow_v1 || goto :failed
if exist "tools\ffmpeg\bin\ffmpeg.exe" set "PATH=%CD%\tools\ffmpeg\bin;%PATH%"
where.exe ffmpeg.exe >nul 2>&1 || set "WTV_MEDIA_MISSING=1"
where.exe ffprobe.exe >nul 2>&1 || set "WTV_MEDIA_MISSING=1"
if defined WTV_MEDIA_MISSING echo [提示] 缺少 ffmpeg 或 ffprobe。可使用文本分镜，制作画面和成片前请安装 FFmpeg 并重启。

echo [WordToVideo] 正在启动本地工作台。请保留此窗口，按 Ctrl+C 可停止服务。
rem Wait for the actual listening port, including WORKFLOW_PORT=0.
node.exe --input-type=module -e "import {server} from './storyboard_workflow_v1/server.mjs'; import {once} from 'node:events'; import {exec} from 'node:child_process'; if (!server.listening) await once(server,'listening'); if (!process.env.WTV_NO_BROWSER) exec('start http://127.0.0.1:'+server.address().port+'/',{windowsHide:true})"
if errorlevel 1 (
    echo [错误] 工作台启动或运行失败。如出现 EADDRINUSE，请在 .env 中更换 WORKFLOW_PORT 后重试。
    goto :failed
)

:done
popd
exit /b 0

:dependencies
node.exe -e "const dir='./'+process.argv[1]+'/'; const deps=require(dir+'package.json').dependencies; for (const [name,version] of Object.entries(deps)) { try { if (require(dir+'node_modules/'+name+'/package.json').version===version) continue } catch {} process.exit(1) }" "%~1"
if not errorlevel 1 exit /b 0
where.exe npm.cmd >nul 2>&1 || goto :badnpm
echo [WordToVideo] 正在按锁文件安装 %~1 的依赖...
call npm.cmd ci --prefix "%~1" --no-audit --no-fund --ignore-scripts
if not errorlevel 1 exit /b 0
echo [错误] 依赖安装失败。请检查网络和 npm 配置后重试。
exit /b 1

:badnpm
echo [错误] 未找到 npm.cmd。请安装包含 npm 的 Node.js。
exit /b 1

:badnode
echo [错误] 请安装 Node.js 22.16 或更高版本并将其加入 PATH，再重新双击启动。
goto :failed

:badpath
echo [错误] 无法进入项目目录，请检查路径和访问权限。
goto :pause

:failed
popd
:pause
if not defined WTV_NO_BROWSER pause
exit /b 1
