# 灵稿 · 独立交互 Agent

从一句想法、参考材料或锁定台词开始。可以多轮构思、比较方案、局部改稿、恢复旧版和审稿。确认大纲后，可以直接下载包含完整段落的 V3 剧本输入包。独立网页不启动工作流或下游生成。

## 从网页开始

需要 Node.js 22.16+。在项目根目录运行以下命令，无需为独立网页安装额外依赖。

```sh
npm run web --prefix interaction_agent_node_v1
```

打开 [灵稿](http://127.0.0.1:3791/)。网页只绑定本机回环地址。按 Ctrl+C 可停止服务。另开测试环境可用以下命令，会话保存在新的临时目录中。

```sh
npm run web --prefix interaction_agent_node_v1 -- --port 3793 --isolated
```

1. 左侧输入创作需求。Enter 发送，Shift + Enter 换行。新项目默认先沟通，右侧「创作需求」会跟着对话更新。「打开示例」包含创意短片和课堂改编，两者均可离线加载。
2. 在「添加材料」里选择参考材料或锁定台词。参考文本可改编。逐字台词须每行写成 `Mia: Is that my pencil?`。在右侧「管理台词」中修订或解锁。调整行数、顺序或说话人会清除这份材料原有的段落绑定，需重新安排。
3. 第一次起稿后，右侧切到「实时大纲」，显示已保存的段落、时间、字幕、旁白和台词。点铅笔限定一段，或在对话里说“只改第一段和第三段，其他不动”。「版本历史」支持只恢复一段或整稿。旧版引用不同的锁定原文时会拦截恢复。
4. 「历史对话」可重新打开已有项目。「项目记忆」区分当前稿件、带引文的有效偏好和历次选择。输入关键词、“第二轮”或“第 2 轮”就能在本机查找原话，点结果回到那一轮。移除偏好保留历史对话和当前大纲。需要取消大纲中的硬性限制时，请同时说明要改哪条限制。
5. 「审稿」单独调用一次文本模型，保留原稿并给出原文依据和修改建议。两处原文支持的冲突需要处理、重审或由作者明确选择保留。未找到对应原文的建议会被忽略。程序计算的时长、台词与文案冲突仍需解决。
6. 「检查交付」或「确认大纲」会先打开 V3 预检。核对语言、角色权限、段落、台词与时长。需要选择制作画风时先选好，再点「确认大纲并准备 V3」。只有已确认且通过检查的版本可下载 `script_input.json`。
7. 起稿后，「导出」可下载已有版本的 Markdown 和 JSON。已确认且校验通过的版本还可下载 V3 剧本输入。窄屏通过「创作对话」和「创作需求」或「实时大纲」切换两栏。

## 怎样接着聊

新建对话时，先说一句想法就可以。比如「我想给六年级学生讲负荆请罪」。Agent 会先和你讨论切入点，围绕一个重要选择追问，并说明答案会怎样影响作品。右侧同步记录主题、受众、时长、已选方向和限制。选方向、补充材料或回答时长只会推进沟通。快捷回答和起稿按钮只预填对话框，发送前仍可编辑。

- 想先聊清楚时，按提示继续补充。信息足够或明确委托发挥后，Agent 会展示摘要，询问「按这些要求生成第一版大纲吗？」。此时单独回复「可以」就能起稿。也可以改要求、说「先不了」或点「再聊聊方向」。上一次起稿邀请不会跨过新问题继续生效。
- 想立刻看稿时，任何一轮都可以说「直接生成大纲」或「先写一版」，第一句也可以带上创作要求。选择方向、说「其他你定」或单独跳过一个问题都不会自动写稿。信息充足时无需凑够固定轮数。
- 「仅讨论」开启期间禁止模型改稿或起稿，优先于直接生成请求。在同一标签页刷新会保留这个开关。要起草或修改时先关闭它。
- 现有大纲保留原来的修改和恢复方式。确认起稿只会开始创作。确认成稿才会准备剧本输入，下载与实际剧本生成互相独立。

- 广告优先确认产品与真实卖点。涉及产品性能、真实素材时不提供猜测性的快捷回答。
- 科普会区分「给孩子看」和已明确的年龄。可以只回复「8 岁」。已有多段大纲时，时长建议会参考现有篇幅。
- 有多种创意时会提示选择或融合方案。台词、时长或审稿出现冲突时，先提示定稿前需解决的问题。回顾、恢复或只改指定段落时不会附加无关问题。

## 模型与数据

独立网页和 CLI 读取父目录 `.env` 及进程环境。优先使用 `INTERACTION_API_URL`、`INTERACTION_API_KEY`、`INTERACTION_MODEL`，也支持项目已有的 `WORKFLOW_API_URL`、`WORKFLOW_API_KEY`、`WORKFLOW_MODEL`。URL 须为完整 HTTPS Chat Completions 地址。换地址时需要配置与该地址匹配的密钥。浏览器只能看到模型名。

自然语言对话和审稿可能计费。当前请求、有效稿件、相关对话和材料摘录会发送给所配置的模型。普通对话最多三次请求，包括最多两次只读工具查询，或在剩余预算中纠正一次不合规输出。新产生的时长或字数冲突在有剩余预算时可尝试一次受限校对。校对只能调整本轮相关字段，修改上限、增加字幕行数或越界修改会被拒绝，保留初稿及检查结果。已有大纲经自然语言修改后，规则检查通过且还有调用额度时，自动用一次请求审阅全稿和变动段落的前文。超出额度、审阅服务失败会明确提示，可手动重审。默认要求网关返回 JSON 对象，服务不支持时可配置 `INTERACTION_JSON_MODE=off`。网络错误不会自动重试。基础检查、交付检查、版本管理、台词管理和导出均在本地完成。

网页会话位于 `runs/web/<会话 ID>/session.json`，CLI 默认使用 `runs/default`。会话含完整聊天、材料、草稿和版本历史，保存在本机且不纳入 Git。项目记忆仅在当前会话内有效。模型默认可见最近 8 轮、最多 4 条早期匹配记录、开场要求、当前大纲、近期偏好与决策。可进一步查询旧轮次、旧稿和分段材料。长文本有截取，不保证任意细节都能召回。

## 命令行

```sh
npm run demo --prefix interaction_agent_node_v1
node interaction_agent_node_v1/cli.mjs --help
node interaction_agent_node_v1/cli.mjs --live --session interaction_agent_node_v1/runs/lamp
```

`--live` 启用配置的模型。已有会话可以不带 `--live` 进行离线管理。`--message` 接收单条命令，`--input` 接收一轮结构化 JSON。文件路径相对于启动命令时的目录。

| 命令 | 用途 |
| --- | --- |
| `/source 文件`、`/lock 文件` | 导入参考材料或锁定台词 |
| `/lines`、`/revise s1 文件`、`/unlock s1` | 查看、修订或解锁台词材料 |
| `/options`、`/chat`、`/memory`、`/forget 主题` | 查看候选、历史、有效偏好或删除偏好 |
| `/guide` | 在本机查看当前建议和下一步 |
| `/discuss 问题`、`/edit b2 要求` | 只讨论或限定段落 |
| `/history`、`/show 2`、`/restore 2 b1` | 查看或按稳定 ID 恢复历史段落 |
| `/review`、`/ack 审稿轮次` | 只读审稿，或在人工核对后保留表达 |
| `/approve [画风ID]`、`/export [目录]` | 传画风 ID 时要求 V3 预检通过。单独确认或导出创作稿，已就绪时同时保存 `script_input.json` |
| `/sync-copy` | 确认将标题、梗概里能唯一对应的旧文案换成新文案，生成新版本 |
| `/check [画风ID]`、`/script v2 [画风ID]` | 预检 V3 输入，或按当前大纲版本导出剧本包。`v2` 指第 2 版大纲 |
| `/help`、`/quit` | 查看帮助或退出 |

例如，当前大纲版本为 v2 时，先用 `/check watercolor_picture_book` 试选水彩绘本。确认后用 `/script v2 watercolor_picture_book` 保存这次选择并导出。画风已确定时，直接运行 `/script v2`。

## 作为节点调用

[对话接口](node.mjs) 和 [提示词协议](prompts/system.txt) 使用稳定 ID。`runTurn` 在副本上校验一轮，不改写调用者的原会话。业务代码保存返回的 `session`。可使用 [storage.mjs](storage.mjs) 的 `saveSession(root,session)` 与 `loadSession(root)` 实现逐轮原子存储。并发调用须提交 `base_turn`、`base_revision`。`turn_number` 每次操作增加，`revision` 仅在草稿内容变化时增加。

```js
import {createSession, runTurn, inspectScriptHandoff} from './node.mjs';
import {createModel} from './gateway.mjs';

const model = createModel();
const first = await runTurn(createSession(), '先给三种关于道别的无对白短片构思。', model);
const next = await runTurn(first.session, {
  base_turn: first.session.turn_number,
  base_revision: first.session.revision,
  user_text: '第二个，20秒，出一版完整大纲。'
}, model);
console.log(next.phase, next.reply, next.guidance, next.changes, next.readiness);
console.log(await inspectScriptHandoff(next.session));
```

自定义模型实现 `complete({system,input})`，返回 JSON 对象或字符串。`correctInvalidOutput: true` 允许一次纠正。`reviewEdits: true` 开启改稿后自动审阅，内置真实网关默认开启两项。只读资源可通过 `runTurn` 第四参数的 `resources` 注入。测试可使用 [离线模型](demo.mjs)。

`runTurn`、`runWorkflowTurn` 和网页会话返回的 `phase` 有三种取值。通过 `conversationPhase(session)` 可从会话恢复。沟通阶段与 `readiness.stage` 分开，锁定台词带来的版本号也不会被当作已有大纲。

| phase | 含义 | 下一步 |
| --- | --- | --- |
| `exploring` | 沟通需求 | 可继续补充、比较、选择方向或明确要求起稿 |
| `confirming` | 等待起稿确认 | 展示 `guidance.summary` 和 `guidance.question`，保留会话中的 `draft_invitation` |
| `drafted` | 已有大纲 | 继续讨论、局部修改、恢复和审稿 |

本轮写稿权限在调用模型前确定。模型收到的 `input.creation_mode` 为 `clarify`、`compose` 或 `revise`。沟通期自动传入 `discuss_only: true`，拦截提前写稿的修改。明确起稿时第一版必须同时含有梗概和内容段落。当前请求中的指令由本地规则识别。歧义表达可能需要改说「直接生成大纲」。

`reply` 是面向用户的主答复。`guidance` 可为空，包含本轮建议、`known` 和最多三项 `missing`。展示时可用 `question`、`why` 和 `options`，用 `known[].source` 区分用户原话、稿件、选用的方向和材料。纯文本界面调用 `guidedReply(reply,guidance)`，重开项目用 `inspectGuidance(session)`。模型可以在同一答复里附带 `follow_up`。节点核对已知信息和待处理项，保存实际展示的提问，后续从 `input.guidance.previous` 读取。引导本身不增加模型请求。判断是否能确认仍用 `readiness.can_approve`，引导不会写进大纲导出和制作输入。

`patch` 手动编辑只对节点与 CLI 开放。集合字段接受 `upsert`、`remove`、`order`，省略的字段保留。单段可以包含正整数 `duration_sec`、`subtitle`、`narration`、`entity_ids` 和 `line_ids`。`brief.max_subtitle_hanzi` 按行计汉字，`brief.max_narration_hanzi` 按全文计汉字，0 表示禁止。逐字文案使用 `constraints[].required_text` 和 `beat_id`。

## 将已确认的大纲交给剧本 Agent

[交付实现](script-handoff.mjs) 直接使用[剧本入口](../script_node_v2/input.mjs)的 `prepareScriptInput` 和 [V3 协议](../script_node_v2/schemas/creative_script_input.schema.json)。确认、预检、导出都只在本地处理，没有剧本模型调用。生成的 [script_input.json 示例](examples/clock/script_input.json) 可以直接作为剧本入口的第一个参数。

| 操作 | 结果 |
| --- | --- |
| 确认当前稿 | 点击「确认大纲」、输入「确认大纲」或「确认定稿」，也可提交 `{approve:true}`。有效版本的 `runTurn` 结果包含 `script_handoff` 检查结果。校验通过时同一轮附带顶层 `script_input`。 |
| 预检 | `inspectScriptHandoff(session, settings)` 查看可用画风、段落、时长、对白方式和阻塞原因。未确认的版本无法生成正式包。 |
| 补选画风 | 自由画风或未填写画风时，确认仍然有效。选择一项现有制作画风并保存。原画风全文保留在 `creative_brief.visual_style`。仅修改标题或段落可沿用制作选择，改动画风描述后重新匹配。 |
| 恢复或下载 | `buildScriptInput(session)` 从已确认版本重新生成输入。继续讨论不会重复交付。任何改稿、恢复导致的版本变化或审稿撤销批准都会使旧包失效，必须重新确认。 |
| 单独部署 | 无法加载剧本 V3 入口时仍能创作、确认和导出 Markdown、JSON 大纲，交付检查会提示缺失的协议。 |

```js
import {runTurn, buildScriptInput} from './node.mjs';

// 当用户明确确认时才提交这一轮。
const approved = await runTurn(session, {
  approve: true, base_turn: session.turn_number, base_revision: session.revision
});
if (approved.script_input) {
  console.log(approved.script_input.story_beats);
} else {
  console.log(approved.script_handoff.issues, approved.script_handoff.styles);
}

// 如需补选，selectedStyleId 来自用户的选择。
async function selectStyle(s, selectedStyleId) {
  return runTurn(s, {
    base_turn: s.turn_number, base_revision: s.revision,
    script_handoff: {revision: s.revision, settings: {style_id: selectedStyleId}}
  });
}

// 重开一个条件齐备的已确认会话，可直接调用 await buildScriptInput(s)。
```

网页用 `POST /api/sessions/:id/script-handoff` 预检，请求包含 `base_turn`、`base_revision` 和可选的 `settings`。预检不会保存画风。通过会话的 `/turn` 确认或保存制作画风后，可从 `GET /api/sessions/:id/script_input.json` 下载。界面附带大纲版本 `revision` 和交付轮次 `turn`。稿件或制作选择已更新时，旧链接返回 409。

### 确认前检查

- 在有大纲且尚未确认时，`runTurn` 返回 `script_preflight`。其中 `preflight_ok` 表示当前设置已满足 V3 的要求，`approved` 表示作者确认，`ready` 表示具备交付条件。未确认时 `ready` 始终为假，预览不附正式包。仅能推断自由描述时，预览会标注 `needs_style`，不会擅自选一个画风。
- 需要原子确认并准备 V3 时，在 `approve:true` 同一轮附加 `script_settings:{}`，或传 `script_settings:{style_id:'flat_vector'}`。预检失败时不改变会话。原先的纯文本确认和单独 `approve:true` 仍可只确认创作稿，缺少制作设置或接收端时没有剧本包。
- 规则检查覆盖历史版本替换后残留的标语、旧动作短语、部分连续重复动作，以及删去动作后仍沿用其结果的情况。检查按已知动作和字面匹配，不能穷尽同义表达和因果。同步标题或梗概需作者确认 `{sync_copies:session.revision}`，不允许顺带改动其他段落。改动后的版本需重新确认。模型审阅只能提出有引文的建议或冲突，不能替作者定稿。
- `brief.dialogue_count` 为包括锁定原句在内的对白总行数。逐段可给 `dialogue_slots` 规定发言者、指定原文、语言及先决动作，`[]` 要求整段无对白。`action_order` 用简短、不可替代的动作原文，`reveal_terms` 指首次揭示词，`reveal_after` 指先决动作，`forbidden_terms` 指本段禁用词。现有 V3 大纲均可省略新增字段。具体约束见 [剧本节点说明](../script_node_v2/README.md#v3-创作协议)。

### 包内保留的内容

- `logline` 只放原始梗概，最多 150 个字符。完整有序段落放在 `story_beats`，保留每段 ID、正文、秒数、关联实体、台词绑定、旁白和字幕。兼容早期写在段落文字里的明确时长、字幕、旁白，原文不删改。
- `creative_brief` 保留创作需求、画风与镜头偏好。`constraints` 保留逐字文案及段落归属。人物、地点、道具保留完整描述。无人物作品可直接交付，未指定的地点可由编剧补足。此阶段不检查图集覆盖。
- `locked_dialogue` 沿用源台词 ID 和原文，原说话人须唯一对应出镜角色。未指定对白模式时，有原句只保留原句，无原句按无对白处理。允许新增对白时使用中文、英文或中英双语。`timing` 传递精确目标秒数，未指定目标时允许灵活估时。指定的段落秒数仍有效。
- 对话、上传材料全文、偏好记录、审稿记录、会话标识和版本历史留在本地。旁白和字幕由剧本节点保留在核对记录中，此操作不生成音视频。

在项目根目录执行以下离线验证，直接使用从独立网页导出的样例。

```sh
node script_node_v2/cli.mjs interaction_agent_node_v1/examples/clock/script_input.json --check
node script_node_v2/cli.mjs interaction_agent_node_v1/examples/clock/script_input.json --replay script_node_v2/examples/creative/clock_response.json
```

## 旧工作流兼容边界

[工作台](../storyboard_workflow_v1/CREATIVE.md)的新项目通过 [creative-outline.mjs](../storyboard_workflow_v1/creative-outline.mjs) 调用本节点，确认后将完整的 V3 输入交给剧本。独立网页和 CLI 的普通导出也采用 V3。[workflow.mjs](workflow.mjs) 和 [handoff.mjs](handoff.mjs) 保留原 V2 兼容接口，供旧调用方单独使用。只有显式 `confirm_handoff` 才会生成旧的 `workflow_input`。旧接口 `runWorkflowTurn` 仍沿用自己的状态转换。

旧接口 `inspectHandoff`、`buildDownstreamPackages`、`buildWorkflowInput` 和 CLI 的 `/workflow-check`、`/handoff` 仍执行原有的图集、英文对白及短梗概限制。历史工作流包可单独下载。测试 V3 请使用上方的 `inspectScriptHandoff`、`buildScriptInput` 或 `/script`。

## 验证

两节点独立回归的[运行方式和结果](integration/regression/README.md)包含不同题材的真实模型对照和偏差修复测试。在项目根目录运行 `node --test interaction_agent_node_v1/integration/test.mjs interaction_agent_node_v1/integration/regression/test.mjs` 可离线复核。

```sh
npm test --prefix interaction_agent_node_v1
npm run test:script --prefix interaction_agent_node_v1
npm run test:workflow --prefix interaction_agent_node_v1
```

以上命令使用模拟模型、临时网页端口和离线协议测试，不生成媒体。真实模型回归必须显式加 `--live`。可选组为 `discovery`（默认先聊、改时长、确认后起稿）、`ad`、`science`、`story`、`workflow`、`recall`、`repair`，一次一组，上限 6 次文本请求。

```sh
npm run test:live --prefix interaction_agent_node_v1 -- --live --case discovery --verbose
```

[实测记录与样例](VALIDATION.md) 说明了复现步骤、验收结果及尚需人工检查的事项。
