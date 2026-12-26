# 从创意到成片的节点契约

面向二次开发和现场答疑。[节点速查](workflow-map.md)与网页共用同一份目录，本页区分业务对象、图状态和用户审批。源码位置和图构造行号见[源码清单](code-inventory.md)。下文的工作流目录指 `storyboard_workflow_v1/`。

## 先认清四种对象

| 对象 | 作用 | 关键字段 |
| --- | --- | --- |
| 节点原始输出 | 每个业务包自己的结果 | 例如动作以 `status: "ready"` 表示有效，机位单镜以 `status: "succeeded"` 表示有效 |
| 图边界结果 | [node-result.mjs](../storyboard_workflow_v1/node-result.mjs) 用 Zod 检查下游必需字段 | `node_id, status, data, errors, warnings, metadata.duration_ms`。即便失败也交代 `data`，可为 `null` |
| 项目已采用结果 | 按场、镜、资产或整段读取的当前版本 | `revision_id` 标识版本，`publication_id` 标识发布，`all_ready` 汇总是否齐备。单镜版本与批次状态分开 |
| 命令与运行回执 | 一次请求及后台执行状态 | `request_id, job_id, status, stages, errors, events`。一次请求返回了 `job_id`，仍需查询是否完成 |

`NodeResult.status` 为 `succeeded / skipped / partial / failed / needs_input / blocked`。前两种要求 `errors` 为空，其余要求至少一个问题。`NodeIssue` 必含 `code, message, retryable`，可带 `scene_id, shot_id, location_id, asset_id`。`retryable` 只表示问题可能可恢复，实际重发还要检查请求是否被受理、是否有预算和当前操作是否获准。局部图成功只保证所选范围交付，其他镜头仍可能缺失。

## 创作与制片环节

### 1　创意大纲 · outline

- **输入**　新项目由[灵稿](../interaction_agent_node_v1/node.mjs)读取 `user_text`、可选的 `sources[]`、对话与草稿。锁定原句可传 `{kind:"dialogue",name:"课堂原句",text:"Maya: Good morning! Let’s start our lesson."}`。已有草稿的确认须匹配当前轮次与修订。
- **输出**　`draft_outline, requirement_checks, missing_items, stage` 等供人审阅。`ready_to_confirm` 时提交 `base_turn, base_revision, approve:true, script_settings.style_id`。确认后交付 `script_input` 与 `direction_spec`，分别保存为 `01_script_input.json` 和 `01_direction_spec.json`。
- **约束**　创作输入 V3 含 `schema_version, logline, characters, relationships, locations, props, visual_style, locked_dialogue, directorial_constraints, creative_brief, story_beats, constraints, dialogue_policy, timing`。导演要求含 `camera_feel, pacing, directorial_constraints`。历史课文由[原大纲节点](../outline_node_v2/node.mjs)和[兼容层](../storyboard_workflow_v1/compat/)处理。未确认不能开始制作。

### 2　导演计划 · director

- **输入**　`goal, mode, request_id`、当前项目快照、授权范围、留言和既往观察。`discuss` 用于讨论，`plan` 默认等待计划确认，`execute` 按允许范围执行。计划改变后未使用的旧授权失效。
- **输出**　`run_id, status, message, plan[], waiting, interrupt_id, decisions, used` 和执行结果。计划项包含 `tool, args, purpose`。用户恢复时带 `run_id, interrupt_id, action, request_id`。撤销停止后续决策，已经被受理的任务要单独查询。
- **工具**　[director-tools.mjs](../storyboard_workflow_v1/director-tools.mjs)里的 `get_project_state`、`get_job_status` 只读。`generate_outline / generate_script / generate_action / generate_atlas / generate_art / generate_storyboard / generate_camera / generate_keyframe / generate_video` 仅按各自 schema 接受输入。范围可按场、镜、角色或道具指定。`generate_video` 只能发起预审。导演没有代替人批准视频或正式交付的权限。

### 3　分场剧本 · script

- **输入**　已确认的 `script_input`、导演要求、制作风格和版本。详见[剧本 V2](../script_node_v2/node.mjs)与[工作流接入](../storyboard_workflow_v1/CREATIVE.md)。
- **输出**　`script_stage.script` 以 `scene_001` 等键保留场次正文，同时有 `scenes[]`，包含 `id, location_id, script, estimated_duration_sec, location, characters, props, scene_context`。`packages, scene_plan, scene_bindings, scene_contexts, fidelity_review` 供拆场、检查和后续绑定。
- **分发**　`action_inputs[]` 每项有 `sceneKey, input, lines, scene, target_duration_sec`。地点进入图集，角色与道具进入美术。缺少原句、顺序或交付字段时须修订或重新校验。编辑前可预览受影响的场次。

