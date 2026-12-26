# Keyframe Node v1

`createKeyframe` 每次为一个镜头生成一张第 0 秒静帧。节点读取分镜起始状态，在已选机位上摆放角色和道具，绑定美术参考图，生成并校验图片。工作流用 `runKeyframeStage` 组织前镜依赖、成图审核、返修与择优。直接调用单图节点或其独立 CLI 时只执行单图生成与交付规格校验。

## 工作流首帧审核与路由

工作台和工作流 CLI 默认审核新生成的每张合规图片。已有成功版本可以继续复用。审核会把成图、无人底图和每个入画角色或道具的第一张已绑定参考图发给首帧视觉模型。连续镜在同一请求里加入实际前镜首帧、前镜起始状态、动作与运镜。前镜动作只提供动作和表演指导。独立链可以并发，后镜等待本轮前镜通过。

| 何时使用 | 初次路由或后续动作 |
| --- | --- |
| 场首、切镜或指定独立生成 | A，用本镜底图和美术参考生成 |
| 连续镜，机位相同且尺寸兼容 | B，以上镜成图为编辑底图 |
| 连续镜，无法直接编辑上镜 | D，用本镜底图生成，另附上镜作参考 |
| 指定 C 或开启 `route_c`，且本镜是同视角横屏推近 | C，配准后裁切上镜，不满足条件时用 D。同机位可直接编辑时优先 B |
| 有可用的本镜原图和修图要求 | repair，优先编辑原图。自动局部返修则使用本轮刚生成的候选 |
| 连续性或单人站位错误，且有上镜 | D1，把上镜成图和本镜底图一起交给摆位模型，按动作与地标推演落点 |
| 连续镜多人站位错误，或 D1 后仍有空间冲突 | D2，在双图摆位基础上增加人物框与头部中心示意图，支持 16:9、9:16、1:1 |
| 底图确实放不下必入画主体 | 同视角最多放宽一次，再选路由。保留项目画幅和原机位版本，实际用图在 `camera_override` 中 |
| 其他明确错误 | repair，带上画面证据和修改建议，再次审核 |

审核逐项检查身份与人数、起始姿态、道具、站位与遮挡、布景、取景空间、禁止提前揭示的内容。连续镜加查跨镜变化是否能由前镜动作和运镜解释。每个未通过项都要求具体证据和建议。分数只用于候选排序，所有检查通过才可自动交付。同分优先较早的图。模型无法判断、结果格式错误或审核异常时停止自动返修。

| 环境变量 | 默认 | 作用 |
| --- | --- | --- |
| `KEYFRAME_QUALITY_ENABLED` | `1` | 设为 `0` 关闭成图审核与审核驱动的返修 |
| `KEYFRAME_MAX_IMAGES` | `2` | 每镜每轮最多生成 1–4 张，含初次出图。希望有机会尝试 B → D1 → D2 时至少设为 3 |
| `KEYFRAME_TARGET_PASSES` | `1` | 达到指定合格数即停，范围为 1 至每镜上限。设为 2 时可从两张合格图中择优 |
| `KEYFRAME_CONCURRENCY` | `3` | 默认并发审核数。请求指定有效 `concurrency` 时优先使用请求值 |

改动配置后重启工作台。图像生成、摆位和成图审核均可能计费。图片上限按单镜单轮统计，不限制视觉推理次数或总金额。`auto_repair: false` 或工作流 CLI 的 `--no-auto-repair` 禁用自动重取景、追加采样和返修，启用审核时仍检查第一张。代码调用可设置 `models.keyframeConfig.frameQuality` 的 `enabled`、`maxImages` 和 `targetPasses`。离线注入 `keyframeFn` 时，可配合 `keyframeReviewer.complete(messages)` 测试闭环。

