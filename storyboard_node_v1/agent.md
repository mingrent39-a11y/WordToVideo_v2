# 分镜节点运行问题记录

节点执行中发现的异常、未通过的校验和重试原因会追加到下方。记录时间为北京时间。
排查后在对应条目补充已确认的原因、修复和验证结果，并链接到原运行结果。

## 调用记录

### 历史补录 · 分镜模型输出和画面约束

- 《我们班的新同学》的两次分镜运行首轮分别遇到 JSON 字符位置 15430 解析失败，以及镜头 1 和 5 漏掉动作要求入画的 `miss_white`。两次首轮的网关结束原因均为 `stop`。[JSON 解析检查点](../storyboard_workflow_v1/workflow-run-20261208-172632-83008/outline-8720c212/checkpoints/job-storyboard-a7141f63/scene-001.json) · [入画角色检查点](../storyboard_workflow_v1/workflow-run-20261208-172632-83008/outline-8720c212/checkpoints/job-storyboard-bc4599fe/scene-001.json)
- 一次机位字段实验的分镜未通过校验，涉及入画角色遗漏、空场构图混入人物、构图与朝向矛盾、动作缺字段以及动作索引遗漏、重复或错序。各轮逐镜问题保存在原结果。[逐轮校验结果](../storyboard_workflow_v1/workflow-run-20261202-152507-25892/outline-e2c75d38/05_media/camera_spec_v2/llm/storyboard_result.json)
- 《我们班的新同学》旧分镜通过了字段校验，但四排课桌和第三排座位的描述与暖阳教室的两套桌椅冲突。更新地点空间约束和分镜后复核通过。[项目执行记录](../storyboard_workflow_v1/workflow-run-20261208-172632-83008/outline-8720c212/execution-notes.md)

### 2026-12-08 · scene_001 · 重试成功

- 第 1 轮 JSON 在字符位置 5878 解析失败，网关报告 `finish_reason=stop`。第 2 轮通过校验。
- [运行结果](../storyboard_workflow_v1/workflow-run-text-e2e-20261208-145843/04_storyboard/001_result.json)

### 2026-11-30 对应项目留存结果 · 模型调用失败

- 调用报告 `fetch failed`，结果没有保留网络错误码，具体连接原因待确认。
- [留存运行结果](../storyboard_workflow_v1/workflow-run-20261130-130240-62761/outline-2c8961a7/04_storyboard/001_result.json)

### 2026-12-11 16:58:49 · createStoryboard · invalid_input

- 调用结果 · action_sequence 必须是非空数组

### 2026-12-11 16:58:49 · createStoryboard · ready

- 第 1 轮 · invalid_output · 模型返回的内容不是有效 JSON（网关报告达到输出长度上限）；结束原因 length

### 2026-12-11 16:58:49 · createStoryboard · invalid_input

- 调用结果 · 动作 0 的 speaker 与 line 必须同时非空或同时为空字符串

### 2026-12-11 16:58:49 · createStoryboard · invalid_output

- 第 1 轮 · invalid_output · 镜头 1：opening_camera 需要镜头 0 秒的 angle、shot_size 和 composition

### 2026-12-11 16:58:49 · createStoryboard · invalid_output

- 第 1 轮 · invalid_output · 镜头 1：opening_camera.location_id (other_location) 与输入 location.id (school_track) 不一致

### 2026-12-11 16:58:49 · createStoryboard · invalid_output

- 第 1 轮 · invalid_output · 镜头 1：opening_camera.reference_view_id 需要指向场景视角清单中的一张主参考

### 2026-12-11 16:58:49 · createStoryboard · invalid_output

- 第 1 轮 · invalid_output · 镜头 1：opening_camera.support_view_id 需要选自主参考的 adjacent_view_ids

### 2026-12-11 16:58:49 · createStoryboard · invalid_output

- 第 1 轮 · invalid_output · 镜头 1：first_frame.scene_layout 已更名为 first_frame.frame_layout，请使用 frame_layout；镜头 1：first_frame.frame_layout 必须是字符串

### 2026-12-11 16:58:49 · createStoryboard · invalid_output

- 第 1 轮 · invalid_output · 镜头 1 不应包含已废弃的 last_frame 字段

### 2026-12-11 16:58:49 · createStoryboard · invalid_output

- 第 1 轮 · invalid_output · 镜头 1: shot_spec.music 未约定的字段

### 2026-12-11 16:58:49 · createStoryboard · invalid_output

- 第 1 轮 · invalid_output · 镜头 1 是本场最后一个镜头，transition_to_next 必须为 scene_end

### 2026-12-11 16:58:49 · createStoryboard · invalid_output

- 第 1 轮 · invalid_output · 镜头 1 缺少非空 shot_id

### 2026-12-11 16:58:49 · createStoryboard · needs_input

- 第 1 轮 · needs_input · 缺少场景布局

### 2026-12-11 16:58:49 · createStoryboard · invalid_output

- 第 1 轮 · invalid_output · 模型返回的内容不是有效 JSON
- 第 2 轮 · invalid_output · 模型返回的内容不是有效 JSON

### 2026-12-11 16:58:49 · createStoryboard · invalid_output

- 第 1 轮 · invalid_output · 镜头 1 动作 1 的 action、speaker、line 或 props 与上游不一致

### 2026-12-11 16:58:49 · createStoryboard · invalid_output

- 第 1 轮 · invalid_output · 镜头 1 动作 1 的 action、speaker、line 或 props 与上游不一致

### 2026-12-11 16:58:49 · createStoryboard · invalid_output

- 第 1 轮 · invalid_output · 镜头 1: shot_spec.shot.action_sequence 所有动作的最大结束时间必须等于 duration_seconds；上游共有 3 个动作，输出对应 2 个

