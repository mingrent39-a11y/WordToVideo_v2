#!/bin/zsh

cd -- "${0:A:h}" || exit 1
export PATH="$PATH:/opt/homebrew/bin:/usr/local/bin"

if ! command -v node >/dev/null; then
  print -u2 '找不到 Node.js。请安装 Node.js 后再双击启动。'
  exit 1
fi

url="http://127.0.0.1:${WORKFLOW_PORT:-3790}"
health=$(/usr/bin/curl --noproxy '*' -fs --max-time 1 "$url/api/health" 2>/dev/null)
if [[ "$health" == *'"outline_updater":'* && "$health" == *'"run_dir":'* ]]; then
  print -r -- "Agent Node 服务器已在运行：$url/"
  exit 0
fi

exec /bin/zsh ./storyboard_workflow_v1/connect.sh --web
