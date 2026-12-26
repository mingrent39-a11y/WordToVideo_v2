# 从多轮创作到分镜和交付

在[工作台](../storyboard_workflow_v1/CREATIVE.md)确认大纲时，先核对要求和原话，再由工作流将同一份批准稿分发给剧本、动作、美术、图集和分镜。可直接查看[12 秒无人物书签片](outline-example-bookmark.json)，文件采用 `session.node_state.draft` 的结构，不包含会话历史或审批记录。

## 一、保存大纲与用户原话

一段表示一个创作意图，可以拆成多场、多镜。段落以数组顺序为准，调整顺序保留原 ID。角色、地点、道具和限制同样采用稳定 ID。

| 存放位置 | 字段 | 含义 |
| --- | --- | --- |
| 会话 | `messages`、`sources`、`preferences`、`proposals`、`decisions` | 原话、原文、偏好和选择记录，留在交互层 |
| 会话 | `turn_number`、`revision`、`approved_revision`、`versions` | 讨论增加轮次，改稿产生新版本并撤销旧确认 |
| `draft.brief` | `theme`、`goal`、`audience`、`format`、`tone`、`language` | 题材、想让观众看懂什么、受众、形式、语气和语言 |
| `draft.brief` | `target_duration_sec`、`dialogue_mode`、`dialogue_count`、`max_narration_hanzi`、`max_subtitle_hanzi` | 秒数、对白策略、行数和文案字数限制 |
| `draft.brief` | `aspect_ratio`、`audio_mode` | 支持 `16:9`、`9:16`、`1:1`，声音为 `auto` 或 `silent`。省略时沿用项目配置与旧稿中明确的全片静音限制 |
| `draft.outline` | `title`、`logline`、`visual_style`、`camera_feel` | 标题、梗概、画风原文和镜头感觉。确认时单独选择制作画风 ID |
| `outline.story_beats[]` | `id`、`summary`、`purpose`、`duration_sec`、`entity_ids` | 每段至少有 ID 和内容。可补充段落目的、时长和关联对象 |
| 同上 | `line_ids`、`dialogue_slots`、`narration`、`subtitle` | 锁句引用、说话人和开口条件、独立旁白和字幕 |
| 同上 | `action_order`、`reveal_terms`、`reveal_after`、`forbidden_terms` | 需要严格校验时指定原文短语、首次揭示时机和禁用词 |
| `outline.characters[]`、`locations[]`、`props[]` | `id`、`name`、`description`、`visibility` | 出镜与仅提及分开。允许零角色、产品和物件主导 |
| `outline.constraints[]` | `id`、`text`、`beat_id`、`entity_ids`、`kind`、`required_text` | 省略 `beat_id` 表示全片。可限制段落或对象。逐字要求的原文也要出现在对应内容字段 |
| `draft.locked_dialogue[]` | `id`、`speaker`、`text`、`source_id`、`line` | 逐句保留出处。相同句子说两遍也有两个 ID |
| `outline.open_questions[]`、`suggestions[]` | 待确认与备选 | 未采纳的建议不会传给制作节点 |

限制类别 `kind` 支持 `visibility`、`order`、`text`、`audio`、`timing`、`style`、`continuity`、`content`。新增字段均为可选。交互侧的[草稿校验](../interaction_agent_node_v1/contracts.mjs)与[剧本 V3](../script_node_v2/creative-input.mjs)使用[相同枚举](../shared/creative-fields.mjs)。[转换器](../script_node_v2/outline-import.mjs)将创作意图、时间、对白和制作设置分别交给 `creative_brief`、`timing`、`dialogue_policy` 和 `production_settings`。历史课文项目继续走原协议。

### 定稿前的要求核对

[核对逻辑](../interaction_agent_node_v1/requirements.mjs)只接受用户消息里能找到的原话。交互节点通过 `notes` 标记本轮的 `must` 或 `prefer`，通过 `requirement_links` 指向历史要求和本次修改后的字段。`session.node_state.requirement_checks` 保存当前记录，`versions[].requirement_checks` 保存每版对应的生效记录。继续讨论不会改写已批准版本。