### 2026-12-11 16:58:49 · createStoryboard · invalid_input

- 调用结果 · 动作 1 与上一条动作时间重叠（1  2）；动作必须严格串行不重叠

### 2026-12-11 16:58:49 · createStoryboard · invalid_output

- 第 1 轮 · invalid_output · 镜头 1: shot_spec.shot.action_sequence[1].start_seconds 动作必须严格串行且不可重叠（start_seconds 不能小于上一条的 end_seconds）

### 2026-12-11 16:58:49 · createStoryboard · invalid_output

- 第 1 轮 · invalid_output · 镜头 1: shot_spec.shot.action_sequence[1].start_seconds 动作必须严格串行且不可重叠（start_seconds 不能小于上一条的 end_seconds）

### 2026-12-11 16:58:49 · createStoryboard · failed

- 第 1 轮 · failed · 模型调用失败：模拟故障

### 2026-12-11 16:58:49 · createStoryboard · ready

- 第 1 轮 · invalid_output · 镜头 1 动作 1 的 action、speaker、line 或 props 与上游不一致

### 2026-12-11 16:58:49 · createStoryboard · invalid_output

- 第 1 轮 · invalid_output · 模型返回的内容不是有效 JSON
- 第 2 轮 · invalid_output · 模型返回的内容不是有效 JSON
- 第 3 轮 · invalid_output · 模型返回的内容不是有效 JSON

### 2026-12-11 16:58:49 · createStoryboard · needs_input

- 第 1 轮 · needs_input · 补充布局

### 2026-12-11 16:58:49 · createStoryboard · invalid_input

- 调用结果 · maxAttempts 必须是 1 到 3 的整数

### 2026-12-11 16:58:49 · createStoryboard · invalid_input

- 调用结果 · 动作 0 的角色必须只包含非空 id 和字符串 appearance

### 2026-12-11 16:58:49 · createStoryboard · invalid_input

- 调用结果 · 动作 0 的角色必须只包含非空 id 和字符串 appearance

### 2026-12-11 16:58:49 · createStoryboard · invalid_input

- 调用结果 · 动作 0 的角色必须只包含非空 id 和字符串 appearance

### 2026-12-11 16:58:49 · createStoryboard · invalid_input

- 调用结果 · 动作 0 的角色必须只包含非空 id 和字符串 appearance

### 2026-12-11 16:58:49 · createStoryboard · invalid_input

- 调用结果 · 动作 0 的角色必须只包含非空 id 和字符串 appearance

### 2026-12-11 16:58:49 · createStoryboard · invalid_input

- 调用结果 · 角色 boy_brown 在不同动作中的 appearance 不一致

### 2026-12-11 16:58:49 · createStoryboard · invalid_input

- 调用结果 · 动作 0 中角色 ID 重复：boy_brown

### 2026-12-11 16:58:49 · createStoryboard · invalid_output

- 第 1 轮 · invalid_output · 镜头 1 角色 boy_brown 的 appearance 与上游不一致

### 2026-12-11 16:58:49 · createStoryboard · invalid_output

- 第 1 轮 · invalid_output · 镜头 1：first_frame.characters[0].id 不在当前镜头的角色表中；镜头 1 包含上游未提供的角色 unknown

### 2026-12-11 16:58:49 · createStoryboard · invalid_output

- 第 1 轮 · invalid_output · 镜头 1 包含上游未提供的角色 extra

### 2026-12-11 16:58:49 · createStoryboard · needs_input

- 第 1 轮 · needs_input · 请补充 boy_brown 外观

### 2026-12-11 16:58:49 · createStoryboard · invalid_output

- 第 1 轮 · invalid_output · 镜头 1 角色 boy_brown 的 appearance 与上游不一致

### 2026-12-11 16:58:49 · createStoryboard · invalid_output

- 第 1 轮 · invalid_output · 镜头 1 的总时长超过输入的最大时长 5 秒

### 2026-12-11 16:58:49 · createStoryboard · invalid_input

- 调用结果 · 最短镜头时长不能大于最长镜头时长

### 2026-12-11 16:58:49 · createStoryboard · invalid_output

- 第 1 轮 · invalid_output · 镜头 1 缺少分组理由 grouping_reason

### 2026-12-11 16:58:49 · createStoryboard · invalid_output

- 第 1 轮 · invalid_output · 镜头 2 的总时长超过输入的最大时长 15 秒

### 2026-12-11 16:58:49 · createStoryboard · invalid_output

- 第 1 轮 · invalid_output · 镜头 1 不是本场最后一个镜头，transition_to_next 不能为 scene_end

### 2026-12-11 16:58:49 · createStoryboard · invalid_output

- 第 1 轮 · invalid_output · 镜头 1 标记了 continuous，但与下一镜切换了参考视角 reference_view_id（track-stands → track-infield），切换机位视角应标 cut 以避免融帧畸变

### 2026-12-11 16:58:49 · createStoryboard · invalid_output

- 第 1 轮 · invalid_output · 镜头 2 的 shot_id 重复：s1_sh01

### 2026-12-11 16:58:49 · createStoryboard · invalid_output

- 第 1 轮 · invalid_output · 镜头 2 动作 1：动作遗漏、重复或顺序发生变化，预期索引 2；镜头 2 动作 1 的 action、speaker、line 或 props 与上游不一致

### 2026-12-11 16:58:49 · createStoryboard · invalid_output

- 第 1 轮 · invalid_output · 镜头 1：opening_camera.position 需要数值 x / y / z（米）

### 2026-12-11 16:58:49 · createStoryboard · invalid_output

