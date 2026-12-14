# 剧本节点 V2

Node.js 22+，使用仓库内的大纲协议和 HTTPS 网关，零第三方依赖。节点独立运行，旧工作台仍使用 V1。

## 运行

在 script_node_v2 目录执行。离线演示读取已保存的模型回答，打印母版。指定新目录时同时保存母版和三个交付包。

```sh
npm test
npm run demo
node cli.mjs ../outline_node_v2/examples/packages/script_input.json --replay examples/model_output.json ./run-001
```

真实生成需在环境中配置 SCRIPT_API_URL（HTTPS Chat Completions 完整地址）、SCRIPT_API_KEY、SCRIPT_MODEL。可选 SCRIPT_MAX_TOKENS。以下命令将输入包发往配置的服务，可能产生费用，每次只请求一次，超时 120 秒，无自动重试。

```sh
node cli.mjs ../outline_node_v2/examples/packages/script_input.json --live ./run-002
```

已有输出目录不会被复用。模型返回无效 JSON、输出截断、协议或原文校验失败时退出，不发布结果。估时偏离整片目标时保留原文，在运行结果的 warnings 中提示，不向四份文件增加字段。

## 接口

```js
import {runScript,saveScript} from './node.mjs';
import {createModel} from './gateway.mjs';
const result = await runScript(scriptInput,createModel());
await saveScript(result.script,outputDirectory);
```

模型适配器实现 complete({system,input}) 并返回 JSON 文本或对象。assemble(input,raw) 可直接验证一次模型响应。buildPackages(script) 从已校验母版分发数据。输入使用 [大纲的剧本包协议](../outline_node_v2/schemas/script_input.schema.json)，[入口](input.mjs)直接复用大纲发布时的 validateScriptInput。全剧 action_input 交给 [Action V3 入口](../action_sequence_node_v3/input.mjs)。[系统提示词](prompts/system.txt) 约束剧情级创作。执行 node schemas.mjs 导出五份 JSON Schema，运行时另检场次连续编号、角色权限和原文。

| 文件 | 内容 |
|---|---|
| [模型响应示例](examples/model_output.json) | 实际出场人物设定、地点、道具、连续编号的场次 |
| [script.json](examples/result/script.json) | 母版，程序补入梗概、视觉风格及实际出场人物 |
| [action_input.json](examples/result/delivery_packages/action_input.json) | 全剧一包，梗概和顶层 scene_001 等，每场仅 script 和 estimated_duration_sec |
| [art_input.json](examples/result/delivery_packages/art_input.json) | 画风、人物、道具。人物 age、gender（仅 male 或 female）、appearance 必填，人物服装和配饰合并到 appearance |
| [scene_input.json](examples/result/delivery_packages/scene_input.json) | 画风及地点，每个地点只有 id、name |

用角色完整 name、英文冒号和空格识别对白，按场次依次逐字核对原文，允许插入英文新句。正文中按姓名识别出场人物，禁止未知说话人、仅提及人物参与叙事和常见群演措辞。地点、道具由模型按实际使用整理，程序校验身份、重复和出镜权限。纯文本匹配不能识别全部化名、暗示性人物或判断剧情合理性，资产是否遗漏、实际时长及教学难度仍需审阅。这些文件使用新协议，当前美术节点 art_asset_node_v1 可直接读取 art_input。

## 人物设定

同一次模型请求生成剧情和 characters。每名实际出场人物提供 id、age（非负整数周岁）、gender（仅 male 或 female）、appearance。大纲已指定的字段逐项优先，模型为缺失项创作设定，程序按 ID 合并并沿用上游 name、role。服装及配饰追加到外貌。仅提及或未出场人物不进入名单。人物设定缺失、重复、越权或字段为空会阻止发布。人物设定与剧情是否相符仍需审阅。

新母版要求人物三项非空。大纲已指定的中文性别在组装时转换为对应英文枚举，无法识别的值阻止发布。模型响应、新母版及美术交付包只允许小写 male 或 female。美术和分镜入口兼容历史包的中文性别与空值。旧模型响应缺少 characters，需重新生成或补齐人物设定后再使用 --replay。历史交付文件不自动更新。

## 出镜与道具审阅

按叙述中每次命中的局部上下文区分姓名、话题、计划与实际行动。姓名写入纸面或作为未来计划对象可以通过。识别到仅提及人物实际出场、发声或接物时拒绝交付。未知说话人和群演措辞仍由原有规则拦截。

上游仅提及的道具误入清单会被过滤并记录。即使模型没有登记该道具，也扫描叙述，发现明确实物使用时拒绝交付。对于可能漏登的道具，按上游名称和常用物品词表反查。存在明确使用语境、上游允许出镜且用途已知时补回原资产；其余候选提示人工核对，不凭空生成资产。规则无法覆盖所有物品、别名和语义。

运行结果 warnings 中“已排除”和“已从上游补回”是处理记录，“待审阅”列出需核对的场次和原句。这些提示不阻止交付，不写入母版或下游 JSON。命令行指定输出目录时在标准输出返回，未指定时写入标准错误。
