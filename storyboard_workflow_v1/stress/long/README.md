# long26 长片压力测试

这组用例延续首帧压测的范围，验证 10 份精确时长输入从大纲、场景绑定、动作、分镜、机位到首帧的完整性。另用 FFmpeg 按每个镜头的时间区间生成静音预演，方便复核。没有提交 Seedance 任务，没有连续动作、口型、配音或配乐。全流程包含 Codex 提供的场景图、补帧、候选选用和中断恢复。

## 从哪里看

以下路径都相对于项目根目录。

| 文件 | 用途 |
| --- | --- |
| `outputs/long26/index.html` | 离线放映页。点击案例后用方向键或镜头表跳转，可展开机位和首帧对照、筛选部分匹配或单独补图。 |
| `outputs/long26/scenes.html` | 50 张独立空景的入口。可看按地点分组的四视图、5 张实际使用的专用机位及 5 张复测备选。 |
| `outputs/long26/report.html` | 分组结果、异常与恢复记录、适用范围和后续建议。 |
| `outputs/long26/open-verified.cmd` | Windows 本地启动器，端口 3829。只在项目原目录中使用，指向 `storyboard_workflow_v1/runs/long26-verified`。启动后保留窗口，按 Ctrl+C 关闭。 |
| `outputs/long26/long26-previews.zip` | 轻量放映包。完整解压后打开 `index.html`。逐镜原图路径保留在通用 CSV 和 JSON 中，原图随完整包提供。 |
| `outputs/long26/long26-library.zip` | 场景包。解压后打开 `index.html`，`library.json` 列出全部 50 张 PNG 和提示词。 |
| `outputs/long26/long26-complete.zip` | 包含完整放映页、场景、角色道具、实际机位底图、首帧、补图依据、字幕和报告。无需运行项目服务。 |

三个包分别放进不同目录解压，避免同名入口互相覆盖。若浏览器限制本地媒体播放，可直接打开 `previews/NN.mp4`。外部字幕有 SRT 和 VTT 两种格式，按动作区间显示对白，04 的短字幕和旁白稿按场次排期。它们没有烧录到 MP4。

## 输入和证据

- `cases.json` 记录时长、场次、测试重点和预期地点。`01.json` 至 `10.json` 是原始输入。01 和 10 使用同名故事、不同画幅和道具来检验项目隔离。
- `places.json` 记录 10 个地点的名称、风格、场地构造与四个方向。40 张标准图经过本轮生成、核图和入库。对应图集版本在 `outputs/long26/atlas/manifest.json`。
- `outputs/long26/scenes.json` 汇总实际进入本轮图集及专用机位的 45 张图。`outputs/long26/library.json` 还包含 5 张标有 `applied: false` 的复测备选。备选没有替换已测试的视频或工作台状态。
- `outputs/long26/cases/NN.json` 记录动作概要、对白、场次、首帧来源和校验值。`outputs/long26/cameras/index.json` 按项目和镜号关联实际机位、原场景方向、裁切框及未满足条件。相同机位按 SHA-256 去重，使用索引查找，避免直接猜文件名。
- `outputs/long26/previews/NN.json` 记录全片解码、每镜首尾帧比对和编码参数。`NN.play.json` 记录字幕、分镜缩略图与角色道具。`outputs/long26/audit.json` 汇总十组的检查结果。
- `auto` 表示自动质检通过，有的镜头经过两次尝试。`review` 是 Codex 复核选用，`checkpoint` 是历史候选，`imagegen` 是另行补图。后面三类均应保留复核理由。选用仅供预演，未获得用户对正式视频的批准。
- `runs/long26`、`runs/long26-media`、`runs/long26-recovery` 和 `runs/long26-log` 在工作流目录下保留原任务、恢复副本与日志。验证副本单独存放。本轮原接口曾报限流和额度用尽。中断时有 17 笔回执不明，未整体重发，不能由本地结果倒推实际账单。

## 本地复验

以下命令在仓库根目录执行。使用 Node.js 22.16 或更高版本以及项目已有依赖。导出和媒体复验需要 FFmpeg 与 FFprobe。离线测试不会提交外部生成。

```powershell
node --test storyboard_workflow_v1/stress/long/long.test.mjs
node storyboard_workflow_v1/stress/long/atlas.mjs
node storyboard_workflow_v1/stress/long/verify-story.mjs
```

首条命令包含纯输入检查和依赖本机素材的检查，缺少样本的全新副本会跳过相应条目。模拟页面测试覆盖切点、跳转、筛选和字幕逻辑，不能替代实际浏览器兼容性验收。第二条命令默认只校验四视图与导入契约。在另一份项目上导入时，把场景包的 `atlas` 放到 `outputs/long26/atlas`，再显式执行 `node storyboard_workflow_v1/stress/long/atlas.mjs --install`。若同名地点已指向不同版本，脚本会停止，不会自动覆盖。该工具导入已有图片，本轮的场景图由 Codex 临时生成。

## 重建本轮报告和打包

需要保留本轮验证项目、原始工作台目录、模型回执快照与两轮回归日志。下列命令会更新本轮统计文件。重新采样可改变本机并发耗时。不要对已经进入新制作阶段的副本做基线检查。

```powershell
$dir = 'storyboard_workflow_v1/stress/long'
node "$dir/bench-check.mjs"
node "$dir/site-data.mjs"
node "$dir/cameras.mjs"
node "$dir/scene-library.mjs"
node "$dir/site.mjs"
node "$dir/audit.mjs"
node "$dir/report.mjs"
node --test "$dir/long.test.mjs" *> storyboard_workflow_v1/runs/long26-log/check-long.txt
if ($LASTEXITCODE -ne 0) { throw '压力测试脚本检查失败' }
node "$dir/report.mjs"
& "$dir/bundle.ps1" -Kind Library
& "$dir/bundle.ps1" -Kind Previews
& "$dir/bundle.ps1" -Kind Complete
```

`bench-check.mjs` 使用验证副本启动临时回环服务，读完媒体并测试四档并发后关闭。`preview.mjs` 对已有收据先核对源帧时间线和视频哈希。`bundle.ps1` 遇到同名压缩包会逐项检查内容，遇到差异会停止。需要重打包时先另存旧版。压缩包不含工作台数据库、环境配置、模型凭据或启动脚本。

`run.mjs`、`shots.mjs` 等为本轮的真实服务执行脚本，使用这些脚本提交任务可能产生费用。离线复查不需要调用它们的执行入口。不要在缺少服务商回执时整批重跑，也不要把额度耗尽的响应当成普通限流。
