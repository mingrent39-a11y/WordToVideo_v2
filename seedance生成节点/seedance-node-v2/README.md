# Seedance Node V2

单镜视频执行节点。使用 Node.js 22.12+，真实读帧与交付需要 ffmpeg、ffprobe。复用相邻 V1 目录的协议、轮询和媒体运行时，以及分镜 V2 的结构校验器。无需语言模型或视觉审核服务。

## 本地使用

在本目录运行以下命令。校验和预览不读图片，也不发送请求。

```sh
node cli.mjs validate input.example.json
node cli.mjs preview input.example.json config.example.json
node --test node.test.mjs
```

准备实际的 input.json 和 config.json。图片路径相对于输入文件，示例中的 first.png 需自行替换。配置示例使用占位地址。项目环境变量 SEEDANCE_MODEL、SEEDANCE_ENDPOINT、SEEDANCE_STATUS_ENDPOINT_TEMPLATE、SEEDANCE_PROTOCOL 等优先于配置文件。密钥使用 SEEDANCE_API_KEY。提交前确认实际服务和模型，run 可能产生费用。

```sh
node cli.mjs run input.json config.json
node cli.mjs resume TASK_ID config.json
```

每次执行写入 output_dir 下的独立目录，含 events.jsonl、result.json 和成功交付的 MP4。pending 使用原 task_id 续查。unknown 表示提交结果不明，请先核对服务端记录，避免重复计费。仅瞬时查询失败自动重试。

## 模块接口

```js
import { createNode } from './node.mjs';
const node = await createNode(config, { inputDir, outputDir });
const result = await node.run(input);
```

模块调用方提供合并后的配置、输入和目录。createNode 初始化失败会抛错。run 和 resume 返回 output.schema.json 定义的结果，失败详情见 error.schema.json。submit 单独提交并立即返回任务 ID。buildRequest 用于预检，默认仅使用原始帧引用，执行时由运行时校验图片并转成 data URL。

## 工作台交接

- 由 storyboard_workflow_v1/seedance-plan.mjs 在过滤镜号前解析全序列。存在 video_spec 时使用 V2，旧项目沿用 V1。合并机位修正后将分镜 V2 的原始交付映射到 input.schema.json 的 shot_spec。
- 首帧必填。连续模式取下一镜首帧作为尾帧。手动指定连续但无尾帧时阻止提交，自动模式缺尾帧时回退单帧。
- 按原动作顺序保留对白标记、dialogues 和表演指导，允许空连续性约束。原始时长 2–15 秒，执行时长默认 4–15 秒。自动提示词按比例缩放动作时间，音乐默认关闭。手动 prompt 覆盖整段文本，包括其中的时间信息，仍校验原分镜。
- 工作台沿用既有视频网关配置。默认使用 Ark 协议时只需 tasks_url，newapi_video 另需 status_url。配置契约见 config.schema.json。
