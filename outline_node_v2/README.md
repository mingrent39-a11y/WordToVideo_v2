# 大纲 Node v2

独立节点，Node.js 22+，无第三方依赖。工作台新会话使用本节点。定稿后只发布剧本包与导演包。剧本节点根据成稿整理动作、美术和场景需求。旧版 script_node_v1 无法直接读取此协议。

## 运行与审阅

- [统一 System Prompt](prompts/system.txt) 同时约束状态更新和交互回复。
- [协议定义](contracts.mjs) 负责递归字段白名单、长度与类型校验、按接收方投影。
- [执行入口](node.mjs) 管理原文、ID、候选项、状态迁移和交付。
- [离线案例](demo.mjs) 包含完整的用户输入、模拟模型输出和逐轮选择。运行 npm run demo 只在终端打印结果。node demo.mjs 新目录 可独立生成两个文件。
- npm test 只使用模拟传输。npm run schemas 从协议定义同步导出两份 JSON Schema。

## 两个独立接口

| 接收方 | 协议 | 示例 | 范围 |
|---|---|---|---|
| 剧本 | [script_input](schemas/script_input.schema.json) | [查看](examples/packages/script_input.json) | 故事梗概、画风及 ID、人物关系与造型、地点类型与要求、道具用途与外观、原文台词、整片时长 |
| 分镜 | [direction_spec](schemas/direction_spec.schema.json) | [查看](examples/packages/direction_spec.json) | 整体镜头气质、可选节奏和导演要求，无整片时长 |

标题、原文、候选设定、状态、历史选择不随包分发。台词字段为 id、speaker、text。ID 唯一性、引用关系、时长上下界等跨字段规则由程序校验。分镜时长和衔接方式由分镜端负责。用户明确的 directorial_constraints 同步到两包，避免剧本遗漏出镜、地点或道具限制。camera_feel 和 pacing 只交给导演端。画风标识保存在 visual_style.style_id，所有键必填。暂无值的标量为 null，列表为 []。出镜地点需要登记类型，仅提及地点允许 type 为 null。stress/results 中既有四包为历史存档，运行 node stress/verify.mjs 可离线复核六份旧会话的新交付结果。

## 交互协议

首次调用 runTurn(null, {source_text, user_text}, model)。后续使用上次结果的 session 调用 runTurn(session, input, model)。model.complete 接收 system 和 input，返回 JSON 对象或 JSON 文本。通常每轮一次请求，模型可发起最多两次只读查询，每轮合计最多三次模型请求。查询会增加延迟与用量，失败抛错，无自动重试。原会话保持不变。

用户可提交 user_text、selected_options 或 manual_outline_patch。选项按字段名和从 0 开始的下标选择，如 {"selected_options":{"locations":0}}。手动补丁仅包含待改字段，数组按整个字段替换。选择与手动修改不能同时覆盖同一字段。自由文本明确要求时，模型可用 updates 覆盖已有值。手工填写、选择和删除可以直接完成，仅需新候选或理解自由输入时继续调用模型。

程序保留原始课文和当前草稿。模型首轮收到按行编号的材料，以后收到当前状态、未绑定原文、待选项、本轮决定和会话记忆。[上下文管理](context.mjs) 根据当前阶段追加系统指令，用户内容始终放在输入数据中。session.memory 保存最近 8 轮的对话与变更摘要，以及最多 16 条较早的用户决定（优先保留开场要求）。工作台旧会话从 history 恢复可用记录。记忆只在当前会话内有效，截断的内容无法精确恢复。

单项建议保存在 session.proposal 中，包含 field、label 和 value，经试应用校验后才可接受。明确的简短肯定直接应用唯一建议，复杂回复结合上下文交给模型理解。接受建议不会自动定稿。用户选择标为 user，模型提取内容保守标为 proposed，明确确认后转为 confirmed。来源是字段级记录，原文另行原样保存。每个编辑回合的 changes 返回按 ID 列出的实际差异，包含修改前后的值。未选择的建议不写入草稿，最终审阅必须检查语义、可选设定、原文与角色绑定。字段校验无法判定所有自然语言内容是否符合创作边界。

