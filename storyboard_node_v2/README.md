# 分镜 Node V2

每次处理一场戏。模型读取 Action V3、角色与道具名单、地点四视图和可选导演设定，决定分组、构图、首帧和动态表演。程序按动作 ID 回填台词、时长和角色外观，交付三个节点各自需要的 JSON。

## 三技能模式

在本目录运行 `node cli.mjs 输入.json --skills 新目录`。这会调用已配置的分镜模型，按场依次执行规划、首帧和视频表演，每次请求校验失败可重试一次。原有 `--live` 和 `--replay` 保持原流程。技能目录位于相邻的 `../storyboard-skills/`。

规划给出候选起点。首帧核对原文和同场前镜终点后，可改正提前发生的动作。视频阶段以修正后的首帧和原始动作创作，保留导演机位、运镜意图及待核对的结束状态。仅传文字首帧，未调用生图或视频服务。格式校验和部分中文冲突检查不能替代逐镜审阅。

`npm test` 运行本地测试。用 `node stress/review-skills.mjs` 回放历史批次，输出命中的冲突。回放包括修复副本，不衡量新模型通过率。

## 接口约束与修复范围

- 规划按整场生成。[规划协议](schemas/plan.schema.json) 限定镜号、机位、起止状态、转场和动作变化。模型只写动作编号和变化，程序按原顺序补齐原文、台词和时长。规划校验会检查入画与禁入画冲突、画内外人物、连续镜头用图及动作覆盖。
- 首帧和视频各自按顺序分批，默认每批最多 4 镜。JS 可以用 `runSkillStoryboard(input, model, {batchSize: 2})` 调整。请求次数会随镜数增加。程序汇总同一批的错误，只重交缺失或不合格的镜号。无法解析 JSON 或只有额外键等无法定位到单镜的问题会重试当前批。整场规划仍整场重试，部分临时网络错误允许一次退避重试，网关截断直接报错。
- 首帧人物集合变化时需写明 `visibility_reason`，依据和前后名单记入 `result.json` 的 `visibility_corrections`，仅供审阅。交付包仍使用原来的三字段。程序检查是否提供了依据，依据本身需人工判断。
- 除可修复的角色或道具绑定误判、空间冲突和连续镜衔接问题外，各阶段明确返回合法的 `needs_input` 时停止，不发布半包。单镜冲突可在相应镜号下返回 `{"status":"needs_input","issues":["原因"]}`。压测脚本和 CLI 使用相同的批处理和校验逻辑。
- `STORYBOARD_V2_RESPONSE_FORMAT` 影响 `--live` 和 `--skills`。默认 `json_object` 要求 JSON 对象。确认网关支持严格结构化输出时可用 `json_schema`。该模式下规划状态字典在请求和响应中用 key、value 数组表达，程序检查重复键后恢复字典。只支持普通文本的网关可选 `text`。网关拒绝格式时直接报错，各模式均执行本地校验。
- `--live` 仍然整场生成和重试。已有 V2 草稿可用 `--replay`，不需要提供内部规划状态。

## 母版与拆包

模型每场返回一份按镜头排列的草稿，保存为 `model_output.json`，用于回放。程序补齐镜号、时间、台词和角色外观，生成正式母版 `storyboard.json`。审阅或修改整场时以母版为准。转场关系保留在母版中。

`buildPackages(storyboard)` 按 `shot_id` 提取三份交付包。修改母版后可直接调用这个函数重新拆包。`saveStoryboard(result, dir)` 保存时从当前母版重新生成三份文件，不使用之前缓存的包。单独修改小包不会回写母版。拆包前检查镜号、动作和台词 ID 唯一性、动作时间轴、整镜时长、首帧人物、构图和转场。独立拆包不读取上游原文，无法识别所有符合格式的内容改写。拆包不调用模型。

## 查看一次完整回放

在本目录使用 Node.js 22 或更新版本，无需安装依赖。

```sh
npm test
npm run demo
node cli.mjs examples/input.json --replay examples/model_output.json runs/replay-01
```

