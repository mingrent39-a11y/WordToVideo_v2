# Seedance 视频节点运行问题记录

节点执行中发现的异常、未通过的校验和重试原因会追加到下方。记录时间为北京时间。
排查后在对应条目补充已确认的原因、修复和验证结果，并链接到原运行结果。

## 调用记录

### 2026-12-10 · prepare_frames · INVALID_FRAME_RESOURCE

- 视频任务读取尾帧 `last_frame.png` 时收到 `ENOENT`，首尾帧准备失败。
- 运行结果（历史文件未附）

### 2026-12-11 17:42:14 · 视频序列逐镜执行 · blocked · S01-09 · outline-8720c212 · job-seedance-fcf7392a

- 阶段与错误代码 · frame_continuity · FRAME_CONTINUITY_CONFLICT
- 调用结果 · S01-09 → S01-10 的首尾帧存在物件冲突：图1右侧前排课桌旁（教室右前方、蓝门前）的金发红衣男孩（迈克）（首帧：站在课桌后侧、双手撑桌面的半起身姿势，清晰可见，尾帧：该男孩完全消失，同一课桌区域被黑发蓝条纹外套的男孩与其课桌占据，画面中不再有金发红衣人物）。请修正冲突首帧后重试

### 2026-12-11 19:20:53 · SeedanceNode · failed

- 阶段与错误代码 · submit · SUBMIT_REJECTED
- 调用结果 · 接口拒绝了生成请求；The upstream of the current group is at capacity. Please try again later

### 2026-12-11 19:20:53 · 视频序列逐镜执行 · failed · S01-13 · outline-8720c212 · job-seedance-b069978c

- 阶段与错误代码 · submit · SUBMIT_REJECTED
- 调用结果 · 接口拒绝了生成请求

### 2026-12-11 19:20:58 · 视频序列逐镜执行 · blocked · S01-03 · outline-8720c212 · job-seedance-b069978c

- 阶段与错误代码 · frame_continuity · FRAME_CONTINUITY_CONFLICT
- 调用结果 · S01-03 → S01-04 的首尾帧存在物件冲突：黑板左上方（黑板外侧木质边框内侧）的黑板上的“你好”纸贴（首帧：横向长方形，两个汉字由左至右并排贴在同一高度，尾帧：改为竖向长方形，两个汉字上下叠排，纸张方向整体旋转了 90 度）。请修正冲突首帧后重试

### 2026-12-11 19:21:00 · 视频序列逐镜执行 · blocked · S01-08 · outline-8720c212 · job-seedance-b069978c

- 阶段与错误代码 · frame_continuity · FRAME_CONTINUITY_CONFLICT
- 调用结果 · S01-08 → S01-09 的首尾帧存在物件冲突：黑板左侧偏上、靠近黑板左框的位置的“你好”贴纸（首帧：横向长方形，文字“你好”左右横向排列，四角各有一枚图钉，尾帧：变为竖向长方形，文字“你好”上下竖排，比例与朝向都被旋转，仅顶部两角可见图钉）；黑板正上方的墙面，画面上缘中央的墙上挂钟（首帧：指针位置偏向左下，约指向 7 点到 8 点方向，表盘数字排布拥挤，尾帧：指针变成约 10 点 10 分的位置，表盘数字排布规整）。请修正冲突首帧后重试

### 2026-12-11 19:21:22 · 视频序列逐镜执行 · blocked · S01-09 · outline-8720c212 · job-seedance-b069978c

