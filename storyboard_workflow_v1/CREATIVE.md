# 在工作流里与灵稿创作

[3790 工作台](http://127.0.0.1:3790/)的新项目默认使用灵稿。左侧聊天，右侧先记录需求，起稿后显示完整大纲。每次成功提交都会按项目保存一轮。重新打开同一个项目可以接着聊。不同项目的记忆彼此隔离，[3791 独立测试页](../interaction_agent_node_v1/README.md)有自己的会话目录。

## 试用一轮

1. 新建项目，点「开始交互」，输入「我想做一条折纸书挡的广告」。先看右侧的需求整理和下一轮问题。
2. 补充「12 秒，面向大学生，全片无对白，最后才展示产品。请直接生成第一版大纲」。只想讨论时可勾选「仅讨论，不改稿」。已有文案可以选「参考材料」，逐字保留的台词选「锁定台词」并逐行填写 `说话人: 原句`。
3. 选择「修改此段」，例如只改末段字幕。点「审阅全稿」检查全篇的说法是否一致。按提示修正冲突或核对原文。进入「审阅大纲」查看时长、出镜角色、关键动作、对白和段落安排。自由画风无法唯一匹配时，在此选择制作画风。
4. 点击「确认定稿」，再到剧本节点运行。用户确认前不会提交剧本。自动生成的剧本会逐段审阅，必要时只修订偏离大纲的场次。未通过的版本不会自动交付。手工修改剧本后，旧的审阅结论不再适用。
5. 继续讨论可以保留定稿。修改大纲会撤销之前的确认，旧剧本保留在历史中。确认新稿后，工作流按实际交付内容判断能否复用旧成果。恢复旧稿会建立新的项目轮次，记忆从所选版本继续。

## 从用户要求到镜头

在「审阅大纲」展开「用户要求」，可查看原话、来源轮次和对应的段落或字段。没有对应项时点「核对这条」，编辑输入框里的意见并发送。明确标记为必须落实的要求缺失或冲突时，先修订再确认。讨论、假设和未采纳的方案不会改动批准稿。

可以直接在创作需求中写「竖屏 9:16、全片静音、第三段翻面后才露出月牙」。大纲使用 `brief.aspect_ratio`、`brief.audio_mode`、`story_beats[].purpose` 和可指定段落与对象的 `constraints`。无对白可以保留旁白和环境声。详见[字段、提示词和验收样例](../docs/outline-and-node-prompts.md)。

图集缺项时可以先写剧本。拆场后到「场景图集」为相应地点选择已有素材，或[导入四视图](../scene_atlas_node_v2/README.md#导入本地四视图)。导入仅保存到本机。正式交付仍须逐镜审核。

## 工作流 HTTP 接口

下面的请求按顺序提交到本机工作台，使用 JSON。首个请求返回的 `session_id` 供后续调用。轮次和版本从本次响应读取，不要假定每轮都修改了大纲。

| 操作 | 路径 | 请求体或参数 |
| --- | --- | --- |
| 建项目 | `POST /api/projects` | `{"name":"纸书挡"}` |
| 首轮 | `POST /api/session/start` | `{"session_id":"…","turn_number":1,"turn_input":{"user_text":"想拍一条纸书挡广告","base_turn":0,"base_revision":0}}` |
| 续轮 | `POST /api/session/turn` | 使用下方结构，传入下一轮的内容 |
| 恢复 | `GET /api/session/state` | 查询参数 `session_id`，读取 `session`、`pending_outline`、`script_pending` 和 `script_stage` |
| 剧本 | `POST /api/node/script` | `{"session_id":"…","turn_number":4,"request_id":"script-1"}`，此例假设第 4 轮已确认 |
| 查任务 | `GET /api/node/status` | 查询参数 `session_id` 和剧本任务返回的 `job_id` |

```js
// session 来自最近一次响应。通过 /api/session/turn 提交这一对象。
const body = {
  session_id: session.session_id,
  turn_number: session.turn_count + 1,
  turn_input: {
    base_turn: session.turn_count,
    base_revision: session.node_state.revision,
    user_text: '12 秒，无对白。请生成第一版大纲。'
  }
}
```

- `turn_input` 可附加 `sources: [{kind: 'reference', name: '产品资料', text: '…'}]`，锁定台词用 `kind: 'dialogue'`。指定段落用 `scope_beat` 传段落 ID，单纯讨论用 `discuss_only: true`。单独审阅用 `review: true`。
- 确认时保留两个 `base_*` 字段，将 `user_text` 替换为 `approve: true, script_settings: {}`。若 `script_preflight.needs_style` 为真，先让用户从 `script_preflight.styles` 中选择，再传 `script_settings: {style_id: 选中的键}`。导演与模型无权替用户定稿。
- `ready_to_confirm` 表示可以审阅。只在 `confirmed` 时取用 `script_input` 和 `direction_spec`。剧本请求优先使用服务端保存的批准稿。请求体中的旧版本或改写包会被拒绝。
- 中断后先读取状态。同一轮用原输入恢复。剧本任务提交后若未收到任务号，用原 `request_id` 找回已有任务。已确认失败后主动重试要换新的请求 ID。回执不明时，先核对服务商记录。遇到版本冲突时重新读取当前会话，避免覆盖别人刚保存的改动。

## 交付与兼容

[适配层](creative-outline.mjs)将对话和草稿保存在 `session.node_state`。确认时校验用户批准的版本和制作画风，按 [V3 约定](../interaction_agent_node_v1/script-handoff.mjs)生成完整剧本输入。镜头要求只汇总全局约束，局部限制留在对应段落。剧本向下游仍交付 `action_input`、`art_input` 和 `scene_input`。

| 项目目录下的文件 | 用途 |
| --- | --- |
| `01_outline_bundle.json` | 当前定稿和镜头要求，撤回定稿后失效 |
| `01_script_input.json` | 生成已发布剧本所用的输入 |
| `02_script/outline_review.json` | 段落与场次的对应关系、时间、旁白和字幕 |
| `02_script/scene_contexts.json` | V3 每场的段落目的、适用限制、动作顺序和揭示条件 |
| `02_script/fidelity_review.json` | 逐段忠实度结论和修订记录 |
| `07_final/preview-*.json`、`07_final/final-*.json` | 随预览或正式成片生成的清单，V3 的 `production_review` 包含实测时长、分段文案和偏差 |

原有课文会话沿用原节点。旧客户端可在新建项目时指定 `outline_engine: "outline_node_v2"`，原先直接用 `source_text` 启动的课文导入入口保留。不要在进行中的项目切换引擎。命令行运行 `zsh connect.sh --cli` 可直接描述创意，传入 `input.example.json` 则沿用课文流程。

终端通过 `/quit` 退出。恢复时用相同的输入文件、运行目录和 `WORKFLOW_RESUME=1`。有稿件后可用 `/review` 请求审稿。出现旧文案或审阅冲突时，按提示用 `/sync` 同步，或人工核实后用 `/ack` 保留原表达。复验命令见[运行与交接说明](HANDOFF.md#恢复与排查)。

旁白和字幕随稿件交接，成片拼接不会自动配音或压制字幕。剧本忠实度审阅通过后，视频仍须由用户逐镜审核。

## 模型和回归

在本目录执行 `npm run audit:creative` 查看八个题材的场次、图集命中、模拟镜数与时长。执行 `node --test generalization.test.mjs` 可额外验证竖屏书签片的裁剪、请求、静音拼接和字幕时间，需本机提供 `ffmpeg` 和 `ffprobe`。两者均使用临时目录，测试图集只在测试中显式指定。

工作台复用现有模型配置。也可在根目录的 `.env` 单独指定 `INTERACTION_MODEL`、`INTERACTION_API_URL`、`INTERACTION_API_KEY` 和 `SCRIPT_MODEL`。网关不支持 JSON 模式时可设置 `INTERACTION_JSON_MODE=off` 或 `SCRIPT_JSON_MODE=off`。更改环境变量后重启工作台。

在本目录执行 `node --test creative-*.test.mjs`，或执行 `npm run test:all` 跑全项目回归。测试使用临时项目和本机端口。八类[已录制的模型响应](../interaction_agent_node_v1/integration/regression/README.md)用于验证交付包、审阅结果和下游输入。首帧测试使用本地占位图。离线回放不消耗模型额度，也无法验证当前网关余额或新一轮生成质量。
