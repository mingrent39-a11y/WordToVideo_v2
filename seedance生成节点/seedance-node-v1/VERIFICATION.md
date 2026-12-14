# 验证记录

## 2026-12-11：Seedance 右侧逐镜 Prompt 字段编辑

在右侧节点交付包下新增全镜号选择和字段表单，展示实际 Prompt 的场景、运镜、角色、动作时间、台词、道具及连续性等字段。
共用原有逐镜 Prompt 保存和生成通路；切镜保留草稿，支持增删数组项、撤销修改和恢复自动拼装。
保留首帧/Seedance 原有整段文本编辑，兼容不能解析为 JSON 的旧 Prompt。修改字段总时长时同步生成时长。

验证：5 个纯内存字段交互测试、原有面板冒烟、78 个节点离线检查通过；工作流纯离线测试 29 个通过。
覆盖字段保存进入实际请求组装、切镜草稿、重新读取、保存失败保留、旧文本兼容、非法数字、时长同步与撤销后的控件复原。
本轮没有启动或重启服务，没有提交模型生成请求。

## 2026-12-10（北京时间，第十一轮）：整段 14 镜出片；工作台轮询停滞时由 agent 接管收片

现象：edy 19:19 在工作台一次提交 S01-02～14（并发 4）。服务端只提交了 2～5 四条，19:20 后
`workspace_state.json` 再无写入；上游 2～5 在 19:26 已出片，但工作台始终没收回（疑似服务轮询卡死/进程退出）。

处理：
- 19:31 用只读脚本（GET 查询 + 下载）从网关直接收回 S01-02～05 四条，转码 1080p/24 落盘 `06_video/<镜号>/`，
  补写 `seedance_stage`；提交任务的原 task_id 取自各镜 `events.jsonl`。
- 19:46:03 用 `tools/submit-now.mjs` 把剩余 S01-06～14 共 9 条直接提交（同一套 prepareFrames + buildRequest，
  只提交不等待，task_id 写回各镜 events.jsonl）。
- 19:45–19:57 用 `tools/collect-videos.mjs` 轮询收片：就绪即下载、转码交付、合并状态。

### 结果

- **14/14 全部交付**：S01-01～14 各一条 `*-delivery.mp4`，全部 1920×1080/24fps，时长与分镜一致
  （8/4/4/4/5/11/4/4/7/7/5/5/7/4 秒），`seedance_stage.all_ready = true`；
- 节点测试 72/72；core/cli/sequence/server 语法检查通过；
- 工具脚本留在 `storyboard_workflow_v1/tools/`（submit-now.mjs 已提交的镜会跳过，防重复提交/计费；
  collect-videos.mjs 只做 GET，可重复运行）。

### 未执行 / 已知问题

- 工作台轮询为何停滞没有定位（服务端不在本机可观测范围）；症状是只写启动快照、之后静止。
- 首尾帧效果仍未系统验收；本轮 S01-13（continuous）等可以后补比对。

---

## 2026-12-10（北京时间，第十轮）：修复浏览器打不开生成的视频

现象：工作台面板里 L 视频卡片播放器空白/报错。

根因：`/api/media` 的 `MIME_MAP` 只有 png/jpg/jpeg/webp，`.mp4` 走"不支持的文件格式"分支直接 **400**；
图片能看、视频全被拒。另外原实现不处理 `Range` 请求，Safari 播放 `<video>` 必须拿到 206。

改动：`MIME_MAP` 增加 `mp4/m4v/mov/webm`；媒体接口支持 `Range: bytes=a-b`（206 + `content-range` +
`accept-ranges: bytes`，流式读取，客户端断开即销毁流），全量请求仍 200 并带 `content-length`；
错误文案改为"不支持的文件格式"。

### 已执行（本机起 3791 实测）

- 视频全量：`200 video/mp4`，5,548,898 字节；
- `Range: bytes=0-1023` → `206`，`content-range: bytes 0-1023/5548898`，`content-length: 1024`；
- `Range: bytes=1000000-1999999` → `206` 1,000,000 字节；
- 首帧 PNG 仍 `200 image/png`，未回归。

### 未执行

- 没在真实浏览器里播放过（本机 curl 验证协议层）。

---

## 2026-12-10（北京时间，第九轮）：按需勾选镜头并行生成