审核报告 `quality_review` 保存每张候选的实际路由、分项结果、问题、分数及选中序号。合格图不足目标数量时，只要已有通过项且没有未知回执，就从通过项中择优。全未通过时保留最佳候选，标为 `needs_review`，不交付给连续后镜或视频。工作台可在[版本历史](../storyboard_workflow_v1/state/README.md#首帧版本)中比较候选、预览影响并确认人工采用。审核不会代替 Seedance 提交前的参考图确认或成片审核。

有检查点时先保存成图再送审，恢复时核对图片摘要。`unknown` 代表回执不明，须先向供应商核对。API 中针对明确镜号重开一轮可带 `new_candidates: true` 和新的 `request_id`。发布待复核版本还需 `confirm_review: true`，系统会再次检查上游依赖。

## 连续镜头依赖

双图摆位和 C 路线裁切使用 Python、OpenCV 和 NumPy。节点优先读取仓库内的 `tools/keyframe-python` 虚拟环境，未创建时沿用系统 Python。在项目根目录可用以下命令配置 Windows 环境。

```powershell
python -m venv tools/keyframe-python
tools/keyframe-python/Scripts/python.exe -m pip install -r keyframe_node_v1/requirements.txt
tools/keyframe-python/Scripts/python.exe -B keyframe_node_v1/route_c_test.py
```

分镜 V2 的 `characters` 只绑定需要参考图的已登记角色。若首帧构图明示无名群体或局部，按原文所写的可见范围绘制。人物表为空且构图没有人物时保持无人。

## 整包调用

[示例](input.example.json) 使用三份上游交付。调用方按镜号选取分镜和机位结果，美术清单可跨镜头复用。

| 字段 | 上游来源 | 首帧使用范围 |
| --- | --- | --- |
| `storyboard_shot` | 分镜表 `shots[i]` | 使用 `shot_id`、`first_frame`，角色表只校验身份及补充外观。 |
| `camera_setup` | 保底机位对应镜头的成功结果 | 使用 `camera_base_image` 及可选 `framing` 构图和人物状态修订。镜号必须一致。 |
| `art_assets` | 美术节点成功输出的 `art_assets.json` | 读取 `visual_style`、`downstream_bindings.character_images` 和 `prop_images`。 |

```js
import { createKeyframe } from './keyframe_node_v1/node.mjs';

const frame = await createKeyframe({
  storyboard_shot: shot,
  camera_setup: cameraResult,
  art_assets: artResult,
}, keyframeConfig);
if (frame.status !== 'succeeded') throw new Error(frame.issue);
const seedanceInput = { shot_spec: shot.shot_spec, reference_frames: frame.reference_frames };
```

成功的 `reference_frames` 只含 `first_frame` 绝对路径。用该对象和原分镜的 `shot_spec` 即可组装单镜请求。多镜仍由 Seedance 顺序编排。工作台保留 `first_frame_image` 与 `first_frame.file_path` 旧字段，三处引用同一文件。

校验失败、需要重取景或提交结果未知时，节点返回空的 `reference_frames: null`，不交付图片。图片解码后复用 Seedance 工作台配置，默认宽高各 300–6000 像素，宽高比 0.4–2.5，最多 29,999,999 字节。自定义网关可传 `config.frameLimits` 覆盖相应限制。规格不合格时 `stage` 为 `delivery`，原图留在 `candidate_image`，不可当作成功首帧。尺寸合格只表示可以交给视频节点读取，仍要看图确认人物、姿态和布景。

工作台点名重画会跳过该镜已交付版本的复用。同一轮重试仍核对已付费候选和请求回执。重画输入先写入 `<镜号>_attempt_input.json`，通过后以选中图的输入更新 `_input.json`。发布后再更新 `_result.json`。已有成功版本时，失败记录写入 `_failed_attempt.json`，保留上次成功的输入与成图。

工作台把分镜的 `opening_camera.composition.reserved_space` 传入摆位上下文。它只供核对第 0 秒的放置空间使用。移动载体和人物一起摆入，例如空水面上可以加入船只，船员的脚落在甲板上。模型因空景中没有载体而拒绝摆位时，在文本尝试次数内最多重新检查一次。画外锚点和真实空间不足仍会阻止交付。

同批首帧共享图片限流等待。服务明确返回临时 HTTP 429 时优先遵守服务指定的等待时间，并按接口反馈的每分钟限额错开请求。限流时每张最多额外提交 4 次，单次等待要求超过 120 秒则交回工作台处理。明确尚未建立连接的错误最多重连 2 次。额度耗尽、内容拒绝和提交结果未知均不自动重发。每次重新提交前会再次核对工作台回执。

## 工作台展开输入与旧版兼容

| 输入 | 来源 | 用途 |
| --- | --- | --- |
| `camera_base_image` | 架设机位（保底） | 图集原图或裁剪后的无人底图。视觉模型与生图模型都会收到这张图。 |
| `visual_style` | 美术资产 | 画风字符串或 `{label, details}`。 |
| `character_images` | 人物资产 | 以角色 ID 为键，值为一张参考图或同一角色的多张参考图。首帧无人时可填 `{}`。 |
| `prop_images` | 美术资产 | 可选道具参考图，优先匹配 ID，其次匹配唯一同名道具。 |
| `storyboard_shot` | 分镜表的一条 `shots[i]` | `first_frame` 提供布局、必入画角色、姿态和道具状态。也可直接传顶层 `first_frame`。 |
| `placement_context` | 场次及逐镜摆位数据、机位裁剪结果 | 可选。含 `characters[]` 与 `anchors[]`。 |

分镜 V2 的 `first_frame` 使用 `content`、`characters[{name, pose, position}]` 和 `props[{item, state}]`。name 为角色 ID。首帧节点按道具名称读取美术资产的 fixed_appearance 或图片绑定的 appearance，缺少外观时填空字符串。生图请求仍使用 `{item, appearance, state}`，兼容旧包提供的外观。节点保留整体描述和原始姿态，视觉模型根据实际底图适配位置和遮挡。明确修图指令或机位人物状态修订可覆盖姿态。程序按真实图片顺序生成参考图规则。旧 V2 的独立视线和道具位置也可读取。

分镜 V1 的 `first_frame.frame_layout` 描述分镜意图。`first_frame.characters` 每项用 `{id, state}` 记录该角色在 0 秒的站位、朝向和姿势。`first_frame.props` 每项用 `{item, appearance, state}` 记录画内道具。空镜或无关键道具时相应数组填 `[]`。

`placement_context.characters` 可补充角色状态、固定锚点和必入画要求，格式为 `{id, state, required, anchor_id}`。来自 `first_frame.characters` 的角色始终必入画。`anchors` 的每项包含 `{id, label}`，也可提供 `visible`、归一化的 `center` 和表示独占座位的 `exclusive`。

工作台从项目目录的 `keyframe_placement.json` 读取 `scenes[scene_id].seat_assignments` 与 `shots[shot_id].characters`。场次可提供 `seated_states`，以角色 ID 为键写该角色的在座状态。使用已标注的保底机位时，座位可见的角色自动加入首帧。项目可指定 `image_size` 作为请求尺寸。网关返回图片后，按实际解码尺寸校验，不自动拉伸或裁切。

逐镜修补可通过 `shot_repairs[shot_id].required_character_ids` 指定必入画角色。角色状态来自分镜、场次或逐镜摆位配置。文字修补说明供摆位模型提取细节，最终生图按已确认的角色 ID、摆位和专用参考图生成。

可选的 `storyboard_revision` 将配置绑定到对应版本的分镜。保底机位有匹配版本的 `framing_plan.json` 时，首帧会使用该取景方案，并在 `camera_override` 中保存实际送入的重取景底图。

参考图可填本地 PNG、JPEG 或 WebP 路径、Seedream 可访问的 HTTPS URL 或图片 data URL。CLI 中的相对路径以该输入 JSON 所在目录为准。场景图建议使用与目标视频一致的宽高比。

旧输入如同时提供顶层和分镜内的镜号、首帧或重复的资产字段，内容必须一致。

## System prompt 和五字段生图请求

编辑 `keyframe_node_v1/system_prompt.json` 可以修改摆位模型的职责和规则。视觉模型收到一张底图和结构化的角色、道具、地标信息。成图约束同时写入生图提示词里场景图的 `use`。

| 生图提示词字段 | 填写方式 |
| --- | --- |
| `purpose` | 固定为「视频静帧画面」。 |
| `reference_roles` | 每张实传图片对应一项 `{image_number, role, subject, use}`，顺序与图片一致。 |
| `content` | 根据验证通过的入画名单编译，锁定原底图的机位、画幅和家具。 |
| `characters` | 每个入画角色用 `{name, pose, position}` 分开写姿态和站位。`name` 与参考图绑定的角色 ID 一致。 |
| `props` | 每项用 `{item, appearance, state}`，沿用分镜的首帧道具状态。 |

节点保存 `placement_plan` 和实际使用的 `prompt_fields`。必入画角色无法摆放时返回 `needs_reframe`，并列出角色和原因。摆位无效或失败时停止生图。

只调用视觉模型并查看编译好的五个字段，可以使用下列命令。

```sh
node keyframe_node_v1/cli.mjs compile keyframe_node_v1/input.example.json
```

## 运行

从项目根目录执行。首次使用前运行 `npm install --prefix keyframe_node_v1`。离线预览显示文本模型将收到的两条消息、图片绑定和五字段模板。带尖括号的内容是待填写位置。

```sh
node keyframe_node_v1/cli.mjs preview keyframe_node_v1/input.example.json
```

把实际图片置于示例路径或改写 `input.example.json` 里的路径。在已有 `KEYFRAME_API_KEY` 或 `ARK_API_KEY` 的终端中执行下方命令。运行需要 Node.js 22 或以上和 `ffmpeg`，通常会提交可能计费的视觉摆位请求和生图请求。无需摆位的无人无道具空镜跳过视觉请求。也可沿用已经配置的分镜文本模型。

```sh
node keyframe_node_v1/cli.mjs run keyframe_node_v1/input.example.json
```

| 配置 | 默认值 |
| --- | --- |
| `KEYFRAME_MODEL` | `doubao-seedream-5-0-lite-260128` |
| `KEYFRAME_API_URL` | `https://ark.cn-beijing.volces.com/api/v3/images/generations` |
| `KEYFRAME_VISION_MODEL` | 支持图片输入的模型 ID。默认沿用 `KEYFRAME_TEXT_MODEL` 或工作台的分镜模型。 |
| `KEYFRAME_VISION_API_URL` | 可选的视觉模型完整接口地址。使用专用地址时可配 `KEYFRAME_VISION_API_KEY`。 |
| `KEYFRAME_TEXT_API_URL` | 优先复用 `STORYBOARD_API_URL`；否则用图片接口同服务的 `/chat/completions`。 |
| `KEYFRAME_TEXT_API_KEY` | 复用分镜地址时可以使用 `STORYBOARD_API_KEY`。同源文本与图片接口还可共用图片密钥。 |
| `KEYFRAME_SIZE` | GPT Image 2 使用 16:9，默认 `1536x864`。Seedream 默认 `2K`，可设为 `2560x1440`。 |
| `run` 的输出目录参数 | `runs/keyframes` |

使用兼容方舟图片请求的网关时，把 `KEYFRAME_API_URL` 设为完整接口地址。每次运行写入独立目录。出现 `unknown` 时先核对平台是否受理，再决定重跑。`succeeded` 表示拿到一张可解码的图，背景是否发生漂移、角色是否对应参考图、站位是否准确仍需看生成结果。

## 离线验证

```sh
node --test keyframe_node_v1/test.mjs storyboard_workflow_v1/keyframe-quality.test.mjs storyboard_workflow_v1/keyframe-graph.test.mjs camera_setup_node_v2/transition.test.mjs
```

测试使用模拟网关、实际图片文件和本地请求组装，需要 ffmpeg 以及上文的 Python 环境。不会提交生图或视频任务，不能据此判断线上视觉模型的误判率。