- 阶段与错误代码 · frame_continuity · FRAME_CONTINUITY_CONFLICT
- 调用结果 · S01-09 → S01-10 的首尾帧存在物件冲突：迈克课桌与黑发男孩课桌之间的中后景墙面（图1中黑发学生身后偏右）的黑板及其左侧的“你好”贴纸（首帧：图1中绿色黑板占据中后景，靠左位置贴有竖版“你好”白纸贴纸，尾帧：图2中同一学生课桌后方是空白米色墙面，既无黑板也无“你好”贴纸）；图1中黑板上方墙面中央的挂钟（首帧：图1中黑板上方挂有圆形时钟，尾帧：图2对应位置为空白墙面，无时钟）；黑板前方中后景（黑发学生课桌右后方）的讲台、讲台上的书本与怀特老师（首帧：图1中怀特老师站在讲台后，讲台垫布上摊开一本书，尾帧：图2同一区域只见地板及后墙墙角，讲台、书本与教师都不在画面中，仅剩一名学生）；图1中教室左侧墙面（黑发学生课桌左后方）；图2中位于该学生课桌右侧墙角的窗户（首帧：窗户在画面最左侧墙面，学生位于窗户右侧，尾帧：窗户改到学生课桌右后方的墙角，光源方向随之改变）；图1中黑板右侧墙面，迈克课桌右后方的蓝色门（首帧：图1中可见带竖长玻璃窗的蓝色门，尾帧：图2右侧墙面为窗与空白墙，无蓝色门）；图2画面最左侧边缘的学生课桌（首帧：图1中黑发男孩左侧无其他课桌，仅其本人一张课桌和椅子，尾帧：图2左侧边缘另出现一张带蓝色椅子的空课桌）。请修正冲突首帧后重试

### 2026-12-11 19:39:14 · SeedanceNode · failed

- 阶段与错误代码 · prepare_frames · INVALID_FRAME_RESOURCE
- 调用结果 · 首尾帧读取、格式或解码校验失败：ENOENT: no such file or directory, open './storyboard_workflow_v1/workflow-run-20261208-172632-83008/outline-8720c212/05_media/keyframe/keyframe-DYnYPB/first_frame.png'

### 2026-12-11 19:39:14 · 视频序列逐镜执行 · failed · S01-13 · outline-8720c212 · job-seedance-aa7e89e2

- 阶段与错误代码 · prepare_frames · INVALID_FRAME_RESOURCE
- 调用结果 · 首尾帧读取、格式或解码校验失败：ENOENT: no such file or directory, open './storyboard_workflow_v1/workflow-run-20261208-172632-83008/outline-8720c212/05_media/keyframe/keyframe-DYnYPB/first_frame.png'

### 2026-12-11 19:39:14 · SeedanceNode · failed

- 阶段与错误代码 · prepare_frames · INVALID_FRAME_RESOURCE
- 调用结果 · 首尾帧读取、格式或解码校验失败：ENOENT: no such file or directory, open './storyboard_workflow_v1/workflow-run-20261208-172632-83008/outline-8720c212/05_media/keyframe/keyframe-JxCPtq/first_frame.png'

### 2026-12-11 19:39:14 · 视频序列逐镜执行 · failed · S01-03 · outline-8720c212 · job-seedance-aa7e89e2

- 阶段与错误代码 · prepare_frames · INVALID_FRAME_RESOURCE
- 调用结果 · 首尾帧读取、格式或解码校验失败：ENOENT: no such file or directory, open './storyboard_workflow_v1/workflow-run-20261208-172632-83008/outline-8720c212/05_media/keyframe/keyframe-JxCPtq/first_frame.png'

### 2026-12-11 19:39:14 · SeedanceNode · failed

- 阶段与错误代码 · prepare_frames · INVALID_FRAME_RESOURCE
- 调用结果 · 首尾帧读取、格式或解码校验失败：ENOENT: no such file or directory, open './storyboard_workflow_v1/workflow-run-20261208-172632-83008/outline-8720c212/05_media/keyframe/keyframe-WDurgV/first_frame.png'

### 2026-12-11 19:39:14 · 视频序列逐镜执行 · failed · S01-08 · outline-8720c212 · job-seedance-aa7e89e2

- 阶段与错误代码 · prepare_frames · INVALID_FRAME_RESOURCE
- 调用结果 · 首尾帧读取、格式或解码校验失败：ENOENT: no such file or directory, open './storyboard_workflow_v1/workflow-run-20261208-172632-83008/outline-8720c212/05_media/keyframe/keyframe-WDurgV/first_frame.png'

### 2026-12-11 19:39:14 · SeedanceNode · failed

