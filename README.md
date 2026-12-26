# WordToVideo v2

从一句创意、故事或英语课文开始，在本地工作台与灵稿讨论大纲。确认定稿后，可以请导演 Agent 安排制作，也可以手动运行节点，逐镜审核后交付成片。

## 一键演示完整视频 Agent

双击 [start_demo_windows.bat](start_demo_windows.bat)，保留命令行窗口，打开 [制作现场](http://127.0.0.1:3793/studio)。点击「创建项目并生成大纲」，跟随右侧按钮和「讲解提纲」完成一次制作。首次启动需要 Node.js 22.16+、ffmpeg 和 ffprobe。启动器在缺少项目依赖时会通过 npm 安装，首次安装可能需要网络。

演示使用固定的 Maya 英语课堂项目、本地模型应答和已有样片，无需密钥，不新增模型费用。LangGraph 调度、故障恢复、SQLite 持久化、人工审核和 FFmpeg 导出都在本机执行。默认模拟一次动作 503 和一次美术规划 400。看到「美术暂停，机位已保存」时，可刷新或重启服务后回到同一项目，点「从断点继续」。

| 需要完成的事 | 入口 |
| --- | --- |
| 五分钟独立讲解，准备故障和复审演示 | [现场操作与逐段讲稿](docs/demo-guide.md) |
| 了解各节点输入、输出、分支、循环及干预条件 | [13 个环节速查](docs/workflow-map.md) · [完整节点契约](docs/node-contracts.md) |
| 部署、接入模型、理解持久化、API 和费用计算 | [技术指南](docs/technical-guide.md) · [计价表示例](storyboard_workflow_v1/pricing.example.json) |
| 查看代码审查、架构问题与验收边界 | [审查报告](docs/repository-review.md) · [静态依赖及构图清单](docs/code-inventory.md) |
| 制作自己的创意 | 双击 [start_windows.bat](start_windows.bat)，使用 [正式工作台](http://127.0.0.1:3790/)。正式服务的 [制作现场](http://127.0.0.1:3790/studio) 只读，真实生成可能计费 |

命令行执行 `npm run demo:verify --prefix storyboard_workflow_v1` 可自动跑完整回放，实际重启三次，核对断点、审批失效、用量和成片的音视频轨。终端显示输出路径。自检仅在本次新建的模拟项目上自动操作审批。Windows PowerShell 可用 `npm.cmd`。

**带去现场。** `npm run demo:kit --prefix storyboard_workflow_v1` 生成自含视频的 `index.html`、独立 MP4 和匿名汇总。`npm run demo:portable --prefix storyboard_workflow_v1` 在 Windows x64 上组装并验证个人离线副本，输出 `dist/WordToVideo-Windows-*.zip`。完整解压后双击包内的 `start_demo_windows.bat`，默认端口 3795。运行要求和打包范围见[演示手册](docs/demo-guide.md)。另见[本次验收记录](docs/acceptance.md)。

## 命令行分支恢复示例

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
  剧本 -. 按地点手动生成 .-> 场景图候选
  场景图候选 -. 预览后采用 .-> 场景图集
  动作序列 & 场景图集 --> 分镜
  分镜 & 场景图集 --> 架设机位
  分镜 & 架设机位 & 美术资产 --> 首帧
  首帧 --> 选镜与参考图确认 --> Seedance视频 --> 逐镜人工审核
  逐镜人工审核 -->|全部通过且版本有效| 正式成片
  逐镜人工审核 -->|退回修改| 选镜与参考图确认
```

新项目使用上述主流程。旧会话及旧格式导入由 `storyboard_workflow_v1/compat/` 处理。机位兜底在 `camera_setup_node_v2/fallback/`，共用镜头校验在 `shared/storyboard/`。

关键约定：

- **场景底图统一从图集交付**。工作台支持选库、导入和[按地点手动生成](scene_image_node_v1/README.md)。生成结果先预览，采用后才入库。缺图时分镜等待补齐，动作与美术可继续。选择「生成至分镜」会跳过美术、机位和首帧。
- **机位构图**　新分镜以 `opening_camera.reference_view_id` 绑定视图，以 `shot_size` 和 `composition` 约束取景。历史数值机位按兼容路径处理。
- **衔接方式**：`transition_to_next`（continuous / cut / scene_end）支持在「架设机位」面板逐镜覆盖。
- **首帧**使用分镜、美术资产与机位结果。工作流默认对每张新图调用视觉模型审核，连续镜同时对照前镜。每镜每轮最多 2 张，首张通过就停止。看图和返修可能计费。可单镜或多镜重画，未通过时在版本历史中人工复核。见[首帧审核与路由](keyframe_node_v1/README.md#工作流首帧审核与路由)。

## 环境要求

- Node.js ≥ 22.16 和 npm
- `ffmpeg` / `ffprobe` 在 PATH 中（机位取景裁剪与成片转码；纯分镜表流程可不装）
- 一个兼容 OpenAI 协议的文本模型网关 + 生图网关；视频阶段另需 Seedance 兼容网关（可选）

## Windows 一键启动

安装 Node.js 22.16 或更高版本（含 npm）后，双击根目录的 [`start_windows.bat`](start_windows.bat)。启动器会读取现有 `.env`，按需用 `npm ci` 安装两个子项目的依赖，服务就绪后打开[本地工作台](http://127.0.0.1:3790/)。请保留命令行窗口，按 Ctrl+C 可停止服务。仅启动工作台不会提交模型任务。

- 默认端口为 `3790`。重复双击会打开正在运行的工作台。端口冲突时可在 `.env` 中设置 `WORKFLOW_PORT=3792`，设为 `0` 则每次自动分配端口。只启动服务可运行 `.\start_windows.bat --no-browser`。
- 制作画面和成片时，启动器会优先使用项目内 `tools\ffmpeg\bin` 下的 `ffmpeg.exe` 和 `ffprobe.exe`，也支持系统 PATH。便携程序不纳入 Git，换电脑时可从 [FFmpeg 的 Windows 下载页](https://ffmpeg.org/download.html#build-windows) 获取。缺少这两个程序仍可打开工作台、制作文本分镜。
- 可选的首帧 C 裁切和 D2 布局引导需要可执行的 `python3`、NumPy 和 OpenCV。C 裁切不可用时会回退到 D。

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

九个业务节点共用 State Manager。新项目由[灵稿](storyboard_workflow_v1/CREATIVE.md)承担大纲节点。审稿页可核对用户原话与大纲字段。确认后交付 V3 剧本输入，由工作流按场派发段落目的、动作顺序和揭示条件。详见[字段与各节点分工](docs/outline-and-node-prompts.md)及[无人物书签样例](docs/outline-example-bookmark.json)。

支持横屏、竖屏、方形和全片静音。视频提交前核对计划时长、手工覆盖与字幕旁白排期。交付时按实际片段重算时间。自动配音和字幕压制仍需另行制作。

大纲定稿后可继续修改，在「大纲历史」中预览和恢复任意已登记版本。确认时按交付包检查剧本和下游成果。剧本支持按场编辑、预览影响和历史恢复。对白可直接同步时保留画面，剧情按场次更新，地点和美术按 ID 复用。修改单个动作、台词或时长前可预览关联镜号和需要更新的结果。工作台支持单镜编辑、场内增删和排序、替换场景底图、重画角色与道具。恢复分镜或场景底图时，系统自动找回输入匹配的机位、首帧和视频。参见[版本管理与项目复制恢复](storyboard_workflow_v1/state/README.md)。

项目数据默认保存在 `storyboard_workflow_v1/workflow-data/<session_id>/`，运行目录按编号落盘（`01_outline.json`、`02_script/`、`03_actions/`、`04_storyboard/`、`05_media/`、`06_video/` 等），可直接阅读或复跑。`workflow-data/`、`workflow-run-*/` 已加入 `.gitignore`。

## 场景图集

定稿预检与拆场后都会核对地点和制作画风。在工作台「场景图集」里可以选用已有图集或[导入本地四视图](scene_atlas_node_v2/README.md#导入本地四视图)。本机导入的素材可在不同项目中复用。

要生成新布景，完成剧本拆场后选择地点，点击「生成场景图 / 查看候选」。填写可选的布景补充，手动生成后核对四个方向和地标说明。点击「采用这套四视图」才会为该地点换图。连续执行和导演计划都不会自动发起生成。详见[场景图生成节点](scene_image_node_v1/README.md)。

`scene_atlas_node_v2/library/images/` 存放本地素材（含 3D 动漫风等已入库场景的四视图）。图集索引在 `scene_atlas_node_v2/library/index.json`，按「场景类型 × 风格 × 变体」组织。

- 新增场景：`scene_atlas_node_v2/library/import.mjs --config imports/<风格>.json --source <图片目录>`
- 离线预览单地点生图提示词和交付结构可运行 `npm run demo --prefix scene_image_node_v1`。历史批量构建工具 `scene_atlas_node_v2/library/build.mjs` 仍需另备 `scene_layout_node_v1`。

## 目录结构

| 目录 | 作用 |
| --- | --- |
| `storyboard_workflow_v1/` | 一体化工作台，含 `server.mjs`、`workflow-service.mjs`、`batch-pipeline.mjs`、`downstream-graph.mjs`、`state/`、`ui/` 和 `demo/`。`pipeline.mjs` 保留旧包入口 |
| `outline_node_v2/` | 历史课文项目的大纲节点和共用输入协议 |
| `interaction_agent_node_v1/` | 新项目使用的灵稿创作节点、独立页面、V3 剧本交接和离线回放样例 |
| `script_node_v2/` | 剧本拆场，交付动作 / 美术 / 场景三份输入 |
| `action_sequence_node_v3/` | 动作与台词时间轴 |
| [`scene_image_node_v1/`](scene_image_node_v1/README.md) | 手动生成单地点四向场景候选和地标说明 |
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
npm run test:studio --prefix storyboard_workflow_v1
npm run test:stress --prefix storyboard_workflow_v1
npm run test:long --prefix storyboard_workflow_v1
npm run audit:repo --prefix storyboard_workflow_v1
# 可选，需 Python 3、NumPy、OpenCV
python3 -B keyframe_node_v1/route_c_test.py
node --test storyboard_workflow_v1/test.mjs
node --test scene_atlas_node_v2/test.mjs
node --test scene_image_node_v1/test.mjs storyboard_workflow_v1/scene-images.test.mjs
node --test storyboard_node_v2/test.mjs
# 其余节点目录下同理：node --test <node>/test.mjs
```

真实模型调用的端到端测试需要 `.env` 中的网关密钥。
