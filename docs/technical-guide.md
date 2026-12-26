# WordToVideo 技术指南

[快速演示](demo-guide.md) · [业务与内部节点契约](node-contracts.md) · [代码审查与已知风险](repository-review.md) · [源码清单](code-inventory.md) · [验收记录](acceptance.md)

本项目面向单机、本地项目库。主要入口是 [server.mjs](../storyboard_workflow_v1/server.mjs) 与 [workflow-service.mjs](../storyboard_workflow_v1/workflow-service.mjs)。前者对外提供工作台和 HTTP 服务，后者选择 LangGraph 执行方式。网页关闭后进程仍会工作。进程退出后重新打开项目，由用户确认下一步，服务不会因为访问页面而重新提交生成请求。

## 1. 两种环境

| 项目 | 演示回放 | 正式制作 |
| --- | --- | --- |
| Windows 入口 | [start_demo_windows.bat](../start_demo_windows.bat) | [start_windows.bat](../start_windows.bat) |
| 直接启动 | `npm run demo:studio --prefix storyboard_workflow_v1` | `node storyboard_workflow_v1/server.mjs` |
| 默认地址 | [3793 制作现场](http://127.0.0.1:3793/studio) | [3790 工作台](http://127.0.0.1:3790/) · [只读制作现场](http://127.0.0.1:3790/studio) |
| 项目目录 | `storyboard_workflow_v1/runs/studio/` | `storyboard_workflow_v1/workflow-data/` |
| 数据来源 | 固定故事、本地模型应答、已有图片和视频 | 自定义创意、用户选择的图集与配置的网关 |
| 费用 | 无新增模型费用，单列历史参考金额 | 模型生成、评审和重试都可能计费 |

**依赖。** Node.js 22.16 以上，npm，ffmpeg，ffprobe。两个子项目各有锁文件，首次在仓库根目录执行 `npm ci --prefix keyframe_node_v1` 和 `npm ci --prefix storyboard_workflow_v1`。Windows 用 `npm.cmd` 可避开 PowerShell 的脚本执行限制。项目在 `tools/ffmpeg/bin` 找到两个工具时会加入当前进程 PATH。首帧配准与示意图另需 Python、NumPy 和 OpenCV，详见[首帧说明](../keyframe_node_v1/README.md)。Node 的 SQLite 实验性提示本身不代表执行失败。

**回放隔离。** [demo/server.mjs](../storyboard_workflow_v1/demo/server.mjs) 启用独立进程，跳过项目 `.env`、停用追踪、清理网关配置，先安装本地请求替身再导入业务服务。只处理回放域名下的已知请求。禁止配置真实网关、生成或采用场景候选和导入共用图集。向导先查 `/api/health` 的 `replay`，写请求带 `X-WTV-Replay: 1`，正式服务会拒绝该标记。固定样本在 [demo](../storyboard_workflow_v1/demo/) 中，原始账单和供应商请求编号无需随项目复制。

| 进程环境变量 | 用途 |
| --- | --- |
| `WTV_DEMO_PORT` | 默认 3793。0 让系统挑选可用端口 |
| `WTV_DEMO_DIR` | 使用全新空目录或带 `.wordtovideo-replay` 标记的专用目录。请与任何自定义正式项目目录分开 |
| `WTV_DEMO_FAULTS` | 默认演练一次动作 503 和一次美术规划 400，0 关闭。首次判定读取项目调用记录，进程重启不会重新注入同一故障 |
| `WTV_DEMO_FAST` | 1 取消应答替身的展示延迟。不会跳过真实媒体处理或图内退避 |
| `WTV_NO_BROWSER` | 有值时 Windows 启动器只启动服务，也可传 `--no-browser` |
| `WORKFLOW_PORT, WORKFLOW_RUN_DIR` | 正式服务端口和项目根目录，建议对自定义路径使用绝对路径 |

**正式环境。** 仅在需要连接真实服务时，从 [.env.example](../.env.example) 创建自己的 `.env`，保留已有配置。文本和视觉设置 `WORKFLOW_API_URL, WORKFLOW_API_KEY, WORKFLOW_MODEL`，生图设置 `WORKFLOW_IMAGE_API_URL, WORKFLOW_IMAGE_API_KEY, WORKFLOW_IMAGE_MODEL`，视频设置 `SEEDANCE_ENDPOINT, SEEDANCE_STATUS_ENDPOINT_TEMPLATE, SEEDANCE_API_KEY, SEEDANCE_MODEL` 等。核对协议、网关域名、画幅、时长、价格和授权后再提交。工作台临时配置只在进程内生效。这里没有部署用户认证和多租户权限，保留回环监听，不向公网暴露。项目可包含原文、画面、工作目录和模型结果，分享前请单独挑选交付物。

## 2. 架构与数据流

```mermaid
flowchart TB
    UI["项目工作台 / 制作现场"] --> API["HTTP 服务"]
    API --> D["导演图 · 读状态与选择工具"]
    D --> T["工具清单 + 版本预检 + 授权"]
    API --> S["Workflow Service"]
    T --> S
    CLI["命令行 / 批量请求"] --> S
    S --> O["大纲交互图"]
    S --> P["制作主图 / 局部图 / 增量图"]
    S --> R["参考图审核 → 视频批次与单镜图"]
    S --> E["逐镜签收 → 成片交付图"]
    P --> N["业务节点及失败恢复子图"]
    N --> G["文本、视觉、图片适配器"]
    R --> V["视频任务适配器"]
    G --> U["usage.sqlite"]
    V --> U
    S --> C["checkpoints.sqlite · 图线程和回执"]
    D --> DC[".director/checkpoints.sqlite"]
    N --> H["state.sqlite · 已发布版本 + objects"]
    V --> H
    E --> H
    E --> F["FFmpeg / ffprobe → 07_final"]
```

- **决策层**　[导演图](../storyboard_workflow_v1/director-graph.mjs)读取项目，调用模型做 `inspect / plan / ask / finish` 决策，预检工具并按授权执行。完成工具调用后重新观察结果。默认最多 9 步、14 次决策，上限分别为 18 和 24。留言会影响后续步骤。用户可撤销未执行计划，已提交的任务仍需跟踪。[导演协议](../storyboard_workflow_v1/DIRECTOR.md)包含多轮命令。
- **编排层**　[downstream-graph.mjs](../storyboard_workflow_v1/downstream-graph.mjs) 使用 `StateGraph, Annotation, START, END` 和条件边构图。持久化图绑定自定义 `SQLiteCheckpointer`。按镜分发用 `Send`，聚合使用独立通道或 reducer。人工等待用 `interrupt`，回复用 `Command({resume: …})`。依赖版本来自[锁文件](../storyboard_workflow_v1/package-lock.json)。
- **适配层**　[工作台任务](../storyboard_workflow_v1/workbench-job.mjs)按节点逐步发布。[批量适配器](../storyboard_workflow_v1/batch-pipeline.mjs)在隔离候选范围内执行，批量发布路径通过后再采用。[pipeline.mjs](../storyboard_workflow_v1/pipeline.mjs)兼容旧导入，分镜表由独立的 [storyboard-sheet.mjs](../storyboard_workflow_v1/storyboard-sheet.mjs) 汇总。
- **业务层**　每个节点校验自己的完整输入和输出。[图边界](../storyboard_workflow_v1/node-result.mjs)额外检查跨节点必需字段。节点包可独立运行，工作台只把合格的结果纳入项目版本。
- **展示层**　[制作现场](../storyboard_workflow_v1/ui/studio.mjs)合并项目、导演、计量和交付状态。[节点目录](../storyboard_workflow_v1/ui/catalog.mjs)提供业务依赖图与输入输出说明，[状态映射](../storyboard_workflow_v1/ui/studio-state.mjs)决定下一按钮和当前节点。它展示业务主路径，条件分支和循环的实际调度以图定义与事件为准。

### 为什么需要嵌套规划图

```mermaid
flowchart LR
    S[剧本] --> A[动作]
    S --> L[图集]
    A --> B[分镜]
    L --> B
    B --> C[机位]
    S --> M[美术]
    C --> J{汇合}
    M --> J
    J -->|具备素材且启用画面| K[首帧]
    J -->|只做分镜或部分交付| P[发布制作报告]
    K --> P
```

动作和图集必须共同完成才能设计分镜。将它们与机位放入 `shot-planning` 子图，让该子图和美术并行推进，避免分镜在每一轮都等美术。主图 `publish` 输出分镜及视觉结果，不自动发送视频。参考帧确认、视频提交、逐镜签收和成片合成各有独立边界。

## 3. 持久化与版本

以 `<项目根>/outline-xxxxxxxx/` 为单位存储。没有可靠的项目库时，不能只凭某个 MP4 文件名推断审核已通过。

| 位置 | 主要职责 | 读取或写入入口 |
| --- | --- | --- |
| `state.sqlite` 与 `objects/<前两位>/…` | 业务发布、当前 HEAD、依赖、文件摘要、执行回执、外部任务和视频审核 | [State Manager](../storyboard_workflow_v1/state/manager.mjs) |
| `checkpoints.sqlite` | `checkpoints` 保存线程、命名空间、父检查点等，`checkpoint_writes` 保存待合并写入，`stage_results` 保存交付引用与回执 | [SQLiteCheckpointer](../storyboard_workflow_v1/state/checkpointer.mjs)，WAL 和 FULL 同步 |
| `.director/checkpoints.sqlite` | 导演的决策线程、待处理消息、计划确认和观察 | [导演运行时](../storyboard_workflow_v1/director-runtime.mjs) |
| `usage.sqlite` | 按生成请求记录次数、用量、来源、金额和状态 | [计量库](../storyboard_workflow_v1/state/usage.mjs) |
| `session.json, workspace_state.json, project.json` | 会话、工作台兼容快照、项目说明及最近进度 | [HTTP 服务](../storyboard_workflow_v1/server.mjs)和版本恢复逻辑 |
| `01_* … 07_final/` | 可读大纲、场景、剧本、动作、分镜、媒体和输出 | 便于核对和导出，直接编辑可能造成版本不一致 |

主图交付物按内容摘要写入 `stage_results`。图通道只需携带 `result_key, status, node`。恢复时验证摘要，成功步骤可从 `success/<node>` 找回。并行分支不能互相覆盖同一通道。业务版本通过领域依赖决定哪些结果有效，流程检查点记录调度到了哪里。两者分别处理“采用哪版”和“下一步执行什么”。

### 标识符速查

| 标识符 | 生命周期 |
| --- | --- |
| `session_id` | 项目，浏览器 URL 使用 `?session=…`，API 使用 `session_id` |
| `request_id` | 一次写入意图。相同命令在网络异常后重查或重发时保留原 ID。新操作用新 ID |
| `job_id / run_id` | 运行中的制作任务 / 导演运行。部分节点的局部作业拥有自己的任务号 |
| `graph_thread / continuation_id` | 图线程 / 跨多次继续操作的逻辑任务链。两者都可能与本轮任务号不同 |
| `plan_id / base_id` | 增量计划与其基准，项目变化后需要重新预检 |
| `interrupt_id / review_id` | 当前人工等待点与审核对象。由服务签发，须与当前动作匹配 |
| `revision_id / publication_id` | 具体对象版本和发布批次 |
| `task_id / remote_id` | 视频供应商任务号，用于续查。与本地操作 ID 分开 |
| `delivery_id / approval_id` | 交付内容与审核凭据，导出时再验证 |

## 4. 重试、恢复与人工介入

### 重试判定

| 现象 | 系统行动 | 人工行动 |
| --- | --- | --- |
| 同步推理明确 429、503，或支持该策略的机位视觉 502 | [恢复图](../storyboard_workflow_v1/graph-recovery.mjs)最多退避重试两次，受调用预算约束。限流等待 1、2 秒，其他为 0.5、1 秒 | 看 `graph_retry` 和 `graph_recovery_done` |
| `EAI_AGAIN, ECONNREFUSED, UND_ERR_CONNECT_TIMEOUT` | 按[请求判定](../storyboard_workflow_v1/state/model-calls.mjs)识别明确建立连接失败 | 持续失败检查网络和网关配置 |
| 模型已返回但 JSON 或业务校验失败 | 在该节点允许的纠偏次数内附上反馈，只重做相应输入。跨场景修复默认最多 2 轮、18 次请求 | 预算耗尽、条件不足或要求改动事实时核对候选和约束 |
| 缺失图集、构图放不下、首帧不合格 | 保存可用分支、候选和等待事项 | 补选图集、改机位、复核或重画后继续 |
| 已有视频任务 ID，查询超时或下载中断 | 保留原任务号，允许续查和重新下载 | 查看未结算任务并按当前工作台提示续查 |
| 已经发出请求但缺失可验证的受理结果 | `SUBMISSION_UNKNOWN` 阻止盲目提交，换 `request_id` 也不能解决 | 在供应商侧核对。视频可绑定已核实的远端号，或核实确未受理后再授权 |
| 检查点缺失、摘要不匹配、计划过期 | 拒绝不安全的继续或发布 | 先保留原目录，再核对项目基准和未决请求，重新预览计划 |

模型推理、格式纠偏、供应商轮询和用户手动重做是四种不同动作。重试策略不承诺第三方恰好执行一次。尤其不要把图片和视频提交包进无条件重试循环。

### 断点续跑算法

1. 确认项目定稿、轮次和生成目标，查询最近任务。相同 `request_id` 与请求指纹返回已有回执，变更指纹返回冲突。
2. 继续时带新的 `request_id`、原 `resume_from`，有等待点时带原 `interrupt_id`。只接受最近同轮次、同目标、已失败或中断的任务。先检查 `errors` 和回执，再检查持久化进度。
3. 重新计算 `projectPlan`。相同计划、相同修复策略且图线程存在时沿用线程。主图有未完成任务时以 `invoke(null, config)` 和同步持久化继续。人工等待点通过 `Command` 恢复，重新验证计划。
4. 计划变化时，以新图线程按字段依赖重新选择需要生成的场次、镜头与资产。仍可采用的历史版本会复用。`graph_resumed:false` 可以和多个节点 `reused:true` 同时出现。
5. 每次发布检查当前基准。其他写入、过期审核或丢失的资源都会使旧计划停止。最终任务状态和等待信息落盘后才对外报告终态。

实操详见[断点与付费核对](../storyboard_workflow_v1/state/RECOVERY.md)及[版本管理](../storyboard_workflow_v1/state/README.md)。

## 5. HTTP 调用顺序

请求与响应为 JSON，媒体除外。下表路径省略 `/api`。已有项目写入带 `session_id`，读取放在查询串。`400` 常表示字段或格式错误，`404` 表示资源不存在，`409` 表示版本、审核、请求号或执行冲突。遇到冲突应先重新读取状态。接口字段细节和完整可执行顺序见 [demo/client.mjs](../storyboard_workflow_v1/demo/client.mjs) 与 [demo/run.mjs](../storyboard_workflow_v1/demo/run.mjs)。回放客户端专用于演示进程。

| 方法与路径 | 关键参数 | 预期观察 |
| --- | --- | --- |
| `GET /health`，`GET /projects` | 无 | 模式、目录和可选项目 |
| `POST /projects` | `name` | 返回 `session_id` |
| `POST /session/start`，`POST /session/turn` | `turn_number, turn_input`，定稿需核对修订和画风 | `session, stage, outline_graph` |
| `GET /session/state`，`GET /session/dashboard` | `session_id` | 当前阶段和待审核项，或发布依赖、任务、请求和费用视图 |
| `POST /director/start`，`GET /director/status` | 目标、模式、请求号，状态按项目读取 | `run_id, plan, waiting, interrupt_id` |
| `POST /director/message, /director/resume, /director/cancel` | 运行号、留言或有效等待点与动作 | 调整计划、授权、撤销。另有 `GET /director/tools, /director/state` 与 `POST /director/tools/call` |
| `POST /pipeline/plan`，`POST /pipeline/start` | 轮次、`include_visual`、`mode:"continue"`、请求号及可选基准或继续参数 | 预览增量范围，或创建工作台任务 |
| `GET /pipeline/status`，`GET /node/status` | `session_id, job_id` | 连续任务或单节点进度、错误与事件 |
| `POST /node/seedance` | 第一次 `shot_ids, dry_run:true`，人工确认后才传同一选镜、`approved_review_id, request_id` | 预审记录或后台视频任务 |
| `POST /seedance/review`，`GET /seedance/tasks`，`POST /seedance/resolve` | 审核动作、未结任务和核对结果 | 取消或退回预审，人工处理未决受理记录 |
| `GET /session/delivery`，`POST /node/cut` | 只读查询，或 `mode: check / preview / export`。导出需最新 `delivery_id` | 交付问题、是否可导出、当前可用文件 |
| `POST /node/cut/review` | 审核号、等待点、请求号、镜头版本和决定 | 通过或退回，返回最新进度 |
| `GET /media` | `path` 使用服务返回的项目内文件路径，按 URL 参数编码 | 流式媒体，单一字节范围返回 206，越界范围返回 416，过期正式文件禁止读取 |
| `GET /session/usage` | `session_id`，可选 `job_id, limit, offset` | 分组与项目汇总，以及分页明细 |

示例只读取最近一个离线项目。若没有项目，先在制作现场新建一个。

```powershell
$api = 'http://127.0.0.1:3793/api'
$projects = Invoke-RestMethod "$api/projects"
$sid = $projects[0].session_id
if (-not $sid) { throw '请先创建演示项目' }
$ws = Invoke-RestMethod "$api/session/state?session_id=$sid"
$ws.workflow_job | Select-Object job_id,status,graph_thread,graph_resumed
$ws.workflow_job.stages
$ledger = Invoke-RestMethod "$api/session/usage?session_id=$sid&limit=10"
$ledger.groups | Format-Table node,kind,calls,errors,unpriced,total_tokens
$ledger.total.money
```

## 6. 模型调用和成本核算

[请求观察器](../shared/model-usage.mjs)用 `AsyncLocalStorage` 传递项目、任务与节点。进入真实发送路径时登记 `sent`，收到响应、HTTP 错误、传输异常或读取中断后按同一行结算。并行分支独立归属。SSE 读取尾部用量，生成请求的显式重试另计。缓存命中和视频 GET 轮询不会新增生成请求。轮询可以通过本地视频任务 ID 补齐原记录。只统计接入观察器且有项目目录的工作流，单独运行第三方脚本、旧项目历史记录不会自动补登。

1. 从响应的 `usage`、`data.usage` 或支持的顶层字段读取 `prompt_tokens / input_tokens`、`completion_tokens / output_tokens`、`total_tokens` 等。金额优先取 `cost_usd`，或带明确币种的 `total_cost / cost`。如已确认网关省略币种且固定使用某种货币，才配置 `reported_currency`。
2. 未报告金额时，按请求发生时的[本地价格配置](../storyboard_workflow_v1/state/pricing.mjs)精确匹配模型名。文本与视觉为 `(输入 Token × 输入每百万单价 + 输出 Token × 输出每百万单价) / 1000000`。图片按返回张数乘单价。视频取得任务编号后按申请秒数乘单价，后续明确实报可以替换估算。
3. 缺少币种、单价或必要用量时金额为 `null` 并计入 `unpriced`。分币种显示 `reported, estimated, reference`，不进行汇兑。HTTP 或网络异常不会凭本地单价估算，明确报告的费用仍保留。`received` 表示收到了响应，不保证其业务内容通过校验。
4. 默认每页 50 条，`limit` 为 1 到 500，`offset` 为非负整数。`total` 和 `groups` 覆盖全部筛选结果。统计库仅存标识、计量与状态等字段，不存模型正文、图片、密钥和远程下载地址。计量异常提示可能漏记，不触发模型重发。
5. 人工对账以供应商账单为准。积分、优惠、退款、缓存折扣、分辨率阶梯及供应商未返回的计价细节不能从 Token 数可靠推断。这里没有自动扣款或预算封顶功能。

在项目根目录将 [pricing.example.json](../storyboard_workflow_v1/pricing.example.json) 另存为 `pricing.local.json`，将示例键换为实际模型标识并填写合同单价。`.env` 增加 `WORKFLOW_PRICING_FILE=pricing.local.json`。示例价格只为说明格式。相对路径从仓库根目录解析。重启正式进程后发起新的请求验证，配置更新不会回改已记录金额。

## 7. 测试、备份与运维

从仓库根目录运行，Windows 可将 `npm` 换成 `npm.cmd`。

| 命令 | 覆盖及产物 |
| --- | --- |
| `npm run demo:verify --prefix storyboard_workflow_v1` | 独立临时端口，重启三次，模拟审批，检查重复提交与过期批准、音视频轨和时长。保留 `runs/acceptance-*/outline-*/replay-report.json` 和 MP4，此处路径相对于工作流目录 |
| `npm run demo:kit --prefix storyboard_workflow_v1` | 完整自检后输出单文件 HTML、MP4 和简化报告。无需后端或前端框架即可讲解 |
| `npm run demo:portable --prefix storyboard_workflow_v1` | Windows x64 使用本机运行时、锁文件和素材白名单组装个人副本。先在副本路径自检，再产生 ZIP。详细步骤见[演示手册](demo-guide.md) |
| `npm run test:studio --prefix storyboard_workflow_v1` | 可视化状态、命令、服务隔离、媒体分段、SQLite、计量及费用 API |
| `npm run test:all --prefix storyboard_workflow_v1` | 节点包、工作流、兼容、图、审核、版本与恢复等 Node 自动化用例。测试会用本机临时回环端口 |
| `npm run test:stress --prefix storyboard_workflow_v1` | 运行挑选的压力与回归用例，部分与全量集合重叠 |
| `npm run test:long --prefix storyboard_workflow_v1` | 长片规模和中断场景离线检查 |
| `tools\keyframe-python\Scripts\python.exe -B keyframe_node_v1/route_c_test.py` | 可选 Python 图像配准回归 |
| `npm run audit:repo --prefix storyboard_workflow_v1 -- --write` | 解析源码与静态依赖，生成本机清单及两个可阅读的 Markdown 表 |
| `npm run demo:graph --prefix storyboard_workflow_v1` | 原有命令行分支故障恢复演示，使用首帧占位并止于视频预检 |

**复制和迁移。** 等任务停止，先核对所有未决外部请求，再使用 `node storyboard_workflow_v1/state/copy-project.mjs <源项目目录> <目标项目根目录>`。默认生成新项目号并清空新项目计量，另加 `--preserve-id` 迁移同一项目时保留原计量。工具校验数据库、文件长度与摘要，复制已发布对象并重写项目内路径，不接管进行中的外部任务。新目录重新检查审批和执行计划。需要保留原始现场以便排障时，应停写后另行备份整个项目，包含隐藏目录和 SQLite 相关文件。

**排查顺序。** 先看服务模式、项目编号、磁盘和媒体工具，再看 `waiting, errors, pending_review, pending_video_review` 与未结算请求，最后比对计划和发布基准。不要直接改数据库状态、复制别的项目的审核编号或删除检查点来触发重跑。详情见[状态管理验收](../storyboard_workflow_v1/state/ACCEPTANCE.md)和[运行与交接](../storyboard_workflow_v1/HANDOFF.md)。