- 阶段与错误代码 · prepare_frames · INVALID_FRAME_RESOURCE
- 调用结果 · 首尾帧读取、格式或解码校验失败：ENOENT: no such file or directory, open './storyboard_workflow_v1/workflow-run-20261208-172632-83008/outline-8720c212/05_media/keyframe/keyframe-a9yR4L/first_frame.png'

### 2026-12-11 19:39:14 · 视频序列逐镜执行 · failed · S01-09 · outline-8720c212 · job-seedance-aa7e89e2

- 阶段与错误代码 · prepare_frames · INVALID_FRAME_RESOURCE
- 调用结果 · 首尾帧读取、格式或解码校验失败：ENOENT: no such file or directory, open './storyboard_workflow_v1/workflow-run-20261208-172632-83008/outline-8720c212/05_media/keyframe/keyframe-a9yR4L/first_frame.png'

### 2026-12-15 16:39:16 · 工作台节点请求 · invalid_input · scene_001_shot_001、scene_001_shot_002、scene_001_shot_003、scene_001_shot_004 · outline-0abb3f63

- 阶段与错误代码 · request · HTTP 400
- 调用结果 · 输入校验失败

### 2026-12-15 16:39:24 · 工作台节点请求 · invalid_input · scene_001_shot_001、scene_001_shot_002、scene_001_shot_003、scene_001_shot_004 · outline-0abb3f63

- 阶段与错误代码 · request · HTTP 400
- 调用结果 · 输入校验失败

### 2026-12-15 16:40:28 · 工作台节点请求 · invalid_input · scene_001_shot_001、scene_001_shot_002、scene_001_shot_003、scene_001_shot_004 · outline-0abb3f63

- 阶段与错误代码 · request · HTTP 400
- 调用结果 · 输入校验失败

### 2026-12-15 16:41:32 · 工作台节点请求 · invalid_input · scene_001_shot_001、scene_001_shot_002、scene_001_shot_003、scene_001_shot_004 · outline-0abb3f63

- 阶段与错误代码 · request · HTTP 400
- 调用结果 · 输入校验失败

### 2026-12-15 16:53:35 · SeedanceNode · failed · scene_001_shot_002

- 阶段与错误代码 · submit · SUBMIT_REJECTED
- 调用结果 · 接口拒绝了生成请求；Invalid token (request id: 202612150853373029837308268d9d6fKR0Ckrp)

### 2026-12-15 16:53:35 · 视频序列逐镜执行 · failed · scene_001_shot_002 · outline-45296de9 · job-seedance-bbf36a7b

- 阶段与错误代码 · submit · SUBMIT_REJECTED
- 调用结果 · 接口拒绝了生成请求

### 2026-12-15 16:53:36 · SeedanceNode · failed · scene_001_shot_003

- 阶段与错误代码 · submit · SUBMIT_REJECTED
- 调用结果 · 接口拒绝了生成请求；Invalid token (request id: 202612150853382996654468268d9d64nUEbw1r)

### 2026-12-15 16:53:36 · 视频序列逐镜执行 · failed · scene_001_shot_003 · outline-45296de9 · job-seedance-bbf36a7b

- 阶段与错误代码 · submit · SUBMIT_REJECTED
- 调用结果 · 接口拒绝了生成请求

### 2026-12-15 16:53:36 · SeedanceNode · failed · scene_001_shot_001

- 阶段与错误代码 · submit · SUBMIT_REJECTED
- 调用结果 · 接口拒绝了生成请求；Invalid token (request id: 202612150853386562982998268d9d6nfANlIKf)

### 2026-12-15 16:53:36 · 视频序列逐镜执行 · failed · scene_001_shot_001 · outline-45296de9 · job-seedance-bbf36a7b

- 阶段与错误代码 · submit · SUBMIT_REJECTED
- 调用结果 · 接口拒绝了生成请求

### 2026-12-15 16:53:36 · SeedanceNode · failed · scene_001_shot_004

- 阶段与错误代码 · submit · SUBMIT_REJECTED
- 调用结果 · 接口拒绝了生成请求；Invalid token (request id: 202612150853387647417348268d9d6p6RlmNxp)