collecting 阶段返回 missing 和 option_groups。ready_to_confirm 时展示 draft、locked_dialogue、narration 供审阅。单独提交 {"confirm":true} 完成本地定稿，不调用模型。定稿前 packages 始终为 null。savePackages(session, 新目录) 将两份 JSON 一次性发布到新目录。

## 主动协作与记忆

[Agent](agent.mjs) 根据本轮意图处理讨论、追问和推进。明确事实或用户要求使用 updates。可逆的画风、镜头和时长用 defaults 补空，校验后记为 proposed。整体委托如“剩下的你决定”允许结合场景选用就绪画风。未给具体建议且没有偏好时，以首个适配画风、平稳自然镜头和对白词数估算的时长兜底（每 10 个英文词按 5 秒计，至少 15 秒，区间上限另加 10 秒）。这些值都可在审阅时改动。人物归属、原文和最终定稿仍受独立校验。

模型可请求 resources 查场景和画风的交集、recall 查会话、source 查指定行起的五行课文。每次只接受一个白名单查询，工具没有写入能力。最终响应通过协议校验后才更新会话。

会话另存最近 120 条已移出近期窗口的记录，按轮号、主题和关键词选取最多 4 条相关证据。模型从用户原话提取偏好、原因、否决，程序核对引文并按字段和主题替换或撤销，最多 40 条。语义解释依赖模型，同一会话内有效，不进入交付包。撤销偏好不会删除原始对话。

## 固定字段与更新保护

- [状态处理](state.mjs) 为新实体补齐固定属性。已有实体按 ID 保留未提交的属性。数组覆盖必须带全已有成员，遗漏实体、重复 ID、把旧 ID 换成新 ID、覆盖本轮手选项均会被拒绝。显式删除用独立输入 remove_ids，例如 {"remove_ids":["ball"]}。不能删除已绑定的原文说话人或改变已锁定台词。
- 人物关系使用独立 relationships 表，subject_id 指向 object_id。teacher_of 从老师指向学生，parent_of、grandparent_of 从长辈指向晚辈。classmate_of、friend_of、teammate_of 双向只写一次。relationsFor(draft,id) 按观察方向派生反向关系。
- 人物、地点、道具都带 visibility。on_screen 为出镜，mentioned_only 只保留在剧本中，undetermined 阻止发布。未决定的可选身份 role 可以为 null。旧定稿按原版已经列出的实体出镜进行内存转换，旧关系按目标身份解释，未知表述会报错，原始存档不变。
- [资源注册表](registry.mjs) 启动时读取场景类型、风格及图集索引。未注册 ID 拒收。已注册但未就绪的组合在 resource_issues 说明，保留草稿，等待调整或补齐资源。加入新资源后需重新加载注册表。
- 正常定稿只输出两包。剧本端可调用 assetInputs(script_input, {characters,locations,props})，三个列表是成稿实际使用的 ID，可省略。函数强制过滤仅提及的实体。buildLegacyPackages(session) 只作为显式四路兼容入口，使用新的关系与出镜字段，未连接旧工作台。

## 原文格式

每行一位说话人，示例为 Mike: Hi! 支持中英文冒号，分隔冒号及紧随的空白不计入台词。程序保留正文中的引号、标点、重复句、内空格和原始顺序。行号决定 L01 等 ID。同一行多句保留为一条。未标注的整行由 bindings 指定发言人或 narrator。旁白保留在原文和审阅区，不加入英文对白。混合旁白和多位人物同一行的输入需先逐行整理，程序不会自动切分。原文更换需新建会话。

## 可选在线入口

只有显式执行 node cli.mjs 会话目录 本轮输入.json --live 才会请求配置的模型并可能计费。使用 OUTLINE_API_URL、OUTLINE_MODEL、OUTLINE_API_KEY 指定 HTTPS Chat Completions 服务。每次处理一轮，同一目录须串行使用。会话目录包含原文，请妥善保存。确认轮用 node cli.mjs 会话目录 确认.json 即可，无需 --live。

首轮目标 1000–1800 个输出 token，后续目标 200–500，按原文长度和选项规模调整。可选 OUTLINE_FIRST_MAX_TOKENS 与 OUTLINE_UPDATE_MAX_TOKENS 指定请求上限，不默认截断长课文。实际用量依赖网关返回的 usage。离线演示不代表真实模型生成效果或成本。
