# 场景图集 Node V2

读取剧本节点的 scene_input.json，从现有图集库选图，向分镜和架设机位交付同一份场景包。Node.js 22+，无第三方依赖，不调用模型。保留仓库内相邻的 scene_atlas_v1 和 outline_node_v2 目录，分别提供资产索引和协议校验器。

## 运行

在本目录执行。预检只在终端显示选择结果和待导出的 JSON。导出时第二个参数就是目标文件夹，需使用新路径。

```sh
npm test
npm run demo
node cli.mjs ../script_node_v2/examples/result/delivery_packages/scene_input.json run-001/scene_package
node cli.mjs examples/scene_input.json run-002/scene_package examples/overrides.json
```

第一条导出命令使用默认教室，第二条指定暖阳版。查看[示例输出](examples/scene_package/scene.json)、[输入协议](schemas/scene_input.schema.json)、[输出协议](schemas/scene_output.schema.json)和[运行规则](SPEC.md)。

## 程序调用

```js
import {runSceneAtlas} from './node.mjs';
import {readFile} from 'node:fs/promises';

const input = JSON.parse(await readFile('examples/scene_input.json','utf8'));
const result = await runSceneAtlas(input, {outputDir:'run-003/scene_package'});
console.log(result.status, result.selections);
```

可选参数 overrides 为地点 ID 到 atlas_id 的映射，见[补选示例](examples/overrides.json)。atlasDir 可指定其他同结构的本地图集库。省略 outputDir 时只预检，返回的图片路径在导出后生效。

| 状态 | CLI 退出码 | 处理 |
|---|---|---|
| ready | 0 | 预检通过 |
| published | 0 | 将 outputDir 下的完整文件夹交给两个下游 |
| needs_input | 2 | 找到 selections 中 atlas_id 为空的地点，从 available 选择已验收图集，传入 overrides 重跑 |
| 抛出异常 | 1 | 检查输入、图集文件、补选配置或输出路径 |

终端报告包含选图信息。下游仅读取包内 scene.json 与原图。旧工作台仍使用 V1。