### 2026-12-15 16:53:36 · 视频序列逐镜执行 · failed · scene_001_shot_004 · outline-45296de9 · job-seedance-bbf36a7b

- 阶段与错误代码 · submit · SUBMIT_REJECTED
- 调用结果 · 接口拒绝了生成请求

### 2026-12-15 16:54:25 · SeedanceNode · failed · scene_001_shot_001

- 阶段与错误代码 · submit · SUBMIT_REJECTED
- 调用结果 · 接口拒绝了生成请求；Invalid token (request id: 202612150854280139824268268d9d6dZ7qeRvU)

### 2026-12-15 16:54:25 · 视频序列逐镜执行 · failed · scene_001_shot_001 · outline-0abb3f63 · job-seedance-454be8a6

- 阶段与错误代码 · submit · SUBMIT_REJECTED
- 调用结果 · 接口拒绝了生成请求

### 2026-12-15 16:54:28 · SeedanceNode · failed · scene_001_shot_003

- 阶段与错误代码 · submit · SUBMIT_REJECTED
- 调用结果 · 接口拒绝了生成请求；Invalid token (request id: 202612150854305337748218268d9d63GdD2QW2)

### 2026-12-15 16:54:28 · 视频序列逐镜执行 · failed · scene_001_shot_003 · outline-0abb3f63 · job-seedance-454be8a6

- 阶段与错误代码 · submit · SUBMIT_REJECTED
- 调用结果 · 接口拒绝了生成请求

### 2026-12-15 16:54:28 · SeedanceNode · failed · scene_001_shot_002

- 阶段与错误代码 · submit · SUBMIT_REJECTED
- 调用结果 · 接口拒绝了生成请求；Invalid token (request id: 202612150854307404106198268d9d6cKm1QKa5)

### 2026-12-15 16:54:28 · 视频序列逐镜执行 · failed · scene_001_shot_002 · outline-0abb3f63 · job-seedance-454be8a6

- 阶段与错误代码 · submit · SUBMIT_REJECTED
- 调用结果 · 接口拒绝了生成请求

### 2026-12-15 16:54:29 · SeedanceNode · failed · scene_001_shot_004

- 阶段与错误代码 · submit · SUBMIT_REJECTED
- 调用结果 · 接口拒绝了生成请求；Invalid token (request id: 202612150854315495235678268d9d6BgcXekNK)

### 2026-12-15 16:54:29 · 视频序列逐镜执行 · failed · scene_001_shot_004 · outline-0abb3f63 · job-seedance-454be8a6

- 阶段与错误代码 · submit · SUBMIT_REJECTED
- 调用结果 · 接口拒绝了生成请求

### 2026-12-15 16:57:15 · SeedanceNode · failed · scene_001_shot_003

- 阶段与错误代码 · submit · SUBMIT_REJECTED
- 调用结果 · 视频网关鉴权失败（HTTP 401），请核对 SEEDANCE_API_KEY 和 SEEDANCE_ENDPOINT；Invalid token (request id: 202612150857173525997668268d9d66M9rg0sI)

### 2026-12-15 16:57:15 · 视频序列逐镜执行 · failed · scene_001_shot_003 · outline-0abb3f63 · job-seedance-17b0e523

- 阶段与错误代码 · submit · SUBMIT_REJECTED
- 调用结果 · 视频网关鉴权失败（HTTP 401），请核对 SEEDANCE_API_KEY 和 SEEDANCE_ENDPOINT

### 2026-12-15 16:57:16 · SeedanceNode · failed · scene_001_shot_001

- 阶段与错误代码 · submit · SUBMIT_REJECTED
- 调用结果 · 视频网关鉴权失败（HTTP 401），请核对 SEEDANCE_API_KEY 和 SEEDANCE_ENDPOINT；Invalid token (request id: 202612150857184638623688268d9d60oBdMCBo)

### 2026-12-15 16:57:16 · 视频序列逐镜执行 · failed · scene_001_shot_001 · outline-0abb3f63 · job-seedance-17b0e523

