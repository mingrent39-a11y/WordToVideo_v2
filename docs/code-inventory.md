# 源码与 LangGraph 清单

在仓库根目录运行 `npm run audit:repo --prefix storyboard_workflow_v1` 复核。追加 `-- --write` 可更新本页和业务节点表。脚本只解析文件，不调用模型。

共 424 个代码、界面与脚本文件，92,409 行。解析 367 个 ES 模块、17 个传统或内联 JS 脚本、644 个 JSON 文件，检查 1180 条本地静态引用。Python 语法解析覆盖 12/12 个文件。

统计包含当前工作树中未跟踪的源码、兼容层、实验和测试。忽略安装依赖、虚拟环境、工具二进制、密钥、个人图集、项目数据、导出物与缓存。CSS、SQL 和启动脚本计入行数。依赖图只分析静态 import 和 re-export，动态加载、路径拼装和业务数据关系由测试与人工审查补充。

| 模块 | 文件数 | 物理行数 | 测试或集成夹具 | 界面文件 |
|---|---:|---:|---:|---:|
| action_sequence_node_v3 | 8 | 867 | 1 | 0 |
| art_asset_node_v1 | 10 | 2904 | 2 | 0 |
| camera_setup_node_v2 | 13 | 1174 | 4 | 0 |
| interaction_agent_node_v1 | 53 | 9289 | 25 | 3 |
| keyframe_node_v1 | 13 | 1900 | 2 | 0 |
| outline_node_v2 | 22 | 5355 | 2 | 0 |
| scene_atlas_node_v2 | 12 | 1464 | 3 | 1 |
| scene_image_node_v1 | 7 | 450 | 1 | 0 |
| script_node_v2 | 34 | 4170 | 3 | 0 |
| seedance-node-v1 | 8 | 2856 | 3 | 0 |
| seedance-node-v2 | 3 | 234 | 1 | 0 |
| shared | 24 | 1742 | 3 | 0 |
| 启动脚本 | 3 | 135 | 0 | 0 |
| storyboard_node_v2 | 17 | 14144 | 3 | 0 |
| storyboard_workflow_v1 | 197 | 45725 | 43 | 26 |

## 模块依赖

外部模块引用包括 `@langchain/core/singletons`、`@langchain/core/tools`、`@langchain/langgraph`、`@langchain/langgraph-checkpoint`、`undici`、`zod`。

本次未发现相互静态引用的模块组。

- [interaction_agent_node_v1/web/app.js](../interaction_agent_node_v1/web/app.js) 经服务路由将 ./history.mjs 解析至 [interaction_agent_node_v1/history.mjs](../interaction_agent_node_v1/history.mjs)。
- [storyboard_workflow_v1/ui/studio.mjs](../storyboard_workflow_v1/ui/studio.mjs) 经服务路由将 ./demo/client.mjs 解析至 [storyboard_workflow_v1/demo/client.mjs](../storyboard_workflow_v1/demo/client.mjs)。
- [storyboard_workflow_v1/ui/studio.mjs](../storyboard_workflow_v1/ui/studio.mjs) 经服务路由将 ./demo/story.mjs 解析至 [storyboard_workflow_v1/demo/story.mjs](../storyboard_workflow_v1/demo/story.mjs)。

- 归档实验 [storyboard_node_v2/stress/skills-1797230560693/runner-original.mjs](../storyboard_node_v2/stress/skills-1797230560693/runner-original.mjs) 保留了原执行目录的相对路径。当前路径缺少 ../../shared/project-env.mjs、../node.mjs、../../outline_node_v2/contracts.mjs、../gateway.mjs、../../shared/unwrap-json-fence.mjs。这些导入记录为历史问题，未加入主程序的成功引用数。

## 代码量较大的运行文件

| 路径 | 行数 | 用途 |
|---|---:|---|
| [storyboard_workflow_v1/server.mjs](../storyboard_workflow_v1/server.mjs) | 2863 | 主代码、工具与入口 |
| [storyboard_workflow_v1/ui/workbench.js](../storyboard_workflow_v1/ui/workbench.js) | 2777 | 界面 |
| [storyboard_workflow_v1/ui/index.html](../storyboard_workflow_v1/ui/index.html) | 1935 | 界面 |
| [storyboard_workflow_v1/state/keyframes.mjs](../storyboard_workflow_v1/state/keyframes.mjs) | 1645 | 主代码、工具与入口 |
| [interaction_agent_node_v1/web/app.js](../interaction_agent_node_v1/web/app.js) | 962 | 界面 |
| [seedance生成节点/seedance-node-v1/core.mjs](../seedance%E7%94%9F%E6%88%90%E8%8A%82%E7%82%B9/seedance-node-v1/core.mjs) | 928 | 主代码、工具与入口 |
| [storyboard_workflow_v1/visual-stages.mjs](../storyboard_workflow_v1/visual-stages.mjs) | 869 | 主代码、工具与入口 |
| [storyboard_workflow_v1/batch-pipeline.mjs](../storyboard_workflow_v1/batch-pipeline.mjs) | 745 | 主代码、工具与入口 |
| [art_asset_node_v1/node.mjs](../art_asset_node_v1/node.mjs) | 694 | 主代码、工具与入口 |
| [storyboard_workflow_v1/ui/creative.js](../storyboard_workflow_v1/ui/creative.js) | 557 | 界面 |
| [storyboard_workflow_v1/ui/workbench.css](../storyboard_workflow_v1/ui/workbench.css) | 554 | 界面 |
| [art_asset_node_v1/prompt.mjs](../art_asset_node_v1/prompt.mjs) | 498 | 主代码、工具与入口 |
| [seedance生成节点/seedance-node-v1/sequence.mjs](../seedance%E7%94%9F%E6%88%90%E8%8A%82%E7%82%B9/seedance-node-v1/sequence.mjs) | 472 | 主代码、工具与入口 |
| [storyboard_workflow_v1/gateway.mjs](../storyboard_workflow_v1/gateway.mjs) | 425 | 主代码、工具与入口 |
| [interaction_agent_node_v1/node.mjs](../interaction_agent_node_v1/node.mjs) | 401 | 主代码、工具与入口 |