改动：Seedance 面板新增「选择镜头并行生成」：逐镜勾选框（没首帧的不可选，状态显示 已生成/未生成/生成中/缺首帧）、
全选 / 选未生成 / 清空、以及「并行生成所选（N）」和「生成全部（N）」两个入口；选中集合随会话切换清空。
服务端接口本来接收任意 `shot_ids`，本轮只改 UI 与选择状态。

### 已执行

- 工作台渲染冒烟 32/32：勾选框渲染与可用性、未勾选计数为 0、勾选后计数为 1 且按钮可用、
  点击只提交勾选镜头（`runSeedanceShots(['S01-01'], 4)`）、清空后归零；原有的生成全部、画廊、Prompt 用例不回归。
- `node --check ui/workbench.js` 通过；`node tests/run.mjs` 72/72（节点未改）。

### 未执行

- 没在真实浏览器里点过；没真跑多镜并行（花钱，等 edy 决定）。

---

## 2026-12-10（北京时间，第八轮）：并行生成 + 每出一镜即时展示与落盘

改动：
- 工作台 Seedance 面板新增「并行生成全部镜头（N）」，一次提交所有有首帧的镜头，默认 4 镜并行
  （请求 `concurrency` 覆盖，上限 8）；`runSequence` 原本就支持并发 worker，这次把 UI 接上。
- 服务端每镜完成即 `publish`：写进 `job.stream_results` 与 `workspace_state.json` 的 `seedance_stage`，
  前端 1.5 秒轮询，出片即在「视频结果（x/y）」画廊里可播、并显示本地保存路径；刷新不丢，重跑单镜只替换该镜。
- 保留旧结果：新任务只覆盖本次提交的镜头。

### 已执行

1. 工作台渲染冒烟 25/25：并行按钮、点击回调 `runSeedanceShots(镜头列表, 4)`、画廊计数与"生成中"状态、
   本地路径展示。
2. `node --check` 全绿；`node tests/run.mjs` 72/72（并发 worker 行为由既有"单镜失败不影响其他镜头"用例覆盖）。
3. 服务端实测：dry-run 3 镜编排正确；`/api/session/state` 返回 `seedance_stage`；19:07 edy 在工作台真跑的
   S01-01（continuous）状态 succeeded，产物 `06_video/S01-01/*-delivery.mp4` 已落盘。

### 未执行

- 没有真跑"多镜并行"（要花钱）；并行只验证到 UI 接线与离线 worker 行为。
- 首尾帧钉帧效果：19:07 那条结尾帧与指定尾帧（S01-02 首帧）构图一致，开头帧仍与首帧有出入（缺"你好"海报、
  老师不在门口）。不能区分是模型服从度问题还是角色未生效——这条任务的服务器启动时间早于角色默认值改动就无法判定。

---

## 2026-12-10（北京时间，第七轮）：按官方文档修正图片角色——首尾帧模式被自己降级了

问题：continuous 镜头真的会把首尾帧钉住吗？此前实测 S01-02 对上了、S01-01/03 没对上。

依据（火山方舟《创建视频生成任务》官方文档，2026-12-10 抓取
`https://docs.volcengine.com/docs/ark/create-video-generation-task-api`）：

- 三种互斥场景：**图生视频-首帧**（1 张图，`role: first_frame` 或省略）、
  **图生视频-首尾帧**（2 张图，`role` **必填**：`first_frame` + `last_frame`）、
  **参考图模式**（每张图 `role: reference_image`）。
- 原文："若需严格保障首尾帧和指定图片一致，优先使用图生视频-首尾帧（配置 role 为 first_frame / last_frame）"。
- 首尾帧宽高比不一致时以首帧为主，尾帧自动裁剪（与我们的同画面数据基本无关）。

结论：`NewApiVideoClient` 适配层默认把所有图统一改成 `reference_image`，等于把请求**降级成参考图模式**，
模型只把图当参考——这就是首尾帧钉不住的真正原因（S01-02 对上属偶然）。

改动：`image_role` 缺省值从 `reference_image` 改为 `"ark"`（原样发方舟角色）：
- continuous → `first_frame` + `last_frame`（首尾帧模式）；
- cut → 只有 `first_frame`（首帧模式）；
- 显式配置 `image_role`（如 `reference_image`）时仍统一替换，保留逃生口。
`config.newapi.example.json` 同步改为 `"ark"`；`metadata` 兜底块角色一致。

### 已执行