- 阶段与错误代码 · submit · SUBMIT_REJECTED
- 调用结果 · 视频网关鉴权失败（HTTP 401），请核对 SEEDANCE_API_KEY 和 SEEDANCE_ENDPOINT

### 2026-12-15 16:57:17 · SeedanceNode · failed · scene_001_shot_002

- 阶段与错误代码 · submit · SUBMIT_REJECTED
- 调用结果 · 视频网关鉴权失败（HTTP 401），请核对 SEEDANCE_API_KEY 和 SEEDANCE_ENDPOINT；Invalid token (request id: 202612150857192728885788268d9d6fKgM3nrM)

### 2026-12-15 16:57:17 · 视频序列逐镜执行 · failed · scene_001_shot_002 · outline-0abb3f63 · job-seedance-17b0e523

- 阶段与错误代码 · submit · SUBMIT_REJECTED
- 调用结果 · 视频网关鉴权失败（HTTP 401），请核对 SEEDANCE_API_KEY 和 SEEDANCE_ENDPOINT

### 2026-12-15 16:57:17 · SeedanceNode · failed · scene_001_shot_004

- 阶段与错误代码 · submit · SUBMIT_REJECTED
- 调用结果 · 视频网关鉴权失败（HTTP 401），请核对 SEEDANCE_API_KEY 和 SEEDANCE_ENDPOINT；Invalid token (request id: 202612150857193614484148268d9d60dFDmoYY)

### 2026-12-15 16:57:17 · 视频序列逐镜执行 · failed · scene_001_shot_004 · outline-0abb3f63 · job-seedance-17b0e523

- 阶段与错误代码 · submit · SUBMIT_REJECTED
- 调用结果 · 视频网关鉴权失败（HTTP 401），请核对 SEEDANCE_API_KEY 和 SEEDANCE_ENDPOINT

### 2026-12-15 17:12:05 · SeedanceNode · failed · scene_001_shot_001

- 阶段与错误代码 · submit · SUBMIT_REJECTED
- 调用结果 · 视频网关鉴权失败（HTTP 401），请核对 SEEDANCE_API_KEY 和 SEEDANCE_ENDPOINT；Invalid token (request id: 202612150912073762971568268d9d6ZwW1Pbgn)

### 2026-12-15 17:12:05 · 视频序列逐镜执行 · failed · scene_001_shot_001 · outline-45296de9 · job-seedance-0505d7fb

- 阶段与错误代码 · submit · SUBMIT_REJECTED
- 调用结果 · 视频网关鉴权失败（HTTP 401），请核对 SEEDANCE_API_KEY 和 SEEDANCE_ENDPOINT

### 2026-12-15 17:12:06 · SeedanceNode · failed · scene_001_shot_004

- 阶段与错误代码 · submit · SUBMIT_REJECTED
- 调用结果 · 视频网关鉴权失败（HTTP 401），请核对 SEEDANCE_API_KEY 和 SEEDANCE_ENDPOINT；Invalid token (request id: 202612150912088128229488268d9d63alC19wz)

### 2026-12-15 17:12:06 · 视频序列逐镜执行 · failed · scene_001_shot_004 · outline-45296de9 · job-seedance-0505d7fb

- 阶段与错误代码 · submit · SUBMIT_REJECTED
- 调用结果 · 视频网关鉴权失败（HTTP 401），请核对 SEEDANCE_API_KEY 和 SEEDANCE_ENDPOINT

### 2026-12-15 17:12:07 · SeedanceNode · failed · scene_001_shot_003

- 阶段与错误代码 · submit · SUBMIT_REJECTED
- 调用结果 · 视频网关鉴权失败（HTTP 401），请核对 SEEDANCE_API_KEY 和 SEEDANCE_ENDPOINT；Invalid token (request id: 202612150912092632057558268d9d6qJEXqL0s)

### 2026-12-15 17:12:07 · 视频序列逐镜执行 · failed · scene_001_shot_003 · outline-45296de9 · job-seedance-0505d7fb

- 阶段与错误代码 · submit · SUBMIT_REJECTED
- 调用结果 · 视频网关鉴权失败（HTTP 401），请核对 SEEDANCE_API_KEY 和 SEEDANCE_ENDPOINT

