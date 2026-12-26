# 场景图生成节点 V1

从剧本中选一个出镜地点，按制作画风和画幅生成一套无人环境底图。每套包含正面、反面、左侧、右侧 PNG 及对应地标说明。同一地点由多场戏共用。既有图集匹配、本地导入和单张换图都可以继续使用。

[职责与上下游协议](SPEC.md) · [输入样例](examples/input.json) · [空间设计样例](examples/design.json) · [System Prompt](prompts/system.txt) · [生图提示词组装](prompt.mjs) · [节点入口](node.mjs)

## 在工作台使用

1. 确认大纲并完成剧本拆场。打开「场景图集」，选中地点和画风。使用「自动匹配」时沿用剧本画风。
2. 点击「生成场景图 / 查看候选」。检查地点要求和排除道具，也可填写布景补充。例如“正面有圆形舷窗，左墙有橘色门，地面中央留出两人并排行走的空间”。
3. 点击「生成一套四视图」。文本模型设计空间，生图模型生成一张等分四宫格，程序拆分并校验。每次点击最多提交一次文本生成和一次图片生成，可能计费。关闭弹窗不会取消已提交的任务。
4. 点击图片看原图。面对正面向左、向右转 90°，再转身看反面，检查门窗、家具、地面、光源、时间和画风是否一致。检查拼缝、人物、文字与多余道具。方向有误时可交换图片，用「核对与修改说明」让地标描述和实图一致。需要重画时可复用上一套的布景补充。
5. 点击「采用这套四视图」后，这套图才会进入本机图集，并绑定到所选地点。其他地点的选择和已换过的单张图保留。缺图地点全部补齐后，图集节点再向分镜和机位交付。替换了空间说明或图片时，相关镜头可能需要重跑。

打开预览、浏览候选和连续执行都不会触发这个节点的模型调用。保留原选择只需关闭弹窗。手动改过的方向和说明在采用时保存，未提交的编辑随弹窗关闭丢弃。

## 独立运行

在仓库根目录使用 Node.js 22.16+。生成和测试需要 `ffmpeg`、`ffprobe`，Windows 可使用本项目 `tools/ffmpeg/bin` 中的便携版。无需安装本节点专属依赖。

离线查看生图请求和拟交付的 `scene.json`，无需密钥，不生成图片。

```sh
node scene_image_node_v1/cli.mjs scene_image_node_v1/examples/input.json --preview scene_image_node_v1/examples/design.json
```

在工作台「模型配置」中设置文本和图片网关。独立 CLI 读取项目环境变量，文本使用 `WORKFLOW_API_URL`、`WORKFLOW_API_KEY`、`WORKFLOW_MODEL`，图片使用 `WORKFLOW_IMAGE_API_URL`、`WORKFLOW_IMAGE_API_KEY`、`WORKFLOW_IMAGE_MODEL`。配置说明见 [环境变量示例](../.env.example)。每个生图网关需要支持单图输出和指定画幅。

以下命令会调用真实模型，需为每次生成指定尚不存在的输出目录。它只写候选文件，不会更改项目或导入图集。

```sh
node scene_image_node_v1/cli.mjs scene_image_node_v1/examples/input.json --live scene_image_node_v1/runs/sample-01
```

`runSceneImage(input, {model, imageConfig, outputDir, onProgress})` 成功时返回 `{status:"needs_review",scene,packageDir,grid}`。输入至少提供 `location` 和 `visual_style`。使用 `buildSceneImageInput(sceneInput, locationId, options)` 可从剧本交付包构造输入。`previewSceneImage(input, design, imageConfig)` 只校验并组装请求。

| 产物 | 用途 |
| --- | --- |
| `input.json`、`design.json`、`prompt.txt` | 本次输入、已校验的空间设计和最终生图提示词 |
| `grid.*` 原图和 `grid.json` | 复核四宫格、实际尺寸与裁剪框 |
| `scene_package/scene.json` | 与图集节点同一份场景输出协议，含单个地点 |
| `scene_package/<地点ID>/{front,back,left,right}.png` | 去掉接缝边缘并按制作画幅裁出的独立图片 |

默认横屏请求 3072×1728，竖屏 1728×3072，方形 2048×2048。按模型实际返回尺寸居中裁切，保留每格约 98% 的边长，避免中线混入底图。返回画幅偏差超过 6%、单视角短边不足 256 像素、图片损坏或完全重复时不交付。自动检查无法判定真实的三维方位、细微投影或描述是否完全准确，采用前应以画面为准。

## 工作台接口

工作台由 [scene-images.mjs](../storyboard_workflow_v1/scene-images.mjs) 管理项目候选。公共参数为 `session_id`、`location_id` 和 `style`。同一轮查询、生成和采用使用同一画风，可传 `auto`。

| 请求 | 约定 |
| --- | --- |
| `GET /api/scene-images` | 用查询参数指定项目及地点，返回 `input`、`base_id`、当前条件下的 `candidates`，按生成时间倒序 |
| `POST /api/scene-images/generate` | JSON 中带公共参数、`base_id`、新的 UUID `request_id`、可选 `brief`。返回 202，随后用 GET 查看进度 |
| `POST /api/scene-images/adopt` | JSON 中带公共参数、`base_id`、`candidate_id`。可提交 `description` 和 `views`。若提交 `views`，四个方向各含 `source` 和 `description`，四张图各使用一次。返回 `atlas_id` 及更新后的项目阶段 |

候选存于项目 `scene_image_candidates/` 下，`job.json` 记录进度和已采用的修订。生成中是 `running`，可预览是 `needs_review`，当前选用的一套标注 `current:true`。失败返回 `failed`，服务中断或生图回执不明返回 `unknown`。先核对网关记录，再决定是否手动生成新的一套。同一地点同时只运行一个任务，重复提交同一请求编号不会再调用模型。项目版本发生变化时应重新读取候选。服务端只从本项目的候选目录取图，并核对每张图片的摘要。

## 离线验证

```sh
node --test scene_image_node_v1/test.mjs storyboard_workflow_v1/scene-images.test.mjs
```

测试用模拟网关和本地合成图，实际执行裁切、导入隔离图集、项目版本切换、重新打开项目和机位裁剪。
