# 架设机位 Node V2

一次运行处理一场戏。根据分镜指定视图裁剪无人底图，所有镜头处理结束后再计算相邻关系。需要 Node.js 22+、ffmpeg、ffprobe 和仓库相邻的 shared、art_asset_node_v1 目录。无需安装 npm 依赖。

## 运行

在项目根目录执行。每次使用新的输出目录。以下命令使用示例像素框，全程离线。

```sh
node camera_setup_node_v2/cli.mjs scene_atlas_node_v2/examples/scene_package/scene.json storyboard_node_v2/examples/replay/delivery_packages/opening_camera.json runs/camera-example-v2 camera_setup_node_v2/boxes.example.json
```

在线模式读取项目根目录 .env 的 WORKFLOW_API_URL、WORKFLOW_API_KEY 和 WORKFLOW_MODEL。--live 会将每镜指定原图和分镜数据发往配置的 HTTPS Chat Completions 服务，产生按量费用。partial 自动发送原图和实际裁剪图复核，--review 将复核扩大到其他正式取景。默认并发 2。非法坐标、取景格式错误、误把首帧道具判为底图缺失或 exact 复核拒绝共享一次纠错机会。原图缺失、鉴权失败和确实无法取景时停止。

```sh
node camera_setup_node_v2/cli.mjs scene.json opening_camera.json out-001 --live
node camera_setup_node_v2/cli.mjs scene.json opening_camera.json out-002 --live --review
```

scene.json 使用场景图集 V2 包，相对路径必须指向包内文件。opening_camera.json 按镜号索引，自动读取同目录 first_frame.json 和 shot_spec.json，有则按镜号附带首帧、运镜及动作。不要跨场混装。默认按镜号自然排序。上游旧 transition_to_next 不覆盖本节点的判定。

制作画幅默认为 `16:9`。竖屏和方形传 `--aspect=9:16` 或 `--aspect=1:1`，程序接口使用 `aspectRatio`。工作流从定稿的制作设置取值。手工框可用单镜 `crop_box` 或独立 `boxes.json`，均为原图整数像素对象 `{x,y,width,height}`，必须符合目标比例。手工框优先，程序不会自动修改。缺少框且未指定 `--live` 时仅生成预览。

视觉模型使用另一套内部协议，见[系统提示词](prompts/system.txt)。相对坐标先换算成像素，围绕框中心扩展为目标比例，在边界处平移或舍去不足一组的余量。明显偏离画幅的框要求重试。地标框可以跨出画面，程序检查数值合法性，实际构图仍需复核。

## 程序接口

```js
import './shared/project-env.mjs';
import {runCameraSetup} from './camera_setup_node_v2/node.mjs';
const results = await runCameraSetup({
  sceneFile, cameraFile, outputDir, live: true, review: false,
  concurrency: 2, forceCuts: ['scene_001_shot_003']
});
```

工作流使用内存对象传递分镜信息。场景包的相对图片路径以 `sceneRoot` 为根。以下参数中的 `cameras`、`frames`、`specs` 均按镜号索引。

```js
const results = await runCameraSetup({
  scene, sceneRoot, cameras, frames, specs, outputDir, vision, diagnostics: false
});
```

直接从 `results[i].meta` 取原图路径、视图 ID、裁剪框和取景说明。内存入口不扫描同目录的 JSON。传入 `diagnostics: false` 可关闭裁剪日志，仍产出图像和成功清单。

文件入口可传 order 指定镜号顺序，frames、specs 覆盖同目录辅助包，boxes 指定手工框。forceCuts 填明确要求硬切或时间跳跃的出镜镜号。可注入 vision 函数进行离线回放。需要重新决策衔接时，直接读取 crop-log.json 的作业数组，调用 transition.mjs 的 compare(当前作业, 下一作业)，无需再次推理。

## 交付

- camera_images/<镜号>.png 为实际裁剪图片。程序返回的 succeeded 项可直接作为首帧的 camera_setup，camera_base_image 是绝对路径。
- 全部成功才发布 camera_setup.json。每个镜号仅包含相对路径 camera_image 和 transition，表示到下一镜的关系，场末为 null。
- crop-log.json 记录尝试、原因、坐标、像素框、几何指标和状态，仅供内部排查。部分成功时不得跳过失败镜头拼接。退出码 0 全部成功，2 待补输入，1 运行错误。

同地点、同一源文件才比较几何。中心距离按较小框宽高分别归一化后取欧氏距离，要求 ≤0.40，宽度倍率 ≤1.80，交集占较小框 ≥50%。固定机位额外要求中心距离 ≤0.03、宽度倍率 ≤1.04，给轻微裁剪偏差留出余量。阈值为经验值，可在[边界测试](transition.test.mjs)中核对。

`forceCuts` 和明确的后续切镜优先。「切到远景后固定」描述本镜开场，「不变焦」仍按固定机位处理。文字识别依靠关键词，分镜与实际意图有差异时可在工作台逐镜覆盖。运行时 `transition_analysis` 保存判定原因和可计算的几何指标，便于核对首帧是否沿用前镜。

## 离线验证

在本目录执行 npm test 和 npm run stress。压力测试使用仓库内六份历史分镜和原图，注入模拟坐标，验证 45 镜文件交付及 38 对衔接。模拟结果不能用来评估模型取景质量。

## 视觉取景分级

分镜、取景和复核共用[底图规则](../shared/storyboard/plate.mjs)。固定地标须有原图依据，人物、随车船移动的部件和剧情道具需要预留空间。旧分镜把部件误列为必留项时，结合首帧道具名称与状态判断是否值得重看。仅在获得有效裁剪框并完成像素校验后才能交付。复核意见不会改写原始分镜。

有明确 first_frame.content 时，取景参考完整动作，复核独立检查开场构图、站位、关键道具和活动空间。复核请求不传后续运镜、动作序列或前一次模型的偏差说明，后续表演风险保留在部分匹配警告中。缺少首帧描述时沿用完整分镜复核。

exact 默认直接交付。partial 在通过像素校验和裁剪后正式交付，附带 warning 和 unmet_constraints。复核意见仅供参考，拒绝、超时或响应异常均记录警告，不再触发重复取景。impossible 仍阻断并报告未满足条件。缺失原图、无效框、裁剪失败不会发布底图。完整决定记录在 crop-log.json。

工作台在相同任务失败续跑时复用已交付镜头的框与警告，按输入、复核选项和原图内容校验，重新裁图并计算衔接。

prompts/baseline.txt 保留上轮二分类提示词，供 live-stress.mjs replay 匹配历史请求。历史可行和不可行在回放时分别映射为 exact 和 impossible，仅用于重现旧结果，不能衡量新版表现。新一轮实测应使用独立的输出目录。
