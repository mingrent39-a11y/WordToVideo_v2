# WordToVideo v2

从一句创意、故事或英语课文开始，在本地工作台与灵稿讨论大纲。确认定稿后，可以请导演 Agent 安排制作，也可以手动运行节点，逐镜审核后交付成片。

## 三分钟离线演示

在项目根目录安装依赖。需要 Node.js 22.16+、ffmpeg 和 ffprobe。演示使用固定模型应答，无需配置密钥。

```sh
npm ci --prefix keyframe_node_v1
npm ci --prefix storyboard_workflow_v1
npm run demo:graph --prefix storyboard_workflow_v1
```

第一次模拟美术服务失败，保留分镜和机位。第二次从同一目录读取检查点，剧本、动作、分镜、视觉选图的模拟调用数从 1、1、3、1 变为 0、0、0、0。打开终端输出目录中的 `05_final_storyboard_sheet.md`、`recovery.json` 和 `video-prompt.preview.json` 查看结果。首帧由真实裁剪的机位图占位，视频只做请求校验和预览。

## 节点链路

打开项目后，点击顶部「导演 Agent」，用自然语言描述想做的事。导演会读取当前项目，再按需查询、追问和调用九个业务节点。默认先确认计划，也可只讨论或自主执行。你可以在执行中留言修改后续步骤，也可以在本轮结束后接着聊。修改后的制作计划需要重新确认，已完成的成果会按当前版本检查复用。详见[导演 Agent 接入指南](storyboard_workflow_v1/DIRECTOR.md)。在项目根目录运行 `npm run audit:director --prefix storyboard_workflow_v1` 可离线验证。

工作台连续执行、CLI 和批量 API 共用 [LangGraph 调度服务](storyboard_workflow_v1/EDGES.md)。本地服务运行期间，关掉浏览器后任务仍会推进。Web 工作台保留逐节点控制，支持人工选图、改单镜和审核后提交视频。详见[运行与交接说明](storyboard_workflow_v1/HANDOFF.md)。

```mermaid
flowchart LR
  创意或参考材料 --> 灵稿多轮对话 --> 用户确认大纲 --> 剧本
  剧本 --> 动作序列 & 场景图集 & 美术资产
  动作序列 & 场景图集 --> 分镜
  分镜 & 场景图集 --> 架设机位
  分镜 & 架设机位 & 美术资产 --> 首帧
  首帧 --> 选镜与参考图确认 --> Seedance视频 --> 逐镜人工审核
  逐镜人工审核 -->|全部通过且版本有效| 正式成片
  逐镜人工审核 -->|退回修改| 选镜与参考图确认
```

新项目使用上述主流程。旧会话及旧格式导入由 `storyboard_workflow_v1/compat/` 处理。机位兜底在 `camera_setup_node_v2/fallback/`，共用镜头校验在 `shared/storyboard/`。

关键约定：

- **场景图来源唯一**。运行期只从 `scene_atlas_node_v2/library` 选图。未命中时分镜等待补选，动作与美术可继续。选择「生成至分镜」会跳过美术、机位和首帧。
- **数值机位**：分镜输出硬校验数值机位（position/yaw/pitch/fov/shot_size）与 `camera_change`，机位克制、长单镜优先。
- **衔接方式**：`transition_to_next`（continuous / cut / scene_end）支持在「架设机位」面板逐镜覆盖。
- **首帧**：按镜号消费分镜 + 美术资产 + 机位结果，支持单镜重跑与勾选批量并行重跑。

## 环境要求

- Node.js ≥ 22.16 和 npm
- `ffmpeg` / `ffprobe` 在 PATH 中（机位取景裁剪与成片转码；纯分镜表流程可不装）
- 一个兼容 OpenAI 协议的文本模型网关 + 生图网关；视频阶段另需 Seedance 兼容网关（可选）

## 快速开始

```sh
# 1. 安装依赖，已执行离线演示的可跳过
npm ci --prefix keyframe_node_v1
npm ci --prefix storyboard_workflow_v1

# 2. 使用真实模型前配置密钥。仅打开工作台或运行离线演示可跳过这一步
cp -n .env.example .env
# 编辑 .env，填入 WORKFLOW_API_URL / WORKFLOW_API_KEY / WORKFLOW_MODEL
# 以及 WORKFLOW_IMAGE_API_URL / WORKFLOW_IMAGE_API_KEY / WORKFLOW_IMAGE_MODEL
# （生成视频时再填 SEEDANCE_* 一组）

# 3. 启动一体化 Web 工作台
node storyboard_workflow_v1/server.mjs
# 浏览器打开 http://127.0.0.1:3790
```