1. `node tests/run.mjs` → **72/72 通过**。改写的两条断言：网关请求默认角色为 first_frame/last_frame；
   首帧模式单图 role=first_frame；显式 `reference_image` 仍可统一替换；空串回落 `"ark"`。
2. 离线组装（新建的 config + 5 秒样镜头）：continuous 请求 `content` 与 `metadata` 均为
   `['first_frame','last_frame']`；cut 为 `['first_frame']`；`seconds: "5"`、`duration: 5` 未变。
3. 未提交任何生成任务。

### 未执行

- 改完后没有真跑验证首尾帧是否真的钉住（要花钱）；验证方式：一条 continuous，比对开头帧↔首帧图、
  结尾帧↔尾帧图。另外网关对 `first_frame`/`last_frame` 的转发是否原样，只能靠出片效果确认。

---

## 2026-12-10（北京时间，第六轮）：垫图与尾帧实证 + 一次严重的探测事故

问题：工作台提交时，首帧/尾帧图片是否真的进请求？continuous 是否真的拿下一镜首帧当尾帧？

### 已执行（只读，不提交）

1. 按工作台同一条路径（`attachVisualResults` → `planFromSheet` → `prepareFrames` → `buildRequest`）组装请求：
   - `S01-01`（continuous）：2 张图，`first_frame` = 本镜首帧 keyframe-DvBOOH（2,172,603 字节），
     `last_frame` = 下一镜 S01-02 首帧 keyframe-XVSGW8（2,333,060 字节），base64 解码后 sha256 与源文件一致；
   - `S01-02`（continuous）：尾帧 = S01-03 首帧 keyframe-EwqlPX，同样逐字节一致；
   - `S01-04`（cut）：1 张图。
   → 垫图确实随请求提交，continuous 的尾帧确实取下一镜首帧。
2. 已有真实样片比对（S01-01 continuous，09:26 那条）：结尾帧 vs S01-02 首帧 SSIM 0.441，vs 自己首帧 0.459，
   两边都偏低、没有明显收敛到"尾帧"。说明**网关侧**（默认 `image_role: reference_image`）大概率没把第二张
   当最后一帧。
3. 新增 `image_role: "ark"`：保留 `first_frame` / `last_frame` 角色名原样发网关（其余值仍统一替换）。
   72/72 测试通过。

### 事故（如实记录）

用"无效图片 + 各种 role 名"探测网关是否会拒绝角色名，本以为 r2v 会先校验图片返回 400（旧结论）。
**dev 主机这次全部受理并出片**：`last_frame` / `first_frame` / `reference_image` / `bogus_role_xyz`
四条 6 秒任务全部 succeeded。取消接口不存在（`DELETE /v1/videos/{id}` → 405，`/v1/video/generations/{id}` → 404）。
计费 `total_usage` 从 179,526.467 降到 179,280.828，**净支出 245.64 单位**（约 61.4/条）。
结论：该网关对图片内容和 role 名都不做提交前校验，**任何 POST 都会建任务计费**；旧的"无效图探测"经验作废。

---

## 2026-12-10（北京时间，第五轮）：工作台直接提交视频

改动：server 新增 `POST /api/node/seedance`（带 `dry_run`），复用序列编排与 `SeedanceNode`，逐镜一条；
产物落 `项目目录/06_video/<镜号>/` 与 `06_video/results.json`，结果随 `workspace_state.json` 的
`seedance_stage` 恢复；工作台「Seedance 视频」面板的「提交视频任务」从写死禁用改为可用，完成后内嵌播放器；
`persistedStages` 增加 `seedance_stage`。顺带修了快照不同步：之前重标的 continuous/cut 与整数时长只写进了
`05_final_storyboard_sheet.json`，工作台读的 `workspace_state.json`、`05_media/storyboard_with_frames.json`
还是旧值，用户在工作台里看到/提交的仍是全 cut。三份都已同步（各留 `.bak`）。

### 已执行

1. `node tests/run.mjs` → 71/71 通过；`node --check` 通过 server.mjs、workbench.js、内联脚本。
2. 工作台渲染冒烟 12/12：提交按钮在有首帧时可用、点击回调 `runSeedanceShot(镜头)`、已完成镜头显示
   `<video>` 并标明首尾帧模式、缺首帧时禁用并说明原因。