修伞样例的第一轮说了“也不要照片”，核对记录的主要字段如下。

```json
{
  "id": "r1_9034d02f83",
  "source_turn": 1,
  "quote": "也不要照片",
  "strength": "must",
  "status": "mapped",
  "targets": ["outline.constraints[r1_9034d02f83]"]
}
```

- 审稿页可查看原话、来源轮次和对应字段。`mapped` 表示存在符合范围的引用，语义仍可人工核对。被引用字段变更后，旧的显式对应关系需要重新核验。
- `unmapped` 表示未落实，`conflict` 表示冲突，`superseded` 保留改口或撤销的历史。明确的必须项、可判定的时长冲突和已补入的禁令丢失时会阻止确认。低置信度的历史禁令提示复核。
- 只有在起稿或非局部改稿时，程序才尝试把遗漏的简短、明确、无范围歧义的禁令作为可见限制补回。假设、局部要求和风格偏好不自动扩大全片范围。点「核对这条」可编辑意见后提交。
- 原话和聊天记录留在会话中。下游只接收批准稿及其派生字段。模型对原话的提取和语义理解存在误差，审批时应检查关键限制。

## 二、按场分发

1. [确认交付](../interaction_agent_node_v1/script-handoff.mjs)校验版本、画风和制作设置，生成 `script_input` 和全局镜头要求。预检地点和制作画风，缺素材时允许先制作剧本。
2. [剧本审阅](../script_node_v2/creative-review.mjs)给出 `outline_review.beats[].scene_ids`。工作流用它建立 `scene_bindings`，维持原有 `action_input`、`art_input` 和 `scene_input` 三份交付包的结构。
3. [场次上下文](../storyboard_workflow_v1/scene-context.mjs)合并全片与本段要求，输出 `02_script/scene_contexts.json`。同段多场时，关键动作和揭示按实际场次分派。字幕、旁白单独保留在段落上。动作副本清除可识别的旧版内嵌文案，剧本母版保持原文。
4. [动作与分镜校验](../shared/scene-guards.mjs)检查明确的字面禁令、顺序和首帧能否提前出现结果。首帧和视频请求只采用对应镜头的限制。改稿、恢复与局部重跑会检查这些输入和相邻镜头依赖。
5. [手改剧本](../storyboard_workflow_v1/state/scripts.mjs)保留有效关联，重新检查锁句、动作、揭示及段落要求，清除旧的自动忠实度结论。增删场次导致关联失效时只保留全片要求，提示重新从大纲分场，避免按场号猜测。

例如书签片第二段只收到全片 `k1`、`k2` 和本段 `k4`。先合书，再重新打开。第三段翻面前首帧仍要隐藏银色月牙。修改已有末段字幕的文案不会把文字发给首帧模型。

## 三、各节点的实际改动

