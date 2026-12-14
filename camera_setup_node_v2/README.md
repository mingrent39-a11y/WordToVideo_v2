# 架设机位 Node V2

一次运行处理一场戏。根据分镜指定视图裁剪无人底图，所有镜头处理结束后再计算相邻关系。需要 Node.js 22+、ffmpeg、ffprobe 和仓库相邻的 shared、art_asset_node_v1 目录。无需安装 npm 依赖。

## 运行

在项目根目录执行。每次使用新的输出目录。以下命令使用示例像素框，全程离线。

```sh
node camera_setup_node_v2/cli.mjs scene_atlas_node_v2/examples/scene_package/scene.json storyboard_node_v2/examples/replay/delivery_packages/opening_camera.json runs/camera-example-v2 camera_setup_node_v2/boxes.example.json
```

在线模式读取项目根目录 .env 的 WORKFLOW_API_URL、WORKFLOW_API_KEY 和 WORKFLOW_MODEL。--live 会将每镜指定原图和分镜数据发往配置的 HTTPS Chat Completions 服务，产生按量费用。--review 可选，会额外发送原图和实际底图复核。默认并发 2。非法坐标、格式错误或复核拒绝共享一次重试机会。明确不可行、网络或鉴权错误不自动重试。

```sh
node camera_setup_node_v2/cli.mjs scene.json opening_camera.json out-001 --live
node camera_setup_node_v2/cli.mjs scene.json opening_camera.json out-002 --live --review
```

scene.json 使用场景图集 V2 包，相对路径必须指向包内文件。opening_camera.json 按镜号索引，自动读取同目录 first_frame.json 和 shot_spec.json，有则按镜号附带首帧、运镜及动作。不要跨场混装。默认按镜号自然排序。上游旧 transition_to_next 不覆盖本节点的判定。

手工框可用单镜 crop_box 或独立 boxes.json，均为原图整数像素对象 {x,y,width,height}，要求严格 16:9。手工框优先，不自动修改。未指定 --live 且缺少框时仅生成 preview。视觉模型使用另一套内部协议，见 [系统提示词](prompts/system.txt)。相对坐标先换算成像素，围绕框中心扩展为 16:9，边界处平移或舍去不足一组 16×9 的余量。明显偏离画幅的框要求重试。地标框可以跨出画面，程序检查数值合法性，实际语义由模型判断，建议首轮使用复核。

## 程序接口

```js
import './shared/project-env.mjs';
import {runCameraSetup} from './camera_setup_node_v2/node.mjs';
const results = await runCameraSetup({
  sceneFile, cameraFile, outputDir, live: true, review: false,
  concurrency: 2, forceCuts: ['scene_001_shot_003']
});
```

可传 order 指定镜号顺序，frames、specs 覆盖同目录辅助包，boxes 指定手工框。forceCuts 填明确要求硬切或时间跳跃的出镜镜号。可注入 vision 函数进行离线回放。需要重新决策衔接时，直接读取 crop-log.json 的作业数组，调用 transition.mjs 的 compare(当前作业, 下一作业)，无需再次推理。

## 交付

- camera_images/<镜号>.png 为实际裁剪图片。程序返回的 succeeded 项可直接作为首帧的 camera_setup，camera_base_image 是绝对路径。
- 全部成功才发布 camera_setup.json。每个镜号仅包含相对路径 camera_image 和 transition，表示到下一镜的关系，场末为 null。
- crop-log.json 记录尝试、原因、坐标、像素框、几何指标和状态，仅供内部排查。部分成功时不得跳过失败镜头拼接。退出码 0 全部成功，2 待补输入，1 运行错误。

同地点、同一源文件才比较几何。中心距离按较小框宽高分别归一化后取欧氏距离，要求 ≤0.40，宽度倍率 ≤1.80，交集占较小框 ≥50%。明确切镜优先，固定机位允许 1% 的位移与倍率误差。运镜文字仅作关键词辅助，无法可靠识别所有叙事跳跃，请使用 forceCuts 标注明确切点。

## 离线验证

在本目录执行 npm test 和 npm run stress。压力测试使用仓库内六份历史分镜和原图，注入模拟坐标，验证 45 镜文件交付及 38 对衔接。模拟结果不能用来评估模型取景质量。

## 视觉取景分级

新版 prompts/system.txt 先选取景框再评价偏差。exact 走正式裁剪与可选复核，partial 在 candidates/ 保留独立 PNG，返回 needs_input、preview_image 和 unmet_constraints，供人工审阅。候选不做二次模型复核，不参与正式衔接或首帧交付。impossible 只返回问题。完整决定记录在 crop-log.json。确认候选后可将日志里的 box 作为该镜手工像素框使用。

prompts/baseline.txt 保留上轮二分类提示词，供 live-stress.mjs replay 匹配历史请求。历史可行和不可行在回放时分别映射为 exact 和 impossible，仅用于重现旧结果，不能衡量新版表现。新一轮实测应使用独立的输出目录。
