# WordToVideo v2 代码审查与架构评估

审查对象为交付时本地工作树，含尚未纳入版本控制的代码。目标是从用户确认大纲到签收成片都能独立解释、复现故障并安全恢复。对应的操作见[现场讲稿](demo-guide.md)，工程实现见[技术指南](technical-guide.md)。

## 结论与基线

仓库在本次工作开始时已有 LangGraph 制作图、导演工具、SQLite 版本库、局部重跑、受理回执与人工审核实现。保留这些工作台和兼容入口，并以真实图执行为基础补齐项目级计量、可视化、隔离演示、运行兼容、验证脚本及本次文档。当前主线适合单机单写、有人签收的制作。

**演示结论。** 可以在不接触真实网关的条件下，从样例输入走到可播放的成片，并在三个不同的等待点重启。离线结果证明控制流、数据依赖、持久化和交付校验可工作。固定应答无法证明任意真实模型的画质、延迟、最新协议、生产价格或长片角色一致性。

## 范围和方法

1. [静态审查脚本](../storyboard_workflow_v1/audit-repository.mjs)遍历工作树，读取源码、测试、UI、兼容包、实验、启动脚本和协议 JSON。V8 解析 JS 与 HTML 内联脚本，Python AST 检查 Python 源码。按 JS 静态导入和再导出建图，解析浏览器资源映射并查找相互依赖的模块组。清单中明确区分代码数量与已做语法检查的范围。
2. 逐条追踪高风险业务链路，包括支付前授权、请求丢失或重复、进程中断、恢复时版本漂移、并行分支写入、跨镜头引用、视频签收和过期正式文件。人工审查重点是这些路径和共用边界。自动静态覆盖不代表逐行人工证明。
3. 使用本地应答、临时项目、真实 HTTP 和媒体工具跑回归，保留业务检查、SQLite、磁盘读写及服务重启。另从制作现场手动验证计划撤销、重新发起、查看失败、刷新恢复、退回后签收、导出和统计。
4. 依赖安装目录、虚拟环境、工具二进制、密钥、个人项目、用户上传图库、历史报告和运行输出不计入源码行数。样片只提取演示所需媒体和历史用量。工作区可能继续改变，请以[自动生成的逐目录清单](code-inventory.md)和最新命令输出为准。

## 模块审查

| 模块 | 主要发现与约束 | 本次检查或处置 |
| --- | --- | --- |
| [灵稿](../interaction_agent_node_v1/)与[历史大纲](../outline_node_v2/) | 新旧交付包并存，轮次与修订错配可能带来过期编辑 | 保留历史流程。回放覆盖明确锁定英文原句、确认前阻止制作、修订校验和重启 |
| [剧本](../script_node_v2/)与[动作](../action_sequence_node_v3/) | 场次、地点、对白和时长存在跨包约束 | 核对原句与场次绑定，检查动作分段、口播下限、错误反馈和局部复用 |
| [图集](../scene_atlas_node_v2/)与[补图](../scene_image_node_v1/) | 既有图集、个人图集和生成候选分属不同范围，长路径会影响临时文件 | 演示禁止写入共用图集。补图使用短临时目录。便携副本只选 Maya 所需教室与地点别名 |
| [美术](../art_asset_node_v1/) | 资产分批和拆批存在部分失败及重画成本 | 保留按资产的结果与候选，加入规划用量，演练美术失败时分镜与机位仍可完成 |
| [分镜](../storyboard_node_v2/)与[提示规范](../storyboard-skills/) | 原始交付和统一镜头表的字段名不同，JSON 还原逻辑必须可解析 | 修正规则中大括号的正则转义，记录 `shot_spec / video_spec`、时间轴与引用转换，验证多阶段及历史回放 |
| [机位](../camera_setup_node_v2/)与[首帧](../keyframe_node_v1/) | 机位裁切、配准与跨镜参考影响后续视频的版本 | 核对单镜补跑、旧图保留、重画失败时的前驱约束，分开记录视觉推理和生图 |
| [视频 V1](../seedance生成节点/seedance-node-v1/)与[V2](../seedance生成节点/seedance-node-v2/) | 提交与获得回执之间存在无法仅凭图检查点消除的时间窗口 | 保留 `external_tasks` 和审核约束。按本地任务关联费用，续查不增加提交次数，回执不明不允许直接续跑 |
| [共用层](../shared/) | 各供应商响应格式不同，尤其是流末尾的用量 | 请求观察器隔离并发作用域，保留 SSE 分帧用量和异常状态，不记录内容和鉴权字段 |
| [主图与执行服务](../storyboard_workflow_v1/workflow-service.mjs) | 构图、汇总与批量实现混用引入循环依赖 | 保留旧导出，拆分批量适配和分镜表，静态模块图重新检查 |
| [业务库](../storyboard_workflow_v1/state/) | 中断时需要区分已发布事实、候选、图进度与费用 | 核对项目复制、历史恢复和摘要校验。新增独立用量账本和只读接口，迁移和克隆采用不同费用策略 |
| [工作台](../storyboard_workflow_v1/ui/)与[演示](../storyboard_workflow_v1/demo/) | 生产界面功能多，现场需更容易说明下一步，避免现场误发请求 | 增加制作现场、讲解提纲、成本明细、已有项目恢复、固定回放和一键自检 |