macOS 也可以双击根目录的 `start_sercer.command` 或运行 `zsh storyboard_workflow_v1/connect.sh`。终端显示地址后，在浏览器打开 [本地工作台](http://127.0.0.1:3790/)。项目页由服务加载，直接双击 `ui/index.html` 会缺少接口和页面资源。更新代码后，请在启动服务的终端按 Ctrl+C，再重新启动并刷新网页。

工作台的「模型配置」保存在当前服务进程中，重启即失效。长期配置请使用根目录的 `.env`。填写 Key 前请核对网关域名。更换文本网关或生图网关时，需要同时提供该网关的 Key。首次运行建议用独立测试项目，真实模型调用可能产生费用。

**日常制作只需打开 [3790 工作台](http://127.0.0.1:3790/)。** 新项目的交互节点已经接入灵稿，大纲、导演和后续制作共用同一项目。历史课文项目沿用原有大纲流程。需要单独试用[灵稿创作页](interaction_agent_node_v1/README.md)时，可用 `npm run web --prefix interaction_agent_node_v1` 启动 3791 端口。两个入口分别保存项目。

其余运行方式：

```sh
# 终端全链路模式（多轮定大纲 → 自动生成分镜表）
zsh storyboard_workflow_v1/connect.sh --cli

# 直接从已有大纲文件跑下游全链路
zsh storyboard_workflow_v1/connect.sh --from-outline /绝对路径/script_input.json
```

## 工作台使用

1. 首页「新建项目」并命名。
2. 点「开始交互」，输入创意，需要逐字保留的对白可在「添加参考材料或锁定台词」中录入。
3. 点「审阅大纲」，核对每段内容、时长和原句。按提示选择制作画风并确认定稿。之后可单独运行剧本或在总览选择生成目标。
4. 「场景图集」面板按地点核对四视图；「架设机位（保底）」面板可逐镜改衔接方式；「首帧」面板可单镜或勾选批量重生成。
5. 在「Seedance 视频」面板逐镜编辑提示词和时长，选镜并核对首尾帧，确认后并行提交。
6. 点「审核视频与交付」，逐镜播放并通过、批量通过或退回修改。所有镜头有效且经用户审核通过后，才可[生成正式成片](storyboard_workflow_v1/README.md#成片预览与正式交付)。

九个业务节点共用 State Manager。新项目由[灵稿](storyboard_workflow_v1/CREATIVE.md)承担大纲节点，用户确认后交付 V3 剧本输入。旁白和字幕会写入逐段核对记录，成片拼接阶段没有自动配音或压制字幕的步骤。

大纲定稿后可继续修改，在「大纲历史」中预览和恢复任意已登记版本。确认时按交付包检查剧本和下游成果。剧本支持按场编辑、预览影响和历史恢复。对白可直接同步时保留画面，剧情按场次更新，地点和美术按 ID 复用。修改单个动作、台词或时长前可预览关联镜号和需要更新的结果。工作台支持单镜编辑、场内增删和排序、替换场景底图、重画角色与道具。恢复分镜或场景底图时，系统自动找回输入匹配的机位、首帧和视频。参见[版本管理与项目复制恢复](storyboard_workflow_v1/state/README.md)。

项目数据默认保存在 `storyboard_workflow_v1/workflow-data/<session_id>/`，运行目录按编号落盘（`01_outline.json`、`02_script/`、`03_actions/`、`04_storyboard/`、`05_media/`、`06_video/` 等），可直接阅读或复跑。`workflow-data/`、`workflow-run-*/` 已加入 `.gitignore`。

## 场景图集

`scene_atlas_node_v2/library/images/` 存放本地素材（含 3D 动漫风等已入库场景的四视图）。图集索引在 `scene_atlas_node_v2/library/index.json`，按「场景类型 × 风格 × 变体」组织。

- 新增场景：`scene_atlas_node_v2/library/import.mjs --config imports/<风格>.json --source <图片目录>`
- 离线生成新图集（需另备本仓库未包含的 `scene_layout_node_v1`）：`scene_atlas_node_v2/library/build.mjs`

## 目录结构

| 目录 | 作用 |
| --- | --- |
| `storyboard_workflow_v1/` | 一体化工作台：`server.mjs`（Web/API）、`cli.mjs`（终端全链路）、`pipeline.mjs`（节点适配）、`downstream-graph.mjs`（LangGraph 图）、`ui/` |
| `outline_node_v2/` | 历史课文项目的大纲节点和共用输入协议 |
| `interaction_agent_node_v1/` | 新项目使用的灵稿创作节点、独立页面、V3 剧本交接和离线回放样例 |
| `script_node_v2/` | 剧本拆场，交付动作 / 美术 / 场景三份输入 |
| `action_sequence_node_v3/` | 动作与台词时间轴 |
| `scene_atlas_node_v2/` + `scene_atlas_node_v2/library/` | 场景图集选图节点与图集库 |
| `art_asset_node_v1/` | 人物 / 道具参考图 |
| `storyboard_node_v2/` | 分镜（场次规划、首帧描述、视频表演） |
| `camera_setup_node_v2/` | 架设机位：视觉模型选底图 + ffmpeg 裁剪 |
| `keyframe_node_v1/` | 首帧生成（需 `npm install`，依赖 undici） |
| `seedance生成节点/seedance-node-v2/`、`seedance-node-v1/` | V2 校验与组包，复用 V1 的提交、轮询、下载、转码 |
| `storyboard-skills/` | 分镜 skill 提示词（`skills.mjs` 读取） |
| `shared/` | 生图网关分流、环境变量、错误日志等公共模块 |
| `storyboard_workflow_v1/compat/` | 历史会话和旧输入格式兼容 |

## 测试

各节点与工作流均带离线测试：

```sh
npm run test:all --prefix storyboard_workflow_v1
npm run test:stress --prefix storyboard_workflow_v1
# 可选，需 Python 3、NumPy、OpenCV
python3 -B keyframe_node_v1/route_c_test.py
node --test storyboard_workflow_v1/test.mjs
node --test scene_atlas_node_v2/test.mjs
node --test storyboard_node_v2/test.mjs
# 其余节点目录下同理：node --test <node>/test.mjs
```

真实模型调用的端到端测试需要 `.env` 中的网关密钥。