## LangGraph 构图位置

以下 25 个位置是源码中显式创建 StateGraph 的位置。一个构造器可能按不同的业务场景生成多个图实例。业务节点和构造器并非一一对应。

| 源码 | 行号 | 状态声明 |
|---|---:|---|
| [storyboard_workflow_v1/art-graph.mjs](../storyboard_workflow_v1/art-graph.mjs) | 10 | `Batch` |
| [storyboard_workflow_v1/art-graph.mjs](../storyboard_workflow_v1/art-graph.mjs) | 38 | `Plan` |
| [storyboard_workflow_v1/art-graph.mjs](../storyboard_workflow_v1/art-graph.mjs) | 80 | `Image` |
| [storyboard_workflow_v1/delivery-graph.mjs](../storyboard_workflow_v1/delivery-graph.mjs) | 22 | `Delivery` |
| [storyboard_workflow_v1/director-graph.mjs](../storyboard_workflow_v1/director-graph.mjs) | 86 | `Director` |
| [storyboard_workflow_v1/downstream-graph.mjs](../storyboard_workflow_v1/downstream-graph.mjs) | 62 | `Planning` |
| [storyboard_workflow_v1/downstream-graph.mjs](../storyboard_workflow_v1/downstream-graph.mjs) | 74 | `Pipeline` |
| [storyboard_workflow_v1/downstream-graph.mjs](../storyboard_workflow_v1/downstream-graph.mjs) | 146 | `Local` |
| [storyboard_workflow_v1/downstream-graph.mjs](../storyboard_workflow_v1/downstream-graph.mjs) | 161 | `Increment` |
| [storyboard_workflow_v1/graph-recovery.mjs](../storyboard_workflow_v1/graph-recovery.mjs) | 17 | `Recovery` |
| [storyboard_workflow_v1/interaction-graph.mjs](../storyboard_workflow_v1/interaction-graph.mjs) | 21 | `Outline` |
| [storyboard_workflow_v1/interaction-graph.mjs](../storyboard_workflow_v1/interaction-graph.mjs) | 82 | `Review` |
| [storyboard_workflow_v1/interaction-graph.mjs](../storyboard_workflow_v1/interaction-graph.mjs) | 157 | `Receipt` |
| [storyboard_workflow_v1/keyframe-graph.mjs](../storyboard_workflow_v1/keyframe-graph.mjs) | 41 | `Attempt` |
| [storyboard_workflow_v1/keyframe-graph.mjs](../storyboard_workflow_v1/keyframe-graph.mjs) | 63 | `Chain` |
| [storyboard_workflow_v1/keyframe-graph.mjs](../storyboard_workflow_v1/keyframe-graph.mjs) | 84 | `Batch` |
| [storyboard_workflow_v1/keyframe-graph.mjs](../storyboard_workflow_v1/keyframe-graph.mjs) | 117 | `Frame` |
| [storyboard_workflow_v1/project-runtime.mjs](../storyboard_workflow_v1/project-runtime.mjs) | 24 | `Correction` |
| [storyboard_workflow_v1/scene-recovery.mjs](../storyboard_workflow_v1/scene-recovery.mjs) | 195 | `Repair` |
| [storyboard_workflow_v1/unit-graph.mjs](../storyboard_workflow_v1/unit-graph.mjs) | 12 | `Scenes` |
| [storyboard_workflow_v1/unit-graph.mjs](../storyboard_workflow_v1/unit-graph.mjs) | 53 | `Camera` |
| [storyboard_workflow_v1/unit-graph.mjs](../storyboard_workflow_v1/unit-graph.mjs) | 60 | `Cameras` |
| [storyboard_workflow_v1/video-graph.mjs](../storyboard_workflow_v1/video-graph.mjs) | 49 | `Shot` |
| [storyboard_workflow_v1/video-graph.mjs](../storyboard_workflow_v1/video-graph.mjs) | 84 | `Batch` |
| [storyboard_workflow_v1/video-review-graph.mjs](../storyboard_workflow_v1/video-review-graph.mjs) | 49 | `Review` |

## 复核边界

该表按目录和文件模式归类。一个文件只属于一个类别，内联脚本不另计文件。命令还会把逐文件角色、行数与静态依赖写入本机 `runs/engineering-audit/repository.json`。语法与依赖检查不能代替业务正确性、画质或供应商计费验收。