- 第 1 轮 · invalid_output · 镜头 1：shot_size「全景」与 fov_deg 18 不匹配（应约 62）

### 2026-12-11 16:58:49 · createStoryboard · invalid_output

- 第 1 轮 · invalid_output · 镜头 1 的 camera_change 不受支持：drone_orbit

### 2026-12-11 16:58:49 · createStoryboard · invalid_output

- 第 1 轮 · invalid_output · 镜头 1 到镜头 2 标记了 continuous，但下一镜 camera_change 为 new_setup：连续衔接不能切到新机位，应改为 cut 或调整下一镜机位

### 2026-12-11 16:58:49 · createStoryboard · invalid_output

- 第 1 轮 · invalid_output · 镜头 2 到镜头 3 标记了 continuous，但下一镜 camera_change 为 new_setup：连续衔接不能切到新机位，应改为 cut 或调整下一镜机位

### 2026-12-11 16:58:49 · createStoryboard · ready

- 第 1 轮 · invalid_output · 镜头 2 到镜头 3 标记了 continuous，但下一镜 camera_change 为 new_setup：连续衔接不能切到新机位，应改为 cut 或调整下一镜机位

### 2026-12-13 04:00:09 · 工作流任务失败 · failed · outline-2d82b720 · job-storyboard-a159fe45

- 调用结果 · direction_spec.camera_feel.details 文本不合规

### 2026-12-14 16:16:12 · createStoryboard · invalid_input · scene_1

- 调用结果 · action_sequence 必须是非空数组

### 2026-12-14 16:16:12 · createStoryboard · ready · scene_1

- 第 1 轮 · invalid_output · 模型返回的内容不是有效 JSON（网关报告达到输出长度上限）；结束原因 length

### 2026-12-14 16:16:12 · createStoryboard · invalid_input · scene_1

- 调用结果 · 动作 0 的 speaker 与 line 必须同时非空或同时为空字符串

### 2026-12-14 16:16:12 · createStoryboard · invalid_output · scene_1

- 第 1 轮 · invalid_output · 镜头 1：opening_camera 需要镜头 0 秒的 angle、shot_size 和 composition

### 2026-12-14 16:16:12 · createStoryboard · invalid_output · scene_1

- 第 1 轮 · invalid_output · 镜头 1：opening_camera.location_id (other_location) 与输入 location.id (school_track) 不一致

### 2026-12-14 16:16:12 · createStoryboard · invalid_output · scene_1

- 第 1 轮 · invalid_output · 镜头 1：opening_camera.reference_view_id 需要指向场景视角清单中的一张主参考

### 2026-12-14 16:16:12 · createStoryboard · invalid_output · scene_1

- 第 1 轮 · invalid_output · 镜头 1：opening_camera.support_view_id 需要选自主参考的 adjacent_view_ids

### 2026-12-14 16:16:12 · createStoryboard · invalid_output · scene_1

- 第 1 轮 · invalid_output · 镜头 1：first_frame.scene_layout 已更名为 first_frame.frame_layout，请使用 frame_layout；镜头 1：first_frame.frame_layout 必须是字符串

### 2026-12-14 16:16:12 · createStoryboard · invalid_output · scene_1

- 第 1 轮 · invalid_output · 镜头 1 不应包含已废弃的 last_frame 字段

### 2026-12-14 16:16:12 · createStoryboard · invalid_output · scene_1

- 第 1 轮 · invalid_output · 镜头 1: shot_spec.music 未约定的字段

### 2026-12-14 16:16:12 · createStoryboard · invalid_output · scene_1

- 第 1 轮 · invalid_output · 镜头 1 是本场最后一个镜头，transition_to_next 必须为 scene_end

### 2026-12-14 16:16:12 · createStoryboard · invalid_output · scene_1

- 第 1 轮 · invalid_output · 镜头 1 缺少非空 shot_id

### 2026-12-14 16:16:12 · createStoryboard · needs_input · scene_1

- 第 1 轮 · needs_input · 缺少场景布局

### 2026-12-14 16:16:12 · createStoryboard · invalid_output · scene_1

- 第 1 轮 · invalid_output · 模型返回的内容不是有效 JSON
- 第 2 轮 · invalid_output · 模型返回的内容不是有效 JSON

### 2026-12-14 16:16:12 · createStoryboard · invalid_output · scene_1

- 第 1 轮 · invalid_output · 镜头 1 动作 1 的 action、speaker、line 或 props 与上游不一致

### 2026-12-14 16:16:12 · createStoryboard · invalid_output · scene_1

- 第 1 轮 · invalid_output · 镜头 1 动作 1 的 action、speaker、line 或 props 与上游不一致

### 2026-12-14 16:16:12 · createStoryboard · invalid_output · scene_1

- 第 1 轮 · invalid_output · 镜头 1: shot_spec.shot.action_sequence 所有动作的最大结束时间必须等于 duration_seconds；上游共有 3 个动作，输出对应 2 个

### 2026-12-14 16:16:12 · createStoryboard · invalid_input · scene_1

- 调用结果 · 动作 1 与上一条动作时间重叠（1  2）；动作必须严格串行不重叠

### 2026-12-14 16:16:12 · createStoryboard · invalid_output · scene_1

- 第 1 轮 · invalid_output · 镜头 1: shot_spec.shot.action_sequence[1].start_seconds 动作必须严格串行且不可重叠（start_seconds 不能小于上一条的 end_seconds）

### 2026-12-14 16:16:12 · createStoryboard · invalid_output · scene_1

- 第 1 轮 · invalid_output · 镜头 1: shot_spec.shot.action_sequence[1].start_seconds 动作必须严格串行且不可重叠（start_seconds 不能小于上一条的 end_seconds）