### 4　动作序列 · action

[动作 V3](../action_sequence_node_v3/node.mjs)逐场读取正文、时长、角色、上下文和对白索引。`action_stage.action_results[]` 返回 `status, scene_id, issues, action_sequence`，另有 `failed_scenes`。同一动作内 `[D01]` 引用对应 `dialogues[].id`。引用保留说话人和原词，按场定位，不能靠同名动作跨场拼接。

```json
{
  "scene_id": "scene_001",
  "status": "ready",
  "action_sequence": [{
    "action_id": "action_001",
    "duration_sec": 5,
    "action": "Maya 微笑抬右手，问好时挥一次[D01]，句末放下手。",
    "dialogues": [{"id":"D01","speaker":"Maya","line":"Good morning! Let’s start our lesson."}]
  }]
}
```

这是字段示意。编辑动作应符合 2 到 15 整秒、口播最短时长及合镜上限。对白或动作结构变化时重新计算受影响镜头和视频输入，失败不会把不合格候选发布为当前版本。

### 5　场景图集 · atlas 与人工补图

- [图集节点](../scene_atlas_node_v2/node.mjs)接收 `visual_style, locations, style, atlasByLocation`，按地点、风格和手选资源匹配。`atlas_stage.bindings[location_id][]` 的视图含 `id, angle, adjacent_view_ids, image`。`styles_used, view_versions, manifest_id, unmatched, all_ready` 描述选择和缺项。未匹配地点阻塞相应分镜，动作和美术可独立完成。
- [场景图生成](../scene_image_node_v1/SPEC.md)为工作台手动入口。传入拆场后地点、画幅、画风、排除物和可选补充。最多一次空间设计和一次四宫格生图，拆成四张无人 PNG 与地标描述。`POST /api/scene-images/generate` 仅创建候选，`POST /api/scene-images/adopt` 经预览后采用。导入与采用会写图集，离线回放禁止这些写入。

### 6　美术资产 · art

[美术节点](../art_asset_node_v1/node.mjs)读取剧本中的人物、道具、场景和画风。`art_stage.asset_plan` 记录 `visual_style, characters, props, locations`。`characters[] / props[]` 按资产 ID 保留设计、状态、图像及版本。`downstream_bindings` 通过 `character_images, prop_images, scene_views_by_location` 供下游引用。`pending_assets, candidates, all_ready` 用于处理缺项或候选。图集提供机位底图，美术提供需要一致复用的实体。分镜和机位可先完成，首帧必须等所需资产就绪。

### 7　分镜设计 · storyboard

- **输入**　`storyboard_inputs[]` 含 `scene_id, location_id, art_input, scene_context, action_output, atlas, direction_spec`。模型按[规划、首帧描述、视频表演](../storyboard_node_v2/stages.mjs)分步处理。检查动作覆盖、镜头时长、角色、对白和视图归属。
- **原始输出**　`storyboard_results[].shots[]` 每镜含 `shot_id, opening_camera, first_frame, shot_spec, transition_to_next`。当前[机位协议](../storyboard_node_v2/schemas/opening_camera.schema.json)使用 `location_id, reference_view_id, shot_size, composition`。`first_frame` 以 `content, characters, props` 描述第 0 秒。`shot_spec.action_sequence[]` 使用 `start_sec / end_sec`，保留台词、动作和表演要求。
- **汇总交付**　[storyboard-sheet.mjs](../storyboard_workflow_v1/storyboard-sheet.mjs)生成 `storyboard_sheet.shots[]`。全局镜号保留场次，另存 `raw_shot_id`。标准化表使用 `duration_seconds, start_seconds, end_seconds`。当前 V2 表同时保存原始 `video_spec` 和适配后的 `shot_spec`，由 [seedance-plan.mjs](../storyboard_workflow_v1/seedance-plan.mjs)选择版本并合入机位修正。`05_final_storyboard_sheet.json` 和同名 Markdown 便于人工核对。

### 8　机位取景 · camera

[机位 V2](../camera_setup_node_v2/node.mjs)按 `shot_id` 读取参考视图、构图必含与排除项、景别和画幅。`camera_fallback_stage.results[]` 写 `status, shot_id, camera_base_image, camera_image.file_path, meta, transition, revision_id, image_sha`。`meta` 记录 `reference_view_id, crop_box, method, target_shot_size, target_aspect_ratio`。校验裁切边界及主体活动空间。相邻镜可覆盖 `continuous / cut / scene_end`。兼容层保留历史机位处理。

### 9　首帧合成 · keyframe

