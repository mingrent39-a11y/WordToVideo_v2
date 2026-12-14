# WordToVideo v2

英语课文 / 故事文本 → 大纲 → 剧本 → 动作 · 场景 · 美术 → 分镜 → 架设机位 → 首帧 → Seedance 视频的完整本地流水线，带一体化 Web 工作台。

## 节点链路

```text
outline_node_v2 (大纲)
  → script_node_v2 (剧本)
      ├─ action_sequence_node_v3 (动作)
      ├─ scene_atlas_node_v2 (场景图集选图) ── scene_atlas_v1 (图集库，含已入库四视图)
      └─ art_asset_node_v1 (美术：人物/道具)
          └─ storyboard_node_v2 (分镜)
              → camera_setup_node_v2 (架设机位)
              → keyframe_node_v1 (首帧)
              → seedance生成节点/seedance-node-v1 (视频)
```

`storyboard_workflow_v1/server.mjs` 同时保留了旧 V1 会话的兼容执行路径，因此仓库中一并包含 `outline_node_v1`、`script_node_v1`、`storyboard_node_v1`、`action_sequence_node_v2`、`camera_setup_fallback_node_v1` 等节点。新项目只会走上面的 V2 链路。

关键约定：

- **场景图来源唯一**：运行期不生成场景图，只从 `scene_atlas_v1` 图集选图；未命中时阻断下游，需在「场景图集」面板补选。
- **数值机位**：分镜输出硬校验数值机位（position/yaw/pitch/fov/shot_size）与 `camera_change`，机位克制、长单镜优先。
- **衔接方式**：`transition_to_next`（continuous / cut / scene_end）支持在「架设机位」面板逐镜覆盖。
- **首帧**：按镜号消费分镜 + 美术资产 + 机位结果，支持单镜重跑与勾选批量并行重跑。

## 环境要求

- Node.js ≥ 22（各节点 `engines` 要求）
- `ffmpeg` / `ffprobe` 在 PATH 中（机位取景裁剪与成片转码；纯分镜表流程可不装）
- 一个兼容 OpenAI 协议的文本模型网关 + 生图网关；视频阶段另需 Seedance 兼容网关（可选）

## 快速开始

```sh
# 1. 安装首帧节点唯一的第三方依赖（undici）
npm install --prefix keyframe_node_v1

# 2. 配置密钥
cp .env.example .env
# 编辑 .env，填入 WORKFLOW_API_URL / WORKFLOW_API_KEY / WORKFLOW_MODEL
# 以及 WORKFLOW_IMAGE_API_URL / WORKFLOW_IMAGE_API_KEY / WORKFLOW_IMAGE_MODEL
# （生成视频时再填 SEEDANCE_* 一组）

# 3. 启动一体化 Web 工作台
node storyboard_workflow_v1/server.mjs
# 浏览器打开 http://127.0.0.1:3790
```

macOS 也可以双击根目录的 `start_sercer.command`（会检查服务是否已在运行并自动打开工作台）。或使用 `zsh storyboard_workflow_v1/connect.sh`，缺 `.env` 时会交互式询问 API Key 与模型 ID。

其余运行方式：

```sh
# 终端全链路模式（多轮定大纲 → 自动生成分镜表）
zsh storyboard_workflow_v1/connect.sh --cli

# 直接从已有大纲文件跑下游全链路
zsh storyboard_workflow_v1/connect.sh --from-outline /绝对路径/script_input.json
```

## 工作台使用

1. 首页「新建项目」并命名。
2. 「交互」节点粘贴英语课文，用快捷选项与对话敲定风格、镜头感、时长与人物剧情。
3. 确认大纲 → 勾选「生成画面」后生成分镜 / 首帧。
4. 「场景图集」面板按地点核对四视图；「架设机位（保底）」面板可逐镜改衔接方式；「首帧」面板可单镜或勾选批量重生成的。
5. 「Seedance 视频」面板逐镜编辑 Prompt / 时长，选择镜头并行提交；底部「看成片」进入成片页。

项目数据默认保存在 `storyboard_workflow_v1/workflow-data/<session_id>/`，运行目录按编号落盘（`01_outline.json`、`02_script/`、`03_actions/`、`04_storyboard/`、`05_media/`、`06_video/` 等），可直接阅读或复跑。`workflow-data/`、`workflow-run-*/` 已加入 `.gitignore`。

## 场景图集

`scene_atlas_v1/images/` 已随仓库提供（3d 动漫风等已入库场景，四视图）。图集索引在 `scene_atlas_v1/index.json`，按「场景类型 × 风格 × 变体」组织。

- 新增场景：`scene_atlas_v1/import.mjs --config imports/<风格>.json --source <图片目录>`
- 离线生成新图集：`scene_atlas_v1/build.mjs`

## 目录结构

| 目录 | 作用 |
| --- | --- |
| `storyboard_workflow_v1/` | 一体化工作台：`server.mjs`（Web/API）、`cli.mjs`（终端全链路）、`pipeline.mjs`（编排）、`ui/` |
| `outline_node_v2/` | 大纲多轮对话与定稿 |
| `script_node_v2/` | 剧本拆场，交付动作 / 美术 / 场景三份输入 |
| `action_sequence_node_v3/` | 动作与台词时间轴 |
| `scene_atlas_node_v2/` + `scene_atlas_v1/` | 场景图集选图节点与图集库 |
| `art_asset_node_v1/` | 人物 / 道具参考图 |
| `storyboard_node_v2/` | 分镜（场次规划、首帧描述、视频表演） |
| `camera_setup_node_v2/` | 架设机位：视觉模型选底图 + ffmpeg 裁剪 |
| `keyframe_node_v1/` | 首帧生成（需 `npm install`，依赖 undici） |
| `seedance生成节点/seedance-node-v1/` | Seedance 视频提交 / 轮询 / 下载 / 转码 |
| `storyboard-skills/` | 分镜 skill 提示词（`skills.mjs` 读取） |
| `shared/` | 生图网关分流、环境变量、错误日志等公共模块 |
| `storyboard_node_v1/`、`outline_node_v1/`、`script_node_v1/` 等 | 旧 V1 会话兼容路径 |

## 测试

各节点与工作流均带离线测试：

```sh
node --test shared/test.mjs
node --test storyboard_workflow_v1/test.mjs
node --test scene_atlas_node_v2/test.mjs
node --test storyboard_node_v2/test.mjs
# 其余节点目录下同理：node --test <node>/test.mjs
```

真实模型调用的端到端测试需要 `.env` 中的网关密钥。
