#!/bin/zsh
# 在节点目录执行；密钥仅从当前终端环境读取，不写入结果文件。
cd "${0:A:h}" || exit 1
if [[ -z "$ACTION_API_KEY" ]]; then
  read -s 'ACTION_API_KEY?请输入网关 API Key：'
  printf '\n'
  export ACTION_API_KEY
fi
if [[ -z "$ACTION_API_KEY" ]]; then
  printf 'API Key 不能为空。\n' >&2
  exit 1
fi
export ACTION_API_URL='https:'//'newapi.yuaiweiwu.com/v1/chat/completions'
models=('gpt-6-2-sol' 'claude-opus-5-5' 'kimi-k3-1-pro' 'deepseek-v4-1-flash' 'qwen3.8-flash-next')
inputs=('test.json' 'test_scene_003.json')
for input in $inputs; do
  if [[ ! -f "$input" ]]; then
    printf '找不到输入文件：%s\n' "$input" >&2
    exit 1
  fi
done
output_dir=$(mktemp -d "./model_comparison_$(date +%Y%m%d_%H%M%S)_XXXXXX") || exit 1
summary="$output_dir/summary.tsv"
printf 'model\tinput\tstatus\tseconds\tresult\tlog\n' > "$summary"
for model in $models; do
  export ACTION_MODEL="$model"
  for input in $inputs; do
    name="${model}_${input%.json}"
    result="$output_dir/$name.json"
    log="$output_dir/$name.log"
    printf '\n测试模型：%s；输入：%s\n' "$model" "$input"
    start=$SECONDS
    node cli.mjs "$input" "$result" > "$log" 2>&1
    code=$?
    elapsed=$(( SECONDS - start ))
    cat "$log"
    printf '耗时：%s 秒\n' "$elapsed"
    printf '%s\t%s\t%s\t%s\t%s\t%s\n' "$model" "$input" "$code" "$elapsed" "$result" "$log" >> "$summary"
  done
done
printf '\n测试结束，结果目录：%s\n汇总文件：%s\n' "${output_dir:A}" "${summary:A}"