- **输入**　同一镜号的 `storyboard_shot, camera_setup, art_assets`、上镜参考帧、站位与返修要求。[首帧节点](../keyframe_node_v1/README.md)校验底图、角色及画幅，生成 `placement_plan` 和实际的 `prompt_fields`。
- **路由**　A 为独立构图。B 编辑可沿用的前镜。C 做同视角推近配准和裁切，条件不满足回到 D。D 结合前镜和新机位生成。D1 依据双图推演站位。D2 加入人物框与头部中心图。`repair` 基于原图返修。单镜只允许一次放宽机位，图像调用预算默认每轮最多 2 张，可配 1 到 4 张。
- **输出**　`keyframe_stage.results[]` 给出 `shot_id, status, used_route, image_size, quality_review, reference_frames.first_frame, first_frame_image, first_frame.file_path, revision_id, image_sha`。审核不通过的候选可人工复核，局部重画失败时保留原有已采用图，但本轮后镜不能把失败当成功。C 和布局辅助需要可用的 Python 数值与视觉依赖。

### 10　视频参考图审核 · reference

`POST /api/node/seedance` 传 `session_id, shot_ids, dry_run:true`，全序列解析后按所选镜头冻结参考帧、版本、提示词、时长和配置等输入，返回 `review_id`。项目 `pending_review` 可跨进程恢复。`POST /api/seedance/review` 接受退回或取消。实际提交须在原请求选镜和参数上带 `approved_review_id` 与 `request_id`。修改参数、换图、重复使用或退回后复用旧批准均会被拦截。

### 11　视频生成 · seedance

[单镜 V2](../seedance生成节点/seedance-node-v2/README.md)共用 V1 的提交、轮询与下载运行时。输入示例见 [input.example.json](../seedance生成节点/seedance-node-v2/input.example.json)。`shot_spec` 带 `duration_sec, scene_layout, camera_movement, characters, action_sequence, continuity_locks`。`reference_frames.first_frame` 必需，按衔接可补尾帧。视频按 4 到 15 秒检查，动作时间轴连续，单动作至少 2 秒。

`seedance_stage.results[]` 返回 `shot_id, mode, task_id, status, model, duration_seconds, frame_inputs, input_fingerprint, video.file_path, video_sha, version, revision_id` 等。`frame_inputs[]` 绑定 `role, shot_id, sha, revision_id`。有远端编号就续查。回执不明时先核对受理状态，详见[恢复手册](../storyboard_workflow_v1/state/RECOVERY.md)。

### 12　逐镜视频审核 · review

`POST /api/node/cut` 使用 `mode:"check"` 产生交付检查及待审镜头。`POST /api/node/cut/review` 发送 `session_id, review_id, interrupt_id, request_id, clips:[{shot_id,revision_id}], decision`。`approve` 签收当前版本，`reject` 退回时写明 `reason` 和 `target`，目标可为 `video / prompt / keyframe / storyboard`。返回 `review.items, approved_shot_ids` 等审核状态和交付报告。重新审片时使用新返回的进度与版本，切勿复用上一轮审核对象。

### 13　成片交付 · delivery

[交付图](../storyboard_workflow_v1/delivery-graph.mjs)读取当前顺序、媒体、输入指纹和审核记录。`GET /api/session/delivery` 只查状态。`POST /api/node/cut` 可选 `check, preview, export`。正式导出提供最新 `delivery_id`。`complete`、`exportable` 和 `status:"delivered"` 分别表示片段齐备、允许导出和导出成功。`file_path` 指向 `07_final/` 下的成片，后续查询以 `exported_file` 取回。交付号、审核、媒体失效时禁止继续使用旧正式文件。

## 内部图节点逐一对照

下表中“读写”指影响路由的主要字段与业务回执。真实模型客户端、媒体字节和本次执行的回调留在闭包中。小图可通过父图检查点、单元回执或项目版本恢复，不假设每个短循环都有独立数据库。