3. server 实测（3791 端口，对 `outline-8720c212`，`dry_run: true`，不花钱）：
   - 同步后编排正确：`S01-01 continuous`（尾帧 = `S01-02` 首帧）、`S01-03 continuous`（尾帧 = `S01-04` 首帧）、
     `S01-04 cut`；
   - 用户已保存的 `S01-01` Prompt 覆盖被识别（`prompt_source: override`），其余为 `generated`；
   - 未知镜号 400；缺首帧镜号 400（未构造，代码路径与未知镜号同一处拦截）。
4. 冒烟/测试产生的 `07_video_prompts.json` 测试数据已清理；`S01-01` 的真实覆盖是用户自己保存的，未动。

### 未执行 / 仍未验证

- 没有从工作台真提交一条（要花钱，等 edy 决定）；按钮到 `POST /api/node/seedance` 的接线只经过 dry-run 与冒烟。
- 服务端重启后 `seedance_stage` 的恢复没演练过；运行中的任务重启会标 interrupted，已生成的视频文件仍留在 `06_video`。
- 同一会话运行视频任务期间，别的节点会被 409 拦下（沿用现有锁），UI 有提示但没做过并发点击测试。

---

## 2026-12-10（北京时间，第四轮）：生成前可编辑视频 Prompt

改动：单镜输入支持可选 `prompt` 整段覆盖；序列读写 `<分镜目录>/07_video_prompts.json`；
工作台「Seedance 视频」面板从只读 `pre` 改成可编辑 `textarea`（保存 / 恢复自动生成），
server 新增 `GET /api/node/seedance/prompts`、`POST /api/node/seedance/prompt`，并把 `video_prompts`
带进 `/api/session/state`。

### 已执行

1. `node tests/run.mjs` → **71/71 通过**（新增 3 条：覆盖原样发送且网关 prompt 同步、空串/非字符串被拒、
   覆盖进编排并标 `prompt_source`）。
2. server 实测（新起 `WORKFLOW_PORT=3791`，对旧项目 `outline-8720c212`）：
   - 保存 → `{"ok":true,"prompts":{"S01-01":"测试覆盖：老师在黑板前转身，手指点向 Oliver"}}`，落盘
     `07_video_prompts.json`；
   - 读取接口与 `/api/session/state` 的 `video_prompts` 一致；
   - `S01-99` 之类的未知镜号 → 400 `找不到这个镜头`；
   - 传 `prompt: null` → `prompts: {}`，覆盖被删掉（恢复自动生成）；
   - 测试结束后已删除该覆盖文件，项目目录没有留下测试数据。
3. 节点读覆盖：对同一项目 `sequence-plan --shots S01-01` → `prompt_source: override`；
   `sequence-dry-run` 产出的 `request.json` 里 `prompt` **逐字等于**改过的文本，
   时长仍为 8、参考图仍为 2 张（首帧 + S01-02 首帧）。
4. 工作台渲染冒烟（`storyboard_workflow_v1/seedance-prompt.smoke.mjs`，最小 DOM 替身、无浏览器）：
   面板渲染出绑定镜号的 textarea、预填自动 Prompt、保存/恢复按钮、状态行；
   输入即解锁保存；点保存会 POST 到 `/api/node/seedance/prompt`，提交的是编辑框原文。10/10 PASS。

### 未执行 / 仍未验证

- 没有在真实浏览器里点过；冒烟用 DOM 替身，能证明渲染字符串与事件接线，不能证明手感与样式。
- 用改过的 Prompt 真跑一条视频：没有做（按 edy 要求只给能力）。
- 覆盖与"分镜重跑"的关系：重跑分镜会重写 `05_final_storyboard_sheet.json`，但 `07_video_prompts.json`
  不会被清理——镜号变了会留下无效覆盖，节点会给 warning（`Prompt 覆盖里有这个镜号，但分镜表里没有它`）。

---

## 2026-12-10（北京时间，第三轮）：多镜序列 + 真跑一条

改动：新增 `sequence.mjs`（读分镜 run 目录、`planSequence` 编排、逐镜执行）；`core.mjs` 加纯函数
`planSequence`；`configFromEnv` 增加 `SEEDANCE_CONCURRENT_TASKS → concurrent_tasks`；CLI 增加
`sequence-plan` / `sequence-dry-run` / `sequence-run`。

编排规则：`transition_to_next: "continuous"` → 本镜首帧作首帧、下一镜首帧作尾帧；`cut` / `scene_end` /
没有下一镜 → 只发首帧；下一镜缺首帧时降级首帧模式并记 `next_first_frame_missing`；本镜缺首帧标 `blocked`。

