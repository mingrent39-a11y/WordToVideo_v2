# 美术资产 Node v1 (`art_asset_node_v1`)

接收剧本 V2 交付包，每个人物和道具各生成一张纯白底横幅三视图，按原 ID 交给首帧节点。人物展示全身正面、侧面和背面，全剧固定一套形象。道具展示正面、侧面和背面的材质与结构。场景和机位由其他节点负责。

## 剧本 V2 → 美术 → 首帧

推荐输入 [art_input.json](../script_node_v2/examples/result/delivery_packages/art_input.json)。也可直接传入剧本 V2 的 `script.json`、`runScript()` 返回值或 `{ art_input }`。节点复用剧本的 [美术包协议](../script_node_v2/schemas/art_input.schema.json)，只读取画风、人物和道具。人物外观可为空，规划模型会结合身份、年龄、性别和道具用途补全设定。无需提供地点或道具归属。

```js
import { createArtAssets } from './art_asset_node_v1/node.mjs';
import { createKeyframe } from './keyframe_node_v1/node.mjs';

// 每部剧生成一次，所有镜头复用同一份清单。
const art_assets = await createArtAssets(scriptResult.packages.art_input, artConfig);
if (art_assets.status !== 'succeeded') throw new Error(art_assets.issue || art_assets.status);

// 每镜调用，分镜和机位结果须有相同的 shot_id。
const frame = await createKeyframe({ storyboard_shot, camera_setup, art_assets }, frameConfig);
```

返回值与输出目录中的 `art_assets.json` 对应。首帧直接接收完整清单，按入画角色 ID 选取 `downstream_bindings.character_images[id].images[0]`，按道具 ID 或唯一名称选取 `downstream_bindings.prop_images[id].image`。图片保存在 `characters/` 和 `props/`，首帧进程需要能访问这些路径。部分成功时保留已生成的图片，首帧拒绝使用未完成清单。

## 旧版工作流兼容

- 优先传入大纲确认后的 `art_input`，也可使用含 `scenes` 和画风的剧本。附带人物与道具的 `asset_plan` 可跳过规划。旧计划中的场景蓝图会被忽略。
- 当 `needs_reference_image` 为 `false` 时，道具保留设定并跳过独立生图。
- `asset_plan.json` 和 `art_assets.json` 保留空的 `locations` 数组。生图数量只统计人物和独立道具。
- 参考图写入 `characters/` 和 `props/`，下游通过 `downstream_bindings.character_images` 和 `prop_images` 按 ID 读取。
- 工作流将图集匹配结果作为 `config.sceneViewsByLocation` 传入，原样写入 `downstream_bindings.scene_views_by_location`。独立运行时未传则为 `{}`。

## 运行方式

在项目根目录执行：

```sh
# 1. 离线预览整理结果与规划提示词（零外部调用）
node art_asset_node_v1/cli.mjs preview script_node_v2/examples/result/delivery_packages/art_input.json

# 2. 仅运行人物和道具设定规划（保存 asset_plan.json 供人工审校）
node art_asset_node_v1/cli.mjs plan script_node_v2/examples/result/delivery_packages/art_input.json runs/art-plan

# 3. 端到端规划并生成全部美术资产图（支持 Seedream 或 OpenAI 兼容模型如 gpt-image-2）
node art_asset_node_v1/cli.mjs run script_node_v2/examples/result/delivery_packages/art_input.json runs/art-assets-demo
```

环境变量配置：

| 变量 | 说明 | 默认值 |
| --- | --- | --- |
| `ART_ASSET_API_KEY` / `ARK_API_KEY` | 生图 API Key | 必填（`run` 时） |
| `ART_ASSET_MODEL` | 生图模型 ID（支持 `doubao-seedream-*` 与 `gpt-image-2` 等） | `doubao-seedream-5-0-lite-260128` |
| `ART_ASSET_API_URL` | 生图接口地址 | `https://ark.cn-beijing.volces.com/api/v3/images/generations` |
| `ART_ASSET_SIZE` | 全局默认出图分辨率 | Seedream 三视图 `2560x1440`；GPT Image 2 `1536x864`（16:9） |
| `ART_ASSET_IMAGE_CONCURRENCY` | 同时执行的生图任务数量 | `3` |
| `ART_ASSET_TEXT_API_KEY` / `SCRIPT_API_KEY` | 资产规划文本模型 Key | `plan` 或未带 `asset_plan` 的 `run` 时必填 |
| `ART_ASSET_TEXT_MODEL` / `SCRIPT_MODEL` | 资产规划文本模型 ID | 同上 |
| `ART_ASSET_TEXT_API_URL` / `SCRIPT_API_URL` | 规划文本接口地址 | `https://newapi.yuaiweiwu.com/v1/chat/completions` |

离线测试：

```sh
node --test art_asset_node_v1/test.mjs art_asset_node_v1/experiments/test.mjs
```