### 2026-12-14 16:16:12 · createStoryboard · failed · scene_1

- 第 1 轮 · failed · 模型调用失败：模拟故障

### 2026-12-14 16:16:12 · createStoryboard · ready · scene_1

- 第 1 轮 · invalid_output · 镜头 1 动作 1 的 action、speaker、line 或 props 与上游不一致

### 2026-12-14 16:16:12 · createStoryboard · invalid_output · scene_1

- 第 1 轮 · invalid_output · 模型返回的内容不是有效 JSON
- 第 2 轮 · invalid_output · 模型返回的内容不是有效 JSON
- 第 3 轮 · invalid_output · 模型返回的内容不是有效 JSON

### 2026-12-14 16:16:12 · createStoryboard · needs_input · scene_1

- 第 1 轮 · needs_input · 补充布局

### 2026-12-14 16:16:12 · createStoryboard · invalid_input · scene_1

- 调用结果 · maxAttempts 必须是 1 到 3 的整数

### 2026-12-14 16:16:12 · createStoryboard · invalid_input · scene_1

- 调用结果 · 动作 0 的角色必须只包含非空 id 和字符串 appearance

### 2026-12-14 16:16:12 · createStoryboard · invalid_input · scene_1

- 调用结果 · 动作 0 的角色必须只包含非空 id 和字符串 appearance

### 2026-12-14 16:16:12 · createStoryboard · invalid_input · scene_1

- 调用结果 · 动作 0 的角色必须只包含非空 id 和字符串 appearance

### 2026-12-14 16:16:12 · createStoryboard · invalid_input · scene_1

- 调用结果 · 动作 0 的角色必须只包含非空 id 和字符串 appearance

### 2026-12-14 16:16:12 · createStoryboard · invalid_input · scene_1

- 调用结果 · 动作 0 的角色必须只包含非空 id 和字符串 appearance

### 2026-12-14 16:16:12 · createStoryboard · invalid_input · scene_1

- 调用结果 · 角色 boy_brown 在不同动作中的 appearance 不一致

### 2026-12-14 16:16:12 · createStoryboard · invalid_input · scene_1

- 调用结果 · 动作 0 中角色 ID 重复：boy_brown

### 2026-12-14 16:16:12 · createStoryboard · invalid_output · scene_1

- 第 1 轮 · invalid_output · 镜头 1 角色 boy_brown 的 appearance 与上游不一致

### 2026-12-14 16:16:12 · createStoryboard · invalid_output · scene_1

- 第 1 轮 · invalid_output · 镜头 1：first_frame.characters[0].id 不在当前镜头的角色表中；镜头 1 包含上游未提供的角色 unknown

### 2026-12-14 16:16:12 · createStoryboard · invalid_output · scene_1

- 第 1 轮 · invalid_output · 镜头 1 包含上游未提供的角色 extra

### 2026-12-14 16:16:12 · createStoryboard · needs_input · scene_1

- 第 1 轮 · needs_input · 请补充 boy_brown 外观

### 2026-12-14 16:16:12 · createStoryboard · invalid_output · scene_1

- 第 1 轮 · invalid_output · 镜头 1 角色 boy_brown 的 appearance 与上游不一致

### 2026-12-14 16:16:12 · createStoryboard · invalid_output · scene_001

- 第 1 轮 · invalid_output · 镜头 1 的总时长超过输入的最大时长 5 秒

### 2026-12-14 16:16:12 · createStoryboard · invalid_input · scene_1

- 调用结果 · 最短镜头时长不能大于最长镜头时长

### 2026-12-14 16:16:12 · createStoryboard · invalid_output · scene_1

- 第 1 轮 · invalid_output · 镜头 1 缺少分组理由 grouping_reason

### 2026-12-14 16:16:12 · createStoryboard · invalid_output · scene_1

- 第 1 轮 · invalid_output · 镜头 2 的总时长超过输入的最大时长 15 秒

### 2026-12-14 16:16:12 · createStoryboard · invalid_output · scene_1

- 第 1 轮 · invalid_output · 镜头 1 不是本场最后一个镜头，transition_to_next 不能为 scene_end

### 2026-12-14 16:16:12 · createStoryboard · invalid_output · scene_1

- 第 1 轮 · invalid_output · 镜头 1 标记了 continuous，但与下一镜切换了参考视角 reference_view_id（track-stands → track-infield），切换机位视角应标 cut 以避免融帧畸变

### 2026-12-14 16:16:12 · createStoryboard · invalid_output · scene_1

- 第 1 轮 · invalid_output · 镜头 2 的 shot_id 重复：s1_sh01

### 2026-12-14 16:16:12 · createStoryboard · invalid_output · scene_1

- 第 1 轮 · invalid_output · 镜头 2 动作 1：动作遗漏、重复或顺序发生变化，预期索引 2；镜头 2 动作 1 的 action、speaker、line 或 props 与上游不一致

### 2026-12-14 16:16:12 · createStoryboard · invalid_output · scene_1

- 第 1 轮 · invalid_output · 镜头 1：opening_camera.position 需要数值 x / y / z（米）

### 2026-12-14 16:16:12 · createStoryboard · invalid_output · scene_1

- 第 1 轮 · invalid_output · 镜头 1：shot_size「全景」与 fov_deg 18 不匹配（应约 62）

### 2026-12-14 16:16:12 · createStoryboard · invalid_output · scene_1

- 第 1 轮 · invalid_output · 镜头 1 的 camera_change 不受支持：drone_orbit

### 2026-12-14 16:16:12 · createStoryboard · invalid_output · scene_1

- 第 1 轮 · invalid_output · 镜头 1 到镜头 2 标记了 continuous，但下一镜 camera_change 为 new_setup：连续衔接不能切到新机位，应改为 cut 或调整下一镜机位