### 已执行

1. `node tests/run.mjs` → **67/67 通过**（新增 9 条：continuous/cut 编排、缺下一帧降级、未写 transition、
   镜号重复/空序列、编排结果进请求后的角色顺序、blocked 不调用节点、单镜失败保留 task_id、dry-run 汇总、
   并发数映射）。原有 58 条断言一条未改。
2. `node --check` 通过 core.mjs、sequence.mjs、cli.mjs、runtime-node.mjs。
3. 对真实分镜 run `storyboard_workflow_v1/workflow-run-20261202-152507-25892` 执行：
   - `sequence-plan` → 解析到 `outline-e2c75d38/05_final_storyboard_sheet.json`，16 镜全部 `cut`
     （该分镜表 15 处都写 cut，最后 S01-16 是 scene_end），`blocked: 0`；
   - 首帧路径重定位生效：分镜结果里记录的是 `/Users/edy/agent node/...`，本地挂载在
     `/Users/edy/Desktop/agent node/...`，节点按 `05_media/...` 之后的部分重定位并全部找到；
   - `sequence-dry-run --shots S01-06` → `prepared`，请求含 `prompt`、`seconds:"4"`、单张
     `reference_image`，完整请求写进 `shots/S01-06/request.json`，终端输出不含 Base64。
4. **真跑一条（2026-12-10 16:59–17:03，约 3 分 52 秒）**：`sequence-run --shots S01-06` 走 newapi_video：
   - `task_id`：`task_ybdAZA1bhZvAxLwfLle9Iha7emyyn1mh`，状态 `succeeded`；
   - 源片 1280×720 / h264+aac / 4.04 秒，交付片 1920×1080 / 24fps（`SEEDANCE_TRANSCODE_DELIVERY=1`）；
   - 内容与 S01-06 的 shot_spec 对得上：黑板居中写 "Oliver" 并带粉笔下划线、世界地图在画左、
     Miss White 米色开衫立于讲台与黑板之间；结尾镜头轻摇上移，她的手举着粉笔点向黑板上的名字；
   - 落盘路径：`runs/2026-12-10T08-59-30-052Z-...-seq/shots/S01-06/`，序列级另有 `plan.json`、`result.json`、`events.jsonl`。

### 未执行 / 仍未验证

- **首尾帧模式（continuous）没有真跑**：这份分镜表 16 镜全标 cut，没有一个真实 continuous 对。
  编排逻辑只有离线用例覆盖；网关拿到两张图时是否真的当作"首帧/尾帧"，仍未现场验证。
- 网关是否识别 `first_frame` / `last_frame` 角色名（默认统一发 `reference_image`）依旧未验证。
- `concurrent_tasks > 1` 的并发提交没有试过；一次只用一条。
- 序列中途被杀后的恢复路径：`task_id` 会写进 `events.jsonl`，可用 `cli resume` 续查，但没有专门演练过。

---

## 2026-12-10（北京时间，第二轮）：换成 .env 的 VideoStudio 连接结构（dev 主机）

改动：`agent node/.env` 的 seedance 段按 VideoStudio 那份结构重写（`SEEDANCE_API_BASE` / `_ENDPOINT` / `_STATUS_ENDPOINT_TEMPLATE` / `_SOURCE_SN` / 各超时 / generation_config / 转码交付），CLI 改为 `configFromEnv` 统一映射。

### 已执行

1. `node tests/run.mjs` → **58/58 通过**（新增 5 条：秒→毫秒换算、provider→协议、env 覆盖文件、camera_fixed、allow_http 地址守卫）。
2. `node --check` 通过 4 个文件；`dry-run` 用真实图跑通，请求体确认含 `prompt`、`seconds:"6"`、`ratio:16:9`、`resolution:720p`、`watermark:false`、`camera_fixed` 缺省（auto 不发）、图片角色 `reference_image`。
3. dev 主机探测（`new-api.dev.service.yuaiweiwu.com`）：
   - **https 25 秒超时，http 46 毫秒返回**——该主机只开 80 端口，代码里因此要求显式 `SEEDANCE_ALLOW_HTTP=1`；
   - `GET /v1/models` + 新 key → 200，可见 `doubao-seedance-2-0-fast-260128`（**没有 mini**，与生产主机不同）；
   - 错误 key → 401 `Invalid token`；
   - 节点自己的 `client.submit` 打无效图请求 → 400 `InvalidParameter: Invalid base64 image_url`，`SUBMIT_REJECTED`，错误里不含密钥；
   - 节点自己的 `client.query` 打假 ID → `QUERY_UNAVAILABLE` + 404 `Task not found`，证明 status 模板与 http 传输都通。
