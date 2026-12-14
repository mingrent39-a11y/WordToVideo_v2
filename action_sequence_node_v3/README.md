# 大纲 V2 → 剧本 V2 → Action V3

上游发布和下游接收调用同一套校验。节点之间直接传交付包内容，文件名不再作为 JSON 外层键。旧版工作台接线保持原状。

| 连接 | 交付包 | 上游定义与校验 |
|---|---|---|
| 大纲 V2 → 剧本 V2 | [script_input.json](../outline_node_v2/examples/packages/script_input.json) | [Schema](../outline_node_v2/schemas/script_input.schema.json) · [validateScriptInput](../outline_node_v2/contracts.mjs) |
| 剧本 V2 → Action V3 | [action_input.json](../script_node_v2/examples/result/delivery_packages/action_input.json) | [Schema](../script_node_v2/schemas/action_input.schema.json) · [validate('action_input', packet)](../script_node_v2/contracts.mjs) |

## 剧本入口

九个顶层键全部必填，禁止额外键。嵌套字段、长度、枚举及可空值以上表 Schema 为准。允许 null 的键也必须保留。

| 字段 | 类型与约束 |
|---|---|
| logline | 非空字符串，最多 150 字 |
| characters | 非空数组。人物、地点、道具共用唯一 ID，正式可见性只有 on_screen 和 mentioned_only |
| relationships | 数组。subject_id、object_id 引用不同人物，禁止关系重复或方向冲突 |
| locations | 非空数组。至少一个出镜地点，出镜地点必须指定 type |
| props | 数组，可为空 |
| visual_style | 对象，包含 style_id、label、details |
| locked_dialogue | 数组。id 唯一，speaker 为出镜人物 ID，text 保留原句 |
| target_duration_range | 对象，min_sec 和 max_sec 为正整数，前者小于后者 |
| directorial_constraints | 字符串数组，可为空 |

## Action 入口

[prepareActionInput](input.mjs) 接收一份全剧包。顶层必填 logline 和 scene_001，后续场次连续编号。每场只有 script（非空字符串）和 estimated_duration_sec（正整数秒）。母版、scenes 数组和额外字段会被拒绝。

```js
import {prepareActionInput} from './input.mjs';
const jobs = prepareActionInput(scriptResult.packages.action_input);
```

每个任务包含 sceneKey、input、lines。只把 input 发给模型，其中保留 logline 和当前场原键。程序在副本中按场为对白加 [D01] 等标记，lines 在本地记录 id、speaker（人物全名）和 line（原句）。原始包不变。模型响应及 action_output.json 沿用原协议。

## 离线检查

在仓库根目录运行以下命令。第一条覆盖交付、错误输入和两批历史回放。第二条检查默认六篇正式包，不调用模型。

```sh
node --test outline_node_v2/test.mjs outline_node_v2/handoff.test.mjs script_node_v2/test.mjs action_sequence_node_v3/test.mjs
node action_sequence_node_v3/stress/run.mjs --check
```

默认使用剧本批次 batch-1797102537764。可在 --check 后指定其他 batch-编号。--live 使用同样的校验并向配置的模型发起请求，可能计费。任何一篇缺少正式包或校验失败，整批在请求前停止。历史批次 batch-1797100849832 的前三篇曾使用原始响应补测，回归测试用 recheck-visibility 中重新通过剧本校验的交付包比对旧记录。