### 2026-12-14 16:16:12 · createStoryboard · invalid_output · scene_1

- 第 1 轮 · invalid_output · 镜头 2 到镜头 3 标记了 continuous，但下一镜 camera_change 为 new_setup：连续衔接不能切到新机位，应改为 cut 或调整下一镜机位

### 2026-12-14 16:16:12 · createStoryboard · ready · scene_1

- 第 1 轮 · invalid_output · 镜头 2 到镜头 3 标记了 continuous，但下一镜 camera_change 为 new_setup：连续衔接不能切到新机位，应改为 cut 或调整下一镜机位

### 2026-12-14 16:18:02 · createStoryboard · invalid_input · scene_1

- 调用结果 · action_sequence 必须是非空数组

### 2026-12-14 16:18:02 · createStoryboard · ready · scene_1

- 第 1 轮 · invalid_output · 模型返回的内容不是有效 JSON（网关报告达到输出长度上限）；结束原因 length

### 2026-12-14 16:18:02 · createStoryboard · invalid_input · scene_1

- 调用结果 · 动作 0 的 speaker 与 line 必须同时非空或同时为空字符串

### 2026-12-14 16:18:02 · createStoryboard · invalid_output · scene_1

- 第 1 轮 · invalid_output · 镜头 1：opening_camera 需要镜头 0 秒的 angle、shot_size 和 composition

### 2026-12-14 16:18:02 · createStoryboard · invalid_output · scene_1

- 第 1 轮 · invalid_output · 镜头 1：opening_camera.location_id (other_location) 与输入 location.id (school_track) 不一致

### 2026-12-14 16:18:02 · createStoryboard · invalid_output · scene_1

- 第 1 轮 · invalid_output · 镜头 1：opening_camera.reference_view_id 需要指向场景视角清单中的一张主参考

### 2026-12-14 16:18:02 · createStoryboard · invalid_output · scene_1

- 第 1 轮 · invalid_output · 镜头 1：opening_camera.support_view_id 需要选自主参考的 adjacent_view_ids

### 2026-12-14 16:18:02 · createStoryboard · invalid_output · scene_1

- 第 1 轮 · invalid_output · 镜头 1：first_frame.scene_layout 已更名为 first_frame.frame_layout，请使用 frame_layout；镜头 1：first_frame.frame_layout 必须是字符串

### 2026-12-14 16:18:02 · createStoryboard · invalid_output · scene_1

- 第 1 轮 · invalid_output · 镜头 1 不应包含已废弃的 last_frame 字段

### 2026-12-14 16:18:02 · createStoryboard · invalid_output · scene_1

- 第 1 轮 · invalid_output · 镜头 1: shot_spec.music 未约定的字段

### 2026-12-14 16:18:02 · createStoryboard · invalid_output · scene_1

- 第 1 轮 · invalid_output · 镜头 1 是本场最后一个镜头，transition_to_next 必须为 scene_end

### 2026-12-14 16:18:02 · createStoryboard · invalid_output · scene_1

- 第 1 轮 · invalid_output · 镜头 1 缺少非空 shot_id

### 2026-12-14 16:18:02 · createStoryboard · needs_input · scene_1

- 第 1 轮 · needs_input · 缺少场景布局

### 2026-12-14 16:18:02 · createStoryboard · invalid_output · scene_1

- 第 1 轮 · invalid_output · 模型返回的内容不是有效 JSON
- 第 2 轮 · invalid_output · 模型返回的内容不是有效 JSON

### 2026-12-14 16:18:02 · createStoryboard · invalid_output · scene_1

- 第 1 轮 · invalid_output · 镜头 1 动作 1 的 action、speaker、line 或 props 与上游不一致

### 2026-12-14 16:18:02 · createStoryboard · invalid_output · scene_1

- 第 1 轮 · invalid_output · 镜头 1 动作 1 的 action、speaker、line 或 props 与上游不一致

### 2026-12-14 16:18:02 · createStoryboard · invalid_output · scene_1

- 第 1 轮 · invalid_output · 镜头 1: shot_spec.shot.action_sequence 所有动作的最大结束时间必须等于 duration_seconds；上游共有 3 个动作，输出对应 2 个

### 2026-12-14 16:18:02 · createStoryboard · invalid_input · scene_1

- 调用结果 · 动作 1 与上一条动作时间重叠（1  2）；动作必须严格串行不重叠

### 2026-12-14 16:18:02 · createStoryboard · invalid_output · scene_1

- 第 1 轮 · invalid_output · 镜头 1: shot_spec.shot.action_sequence[1].start_seconds 动作必须严格串行且不可重叠（start_seconds 不能小于上一条的 end_seconds）

### 2026-12-14 16:18:02 · createStoryboard · invalid_output · scene_1

- 第 1 轮 · invalid_output · 镜头 1: shot_spec.shot.action_sequence[1].start_seconds 动作必须严格串行且不可重叠（start_seconds 不能小于上一条的 end_seconds）

### 2026-12-14 16:18:02 · createStoryboard · failed · scene_1

- 第 1 轮 · failed · 模型调用失败：模拟故障

### 2026-12-14 16:18:02 · createStoryboard · ready · scene_1

- 第 1 轮 · invalid_output · 镜头 1 动作 1 的 action、speaker、line 或 props 与上游不一致

### 2026-12-14 16:18:02 · createStoryboard · invalid_output · scene_1

- 第 1 轮 · invalid_output · 模型返回的内容不是有效 JSON
- 第 2 轮 · invalid_output · 模型返回的内容不是有效 JSON
- 第 3 轮 · invalid_output · 模型返回的内容不是有效 JSON