4. 结论：连接、鉴权、路由、错误解析在 dev 主机上全部可用；不再依赖生产主机 `newapi.yuaiweiwu.com`。

### 未执行

- **这次没在 dev 主机上真跑一条生成**（要花钱，等 edy 决定）。也就是说：dev 主机的出片质量、返回形状是否与生产一致，仍未现场验证。
- 转码交付（1080p/24）没有用真实成片跑过，只用 ffprobe 验证了逻辑存在。
- `SEEDANCE_DURATION` 不参与：节点要求镜头显式时长。

---

## 2026-12-10（第一轮）：网关适配 + 真跑一条


### 已执行

1. `node tests/run.mjs` → 53/53 通过（Node v22.23.5）。其中 38 项是原有用例，15 项是本次新增的网关用例；原有用例的断言一条没改。
2. `node cli.mjs preview` / `dry-run` 在真实 Node 下跑通。dry-run 用真实 1536×1024 PNG（2.75 MB）走完读图、ffprobe/ffmpeg 解码和请求组装，产出 `status: "prepared"`：
   - 请求体含 `prompt`、`seconds: "6"`（字符串）、`metadata`，图片角色 `reference_image`；
   - 事件日志里的 `request_parameters` 只留 model/ratio/watermark/duration/seconds，不含密钥和 Base64。
3. 真实网关探测：
   - `GET /v1/models` → 200，密钥可见 `doubao-seedance-2-0-fast-260128`、`doubao-seedance-2-0-mini-260615`；
   - 错误密钥 → 401 `Invalid token`；
   - 缺 `prompt` → 400 `prompt is required`；`seconds` 传数字 → Go 反序列化错误；
   - 用节点真实组装出的请求体（把 duration 改成 0 / 3、图片换成无效 base64）→ 400，报错指向 `duration` 与 `base64 image_url`，说明请求形状已被网关接受并转发上游，而不是被字段校验拦下；
   - 状态查询用不存在的任务 ID → 404 `Task not found`，确认 `/v1/videos/{task_id}/content` 路由存在。
4. `node --check` 通过：core.mjs、runtime-node.mjs、cli.mjs、tests/cases.mjs。
5. **一次意外提交（如实记录）**：用 `NewApiVideoClient.submit` 发了一条 `duration: 0`、**不带参考图**、`prompt: "probe"` 的请求，本意是验证错误解析，结果网关**接受并回了任务 ID**——不带图走的是文生视频，网关不再校验时长。脚本没有保留响应体，任务 ID 丢失，无法取消。
   - 事发 90 秒后 `GET /v1/dashboard/billing/usage` 的 `total_usage` 未变化（前后都是 8598.1842），判断上游大概率按参数错误失败、未计费；但没有任务 ID 就无法最终确认。
   - 结论：**「非法请求不会被受理」只对带图（r2v）路径成立**。以后免费探测只能走下面两条：查询类 GET，或带一张无效图片的 POST。不要用 client.submit 发"看起来会失败"的请求。

6. **真实生成一条（2026-12-10 15:52–16:02）**：`node cli.mjs run` 走 newapi_video 协议，输入为真实关键帧（1536×1024 PNG）+ `input.example.json` 的 6 秒分镜，结果 `succeeded`：
   - `task_id`：`task_wt9dQoXHoOuMAnu2cf8wOdp1ENoW1cYa`，提交到出片约 9 分 20 秒；
   - 成片：1280×720、h264 + aac、6.08 秒、2.67 MB，ffprobe 与 ffmpeg 解码均通过；
   - 画面内容与镜头 JSON 对得上：棕发戴眼镜穿米色开衫的女老师抱着英语课本、藏蓝白条纹运动外套的男孩举手提问、黑板在画左、角落有足球、远景有背景同学；后半段老师屈臂展示力量，人物与道具连续；
   - 说明 `prompt`（镜头 JSON 原文）+ `content` + `reference_image` 这条路真的能出片，不只是协议通。
   - 计费观察：`/v1/dashboard/billing/usage` 的 `total_usage` 在这条完成前后从 8598.1842 变为 8592.7368（该字段是**递减**的，应理解为剩余额度而非累计用量），本条 6 秒合计约 5.45 个单位。

