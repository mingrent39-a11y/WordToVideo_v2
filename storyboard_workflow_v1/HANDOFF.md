# WordToVideo v2 运行与交接

本页命令从项目根目录执行。2026-12-22 离线复验环境为 macOS、Node.js 26.7.0、npm 11.19.0、ffmpeg 和 ffprobe 9.1。工作台要求 Node.js 22.16 或更高版本。

## 首次验收

```sh
npm ci --prefix keyframe_node_v1
npm ci --prefix storyboard_workflow_v1
npm run demo:graph --prefix storyboard_workflow_v1
```

演示使用固定的课堂对话和模型应答，走真实的输入校验、场景图集、分镜组装、ffmpeg 裁剪、检查点读写和 Seedance V2 组包。机位图充当首帧占位图。演示不会提交生成任务，也不会修改已有工作台项目。

打开终端给出的 `storyboard_workflow_v1/runs/graph-*/` 目录。先看 `05_final_storyboard_sheet.md` 的 1 场 1 镜和 15 秒时间轴，再看 `video-prompt.preview.json` 的 3 句台词。最后核对 `recovery.json` 中两次执行的步骤和调用数。

| 离线尝试 | 剧本 | 动作 | 分镜 | 视觉选图 | 美术 | 首帧 | 预期结果 |
|---|---:|---:|---:|---:|---:|---:|---|
| 模拟美术失败 | 1 | 1 | 3 | 1 | 1 | 0 | 保留分镜和机位，标记部分完成 |
| 同目录恢复 | 0 | 0 | 0 | 0 | 1 | 1 | 完成首帧占位和视频请求预览 |

每次启动演示都会新建目录。上表按模型替身的调用次数计数，恢复时仍会重新校验分镜和执行本地裁剪。

