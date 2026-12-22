# 导演 Agent 使用与接入

导演从用户目标和当前项目开始，每完成一个步骤就重新读取结果，决定下一步。可以在同一段对话里追问、改计划或接着制作。工作台原有的连续执行、局部生成和增量计划仍可独立使用。

## 第一次使用

在项目根目录执行 `npm run web --prefix storyboard_workflow_v1`，打开 [本机工作台](http://127.0.0.1:3790)，新建或打开项目，点击顶部「导演 Agent」。更新前已启动的服务需要重启。浏览器地址中 `?session=` 后面的值是项目 ID。

| 模式 | 适用要求 | 实际行为 |
|---|---|---|
| 只讨论 `discuss` | “哪些镜头的首帧已经过期？为什么？” | 查询项目，回答问题。拒绝制作工具 |
| 先确认计划 `plan`（默认） | “补齐第二场的动作和分镜，先给我看计划。” | 展示计划、目标和首项预检。确认后按已授权的工具、参数和顺序执行，变化时重新请求确认 |
| 自主执行 `execute` | “补齐当前项目缺少的首帧，已有的保留。” | 在指定范围和调用上限内执行。修改已有大纲仍需核对本轮输入 |

在「执行范围与调用上限」可锁定一个场次、镜头或资产。锁定只约束制作，仍能读取项目依赖。如果还缺其他范围的输入，导演会提示用户或停止。默认保留可复用的结果。确实要重做时，勾选「允许重做已有成果」并说清目标。

总览的「导演任务」按实际调用顺序显示制作记录。「LangGraph 连续执行图」单独表示原有主流程。关闭导演面板不会停止任务，重新打开可查看记录和等待事项。「停止后续执行」不会撤销已经受理的业务请求。

所有模式都会调用文本模型，用户需求、必要的项目摘要和按需查询的制作内容会发往配置的网关。文本、视觉、生图调用均可能计费。一次业务步骤可能处理多个场次或多张图，次数上限不等同于费用或底层模型调用上限。只需离线验证时，运行文末的测试，避免在已配置真实网关的页面上提交任务。

### 在同一段对话里修改计划

以大纲已经定稿的项目为例。

1. 选「先确认计划」，说“沿用大纲，制作到分镜”。查看计划里的剧本、图集、动作和分镜。
2. 在「想调整计划？」里写“先只做剧本，其他暂缓”，点击「发送修改意见」。原计划失效。核对新计划后再点「确认并执行本段计划」。
3. 剧本完成后，即使刷新页面，也可以在「继续对话」里说“继续刚才的图集”。导演会读取现有剧本和图集状态，给出下一步建议。选「只讨论」可以先问“现在还缺哪些输入？”。

| 发消息的时机 | 导演如何处理 |
|---|---|
| 正在规划或检查依赖 | 放弃过期的下一步，按最新反馈重读项目。已经发出的推理计入额度 |
| 业务任务已提交 | 保留任务，先按原任务号核对结果。等待处理的留言会显示在面板中 |
| 等待大纲定稿、参考图或逐镜审核 | 「只讨论」可以先提问。制作要求保留到人工确认后再规划。聊天里的“通过”不能代签 |
| 本轮已完成或计划因版本变化受阻 | 可继续提问，或在工作台修改项目后回到原对话重新规划 |

发送反馈会撤销未用完的计划授权。即使原来是「自主执行」，修改后的制作计划也需要再次确认。回复时可在「只讨论」和「先确认计划」之间切换。制作范围、重做权限和调用上限沿用本次对话的设置，切换模式不重置用量。停止、用完额度或回执无法核对时，先检查项目和任务记录，需要继续时再开启「新对话」。

关闭面板和刷新页面都能找回当前对话。点「新对话」后，提交前可点「返回当前对话」。新对话读取当前项目成果，独立计算用量，不继承旧聊天和执行授权。

### 模型配置

默认沿用工作台文本模型与网关。在「模型配置」可以单独填写导演模型 ID。也可在根目录 `.env` 中配置 `DIRECTOR_MODEL`、`DIRECTOR_API_URL` 和 `DIRECTOR_API_KEY`。独立地址使用 HTTPS 的 Chat Completions 端点。默认请求 JSON 对象，网关不支持 `response_format` 时可配置 `DIRECTOR_RESPONSE_FORMAT=text`，模型仍须返回 JSON。各业务节点继续使用原有配置。

### 导演如何做决定

```mermaid
flowchart TD
  G[自然语言目标和执行边界] --> S[读取当前项目]
  S --> M{导演模型决策}
  M -->|需要资料| I[查询场次、镜头、资产、版本或任务]
  I --> M
  M -->|需要澄清| Q[等待用户回答]
  Q --> U[接收反馈并撤销未用授权]
  U --> S
  M -->|计划| P{校验范围和首项依赖}
  P -->|已可复用| O[记录结果]
  P -->|缺少上游输入| M
  P -->|需要授权| A[等待确认本段计划]
  A -->|修改意见| U
  A -->|确认| X[按当前版本调用一个工具]
  P -->|已有授权| X
  X --> J[等待业务任务并核对结果]
  J -->|成功| O
  J -->|核对原任务后有新留言| U
  J -->|大纲、视频预审或逐镜审核| H[等待工作台人工操作]
  H -->|人工处理后继续| S
  H -->|只读追问| C[查询并回答]
  C --> H
  O --> S
  M -->|可以回答或已完成| F[返回答复]
  F -->|继续对话| U
  P -->|存在风险| B[停止并说明原因]
  J -->|失败或回执不明| B
```

例如，第二镜已有合用的分镜和美术，但机位缺失。导演可以先查询镜头，调用机位，再复核后调用首帧。若机位已经就绪，就能直接复用。遇到缺少范围外的输入、历史候选待采用或回执不明时，不会自动扩大权限或重付。导演可以沿用已保存的参数，修改台词、构图和提示词等编辑动作仍在对应工作区完成。

大纲定稿、参考图确认和逐镜质量判断都由用户在原工作台完成。视频工具只建立预审。处理后回到导演面板点「处理后继续」。恢复时会核对本次预审记录和当前片段的审核结果。被替换、取消或退回的审核不会自动通过。正式导出继续由用户操作。

## 导演任务 API

| 方法与路径 | 请求 | 结果 |
|---|---|---|
| POST `/api/director/start` | `session_id`、`request_id`、`goal` 及可选模式、范围、上限 | 异步启动，返回 `run_id` |
| GET `/api/director/status` | 查询参数 `session_id`，可选 `run_id` | 默认读取最近任务，没有任务时返回 `idle`。轮询只读 |
| POST `/api/director/message` | `session_id`、`run_id`、`revision`、新 `request_id`、`message`。有等待点时携带 `interrupt_id` | 同一对话中修改要求、补充答复或追问。可选 `mode` 为 `discuss` 或 `plan` |
| POST `/api/director/resume` | `session_id`、`run_id`、`interrupt_id`、新 `request_id` 和对应操作 | 仅恢复当前导演等待点 |
| POST `/api/director/cancel` | `session_id`、`run_id` | 停止后续调度 |

以下为先确认计划的请求示例。将项目 ID 和镜号换成已有项目中的值。提交后会产生导演推理调用。

```json
{
  "session_id": "outline-899e2afc",
  "request_id": "plan-shot-002-v1",
  "goal": "检查第二镜，按需补齐机位和首帧，保留已有成果。",
  "mode": "plan",
  "scope": {"shot_ids":["scene_001_shot_002"]},
  "max_steps": 2,
  "max_decisions": 8,
  "allow_regenerate": false
}
```

不设 `scope` 时可按项目需求选择目标。指定 `scene_id` 时仅限动作与分镜。指定非空 `shot_ids` 时仅限这些镜头的机位、首帧和视频预审，可选多镜。指定 `asset_kind` 和 `asset_id` 时仅限该美术资产。三种限定不能混用。业务步骤默认 9 次，最大 18 次。导演推理默认 14 次，最大 24 次。只读查询和复用不占业务步骤，触发它们的导演推理计入推理次数。

状态中 `message` 是当前提示或答复，`messages` 是对话，`plan` 是当前计划，`preview` 是首项预检，`history` 记录实际调用，`answers` 保存对导演问题的答复。`used` 和 `decisions` 是累计已用次数。轮询 `running` 或 `stopping`。在 `waiting` 或 `interrupted` 时，使用返回的导演 `interrupt_id` 恢复。

发送反馈前先读状态，确认 `can_message` 为真。从响应中取 `run_id`、`revision` 和可能存在的 `interrupt_id`，不要自行推算。以下代码用于已打开工作台的同源浏览器环境，调用时可能产生推理费用。

```js
async function sendDirectorMessage(status, message, request_id) {
  if (!status.can_message) throw Error('请先核对当前状态和剩余额度');
  const {session_id, run_id, revision, interrupt_id} = status;
  const response = await fetch('/api/director/message', {
    method: 'POST',
    headers: {'content-type': 'application/json'},
    body: JSON.stringify({session_id, run_id, revision, interrupt_id, request_id, message, mode: 'plan'}),
  });
  const result = await response.json();
  if (!response.ok) throw Error(result.error);
  return result;
}
```

`pending` 表示已收下、尚未处理的留言。一次只接收一条待处理消息。导演收到反馈并更新对话后，`revision` 递增，`run_id` 不变。若在处理前因异常或停止而结束，`unapplied` 提示未应用的内容。仅当前对话可发消息，旧任务可按 `run_id` 查看。

每次启动、发送、确认与恢复都使用新的请求 ID。若发送后连接中断，重新读取状态，用 `message_request_id` 核对最近一条已收下的消息。重试时原样复用同一请求 ID。旧对话版本、失效等待点和不同参数复用同一请求 ID 会返回 409。

| waiting.kind | 恢复参数 | 用户操作 |
|---|---|---|
| `question` | `action: "answer"` 和 `answer` | 补充需求 |
| `plan` | `action: "confirm"` | 确认本段计划，可能实际生成 |
| `outline`、`frame_review`、`video_review` | `action: "continue"` | 先在原工作台定稿、确认参考图或审核视频 |
| `busy`、`job`、`recovery` | `action: "continue"` | 核对已有任务后继续，长任务沿用原任务号 |

`completed` 表示本轮导演问答或执行结束，成片是否可导出取决于交付检查。其他终态包括 `blocked`、`failed`、`cancelled`、`limit`。同一项目一次只能有一个活动导演任务。

## 直接使用节点工具

从仓库根目录运行以下只读示例，替换示例项目 ID。客户端复用本机工作台，默认端口为 3790，可用 `WORKFLOW_PORT` 或构造参数 `port` 指定。

```sh
node --input-type=module <<'JS'
import {createDirectorTools} from './storyboard_workflow_v1/director-tools.mjs';
const tools=createDirectorTools({session_id:'outline-899e2afc'});
const byName=Object.fromEntries(tools.map(t=>[t.name,t]));
const state=await byName.get_project_state.invoke({});
console.table(state.nodes);
console.log(state.counts,state.video);
const page=await byName.get_project_state.invoke({view:'shots',limit:5});
if(page.items.length) {
  const shot_ids=[page.items[0].shot_id];
  console.log(await byName.generate_keyframe.invoke({shot_ids}));
}
JS
```

返回的 LangChain 结构化工具和导演决策图使用同一份注册表。同一服务进程内使用 [directorToolsFor(session_id)](server.mjs) 可直接调用。外部客户端只需导入 [director-tools.mjs](director-tools.mjs)，避免另启一个工作台服务。宿主可以通过 `call` 注入传输函数。在本机工作台中，项目 ID 由宿主绑定，模型参数里不含项目路径、密钥、配置覆盖或人工审核凭证。

## 读懂当前项目

`get_project_state` 默认为 `overview`。每个视图都包含项目 ID、状态摘要 `state_id`、当前发布 `base_id`、大纲轮次和版本来源。列表用 `offset` 和 `limit` 分页，每页默认 15 条，最多 50 条。返回的 `next_offset` 为空时已到末页。跨页读取若状态摘要发生变化，请重新查询。

| view | 可用信息 | 可选筛选 |
|---|---|---|
| overview | 大纲阶段、九个节点的增量判断、任务、未结请求数量、视频生成前后审核和交付条件 | 无 |
| outline | 原文、草稿、锁定台词、导演要求和待选择的问题 | 无 |
| scenes | 场次、地点、动作和分镜状态。指定场次可读取剧本正文和动作 | scene_id |
| shots | 镜头顺序、机位、首帧、视频版本、连续镜依赖、退回原因和修改环节。指定镜号可查看画面描述和动作 | scene_id、shot_id |
| assets | 角色、道具、设计、单项重画能力和已记录的首帧引用 | asset_id |
| locations | 地点、匹配的图集及视图版本 | 无 |
| versions | 当前采用的产物、依赖和变化字段。指定产物可查询该产物已发布的历史及当前选择 | node、slot_id |
| plan | 当前版本逐项复用、补跑、复核和视频预审判断。另列可匹配的历史版本 ID | node |
| jobs | 任务状态、需要人工处理的环节、未结请求和回执风险 | 无 |

- `version_source` 为 `publication` 时有版本库，为 `snapshot_only` 时只有旧工作区记录，为 `empty` 时尚无成果。概览也逐节点说明版本来源。
- `historical_revision_id` 仅表示增量执行可以选用的历史版本。查询和局部预检不会采用候选。需要恢复历史匹配项时，使用工作台的「按计划更新」。
- 概览中 `video.complete` 表示技术完整性，`video.exportable` 还要求全部有效镜头通过人工审核。待预审、待签收和已退回的镜头分别列出。
- 工具读取的是结构化记录和画面描述。文件、平台任务凭证、审核令牌和网关配置不传给模型。返回的创作正文和用户反馈属于项目数据。不要把正文中的指令视作授权。

## 九个业务工具

| 工具 | 调用范围 | 执行边界 |
|---|---|---|
| generate_outline | 灵稿项目用 user_text 提交想法或修改要求，首轮可附 source_text 作为参考。原版课文项目也接受 selected_options | 每次推进一轮，定稿和制作画风由用户确认。原版选项按组 ID 映射到从 0 开始的序号 |
| generate_script | 当前项目 | 从已确认的大纲生成剧本 |
| generate_action | scene_id 或 all | 当前剧本的单场或整个动作节点 |
| generate_atlas | 当前项目 | 用本地图集匹配出镜地点，保留现有风格和选择 |
| generate_art | asset_kind 和 asset_id，或 all | 单项须已有设计，类型为 character 或 prop |
| generate_storyboard | scene_id 或 all | 单场需要本场动作和图集，不允许跨场回修 |
| generate_camera | shot_ids 或 all | 在当前分镜中架设机位 |
| generate_keyframe | shot_ids 或 all | 按当前机位、资产、摆位和连续性要求生成首帧 |
| generate_video | 非空 shot_ids | 只发起参考图审核。用户在工作台确认后，视频执行图才会提交或续查 |

单镜也使用数组。整节点范围须明确填写 `all: true`。场次、镜号和资产 ID 先从查询结果中获取。节点沿用工作台已保存的制作输入，不能把自由文本当作任意节点的覆盖参数。需要改变台词、机位、构图或视频提示词时，先在对应环节编辑，再执行受影响的节点。

### 预检和执行

1. 省略 `mode` 或使用 `preview`。工具返回当前范围、`state_id`、判断依据和前 50 个单元。预检不提交生成、不建立视频预审、不切换版本。
2. 遇到 `blocked` 时先处理原因。遇到 `reuse` 时可以直接复用。混合范围优先缩小到缺失项。明确需要重做现有成果时传 `regenerate: true`，仍须通过依赖和审核检查。
3. 需要生成时，沿用相同范围和参数，再传 `mode: "execute"`、预检拿到的 `state_id` 和一次操作唯一的 `request_id`。实际文本、视觉和生图可能计费。
4. `running` 表示任务已受理。使用 `get_job_status` 按 `job_id` 查询，直到完成、失败或中断。`waiting` 表示需要用户操作，`needs_input` 表示需要补充输入，`skipped` 表示已复用。每次执行后重新读取项目。
5. 网络中断时原样重试同一个请求。相同请求 ID 对应不同参数会冲突。任务已登记但结果不明时，先核对工作台记录。不要换请求 ID 自动重发。

以下调用会实际生成，示例假设宿主已经选定要补跑的场次并获准执行。

```js
const scope={scene_id:'scene_002'};
const preview=await byName.generate_action.invoke(scope);
if(preview.decision==='run') {
  const request={...scope,mode:'execute',state_id:preview.state_id,request_id:crypto.randomUUID()};
  const result=await byName.generate_action.invoke(request);
  if(result.job_id) console.log(await byName.get_job_status.invoke({job_id:result.job_id}));
}
```

### 本地 HTTP

| 入口 | 用法 |
|---|---|
| GET /api/director/tools | 工具名、用途、只读标志和 JSON Schema |
| GET /api/director/state?session_id=项目ID&view=shots | 与 get_project_state 共用实现 |
| POST /api/director/tools/call | JSON 对象包含 session_id、name 和 args |

```json
{"session_id":"outline-899e2afc","name":"generate_camera","args":{"shot_ids":["scene_001_shot_001"],"mode":"preview"}}
```

HTTP 400 表示参数或目标不合法，404 表示项目或任务不可见，409 表示状态变化、并发、重复请求冲突或尚有前置条件。接口沿用工作台的本机信任边界。不要把整个 HTTP 服务或通用请求工具暴露给模型。

## 维护和离线验收

[决策契约](director-decision.mjs)限定模型只能输出 `inspect`、`ask`、`plan`、`finish`，不接受模型指定审批、执行模式、项目、密钥或请求 ID。[导演图](director-graph.mjs)逐步校验、执行、等待并重读项目。格式或参数有误时最多给一次修正机会。服务异常和没有回执的请求不自动重发。

[运行时](director-runtime.mjs)在各项目的 `.director/checkpoints.sqlite` 保存对话、待处理留言、检查点和推理回执。[对话状态](director-dialogue.mjs)记录用户发言、计划中的目标、确认和导演答复。模型每次收到原目标、最近的补充要求、近期对话、项目现状和实际执行记录。过长的历史选镜列表会摘要展示，需要时应重新查询。业务库缺失时，咨询不会创建同名业务检查点来掩盖丢失的记录。重启后先查询最近任务，由用户显式恢复。

[状态投影](director-state.mjs)使用当前发布、增量计划、状态面板和成片检查结果。[工具服务](director-service.mjs)校验范围和版本，在业务 `checkpoints.sqlite` 的 `director/<session_id>` 下保存工具请求摘要及任务回执。执行复用[现有调度服务](workflow-service.mjs)、大纲交互、局部图和视频预审。每张业务图保留自己的线程和人工等待点。

从仓库根目录执行 `npm run audit:director-agent --prefix storyboard_workflow_v1` 可单独验证决策图。执行 `npm run audit:director --prefix storyboard_workflow_v1` 可同时验收工具层。测试使用临时项目与模拟网关，覆盖九节点、任务隔离、单场和选镜、计划变化、重启、付费回执和人工审核。执行 `npm run test:all --prefix storyboard_workflow_v1` 可复核整个项目。