### 未执行 / 仍未验证

- `first_frame` / `last_frame` 角色名是否被网关识别（默认统一发 `reference_image`，出片正常，但首尾帧是否被当作"首帧/尾帧"而不是"两张参考图"，没有单独验证）。
- `generate_audio` 是否真正生效：成片带 aac 音轨，但本次配置没有发 `generate_audio`，无法区分是模型默认还是字段作用。
- 计费单位的确切含义（5.45 个单位对应多少元），以网关账单为准。
- 视频内容质量与时空连续性的系统性验收（只做了单条人工目视）。

---

## 2026-11-18（历史）：独立 JS 引擎下的核心检查

### 已执行

1. PASS：合法输入通过且不被修改
2. PASS：非对象输入不崩溃
3. PASS：缺少尾帧被定位
4. PASS：未知字段被拒绝而非丢弃
5. PASS：字符串 false 不能替代布尔 false
6. PASS：NaN Infinity 布尔值和数字字符串不是有效时间
7. PASS：开始为负数、结束不大于开始、动作超时均被拒绝
8. PASS：角色 ID 重复被拒绝
9. PASS：空动作被拒绝，无道具空字符串允许
10. PASS：动作时间可重叠、可有空档；不做语义判断
11. PASS：一次收集多个输入错误
12. PASS：请求完整保留字段内容、首尾帧角色和时长
13. PASS：关闭 BGM 不会关闭全部同步声音
14. PASS：输入键顺序不同仍生成相同提示词
15. PASS：小数总时长不被偷偷取整
16. PASS：无效输入不会读图或调用接口
17. PASS：图片检查失败不会提交任务
18. PASS：dry-run 准备完整请求但零次提交
19. PASS：模拟生成成功且保存后才返回成功
20. PASS：排队和运行会继续查询而非重复提交
21. PASS：提交网络异常标为 unknown 且不自动重发
22. PASS：提交 500 标为 unknown，400 为明确拒绝
23. PASS：成功响应缺少任务 ID 不会盲目重发
24. PASS：本地等待超时保留 ID，不能误报远端失败
25. PASS：查询网络错误可以恢复，POST 始终只有一次
26. PASS：生成 failed、cancelled、expired 正确终止且不下载
27. PASS：未知状态和成功但缺视频地址不会被当成已交付
28. PASS：查询响应任务 ID 不匹配被拒绝
29. PASS：下载失败保留原任务 ID，resume 只查询和保存
30. PASS：任务提交后记录失败仍返回任务 ID
31. PASS：异步读图时外部修改输入不影响既定请求
32. PASS：配置的模型时长限制会阻止提交
33. PASS：dry-run 同样检查请求体大小
34. PASS：请求字节数按 UTF-8 计算，包括中文和表情

结果：34/34 通过。

执行方式：在独立 JavaScript 引擎中运行 core.mjs 对应源码与 tests/cases.mjs 的同一套检查；为适配运行环境移除了 export 关键字，并注入模拟 HTTP、时钟、媒体存储。未发起真实 HTTP 请求。

runtime-node.mjs 和 cli.mjs 经过移除 import/export 后的函数体语法检查；这不等于 Node.js 模块加载或本机端到端检查。

### 未执行

- 本地 node tests/run.mjs 与 CLI 命令：项目命令执行环境启动失败。
- 首尾帧文件读取、ffprobe/ffmpeg 解码和视频落盘的真实运行。
- 真实网关提交、状态查询、视频生成与下载。
- 视频内容质量与时空连续性验收。

当前没有真实生成的视频、真实任务 ID 或模型效果分数。
# 2026-12-11：逐镜手动选择 continuous / cut

Seedance 面板每镜新增模式下拉框，自动保存到 `07_video_modes.json`，保留「跟随分镜」选项。
手动模式在编排时优先于分镜关系，工作台单镜、批量与 CLI 共用；continuous 展示下一镜首帧作尾帧预览。
明确选择 continuous 后，缺下一镜或缺尾帧会阻止提交，不再静默降级。

验证：节点离线检查 78/78、工作台渲染冒烟 42/42、工作流测试 31/31 通过。
接口测试覆盖保存、重启恢复、单镜筛选仍带下一镜尾帧、批量混合模式、恢复默认、非法参数、缺尾帧，以及 CLI 读取相同设置。
未提交付费视频生成任务。