## 关键问题与证据

| 影响 | 判断与改动 | 验证位置 |
| --- | --- | --- |
| 高 · 重复收费 | 已有受理记录保护。新增可视化对未知受理状态明确转向核对，禁止提供直接重发按钮。响应计量失败不会触发再次调用 | [请求保护](../storyboard_workflow_v1/state/paid-tasks.mjs)、[状态回归](../storyboard_workflow_v1/state.test.mjs)、[计量回归](../storyboard_workflow_v1/usage.test.mjs) |
| 高 · 演示混入正式项目 | 离线服务在独立目录与进程运行，验证目录身份和健康接口，演示客户端带模式标记，正式服务器拒绝该类写入 | [目录保护](../storyboard_workflow_v1/demo/paths.mjs)、[跨模式测试](../storyboard_workflow_v1/creative-workflow.test.mjs) |
| 高 · Windows 文件落盘失败 | 运行环境不允许硬链接时，对象写入和拼接曾报 EPERM。对象临时文件在同目录完成后回退到改名，调用方再核对摘要。独占的拼接临时目录可回退复制 | [对象写入](../storyboard_workflow_v1/state/object-files.mjs)、[文件测试](../storyboard_workflow_v1/object-files.test.mjs) |
| 高 · 模块加载失败 | 分镜阶段的 Unicode 正则中右花括号需要转义，已修复。历史实验快照另行列明 | [分镜阶段](../storyboard_node_v2/stages.mjs)、[构图清单](code-inventory.md) |
| 中 · 循环引用 | 原先从统一入口取得汇总方法会重新引入执行服务和项目状态层。拆开原来含 12 个模块的相互引用组，业务层只读取所需的汇总模块 | [包入口](../storyboard_workflow_v1/pipeline.mjs)、[批量实现](../storyboard_workflow_v1/batch-pipeline.mjs)、[汇总模块](../storyboard_workflow_v1/storyboard-sheet.mjs) |
| 中 · 历史费用难以解释 | 原始验收明细和当前项目运行分离。新账本区分实报、估算、回放和未知金额，按模型、节点与请求类型查询 | [价格与用量](../storyboard_workflow_v1/state/pricing.mjs)、[账本](../storyboard_workflow_v1/state/usage.mjs) |
| 中 · 媒体和过期文件 | 视频流支持普通、开放式与后缀 Range，越界返回 416。正式导出链接在读取前校验当前版本和审核结果 | [媒体接口](../storyboard_workflow_v1/server.mjs)、[成片校验](../storyboard_workflow_v1/final-video.mjs)、[端到端测试](../storyboard_workflow_v1/studio.test.mjs) |
| 中 · 集成测试不稳定 | 在受限文件系统和多进程冷启动条件下出现过硬链接、超长目录名、子进程退出及连接复用引发的失败。改用就绪消息、明确超时、隔离目录和可控并发，保留业务断言 | [子进程就绪](../storyboard_workflow_v1/test-support/child-ready.mjs)、[离线前置](../storyboard_workflow_v1/offline-test.mjs)、[测试命令](../storyboard_workflow_v1/package.json) |

## 尚存边界和维护建议

- **单机写入**　主服务、图和对象库采用本地文件系统与 SQLite，跨库没有分布式事务。不要让多个工作台进程写同一工作目录。复制项目用[复制工具](../storyboard_workflow_v1/state/copy-project.mjs)并先停写，保留原目录以处理尚未结算的任务。
- **服务端与界面体积**　`server.mjs`、`ui/workbench.js`、`ui/index.html` 和 `state/keyframes.mjs` 仍较大。后续拆分应围绕 HTTP 路由、各业务编辑面板与发布操作，并保留现有集成用例作为迁移约束。此次先消除实际的相互静态依赖，保留已有工作台业务入口。
- **计量正确性**　远端任务丢失、提供方只返回余额或积分、缺少币种、定价阶梯和账单返还均需要对账。计量写入失败时仍返回生成结果并提示漏记风险。大项目的分组统计当前遍历匹配记录，尚无跨项目资金结算。
- **历史实验**　[runner-original.mjs](../storyboard_node_v2/stress/skills-1797230560693/runner-original.mjs) 是保留原相对路径的实验快照，移动后有 5 个无法解析的引用。未将其改造成生产入口，也未执行该历史试验。现用分镜由 [skills.mjs](../storyboard_node_v2/skills.mjs) 进入。早期图集批量构建原料也不属于演示链路。
- **测试边界**　自动审批仅用于自检创建的回放项目，正式视频仍由用户决定。本次没有向真实供应商提交任务，也没有验证硬件断电、跨主机并发写库或外部服务可用性。长片离线测试使用仓库已有压力素材。

## 如何复核

从根目录运行 `npm run audit:repo --prefix storyboard_workflow_v1 -- --write` 生成 `runs/engineering-audit/repository.json`、[代码清单](code-inventory.md)和[节点速查](workflow-map.md)。机器清单包括逐文件角色、代码量、静态依赖边、相互依赖组、历史例外和图构造位置。运行 `npm run test:all --prefix storyboard_workflow_v1` 检查主回归，`npm run demo:verify --prefix storyboard_workflow_v1` 复核演示链路。此次实测记录见[验收说明](acceptance.md)。