| 节点 | 处理内容 |
| --- | --- |
| [灵稿](../interaction_agent_node_v1/prompts/system.txt) | 核对原话、改口、局部范围和制作设置，区分讨论与起稿 |
| [剧本创作](../script_node_v2/prompts/creative.txt)、[忠实度审阅](../script_node_v2/prompts/fidelity.txt)、[修订](../script_node_v2/prompts/repair-creative.txt) | 以段落目的和可见事实为依据，复核后只修订偏差场次 |
| [动作](../action_sequence_node_v3/prompts/system.txt) | 按状态、操作、信息和对白拆解。产品演示、科普和环境变化允许全程无人 |
| [分镜三阶段](../storyboard_node_v2/skills.mjs)和[单次模式](../storyboard_node_v2/prompts/system.txt) | [切镜](../storyboard-skills/shot-planning/SKILL.md)决定何时可见，[首帧](../storyboard-skills/first-frame-prompt/SKILL.md)限定第 0 秒，[视频表演](../storyboard-skills/seedance-prompt/SKILL.md)描述变化过程 |
| [美术](../art_asset_node_v1/prompts/plan_assets.txt)与[首帧生成](../keyframe_node_v1/system_prompt.json) | 保留道具朝向和状态。区分无人物但有物件与纯空镜 |
| [架设机位](../camera_setup_node_v2/prompts/system.txt) | 裁剪、手工框、视觉复核和生成尺寸使用目标画幅 |
| [场景图集](../scene_atlas_node_v2/node.mjs) | 通过程序精确匹配地点和画风。无法命中时列出原因和可选项，可[导入四视图](../scene_atlas_node_v2/README.md#导入本地四视图) |
| [手动生成场景图](../scene_image_node_v1/prompts/system.txt) | 根据单个出镜地点设计固定地标、活动区和光源。[生图提示词](../scene_image_node_v1/prompt.mjs)固定四宫格朝向，拆分为四张空景，预览采用后由图集交付 |
| [视频计划](../storyboard_workflow_v1/production-review.mjs)与[交付](../storyboard_workflow_v1/final-video.mjs) | 统一预览、提交和恢复参数，检查手动覆盖、画幅、计划与实际时长。静音时关闭生成音频，输出前移除多余音轨 |
| [导演调度](../storyboard_workflow_v1/director-decision.mjs)与旧课文流程 | 沿用现有用户确认、调度与审核机制 |

`dialogue_mode: "none"` 仍可保留环境声和旁白。`audio_mode: "silent"` 禁止对白、旁白和成片音轨。取消静音时需同步清理相应全片限制。

`production_review` 分别按视频请求和实际片段计算段落时间。镜头不全或场次顺序失效时不编造字幕时间。预览和正式交付清单在 `07_final/`。字幕与旁白仅交付文案和排期，未自动配音或压制字幕。图案、反射、额外人物、手势和构图需要逐镜检查。

## 四、离线验收

在仓库根目录运行下列命令。工作流需已安装项目依赖。媒体测试需 `ffmpeg` 和 `ffprobe` 在 PATH 中。

```sh
npm --prefix interaction_agent_node_v1 run test:integration
npm --prefix scene_atlas_node_v2 test
node --test scene_image_node_v1/test.mjs storyboard_workflow_v1/scene-images.test.mjs
npm --prefix storyboard_workflow_v1 run audit:creative
node --test storyboard_workflow_v1/generalization.test.mjs
npm --prefix storyboard_workflow_v1 run test:all
```

[八题材回放](../storyboard_workflow_v1/generalization-audit.mjs)使用录制的交互、剧本与审阅响应，动作和三阶段分镜使用确定性的模拟响应。下表是本次离线结果。八个剧本在本次内置库中均有地点需要补选。测试显式指定临时使用的图集，真实项目由用户选定。增加本地素材后命中情况可以变化。

| 样例 | 段落 | 场次 | 模拟镜数 | 目标秒数 | 计划秒数 |
| --- | ---: | ---: | ---: | ---: | ---: |
| 修伞悬疑 | 4 | 4 | 4 | 40 | 40 |
| 英语课堂 | 4 | 4 | 4 | 24 | 24 |
| 产品广告 | 3 | 3 | 3 | 12 | 12 |
| 影子科普 | 4 | 4 | 4 | 32 | 32 |
| 中文喜剧 | 3 | 3 | 3 | 30 | 30 |
| 古装多地点 | 6 | 9 | 21 | 240 | 240 |
| 双语故事 | 3 | 11 | 11 | 36 | 49 |
| 展馆微纪录 | 4 | 4 | 4 | 自由 | 29 |

合计 31 段、42 场、54 个模拟镜头。双语故事的计划超过目标 13 秒，工作流会提示复核。计划时长由测试拆镜和每镜时长范围共同决定，不能据此预测线上模型表现。

另有[竖屏书签集成测试](../storyboard_workflow_v1/generalization.test.mjs)。测试采用内置图书馆四视图，实际裁剪并组装请求，用占位首帧和本地测试视频验证拼接。三段各 4 秒，中段额外带有 5 秒音轨。输出实测 12 秒、无音轨，最后一段字幕排期为第 8 至 12 秒。所有测试在临时目录中运行，不发送生成请求。