### 2026-12-14 16:18:02 · createStoryboard · needs_input · scene_1

- 第 1 轮 · needs_input · 补充布局

### 2026-12-14 16:18:02 · createStoryboard · invalid_input · scene_1

- 调用结果 · maxAttempts 必须是 1 到 3 的整数

### 2026-12-14 16:18:02 · createStoryboard · invalid_input · scene_1

- 调用结果 · 动作 0 的角色必须只包含非空 id 和字符串 appearance

### 2026-12-14 16:18:02 · createStoryboard · invalid_input · scene_1

- 调用结果 · 动作 0 的角色必须只包含非空 id 和字符串 appearance

### 2026-12-14 16:18:02 · createStoryboard · invalid_input · scene_1

- 调用结果 · 动作 0 的角色必须只包含非空 id 和字符串 appearance

### 2026-12-14 16:18:02 · createStoryboard · invalid_input · scene_1

- 调用结果 · 动作 0 的角色必须只包含非空 id 和字符串 appearance

### 2026-12-14 16:18:02 · createStoryboard · invalid_input · scene_1

- 调用结果 · 动作 0 的角色必须只包含非空 id 和字符串 appearance

### 2026-12-14 16:18:02 · createStoryboard · invalid_input · scene_1

- 调用结果 · 角色 boy_brown 在不同动作中的 appearance 不一致

### 2026-12-14 16:18:02 · createStoryboard · invalid_input · scene_1

- 调用结果 · 动作 0 中角色 ID 重复：boy_brown

### 2026-12-14 16:18:02 · createStoryboard · invalid_output · scene_1

- 第 1 轮 · invalid_output · 镜头 1 角色 boy_brown 的 appearance 与上游不一致

### 2026-12-14 16:18:02 · createStoryboard · invalid_output · scene_1

- 第 1 轮 · invalid_output · 镜头 1：first_frame.characters[0].id 不在当前镜头的角色表中；镜头 1 包含上游未提供的角色 unknown

### 2026-12-14 16:18:02 · createStoryboard · invalid_output · scene_1

- 第 1 轮 · invalid_output · 镜头 1 包含上游未提供的角色 extra

### 2026-12-14 16:18:02 · createStoryboard · needs_input · scene_1

- 第 1 轮 · needs_input · 请补充 boy_brown 外观

### 2026-12-14 16:18:02 · createStoryboard · invalid_output · scene_1

- 第 1 轮 · invalid_output · 镜头 1 角色 boy_brown 的 appearance 与上游不一致

### 2026-12-14 16:18:02 · createStoryboard · invalid_output · scene_001

- 第 1 轮 · invalid_output · 镜头 1 的总时长超过输入的最大时长 5 秒

### 2026-12-14 16:18:02 · createStoryboard · invalid_input · scene_1

- 调用结果 · 最短镜头时长不能大于最长镜头时长

### 2026-12-14 16:18:02 · createStoryboard · invalid_output · scene_1

- 第 1 轮 · invalid_output · 镜头 1 缺少分组理由 grouping_reason

### 2026-12-14 16:18:02 · createStoryboard · invalid_output · scene_1

- 第 1 轮 · invalid_output · 镜头 2 的总时长超过输入的最大时长 15 秒

### 2026-12-14 16:18:02 · createStoryboard · invalid_output · scene_1

- 第 1 轮 · invalid_output · 镜头 1 不是本场最后一个镜头，transition_to_next 不能为 scene_end

### 2026-12-14 16:18:02 · createStoryboard · invalid_output · scene_1

- 第 1 轮 · invalid_output · 镜头 1 标记了 continuous，但与下一镜切换了参考视角 reference_view_id（track-stands → track-infield），切换机位视角应标 cut 以避免融帧畸变

### 2026-12-14 16:18:02 · createStoryboard · invalid_output · scene_1

- 第 1 轮 · invalid_output · 镜头 2 的 shot_id 重复：s1_sh01

### 2026-12-14 16:18:02 · createStoryboard · invalid_output · scene_1

- 第 1 轮 · invalid_output · 镜头 2 动作 1：动作遗漏、重复或顺序发生变化，预期索引 2；镜头 2 动作 1 的 action、speaker、line 或 props 与上游不一致

### 2026-12-14 16:18:02 · createStoryboard · invalid_output · scene_1

- 第 1 轮 · invalid_output · 镜头 1：opening_camera.position 需要数值 x / y / z（米）

### 2026-12-14 16:18:02 · createStoryboard · invalid_output · scene_1

- 第 1 轮 · invalid_output · 镜头 1：shot_size「全景」与 fov_deg 18 不匹配（应约 62）

### 2026-12-14 16:18:02 · createStoryboard · invalid_output · scene_1

- 第 1 轮 · invalid_output · 镜头 1 的 camera_change 不受支持：drone_orbit

### 2026-12-14 16:18:02 · createStoryboard · invalid_output · scene_1

- 第 1 轮 · invalid_output · 镜头 1 到镜头 2 标记了 continuous，但下一镜 camera_change 为 new_setup：连续衔接不能切到新机位，应改为 cut 或调整下一镜机位

### 2026-12-14 16:18:02 · createStoryboard · invalid_output · scene_1

- 第 1 轮 · invalid_output · 镜头 2 到镜头 3 标记了 continuous，但下一镜 camera_change 为 new_setup：连续衔接不能切到新机位，应改为 cut 或调整下一镜机位

### 2026-12-14 16:18:02 · createStoryboard · ready · scene_1

- 第 1 轮 · invalid_output · 镜头 2 到镜头 3 标记了 continuous，但下一镜 camera_change 为 new_setup：连续衔接不能切到新机位，应改为 cut 或调整下一镜机位

