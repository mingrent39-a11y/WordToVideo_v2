# 场景图集 Node V2

读取剧本节点的 scene_input.json，从现有图集库选图，向分镜和架设机位交付同一份场景包。Node.js 22+，无第三方依赖，不调用模型。保留本节点的 library 子目录和仓库根目录的 outline_node_v2 目录，分别提供资产索引和协议校验器。

## 运行

在本目录执行。预检只在终端显示选择结果和待导出的 JSON。导出时第二个参数就是目标文件夹，需使用新路径。

```sh
npm test
npm run demo
node cli.mjs ../script_node_v2/examples/result/delivery_packages/scene_input.json run-001/scene_package
node cli.mjs examples/scene_input.json run-002/scene_package examples/overrides.json
```

第一条导出命令使用默认教室，第二条指定暖阳版。查看[示例输出](examples/scene_package/scene.json)、[输入协议](schemas/scene_input.schema.json)、[输出协议](schemas/scene_output.schema.json)和[运行规则](SPEC.md)。

## 导入本地四视图

没有现成底图时，可从工作台「场景图集」进入独立的[场景图生成节点](../scene_image_node_v1/README.md)，为选中的出镜地点手动生成四视图。预览后点击采用，工作台调用本节点的本机导入接口并绑定地点。自动匹配始终只读图库。

在工作台完成拆场后，打开「场景图集」，选定地点和画风，点「导入本地四视图」。按方向选择同一空间的四张无人 PNG 底图，可填写地标描述。核对预览后点「保存四视图并选用」。缺图、重复的图片、无效 PNG 或超限文件会被拒绝。每张最多 10 MB，边长 16 至 8192 像素，总计不超过 3200 万像素。

批量导入时，每个地点用独立子目录，例如 `pictures/修伞铺/front.png`，同一目录还要有 `back.png`、`left.png` 和 `right.png`。创建 `config.json` 并写入 `{"style":"3d_animation"}`，在本目录运行以下命令。第一行只预检，第二行保存。

```sh
node library/import.mjs --local --config config.json --source pictures --dry-run
node library/import.mjs --local --config config.json --source pictures
```

新地点不需要登记标准类型。可按地点名称配置 `descriptions`、`angles` 和 `scenes`，分别指定空间说明、各方向说明和文件名。导入结果保存在 `library/local/`，本机其他项目可用。重复导入相同内容复用同一个记录。内置 `library/index.json` 保持原样。多套同名同风格本地素材需要手动选定。

工作台使用 `POST /api/scene-atlases/import`，JSON 包含 `name`、`style` 及 `views`。每个方向的 `image` 是 PNG 的 base64 数据 URL，可选 `description`。响应中的 `atlas_id` 可作为地点的补选值。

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

终端报告包含选图信息。下游仅读取包内 scene.json 与原图。
