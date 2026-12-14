# 美术资产节点运行问题记录

节点执行中发现的异常、未通过的校验和重试原因会追加到下方。记录时间为北京时间。
排查后在对应条目补充已确认的原因、修复和验证结果，并链接到原运行结果。

## 调用记录

### 历史补录 · 规划网关、部分出图和场景输入

- 自动规划曾收到 HTTP 403。[规划日志](../runs/art-assets-autoplan-deepseek/plan.log)
- 一次出图任务中，网关报告默认组没有 `gpt-image-2` 可用通道（HTTP 503），该轮 9 张计划图片均未成功。[美术结果](../storyboard_workflow_v1/workflow-run-20261130-130240-62761/outline-2c8961a7/05_media/art/art_assets.json)
- 体育老师项目出图 10/14 张。操场生成请求未获确认，结果标记为 `unknown`，造成任务部分成功。[美术结果](../cases/pe-teacher/run-20261129-213038-live/02_art_asset/art_assets.json)
- 地点 `childrens_centre` 没有角色和道具信息，无法推断空间规模。错误提示要求补充信息或指定 `seat_count`。[项目状态](../storyboard_workflow_v1/workflow-data/outline-2d82b720/workspace_state.json)

### 2026-11-30 对应项目留存结果 · 生图失败

- 场景四宫格调用返回 HTTP 503，网关报告默认分组没有可用于 `gpt-image-2` 的渠道。
- [留存运行结果](../storyboard_workflow_v1/workflow-run-20261130-130240-62761/outline-2c8961a7/05_media/art/art_assets.json)

### 2026-12-14 16:20:08 · planArtAssets · failed

- 调用结果 · 美术资产规划调用失败（miss_white、mike）：fetch failed

### 2026-12-14 16:20:08 · createArtAssets · failed

- 阶段与错误代码 · plan
- 调用结果 · 美术资产规划调用失败（miss_white、mike）：fetch failed

### 2026-12-14 16:20:08 · planArtAssets · failed

- 调用结果 · 美术资产规划调用失败（binbin、sarah）：fetch failed

### 2026-12-14 16:20:08 · createArtAssets · failed

- 阶段与错误代码 · plan
- 调用结果 · 美术资产规划调用失败（binbin、sarah）：fetch failed

### 2026-12-14 16:20:08 · planArtAssets · failed

- 调用结果 · 美术资产规划调用失败（miss_white、john）：fetch failed

### 2026-12-14 16:20:08 · createArtAssets · failed

- 阶段与错误代码 · plan
- 调用结果 · 美术资产规划调用失败（miss_white、john）：fetch failed

### 2026-12-14 16:20:08 · planArtAssets · failed

- 调用结果 · 美术资产规划调用失败（chen_jie、mike、project_plan）：fetch failed

### 2026-12-14 16:20:08 · createArtAssets · failed

- 阶段与错误代码 · plan
- 调用结果 · 美术资产规划调用失败（chen_jie、mike、project_plan）：fetch failed

### 2026-12-14 16:20:08 · planArtAssets · failed

- 调用结果 · 美术资产规划调用失败（grandpa、john）：fetch failed

### 2026-12-14 16:20:08 · createArtAssets · failed

- 阶段与错误代码 · plan
- 调用结果 · 美术资产规划调用失败（grandpa、john）：fetch failed

### 2026-12-14 16:20:08 · planArtAssets · failed

- 调用结果 · 美术资产规划调用失败（miss_white、zhang_peng）：fetch failed

### 2026-12-14 16:20:08 · createArtAssets · failed

- 阶段与错误代码 · plan
- 调用结果 · 美术资产规划调用失败（miss_white、zhang_peng）：fetch failed

### 六案压测排查 · 2026-12-14 16:20

上述六案规划失败均为沙盒 DNS 解析 ENOTFOUND，未获得模型响应，联网重试被自动审批拒绝。[请求记录](../runs/art-stress-1797236408413/events.jsonl) · [离线验证](../runs/art-offline-1797236491557/report.md)
