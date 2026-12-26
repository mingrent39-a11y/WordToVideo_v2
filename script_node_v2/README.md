# 剧本节点 V2

Node.js 22+，使用仓库内的大纲协议和 HTTPS 网关，零第三方依赖。支持独立运行。工作台 V2 的剧本编辑、影响预览和历史恢复见[工作台版本管理](../storyboard_workflow_v1/state/README.md#剧本编辑与恢复)。

## 运行

在 script_node_v2 目录执行。离线演示读取已保存的模型回答，打印母版。指定新目录时同时保存母版和三个交付包。

```sh
npm test
npm run demo
node cli.mjs ../outline_node_v2/examples/packages/script_input.json --replay examples/model_output.json ./run-001
```

真实生成需在环境中配置 SCRIPT_API_URL（HTTPS Chat Completions 完整地址）、SCRIPT_API_KEY、SCRIPT_MODEL。可选 SCRIPT_MAX_TOKENS。以下命令将 V2 输入包发往配置的服务，可能产生费用。V2 只请求一次，单次超时 120 秒，无自动重试。

```sh
node cli.mjs ../outline_node_v2/examples/packages/script_input.json --live ./run-002
```

已有输出目录不会被复用。V2 模型返回无效 JSON、输出截断、协议或原文校验失败时退出，不发布结果。旧包估时偏离整片目标时保留原文，在运行结果的 warnings 中提示，不向四份文件增加字段。

## 独立测试完整大纲

剧本节点增加 V3 创作输入，工作流继续使用原有大纲节点和 V2 包。无需启动网页、工作流或任何下游服务。以下命令在 `script_node_v2` 目录运行，默认离线。

```sh
# 不调用模型，查看从独立大纲生成的剧本输入
node cli.mjs examples/creative/outline.json --check

# 20 秒中文短片，一段拆成两场，带一条锁定对白、旁白与字幕
npm run demo:creative
node cli.mjs examples/creative/script_input.json --replay examples/creative/model_output.json ./run-creative

# 12 秒无人物产品片与 300 秒悬疑片，使用真实生成结果整理的回放文件
node cli.mjs examples/creative/product.json --replay examples/creative/product_response.json ./run-product
node cli.mjs examples/creative/clock.json --replay examples/creative/clock_response.json ./run-clock-replay
```

已配置模型时可执行 `node cli.mjs examples/creative/clock.json --live ./run-clock`，会发起编剧、审阅以及必要的修订请求，均可能计费。该样例为 300 秒、7 段、5 句锁定对白，含跨地点拆场。无人物产品片见 [product.json](examples/creative/product.json)。

| 输入 | 接收方式 |
|---|---|
| [原剧本包](../outline_node_v2/schemas/script_input.schema.json) | 原校验、原英文教学提示词、出镜调整和时长警告均沿用。 |
| [完整创作包](examples/creative/script_input.json) | 使用 [V3 协议](schemas/creative_script_input.schema.json) 与 [独立编剧提示词](prompts/creative.txt)。建议明确填写 `schema_version: 3`。不带版本号但四项扩展齐全时也能识别，残缺的新包会报错。 |
| [独立大纲文件](examples/creative/outline.json) | 可直接读取包含 `brief`、`outline`、`locked_dialogue` 的创作稿或版本 1 的 `outline.json`。也能读取同时有完整 `outline` 和旧 `script_input` 的独立导出文件。对话记录、会话记忆、建议列表和校验元数据不发送给模型。 |

独立大纲中的说话人姓名必须能唯一对应角色。沿用原句 ID 和段落引用。未指定对白模式时，有原句仅保留原句，无原句按无对白处理。原稿存在未解决问题或缺少有效短梗概时，先修正大纲。画风能匹配现有 ID 或标准名称时自动沿用。自由画风需要显式选择制作画风，例如 `node cli.mjs outline.json --check --style-id watercolor_picture_book`。原始画风说明在 `creative_brief` 保留。制作画风与场景图集的实际可用性仍由制作阶段确定，剧本节点不会去生成图集。

### V3 创作协议

原有资产结构、关系、锁定原句和导演要求继续生效。短梗概 `logline` 仍最多 150 个字符。完整内容单独传入以下字段。

| 字段 | 约定 |
|---|---|
| `creative_brief` | 主题、目标、受众、形式、语气、语言。可附标题、原始画风和镜头偏好。 |
| `story_beats` | 按数组顺序展开。每段必须有唯一 `id` 和 `summary`，可附 `duration_sec`、`entity_ids`、`line_ids`、`narration`、`subtitle`。原句须按顺序恰好分配一次。 |
| `dialogue_policy` | `mode` 取 `allowed`、`locked_only`、`none`。新增对白语言 `language` 支持 `zh-CN`、`en`、`zh-en`，锁定原句逐字保留。`allow_narration`、`allow_subtitles` 约束给定文案，可选 `max_narration_hanzi` 限制全篇旁白，`max_subtitle_hanzi` 限制每行字幕，0 表示禁用。 |
| `timing` | `exact` 需要正整数 `target_duration_sec`，同时提供旧区间时目标必须在区间内。`range` 需要顶层 `target_duration_range`。`flexible` 用于未定总时长的创作稿。指定的段落秒数始终逐段校验。 |
| `constraints` | 可选结构化要求。用 `beat_id` 限定段落，`required_text` 指定必须在实际成稿或保留的文案中出现的原文。 |

[创作模型响应](schemas/creative_model_output.schema.json) 每场带一个内部 `beat_id`。同段可有连续多场，不允许跳段、折返、跨段合并或把锁定台词移到其他段。指定出镜地点时，按段核对 `location_id`。关联人物与道具未匹配全名时提示审阅。V3 沿用给定出镜权限，无人物作品可用空演员表，未指定地点可由模型补充，成稿每场必须有地点。旧包的演员与地点要求不变。

校验后删除场次的内部标记。交付目录始终只有 `action_input.json`、`art_input.json`、`scene_input.json`。保存新版结果时，核对文件 `outline_review.json` 和 `script.json` 同级，记录每段原文、场次、起止秒数及指定旁白、字幕。旁白、字幕按原文保留在核对文件中，不作为角色对白，不自动生成配音或画面字幕。命令行未指定输出目录时只打印母版。

### V3 约束与逐段审阅

- `dialogue_policy.exact_lines` 是全片对白行数，来自创作稿的 `brief.dialogue_count`，包括原句。每段可给 `dialogue_slots`，按顺序列出 `{speaker_id, text?, language?, after_action?}`。空数组禁止该段对白，省略字段表示没有额外的逐句安排。每项对应一行，用人物全名、英文冒号和空格标记，锁定原句不重复计数。语言检查区分汉字和拉丁文字，无法判断方言、语法、纯拉丁文字是否确为英语。
- `action_order` 为同一段各场叙述中必须依次出现的动作原文，`reveal_terms` 规定首次展示的字面词，`forbidden_terms` 约束本段禁用词。`reveal_after` 和发言项的 `after_action` 必须引用本段指定动作。仅在关键位置使用这些字段。逐字约束会拒绝一些同义改写。已有 V3 输入可省略所有新增字段。
- [真实网关](gateway.mjs)对 V3 默认启用 [逐段审阅](fidelity.mjs)。先校验结构、出镜权限、对白、动作与时序，再将同一份大纲、候选剧本和已保留的旁白字幕交给审阅模型。每段须有可从该段场次检索的引文，必须改动的问题要标明场号。含糊的全局错误和结构错误会阻止交付。
- 灵稿、编剧、审阅和修订共用[人物出镜规则](../shared/creative-cast.mjs)。`on_screen` 给出全片可用人物，`mentioned_only` 禁止出镜和发言。段落 `entity_ids` 记录关联，也要核对摘要和台词指定的主体。大纲已要求的无名群体或局部只完成原定动作，不升级成其他段落的具名角色。既有大纲只读，预检会提示缺失的人物关联。
- 只允许改问题场次的正文，修改后复核整稿。程序发现的明确跨段出镜与模型反馈合并处理，未改动场次的遗留问题会带到下一轮。每场最多接受两次模型改写，全片最多四批，按实际改动场号计数。独立重复文案和对白断行等确定性修正另限两批。无偏差时通常调用两次，初稿 JSON 与审阅格式错误合用一次重试机会，不计传输重试最多十一次模型调用。
- 网关不支持 JSON 模式时设置 `SCRIPT_JSON_MODE=off`。失败时不会发布剧本，接口可从 `error.fidelity_review` 查看已有记录。成功后可保存与母版同级的 `fidelity_review.json`，不改变三个下游交付包。
- 自定义适配器可声明 `reviewFidelity:true`，或调用 `runScript(input,model,{fidelity:true})`。适配器须识别 `input.task` 为 `review_script`、`repair_script` 的请求。普通离线 `--replay`、`assemble` 和单次响应适配器只做程序校验，不会宣称完成语义审阅。独立联调示例见[两节点回归](../interaction_agent_node_v1/integration/regression/README.md)。

秒数是剧本估时，影片实际长度仍取决于制作。程序能核对引用、原句、文字与秒数，内容是否完整体现每段意图、隐含对白或出镜行为、历史与科普事实是否准确仍需人工审阅。

## 旧版剧本出镜调整

运行时加载[儿童视角与想象游戏](skills/childs-play/SKILL.md)。大纲 visibility 是初值。模型可在顶层返回 `"visibility_changes":[{"id":"oliver","visibility":"on_screen"}]`。人物、地点、道具按上游唯一 ID 双向调整，每个 ID 至多一次。省略时沿用大纲。想象与回忆里可见的人物也须登记。导演文字限制由提示词约束，程序校验 ID、枚举、原文说话人以及调整与成稿资产名单是否一致。

程序在输入副本上应用变更，再按调整后的权限审核。下文“仅提及”均指调整后的状态。原大纲不回写，runScript 返回 visibility_changes，三个交付包仍按定稿分发。不同地点的想象段落独立分场，模型输出和剧本母版每场必填 `location_id`，必须指向 `locations` 中的地点。动作包只保留正文和时长。旧文件用 `--replay` 回放时仅在地点唯一可确定时补齐 ID。

## 接口

```js
import {prepareScriptInput,runScript,saveScript} from './node.mjs';
import {createModel} from './gateway.mjs';
const scriptInput = prepareScriptInput(source); // 独立自由画风可传第二个参数 {style_id: 'flat_vector'}
const result = await runScript(scriptInput,createModel());
await saveScript(result.script,outputDirectory,result.outline_review,result.fidelity_review);
```

模型适配器实现 complete({system,input}) 并返回 JSON 文本或对象。assemble(input,raw) 可直接验证一次模型响应。buildPackages(script) 从已校验母版分发数据。[入口](input.mjs) 根据输入结构选择协议。旧包复用大纲发布时的 validateScriptInput。全剧 action_input 交给 [Action V3 入口](../action_sequence_node_v3/input.mjs)。[旧版系统提示词](prompts/system.txt) 约束教学短剧创作。执行 node schemas.mjs 导出五份原协议和三份创作协议，运行时另检场次连续编号、角色权限和原文。

| 文件 | 内容 |
|---|---|
| [模型响应示例](examples/model_output.json) | 实际出场人物设定、地点、道具、连续编号的场次 |
| [script.json](examples/result/script.json) | 母版，程序补入梗概、视觉风格及实际出场人物 |
| [action_input.json](examples/result/delivery_packages/action_input.json) | 全剧一包，梗概和顶层 scene_001 等，每场仅 script 和 estimated_duration_sec |
| [art_input.json](examples/result/delivery_packages/art_input.json) | 画风、人物、道具。人物 age、gender（仅 male 或 female）、appearance 必填，人物服装和配饰合并到 appearance |
| [scene_input.json](examples/result/delivery_packages/scene_input.json) | 画风及地点，每个地点只有 id、name |

用角色完整 name、英文冒号和空格识别对白，按场次依次逐字核对原文，旧包允许插入英文新句。正文中按姓名识别出场人物，禁止未知说话人、仅提及人物参与叙事和常见群演措辞。地点、道具由模型按实际使用整理，程序校验身份、重复和出镜权限。纯文本匹配不能识别全部化名、暗示性人物或判断剧情合理性，资产是否遗漏、实际时长及教学难度仍需审阅。这些文件使用新协议，当前美术节点 art_asset_node_v1 可直接读取 art_input。

## 人物设定

同一次模型请求生成剧情和 characters。每名实际出场人物提供 id、age（非负整数周岁）、gender（仅 male 或 female）、appearance。大纲已指定的字段逐项优先，模型为缺失项创作设定，程序按 ID 合并并沿用上游 name、role。服装及配饰追加到外貌。仅提及或未出场人物不进入名单。人物设定缺失、重复、越权或字段为空会阻止发布。人物设定与剧情是否相符仍需审阅。

新母版要求人物三项非空。大纲已指定的中文性别在组装时转换为对应英文枚举，无法识别的值阻止发布。模型响应、新母版及美术交付包只允许小写 male 或 female。美术和分镜入口兼容历史包的中文性别与空值。旧模型响应缺少 characters，需重新生成或补齐人物设定后再使用 --replay。历史交付文件不自动更新。

## 出镜与道具审阅

按叙述中每次命中的局部上下文区分姓名、话题、计划与实际行动。姓名写入纸面或作为未来计划对象可以通过。识别到仅提及人物实际出场、发声或接物时拒绝交付。未知说话人和群演措辞仍由原有规则拦截。

调整后仍仅提及的道具误入清单会被过滤并记录。即使模型没有登记该道具，也扫描叙述，发现明确实物使用时拒绝交付。对于可能漏登的道具，按上游名称和常用物品词表反查。存在明确使用语境、上游允许出镜且用途已知时补回原资产；其余候选提示人工核对，不凭空生成资产。规则无法覆盖所有物品、别名和语义。

运行结果 warnings 中“已排除”和“已从上游补回”是处理记录，“待审阅”列出需核对的场次和原句。这些提示不阻止交付，不写入母版或下游 JSON。命令行指定输出目录时在标准输出返回，未指定时写入标准错误。