### 2026-12-15 17:12:07 · SeedanceNode · failed · scene_001_shot_002

- 阶段与错误代码 · submit · SUBMIT_REJECTED
- 调用结果 · 视频网关鉴权失败（HTTP 401），请核对 SEEDANCE_API_KEY 和 SEEDANCE_ENDPOINT；Invalid token (request id: 202612150912096032171148268d9d62zhHQ1zV)

### 2026-12-15 17:12:07 · 视频序列逐镜执行 · failed · scene_001_shot_002 · outline-45296de9 · job-seedance-0505d7fb

- 阶段与错误代码 · submit · SUBMIT_REJECTED
- 调用结果 · 视频网关鉴权失败（HTTP 401），请核对 SEEDANCE_API_KEY 和 SEEDANCE_ENDPOINT

### 2026-12-15 17:12:27 · SeedanceNode · failed · scene_001_shot_001

- 阶段与错误代码 · submit · SUBMIT_REJECTED
- 调用结果 · 视频网关鉴权失败（HTTP 401），请核对 SEEDANCE_API_KEY 和 SEEDANCE_ENDPOINT；Invalid token (request id: 202612150912294589704818268d9d6Lb3JWmqn)

### 2026-12-15 17:12:27 · 视频序列逐镜执行 · failed · scene_001_shot_001 · outline-0abb3f63 · job-seedance-13b79250

- 阶段与错误代码 · submit · SUBMIT_REJECTED
- 调用结果 · 视频网关鉴权失败（HTTP 401），请核对 SEEDANCE_API_KEY 和 SEEDANCE_ENDPOINT

### 2026-12-15 17:12:28 · SeedanceNode · failed · scene_001_shot_002

- 阶段与错误代码 · submit · SUBMIT_REJECTED
- 调用结果 · 视频网关鉴权失败（HTTP 401），请核对 SEEDANCE_API_KEY 和 SEEDANCE_ENDPOINT；Invalid token (request id: 202612150912311377302228268d9d65xa3spoc)

### 2026-12-15 17:12:28 · 视频序列逐镜执行 · failed · scene_001_shot_002 · outline-0abb3f63 · job-seedance-13b79250

- 阶段与错误代码 · submit · SUBMIT_REJECTED
- 调用结果 · 视频网关鉴权失败（HTTP 401），请核对 SEEDANCE_API_KEY 和 SEEDANCE_ENDPOINT

### 2026-12-15 17:12:29 · SeedanceNode · failed · scene_001_shot_003

- 阶段与错误代码 · submit · SUBMIT_REJECTED
- 调用结果 · 视频网关鉴权失败（HTTP 401），请核对 SEEDANCE_API_KEY 和 SEEDANCE_ENDPOINT；Invalid token (request id: 202612150912318897703288268d9d67uEWsy6T)

### 2026-12-15 17:12:29 · 视频序列逐镜执行 · failed · scene_001_shot_003 · outline-0abb3f63 · job-seedance-13b79250

- 阶段与错误代码 · submit · SUBMIT_REJECTED
- 调用结果 · 视频网关鉴权失败（HTTP 401），请核对 SEEDANCE_API_KEY 和 SEEDANCE_ENDPOINT

### 2026-12-15 17:12:29 · SeedanceNode · failed · scene_001_shot_004

- 阶段与错误代码 · submit · SUBMIT_REJECTED
- 调用结果 · 视频网关鉴权失败（HTTP 401），请核对 SEEDANCE_API_KEY 和 SEEDANCE_ENDPOINT；Invalid token (request id: 202612150912319354585898268d9d6DQrIZjVp)

### 2026-12-15 17:12:29 · 视频序列逐镜执行 · failed · scene_001_shot_004 · outline-0abb3f63 · job-seedance-13b79250

- 阶段与错误代码 · submit · SUBMIT_REJECTED
- 调用结果 · 视频网关鉴权失败（HTTP 401），请核对 SEEDANCE_API_KEY 和 SEEDANCE_ENDPOINT