前两条命令不写项目输出。第三条把结果保存到一个新目录。已有目录不会被覆盖。

[示例输入](examples/input.json) 的 Action 来自 Action V3 第 04 组测试，角色与道具表来自配套的剧本 V2 输出。外观文本和[分镜草稿](examples/model_output.json)是手写测试数据。示例回放不向外部服务发送请求，也不裁图、生图或生成视频。

[整场分镜表](examples/replay/storyboard.json) 共 6 镜 60 秒。每镜带有 shot_id 和 transition_to_next。三个交付文件按相同的 shot_id 索引，取出对应值即可得到一镜的协议对象。

| 接收方 | 回放结果 | 单镜协议 |
| --- | --- | --- |
| 架设机位 | [opening_camera.json](examples/replay/delivery_packages/opening_camera.json) | [构图](schemas/opening_camera.schema.json) |
| 首帧 | [first_frame.json](examples/replay/delivery_packages/first_frame.json) | [首帧提示词](schemas/first_frame.schema.json) |
| Seedance | [shot_spec.json](examples/replay/delivery_packages/shot_spec.json) | [表演](schemas/shot_spec.schema.json) |

## 首帧交付协议

每镜只写一份 `first_frame`。模型填写第 0 秒的整体画面 `content`、入画人物 `characters` 和关键道具 `props`。人物用 `name` 填角色 ID，`pose` 包含视线与接触关系，`position` 描述相对地标及可见范围。道具用 `item` 填名称，`state` 包含位置与当前状态。无人或无道具时对应数组填空。

分镜草稿、母版和首帧交付包的道具均只保留 `item` 和 `state`。首帧节点在生成请求时从美术资产补充 `appearance`，没有外观文本时填空字符串。首帧节点依据实际底图和参考图补齐 `purpose`、`reference_roles`，再结合视觉摆位结果生成五字段请求。旧 V2 草稿可通过 `--replay` 转换，在线模型必须遵循新协议。

## 组织输入

CLI 使用一个输入清单。下列示例中的 JSON 文件路径相对于清单文件，也可替换成对应的 JSON 对象。直接调用 JS 接口时传对象。

```json
{
  "scene_id": "scene_001",
  "location_id": "classroom",
  "action_output": "./action_output.json",
  "art_input": "./delivery_packages/art_input.json",
  "art_result": "./art_result.json",
  "direction_spec": "./direction_spec.json",
  "atlas_id": "classroom@3d_animation/教室+3d动漫风"
}
```

- action_output 是完整 Action V3 输出，按 scene_id 读取 action_sequence。每条 Action 需要 action_id、duration_sec、action、dialogues。对话标记须与本条 dialogues 一一对应。
- art_input 沿用剧本 V2 的角色、道具交付包。角色名字用于识别台词说话人，ID 用于绑定美术资产。art_result 可选，优先从 downstream_bindings.character_images[id].appearance 取值，缺失时沿用 art_input 已明确的外观。两处均为空时，保留已通过校验的草稿，补齐外观后用 --replay 复用 model_output.json。
- atlas_id 用于从本地图集解析四张原图。也可直接传入 atlas，即 resolveSceneAtlas 的完整结果，使用 bindings[location_id] 中的四张本地图片绝对路径。只有匹配摘要的 atlas_resolution.json 不含图片绑定。若同时提供两者，使用 atlas。
- direction_spec 可省略。提供时直接用大纲 V2 的协议校验。场景与地点的映射由调用方确定，不根据场次序号猜测。
- [模型输出协议](schemas/model_output.schema.json) 只含创作字段。[最终分镜协议](schemas/storyboard.schema.json) 包含程序回填的字段。修改 contracts.mjs 后运行 npm run schemas 更新导出文件。

## 调用视觉模型

显式使用 --live 时会把当前场的动作、对白、角色与道具名称、导演设定、视角说明和四张完整图片发送到配置的 HTTPS Chat Completions 网关。使用自己的输入清单和可信的图片路径。网关需支持多张 image_url 数据 URI。模型仅收到本场必要内容。