### 2026-12-14 16:18:02 · createStoryboard · invalid_output · scene_1

- 第 1 轮 · invalid_output · 镜头 1: shot_spec.shot.characters[0].action_id 未约定的字段；镜头 1 shot_spec.shot.characters[0] 禁止字段 action_id

### 2026-12-14 16:18:46 · createStoryboard · invalid_input · scene_1

- 调用结果 · action_sequence 必须是非空数组

### 2026-12-14 16:18:46 · createStoryboard · ready · scene_1

- 第 1 轮 · invalid_output · 模型返回的内容不是有效 JSON（网关报告达到输出长度上限）；结束原因 length

### 2026-12-14 16:18:46 · createStoryboard · invalid_input · scene_1

- 调用结果 · 动作 0 的 speaker 与 line 必须同时非空或同时为空字符串

### 2026-12-14 16:18:46 · createStoryboard · invalid_output · scene_1

- 第 1 轮 · invalid_output · 镜头 1：opening_camera 需要镜头 0 秒的 angle、shot_size 和 composition

### 2026-12-14 16:18:46 · createStoryboard · invalid_output · scene_1

- 第 1 轮 · invalid_output · 镜头 1：opening_camera.location_id (other_location) 与输入 location.id (school_track) 不一致

### 2026-12-14 16:18:46 · createStoryboard · invalid_output · scene_1

- 第 1 轮 · invalid_output · 镜头 1：opening_camera.reference_view_id 需要指向场景视角清单中的一张主参考

### 2026-12-14 16:18:46 · createStoryboard · invalid_output · scene_1

- 第 1 轮 · invalid_output · 镜头 1：opening_camera.support_view_id 需要选自主参考的 adjacent_view_ids

### 2026-12-14 16:18:46 · createStoryboard · invalid_output · scene_1

- 第 1 轮 · invalid_output · 镜头 1：first_frame.scene_layout 已更名为 first_frame.frame_layout，请使用 frame_layout；镜头 1：first_frame.frame_layout 必须是字符串

### 2026-12-14 16:18:46 · createStoryboard · invalid_output · scene_1

- 第 1 轮 · invalid_output · 镜头 1 不应包含已废弃的 last_frame 字段

### 2026-12-14 16:18:46 · createStoryboard · invalid_output · scene_1

- 第 1 轮 · invalid_output · 镜头 1: shot_spec.music 未约定的字段

### 2026-12-14 16:18:46 · createStoryboard · invalid_output · scene_1

- 第 1 轮 · invalid_output · 镜头 1 是本场最后一个镜头，transition_to_next 必须为 scene_end

### 2026-12-14 16:18:46 · createStoryboard · invalid_output · scene_1

- 第 1 轮 · invalid_output · 镜头 1 缺少非空 shot_id

### 2026-12-14 16:18:46 · createStoryboard · needs_input · scene_1

- 第 1 轮 · needs_input · 缺少场景布局

### 2026-12-14 16:18:46 · createStoryboard · invalid_output · scene_1

- 第 1 轮 · invalid_output · 模型返回的内容不是有效 JSON
- 第 2 轮 · invalid_output · 模型返回的内容不是有效 JSON

### 2026-12-14 16:18:46 · createStoryboard · invalid_output · scene_1

- 第 1 轮 · invalid_output · 镜头 1 动作 1 的 action、speaker、line 或 props 与上游不一致

### 2026-12-14 16:18:46 · createStoryboard · invalid_output · scene_1

- 第 1 轮 · invalid_output · 镜头 1 动作 1 的 action、speaker、line 或 props 与上游不一致

### 2026-12-14 16:18:46 · createStoryboard · invalid_output · scene_1

- 第 1 轮 · invalid_output · 镜头 1: shot_spec.shot.action_sequence 所有动作的最大结束时间必须等于 duration_seconds；上游共有 3 个动作，输出对应 2 个

### 2026-12-14 16:18:46 · createStoryboard · invalid_input · scene_1

- 调用结果 · 动作 1 与上一条动作时间重叠（1  2）；动作必须严格串行不重叠

### 2026-12-14 16:18:46 · createStoryboard · invalid_output · scene_1

- 第 1 轮 · invalid_output · 镜头 1: shot_spec.shot.action_sequence[1].start_seconds 动作必须严格串行且不可重叠（start_seconds 不能小于上一条的 end_seconds）

### 2026-12-14 16:18:46 · createStoryboard · invalid_output · scene_1

- 第 1 轮 · invalid_output · 镜头 1: shot_spec.shot.action_sequence[1].start_seconds 动作必须严格串行且不可重叠（start_seconds 不能小于上一条的 end_seconds）

### 2026-12-14 16:18:46 · createStoryboard · failed · scene_1

- 第 1 轮 · failed · 模型调用失败：模拟故障

### 2026-12-14 16:18:46 · createStoryboard · ready · scene_1

- 第 1 轮 · invalid_output · 镜头 1 动作 1 的 action、speaker、line 或 props 与上游不一致

### 2026-12-14 16:18:46 · createStoryboard · invalid_output · scene_1

- 第 1 轮 · invalid_output · 模型返回的内容不是有效 JSON
- 第 2 轮 · invalid_output · 模型返回的内容不是有效 JSON
- 第 3 轮 · invalid_output · 模型返回的内容不是有效 JSON

### 2026-12-14 16:18:46 · createStoryboard · needs_input · scene_1

- 第 1 轮 · needs_input · 补充布局

### 2026-12-14 16:18:46 · createStoryboard · invalid_input · scene_1

- 调用结果 · maxAttempts 必须是 1 到 3 的整数