| 图与源码 | 节点顺序或分支 | 读写与结束条件 |
| --- | --- | --- |
| [Outline](../storyboard_workflow_v1/interaction-graph.mjs) | `wait_for_outline → outline` | 读取轮次和阶段，等待本轮输入，输出 `turn, stage, reply`，未确认则继续等待 |
| [Director](../storyboard_workflow_v1/director-graph.mjs) | `read_project → decide`，分到 `inspect, preflight, wait_for_user` 或结束。`execute → wait_for_job → observe` 后再读项目 | `request, project, observations, history` 进入决策。检查 `plan, grants, preview`，写 `result, waiting, used, decisions, route`。用户补充、项目变化或预算耗尽均能改变下一步 |
| [Pipeline](../storyboard_workflow_v1/downstream-graph.mjs) | `script → shots + art → join → keyframe? → publish` | 写 `scriptStage, artResult` 和子图结果，机位与美术满足条件才写 `keyframes`，汇总 `delivery` 为分镜与画面报告 |
| Planning | `action + atlas → storyboard → crop?` | 读 `scriptStage`，写 `actions, atlasStage, plan, camera`。`crop` 对应业务节点 `camera` |
| Local | 按 `target.node` 选择单个已注册的处理器随后结束 | 读 `target`，写 `receipt.scope / job_id`，不自动启动下游 |
| Increment | `select → sync` 或 `generate → recheck → select` | 读取 `done` 和当前依赖，计算 `target`，写回 `failure, done`。无缺项或失败即结束 |
| [Scenes](../storyboard_workflow_v1/unit-graph.mjs) | `select → generate? → repair? → record` | 逐场传 `index, reused, status`。已有结果直接记录，允许纠偏时处理 `needs_input`，逐场落盘 |
| Cameras | `dispatch → frame → dispatch` | 按镜号派发 `Send`，累加 `completed`，按原顺序返回结果 |
| Camera | `render → correct?` | 单镜读取 `index, feedback`，纠偏最多一次，结果写回镜头槽位 |
| [Batch · 美术](../storyboard_workflow_v1/art-graph.mjs) | `dispatch → asset → dispatch` | `completed` 累加，规划按三批汇合，图片按并发配置派发，已发任务收尾后报告异常 |
| Plan | `select → request_plan → correct / split / accept` | 读待规划实体，写 `remaining, route`，纠正当前批或顺次拆分，收集通过的设计 |
| Image | `select → generate? → record` | 读 `index`，命中已有图则 `selected=true`，否则生图后登记 |
| [Batch · 首帧](../storyboard_workflow_v1/keyframe-graph.mjs) | `chain` | 从 `roots` 派发独立镜头链，汇总 `results` 与本轮 `attempts` |
| Chain | `frame` 动态派发其后继 | 读 `index`，前驱完成才派发依赖镜，独立链可并发 |
| Attempt | `lookup → generate? → record / keep_previous` | 读前镜、已保存结果和选镜范围，写 `reused, keepPrior`。保留旧图仍需登记本轮失败 |
| Frame | `check_inputs → choose_route → crop_reference? → A / B / C / D / D1 / D2 / repair → review? → widen_camera?` | 读 `requested` 与素材检查，写 `selected, status, widened, next`，依据审核和预算选择调整或结束 |
| [Recovery](../storyboard_workflow_v1/graph-recovery.mjs) | `infer → backoff / correct / END` | 读单次模型错误，累加 `retries / corrections`，决定退避、纠偏或交还失败 |
| [Repair](../storyboard_workflow_v1/scene-recovery.mjs) | `assess → inspect_space → begin_round → repair_script → regenerate_action → replan_storyboard → review_candidate → accept / human` | 读失败场次，跟踪 `round, calls, history, profile, action, board, reason, stop_code`。默认最多 2 轮、18 次请求，候选需整体复核 |
| [Correction](../storyboard_workflow_v1/project-runtime.mjs) | `wait_for_input → revalidate` | 等待修订，读 `request`，重新计算 `plan_id`，防止按过期计划继续 |
| [Review · 参考图](../storyboard_workflow_v1/interaction-graph.mjs) | `frame_review → seedance?` | 校验 `review, decision`，仅批准可写提交回执 `receipt` |
| Receipt | `wait_for_receipt → settle` | 读未决 `task`，核对后写 `settled`，禁止直接重发 |
| [Batch · 视频](../storyboard_workflow_v1/video-graph.mjs) | `join → submit / deliver / check_delivery` | 按 `order` 派发提交和取回，汇总 `outcomes, delivered, delivery`。默认并发 4，上限 8 |
| Shot | `poll → download → validate → publish` | 读 `index, status`，有远端 ID 则续查，成功后下载验证，连失败也写单镜处理结果 |
| [Review · 视频](../storyboard_workflow_v1/video-review-graph.mjs) | `check_reviews → wait_for_video_review → approve_clips / return_clip` | 读 `gate`，按 `decision` 更新逐镜审核和待办，未完成继续等待 |
| [Delivery](../storyboard_workflow_v1/delivery-graph.mjs) | `inspect → video_review → blocked / preview / export → verify` | 读 `mode` 和快照，写 `report, file_path`。状态查询在检查后返回，读既有媒体也会复核 |

继续阅读 [技术指南](technical-guide.md) · [按边说明](../storyboard_workflow_v1/EDGES.md) · [现场演示](demo-guide.md)