运行 `node storyboard_workflow_v1/server.mjs` 后打开 [本地工作台](http://127.0.0.1:3790/)，无需先填写密钥。首次启动项目列表为空，点击「新建项目」后可查看顶部「导演 Agent」。[健康检查](http://127.0.0.1:3790/api/health)中的 `workflow_nodes` 应包含九个节点。`configured` 只表示本地配置是否齐全，不能证明网关可用或账户有余额。

服务绑定本机地址。网页请求需来自工作台自身，脚本可以直接请求本地 API。状态轮询请同时携带 `session_id` 和 `job_id`。工作台不提供多租户身份验证，请勿直接开放到公网。

## 谁负责调度

见[调度清单与恢复边界](EDGES.md)。

| 入口 | 控制范围 |
|---|---|
| [导演 Agent](DIRECTOR.md) | 按目标和多轮反馈规划并调用九节点工具。每步重读项目，修改计划会撤销未使用的授权。对话、待处理留言和检查点存于项目的 `.director/checkpoints.sqlite`。工作台保留人工定稿和视频生成前后审核 |
| `storyboard_workflow_v1/cli.mjs` 和 `POST /api/pipeline/start` | 统一调用 [runWorkflow](workflow-service.mjs)，由 LangGraph.js 编排，最远到首帧 |
| 网页工作台 `ui/index.html` | 主按钮提交一次 `mode: "continue"`，服务端逐步发布，重开后查询原任务。人工选图、单镜重跑和逐镜审核仍可独立操作 |
| 增量计划 | [预览与确认](EDGES.md#增量执行)共用版本依赖，确认后由 LangGraph 选择补跑范围，交付时重新计算待审核镜头 |
| 局部生成接口 | 单节点、单场、单镜、选镜和单资产走 [Workflow Service 和局部图](EDGES.md#局部执行)。按目标执行一步后结束 |
| Seedance 面板 | 参考图审核通过后进入视频批次和单镜图。真实生成可能计费，图恢复不会自动重提视频 |
| 视频审核与交付 | [视频审核图](video-review-graph.mjs)保存逐镜决定，支持批量通过、退回和继续审核。[交付图](delivery-graph.mjs)仅允许当前全片有效且全部通过后正式导出 |

```mermaid
flowchart LR
  D[大纲定稿] --> S[剧本]
  S --> A[场景图集]
  S --> T[动作序列]
  S -->|生成画面| R[美术资产]
  T --> P[三阶段分镜]
  A --> P
  P -->|生成画面| C[架设机位]
  A --> C
  P --> K[逐镜首帧]
  C --> K
  R --> K
  P -->|仅分镜或画面未就绪| O[导出分镜表]
  K --> O
  K -->|选镜审核参考图| V[视频生成]
  V --> H[逐镜审核]
  H -->|全部通过且用户确认导出| F[正式成片]
```

- [图定义](downstream-graph.mjs)将分镜和机位放在同一个子图中，美术仍在运行时就能开始裁剪。分镜抛错会等美术写完，再把错误返回给调用方。美术失败时保留可用的分镜与机位，`visual_all_ready` 为假。
- [节点适配](batch-pipeline.mjs)校验 V3、V2 和历史输入。灵稿项目在定稿、提交剧本和恢复时核对用户批准的版本与制作画风。图集未匹配时分镜等待补选，动作和美术可继续。机位部分失败时按镜记录结果，请在工作台核对缺失镜头。
- 工作台连续执行、项目批量流程与项目 CLI 挂载 [LangGraph 原生检查点](state/checkpointer.mjs)。运行库和业务库分开保存。逐场、逐资产和逐镜的图见[架构导航](EDGES.md#代码导航)，恢复流程见[操作手册](state/RECOVERY.md)。
- [接口](server.mjs)在任务事件中记录 `graph_step`，字段包含节点、状态、错误列表、耗时和时间戳。并行节点耗时可能重叠。耗时包含所在步骤的本地工作。

## 节点结果和人工审核

九个业务节点和主图交付步骤统一使用 [NodeResult](node-result.mjs)。大纲只传递轮次和阶段，视频执行返回任务回执。主图在检查点中保存引用，调用下游节点前还原 `state.<字段>.data`。传入 `runDownstreamPipeline` 的 `options.onNodeResult` 可逐步接收执行结果。CLI 继续返回分镜。工作台任务保留原有的 `error` 文本和 `result`，另有 `errors` 数组。

```js
const results = new Map();
const sheet = await runDownstreamPipeline(input, models, {
  runDir,
  onNodeResult(result) { results.set(result.node_id, result); },
});
const script = results.get('script');
console.log(script.status, script.metadata.duration_ms, script.data.script.scene_001.location_id);
```

- 每份结果包含 `node_id`、`status`、`data`、`errors`、`warnings`、`metadata.duration_ms`。节点抛错时回调收到失败结果，原有异常传播和分支收尾行为继续保留。可返回部分成果的节点保留可用数据。错误分类见下表。
- Script V2 新输出必填每场 `location_id`。历史模型应答可用剧本 CLI 的 `--replay` 兼容，无法唯一判断的地点需补 ID。动作包仍只传场次正文和时长。
- Camera V2 从场景和按镜号索引的对象接收参数，直接返回裁剪元数据。旧文件入口依然可用。
- 生成前使用[参考图审核](README.md#人工审核视频参考图)。服务端对 `approved_review_id` 核验图片与任务版本，批准后才提交视频。
- 生成后使用[逐镜视频审核](EDGES.md#视频生成后的人审)。`complete` 只表示媒体齐全，正式导出要核对 `exportable` 和当前批准记录。两个审核流程使用独立的 LangGraph 中断和恢复命令。

### 各节点的职责与交付边界

[LangGraph.js 的图定义](https://docs.langchain.com/oss/javascript/langgraph/graph-api)要求普通节点读取状态、执行工作并返回更新。下表的交付约定属于本项目。业务模块负责检查内容，例如对白归属、地点和裁剪框。[图适配器](node-result.mjs)额外检查成功结果中下游依赖的关键字段，不重复实现业务校验。

| 环节 | 读取 | 交付或停止条件 | 图内字段或处理位置 |
|---|---|---|---|
| [灵稿](../interaction_agent_node_v1/node.mjs)及[工作流适配](creative-outline.mjs) | 创意、材料、原句、项目对话 | 用户确认后交付 V3 及镜头要求。历史课文项目继续使用[旧版大纲](../outline_node_v2/node.mjs) | 大纲交互图 |
| [剧本](../script_node_v2/node.mjs) | 定稿输入 | 场次、角色、道具、地点和动作输入，每场显式绑定地点 | `scriptStage` |
| [图集](../scene_atlas_node_v2/node.mjs) | 出镜地点、画风和手选图集 | 四视图绑定，未匹配时保留待选地点，暂停分镜 | `atlasStage` |
| [动作](../action_sequence_node_v3/node.mjs) | 逐场正文、时长和对白索引 | 校验对白顺序、口播时长和动作列表，未就绪时停止分镜 | `actions` |
| [分镜](../storyboard_node_v2/skills.mjs) | 动作、角色、场景视图和导演约束 | 保留镜头规划、首帧设计、视频动作设计三个内部阶段，交付分镜表 | `plan` |
| [美术](../art_asset_node_v1/node.mjs) | 剧本中的人物和道具 | 交付参考图和绑定。失败时保留已完成的分镜与机位 | `artResult` |
| [机位](../camera_setup_node_v2/node.mjs) | 图集、构图、景别和镜号 | 按镜交付裁剪图、元数据和问题，保留可用镜头 | `camera` |
| [首帧](../keyframe_node_v1/node.mjs) | 分镜、机位底图、资产及连续镜参考 | 交付首帧路径，缺底图时对应镜头不调用生图服务 | `keyframes` |
| [汇总交付](storyboard-sheet.mjs) | 分镜与视觉分支结果 | 输出分镜表与 Markdown，视觉不齐时标记部分交付 | `delivery` |
| [用户审核](frame-review.mjs) | 本次视频参数和参考图 | 用户确认、退回或取消，图片或参数变化后原确认失效 | 审核交互图 |
| [视频](../seedance生成节点/seedance-node-v2/node.mjs) | 审核后的参考图与逐镜视频参数 | 预览、提交和查询，工作台错误保留视频节点错误码，不自动重提 | 审核通过后走视频子图 |

`shots` 负责执行分镜子图，`join` 等待并行分支收尾。它们是控制步骤，不重复生产业务交付包。图内机位步骤的注册名为 `crop`，事件和结果中的节点 ID 为 `camera`。

### 如何读错误

[错误分类](../shared/node-issue.mjs)包含 `code`、`message`、`retryable`，按需带上 `scene_id`、`shot_id`、`location_id`、`asset_id`。例如同一个镜头的机位模型连续给出越界框，机位先报告 `MODEL_OUTPUT_INVALID`，首帧再报告 `UPSTREAM_MISSING`。应先修复机位，重跑首帧本身无法补出底图。

| 错误码 | 表示什么 | 后续处理建议 |
|---|---|---|
| `USER_INPUT_REQUIRED` | 图集需要补选，或分镜明确提出待确认事项 | 展示具体选项或问题，等待用户 |
| `MODEL_OUTPUT_INVALID` | 模型输出解析或业务校验未通过 | 查看失败项和剩余预算，评估能否重新生成 |
| `UPSTREAM_MISSING` | 上游缺少必要交付 | 定位并补齐前置结果 |
| `RATE_LIMITED`、`SERVICE_UNAVAILABLE` | 限流、暂时不可用或已识别的网络中断 | 确认请求可安全重放后再考虑重试 |
| `AUTH_FAILED`、`CONFIG_INVALID`、`INVALID_INPUT` | 凭据、配置或输入问题 | 先修正再运行 |
| `DELIVERY_INVALID` | 成功结果缺少必要字段 | 排查生产节点与交付约定 |
| `SUBMISSION_UNKNOWN` | 推理、生图或视频请求是否已被平台接受尚不明确 | 先查平台记录，避免重复计费 |
| `NODE_FAILED` | 未能确定具体类别 | 保留诊断信息供排查，默认不可重试 |

`retryable` 仅标明此类原因是否可能通过再次执行解决。[推理恢复子图](graph-recovery.mjs)结合错误来源、回执与剩余次数选择退避、纠错或停止，具体见[恢复手册](state/RECOVERY.md#自动重试与条件纠错)。动作 V3 和机位 V2 在重复格式校验失败后返回 `failed`。调用方可在[回归用例](graph.test.mjs)中查看区别。

抛错前，图适配器会向 `onNodeResult` 和 `graph_step` 报告结果。抛错的步骤没有正常返回状态更新，因此仅靠图内 State 读不到这份失败结果。原生 Checkpointer 保存未完成任务及并行分支写入。工作台收集人工决策，LangGraph 负责暂停、恢复和选择后继步骤。

## 恢复与排查

**批量 API**　给已定稿的会话提交 `session_id` 和唯一的 `request_id`，经 `GET /api/pipeline/status?job_id=…&session_id=…` 查询。重复查询同一请求时沿用原请求 ID。失败后主动重试要换新请求 ID。最近一次任务为失败或中断、输入和配置指纹匹配时，可沿用该会话原检查点。没有会话的临时任务不提供这种恢复。

**CLI**　V2、V3 定稿输入包和项目模式按目录读取当前发布和检查点。`--project` 读取项目保存的版本。`--from-outline` 接受由调用者核对过的独立剧本输入，独立文件不含工作台的审批历史。下方前两条命令会调用配置的真实模型，首次使用前按[根目录说明](../README.md)配置网关。开启画面还需两次都设置 `WORKFLOW_ENABLE_MEDIA=1`。

```sh
# 从创意起步。想法文件示例为 {"initial_user_text":"拍一条折叠书挡的静音短片"}
zsh storyboard_workflow_v1/connect.sh --cli idea.json "$PWD/runs/my-project"
# 从同一目录恢复对话。收到“回执不明”提示时，先核对服务商记录
WORKFLOW_RESUME=1 zsh storyboard_workflow_v1/connect.sh --cli idea.json "$PWD/runs/my-project"
# 确认定稿后可以只预览，无需模型密钥
zsh storyboard_workflow_v1/connect.sh --project "$PWD/runs/my-project" --plan
zsh storyboard_workflow_v1/connect.sh --from-outline /绝对路径/script_input.json "$PWD/runs/imported" --plan
```

**复用边界**　切换模型 ID、输入、镜头约束或画面参数会改变批次指纹。已采用的健康产物仍按字段依赖判断。主动整批重做可使用 `--restart`，会从剧本开始。提示词代码、同一模型 ID 背后的服务版本、原路径的图集内容可能变化，更新这些内容后请用新运行目录。不要并发写同一 CLI 目录。未落盘的推理可能重做。单机文件恢复无法保证第三方请求只执行一次。

## 回归与统计

```sh
npm run audit:director --prefix storyboard_workflow_v1
npm run test:all --prefix storyboard_workflow_v1
npm run test:stress --prefix storyboard_workflow_v1
npm run stress --prefix camera_setup_node_v2
npm run test:integration --prefix interaction_agent_node_v1
python3 -B keyframe_node_v1/route_c_test.py
npm run audit:deliveries --prefix storyboard_workflow_v1
```

- 全仓 Node 测试含交付结构、同名地点、参考图审核与过期检查。部分测试在 127.0.0.1 启动临时服务。[跨进程用例](graph-api.test.mjs)模拟动作网关失败，重启后禁止剧本模型再被调用，检查分镜是否仍能交付。参见[离线复核](EDGES.md#离线复核)。
- 并发测试使用 4 个执行单元，各跑 6 次。8 次正常、8 次模拟分镜 503、8 次模拟视觉 502，全部通过。真实网关的容量、延迟与生成质量需单独评估。
- Python 测试 2 项通过，需要 NumPy 和 OpenCV，对应首帧裁剪路由。
- 机位压力测试从项目自带图集读取 7 组 45 镜，使用固定视觉应答，实际执行 ffmpeg 裁剪。扩充图集可以用 `scene_atlas_node_v2/library/import.mjs` 导入已有四视图。仅从布局新建图集的 `build.mjs` 需要另备 `scene_layout_node_v1`。
- [灵稿回放](../interaction_agent_node_v1/integration/regression/README.md)在单独的创作与剧本交接入口使用合成案例。旧报告保留当时的提示，本次回放还要求验证多地点道具提醒。自动校验无法覆盖全部创意偏差，实际制作仍需人工审稿。
- [历史交付统计](audit-deliveries.mjs)按当前分镜的镜号检查项目目录内的机位图、首帧和视频。图片检查是否非空，视频检查 ffprobe 可读取视频流和正时长，再按文件 SHA-256 去重。默认读取工作台本地数据，可在命令后加 `-- /工作台数据目录`。不含用户数据的新环境可以跳过。

## 交接前核对

交接版本需要同时包含两份 npm 锁文件、`storyboard_workflow_v1/director-*.mjs`、`scene_atlas_node_v2/library/`、`storyboard_workflow_v1/compat/`、`seedance生成节点/seedance-node-v2/`、`camera_setup_node_v2/fallback/`、`shared/storyboard/` 以及其他被引用的新增模块。通过 Git 交接前应确认新增文件已纳入版本管理。仅取原有 Git 提交无法复现本文版本。

`.env`、工作台会话、业务视频、检查点和本地演示输出均不属于源码交付。仓库内置的固定测试输入、合成需求回放记录和图集属于离线测试依赖。需要迁移业务数据时单独核对访问权限、保存目录和文件绝对路径。

各节点的 `agent.md` 和 `stress/` 目录包含开发期记录。历史批次的原始运行目录与重复压缩包未随源码分发，请使用上面的离线命令复验。旧分镜批次中的 `runner-original.mjs` 是当时的运行脚本存档，不能直接用来执行当前生产任务。