```sh
node cli.mjs project/input.json --live runs/scene-001-v1
```

优先使用环境或项目根目录 .env 中的 V2 专属配置 STORYBOARD_V2_API_URL、STORYBOARD_V2_API_KEY、STORYBOARD_V2_MODEL。三项须同时设置，地址应包含 /v1/chat/completions。

未设置 V2 专属配置时，从环境或项目根目录 .env 读取 STORYBOARD_API_URL、STORYBOARD_API_KEY、STORYBOARD_MODEL，可选 STORYBOARD_MAX_TOKENS。未指定专属地址时可复用 WORKFLOW_API_URL 和 WORKFLOW_API_KEY。模型名默认沿用 WORKFLOW_MODEL，运行前确保所选模型能接收图片。切换至专属地址时需同时提供专属密钥。

```js
import {runStoryboard, saveStoryboard} from './node.mjs';
import {createModel} from './gateway.mjs';

const result = await runStoryboard(input, createModel(), {maxAttempts: 2});
await saveStoryboard(result, 'runs/scene-001-v1');
```

模型草稿未通过校验时，默认反馈一次错误并要求重交整场。实际缺失的输入不重试。输入或网络错误直接抛出。CLI 成功退出码为 0，待补充为 2，其他错误为 1。待补充时仅保存 result.json 与 model_output.json，不发布不完整的交付包。

### 角色和道具绑定

在有段落关联的场次，按关联人物、动作点名和说话人确定正式角色的可用范围。原动作明确要求的无名人群、职务或身体局部保留在构图和表演中，不占用角色 ID。已登记角色只露手仍按 ID 绑定。未登记的活动物件可用原文名称和状态描述，不能借用其他时期的资产。固定地标仍需有原图依据。

在规划、首帧或表演阶段，若模型把具体动作或镜头中的上述内容误判成缺少资产 ID，`reconcile_subjects` 可在预算内带原始依据重试一次。仅重提受阻镜头，所有结果重新校验。真实缺图、指定参考缺失、独立身份缺失或要求冲突时仍保留问题。

## 边界

单镜规划按 2–15 秒执行。连续镜头须使用同一参考图，前后表演能否自然接上还需审看。程序能检查人物 ID、首帧名单是否属于整镜、动作顺序、时长和明确重复的构图约束。实际取景能否满足文字要求、画中人物是否提前出现，仍需结合底图和成图验证。

此目录是独立 V2 节点。现有工作台仍运行 V1。首帧节点可直接接收新版单镜分镜。旧版视频节点只接受单组 speaker 和 line，不能直接消费这里的新版包。下游适配前不要把多句台词压成一组，或使用 V1 成功状态代替 V2 的验证。


## 分镜恢复试点

工作台默认三阶段路径和 CLI 的 `--skills` 使用 [公共恢复模块](../shared/recovery.mjs)。单次整场调用默认最多增加 6 次模型请求，覆盖传输重试、字段修补、格式和约束纠错、空间方案、首帧重做及复核。可传 `{maxExtraCalls: 0}` 禁用额外请求。正常通过时无额外调用。预算以请求数计算，未按金额计费或跨场累计。

仅在首帧阶段出现可定位到镜号的中文通行空间冲突时尝试画外调度、前景遮挡。程序限制补丁只能修改同参考图的构图描述，重做被阻塞的首帧，保留其他合格首帧。表演设计接收空间约束。交付前使用同一模型的新请求审核底图、动作和跨镜方向。审核指出具体镜号时允许一次关联文本修订，修订后必须重新审核。无法安全修订、二次审核失败或恢复预算不足返回 `needs_input`，不发布半包。模型复核不能替代人工审片。未识别的冲突和混合错误保守停止。

在工作台查看 `04_storyboard/traces/<批次>/recovery.jsonl`，每行记录阶段、尝试策略、相关镜号、预算及结果。正常无修复时不创建该文件。返回值的 `recovery` 保存相同事件。运行 `node --test ../shared/recovery.test.mjs skills.test.mjs test.mjs` 可离线验证。
