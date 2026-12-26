# 可视化流程节点速查

本页与制作现场使用同一份 [节点目录](../storyboard_workflow_v1/ui/catalog.mjs)。箭头显示演示主路径。导演可以单独使用，局部重跑、场景补图和条件回退见[节点技术契约](node-contracts.md)。

```mermaid
flowchart LR
  outline["创意大纲"]
  director["导演计划"]
  script["分场剧本"]
  action["动作序列"]
  atlas["场景图集"]
  art["美术资产"]
  storyboard["分镜设计"]
  camera["机位取景"]
  keyframe["首帧合成"]
  reference["参考图审核"]
  seedance["视频生成"]
  review["视频审核"]
  delivery["成片导出"]
  outline --> director
  director --> script
  script --> action
  script --> atlas
  script --> art
  action --> storyboard
  atlas --> storyboard
  storyboard --> camera
  camera --> keyframe
  art --> keyframe
  keyframe --> reference
  reference --> seedance
  seedance --> review
  review --> delivery
```

| 业务步骤 | 直接上游 | 输入 | 输出 | 继续条件 |
|---|---|---|---|---|
| 创意大纲 `outline` | 用户 | 用户描述、原句、已有草稿及修订号 | draft_outline、requirement_checks，确认后产生 script_input 与 direction_spec | 锁定必说原句和顺序，校验当前修订号。未确认的草稿不能交给剧本。 |
| 导演计划 `director` | 创意大纲 | 创作目标、项目快照、可调用的工具、已有执行记录 | plan、waiting、interrupt_id 与工具执行结果 | 导演仅使用授权范围内的工具。默认计划模式等待批准，视频和交付还有独立的人工审核。 |
| 分场剧本 `script` | 导演计划 | script_input、direction_spec、剧本风格 | script、scene_plan、action_inputs、scene_bindings、fidelity_review | 检查时长、场景与原句。剧本可以直接由工作台发起，也可由导演工具执行。 |
| 动作序列 `action` | 分场剧本 | 每场剧本文本、预算秒数、角色、对白约束 | 每场 action_sequence，含 action_id、duration_sec、action、dialogues | 按场校验动作时长和对白对应关系。临时错误可重试，已完成的场可以复用。 |
| 场景图集 `atlas` | 分场剧本 | 场景标识、风格、场景绑定与可用视图 | bindings、view_versions、manifest_id、unmatched | 按版本选择视图。缺少视图时可到工作台上传或生成候选，经人工采用后再传递。 |
| 美术资产 `art` | 分场剧本 | 角色、道具、场景描述、风格与固定外观 | asset_plan、characters、props、downstream_bindings | 同一角色跨镜头复用设计。失败保留并行分支的成果，未采用的候选不会覆盖当前版本。 |
| 分镜设计 `storyboard` | 动作序列、场景图集 | 动作清单、图集视图、场景上下文和导演要求 | shots、opening_camera、first_frame、shot_spec、storyboard_sheet | 按规划、画面和视频描述分步校验。检查镜头覆盖、参考视图与对白顺序。 |
| 机位取景 `camera` | 分镜设计 | opening_camera、构图约束、指定场景视图 | crop_box、camera_base_image、camera_image、transition | 从真实视图取景，检查裁切范围、主体空间与跨镜衔接。 |
| 首帧合成 `keyframe` | 机位取景、美术资产 | 分镜、镜头衔接、机位底图、已采用的人物和道具 | placement_plan、used_route、first_frame_image、quality_review | 按镜头条件选路。质量不通过时可以修正或等待人工决策。 |
| 参考图审核 `reference` | 首帧合成 | 首尾参考帧、镜头名单、视频参数和对应版本 | review_id、fingerprint、interrupt_id、批准或退回 | 预检不会提交视频。批准仅适用于这次预检的内容，修改后必须重新审核。 |
| 视频生成 `seedance` | 参考图审核 | 审核通过的参考帧、提示词、时长、模型与请求编号 | task_id、input_fingerprint、video.file_path、video_sha | 先登记再提交。有远端编号就续查原任务，受理情况不明时暂停核对。 |
| 视频审核 `review` | 视频生成 | 镜头文件、当前 revision_id、输入指纹、审核意见 | review.items、退回原因、approval_id、exportable | 逐镜确认。退回后记录原因并阻止导出，复审时再校验实际文件和版本。 |
| 成片导出 `delivery` | 视频审核 | 按分镜顺序排列的有效片段、delivery_id、审核回执 | 正式 MP4、输出校验摘要、交付清单 | 导出前后核对版本和审核凭据。FFmpeg 本地合成，重复导出可复用已验证的文件。 |
