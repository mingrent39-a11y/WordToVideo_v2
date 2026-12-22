#!/bin/zsh

cd -- "${0:A:h}" || exit 1
export PATH="$PATH:/opt/homebrew/bin:/usr/local/bin"

if ! command -v node >/dev/null; then
  print -u2 '找不到 Node.js。请安装 Node.js 后再双击启动。'
  exit 1
fi

if ! node -e 'const [major,minor]=process.versions.node.split(".").map(Number); process.exit(major>22 || major===22 && minor>=16 ? 0 : 1)'; then
  print -u2 '请安装 Node.js 22.16 或更高版本。'
  exit 1
fi

port=$(node --input-type=module -e 'import "./shared/project-env.mjs";console.log(process.env.WORKFLOW_PORT||3790)') || exit 1
if [[ "$port" != <-> ]] || (( port > 65535 )); then
  print -u2 '请检查 WORKFLOW_PORT，应为 0 至 65535 的整数。'
  exit 1
fi
url="http://127.0.0.1:$port"
health=$(/usr/bin/curl --noproxy '*' -fs --max-time 1 "$url/api/health" 2>/dev/null)
if [[ "$health" == *'"workflow_nodes":'* && "$health" == *'"run_dir":'* ]]; then
  print -r -- "工作台已在运行，请用浏览器打开 $url/"
  exit 0
fi

if [[ ! -f storyboard_workflow_v1/node_modules/@langchain/langgraph/package.json || ! -f keyframe_node_v1/node_modules/undici/package.json ]]; then
  print -u2 '首次运行请在项目根目录执行以下两个命令'
  print -u2 'npm ci --prefix keyframe_node_v1'
  print -u2 'npm ci --prefix storyboard_workflow_v1'
  exit 1
fi

exec /bin/zsh ./storyboard_workflow_v1/connect.sh --web