### 2026-12-14 16:18:46 · createStoryboard · invalid_input · scene_1

- 调用结果 · 动作 0 的角色必须只包含非空 id 和字符串 appearance

### 2026-12-14 16:18:46 · createStoryboard · invalid_input · scene_1

- 调用结果 · 动作 0 的角色必须只包含非空 id 和字符串 appearance

### 2026-12-14 16:18:46 · createStoryboard · invalid_input · scene_1

- 调用结果 · 动作 0 的角色必须只包含非空 id 和字符串 appearance

### 2026-12-14 16:18:46 · createStoryboard · invalid_input · scene_1

- 调用结果 · 动作 0 的角色必须只包含非空 id 和字符串 appearance

### 2026-12-14 16:18:46 · createStoryboard · invalid_input · scene_1

- 调用结果 · 动作 0 的角色必须只包含非空 id 和字符串 appearance

### 2026-12-14 16:18:46 · createStoryboard · invalid_input · scene_1

- 调用结果 · 角色 boy_brown 在不同动作中的 appearance 不一致

### 2026-12-14 16:18:46 · createStoryboard · invalid_input · scene_1

- 调用结果 · 动作 0 中角色 ID 重复：boy_brown

### 2026-12-14 16:18:46 · createStoryboard · invalid_output · scene_1

- 第 1 轮 · invalid_output · 镜头 1 角色 boy_brown 的 appearance 与上游不一致

### 2026-12-14 16:18:46 · createStoryboard · invalid_output · scene_1

- 第 1 轮 · invalid_output · 镜头 1：first_frame.characters[0].id 不在当前镜头的角色表中；镜头 1 包含上游未提供的角色 unknown

### 2026-12-14 16:18:46 · createStoryboard · invalid_output · scene_1

- 第 1 轮 · invalid_output · 镜头 1 包含上游未提供的角色 extra

### 2026-12-14 16:18:46 · createStoryboard · needs_input · scene_1

- 第 1 轮 · needs_input · 请补充 boy_brown 外观

### 2026-12-14 16:18:46 · createStoryboard · invalid_output · scene_1

- 第 1 轮 · invalid_output · 镜头 1 角色 boy_brown 的 appearance 与上游不一致

### 2026-12-14 16:18:46 · createStoryboard · invalid_output · scene_001

- 第 1 轮 · invalid_output · 镜头 1 的总时长超过输入的最大时长 5 秒

### 2026-12-14 16:18:46 · createStoryboard · invalid_input · scene_1

- 调用结果 · 最短镜头时长不能大于最长镜头时长

### 2026-12-14 16:18:46 · createStoryboard · invalid_output · scene_1

- 第 1 轮 · invalid_output · 镜头 1 缺少分组理由 grouping_reason

### 2026-12-14 16:18:46 · createStoryboard · invalid_output · scene_1

- 第 1 轮 · invalid_output · 镜头 2 的总时长超过输入的最大时长 15 秒

### 2026-12-14 16:18:46 · createStoryboard · invalid_output · scene_1

- 第 1 轮 · invalid_output · 镜头 1 不是本场最后一个镜头，transition_to_next 不能为 scene_end

### 2026-12-14 16:18:46 · createStoryboard · invalid_output · scene_1

- 第 1 轮 · invalid_output · 镜头 1 标记了 continuous，但与下一镜切换了参考视角 reference_view_id（track-stands → track-infield），切换机位视角应标 cut 以避免融帧畸变

### 2026-12-14 16:18:46 · createStoryboard · invalid_output · scene_1

- 第 1 轮 · invalid_output · 镜头 2 的 shot_id 重复：s1_sh01

### 2026-12-14 16:18:46 · createStoryboard · invalid_output · scene_1

- 第 1 轮 · invalid_output · 镜头 2 动作 1：动作遗漏、重复或顺序发生变化，预期索引 2；镜头 2 动作 1 的 action、speaker、line 或 props 与上游不一致

### 2026-12-14 16:18:46 · createStoryboard · invalid_output · scene_1

- 第 1 轮 · invalid_output · 镜头 1：opening_camera.position 需要数值 x / y / z（米）

### 2026-12-14 16:18:46 · createStoryboard · invalid_output · scene_1

- 第 1 轮 · invalid_output · 镜头 1：shot_size「全景」与 fov_deg 18 不匹配（应约 62）

### 2026-12-14 16:18:46 · createStoryboard · invalid_output · scene_1

- 第 1 轮 · invalid_output · 镜头 1 的 camera_change 不受支持：drone_orbit

### 2026-12-14 16:18:46 · createStoryboard · invalid_output · scene_1

- 第 1 轮 · invalid_output · 镜头 1 到镜头 2 标记了 continuous，但下一镜 camera_change 为 new_setup：连续衔接不能切到新机位，应改为 cut 或调整下一镜机位

### 2026-12-14 16:18:46 · createStoryboard · invalid_output · scene_1

- 第 1 轮 · invalid_output · 镜头 2 到镜头 3 标记了 continuous，但下一镜 camera_change 为 new_setup：连续衔接不能切到新机位，应改为 cut 或调整下一镜机位

### 2026-12-14 16:18:46 · createStoryboard · ready · scene_1

- 第 1 轮 · invalid_output · 镜头 2 到镜头 3 标记了 continuous，但下一镜 camera_change 为 new_setup：连续衔接不能切到新机位，应改为 cut 或调整下一镜机位

### 2026-12-14 16:18:46 · createStoryboard · invalid_output · scene_1

- 第 1 轮 · invalid_output · 镜头 1: shot_spec.shot.characters[0].action_id 未约定的字段；镜头 1 shot_spec.shot.characters[0] 禁止字段 action_id
