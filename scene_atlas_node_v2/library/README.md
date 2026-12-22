# 场景图集（`scene_atlas_node_v2/library`）

预先生成、验收通过、按「场景类型 × 风格」归档的四视图场景资产库。工作流为每个实际出镜地点绑定一套图集。缺少图集时需要明确选图或补充入库。

## 为什么要有它

美术节点逐镜生成的场景图**一致性很难把控**：同一间教室每次重画都可能换墙、换家具、换光向。图集把"画场景"这件事前移到一次性生产 + 人工验收，运行期只做**查表和绑定**，从根上消掉运行期场景不一致。

图集与 `scene_layout_node_v1` 的分工：

- `scene_layout_node_v1`：**生成器**。manifest 驱动的四宫格提示词骨架，负责把空间契约变成一组候选图。
- `scene_atlas_node_v2/library`：**资产库 + 解析器**。存放验收过的成品，负责按场景类型和风格命中并产出下游绑定。

## 目录结构

```text
scene_atlas_node_v2/library/
├── index.json      # 唯一索引：ready 条目才会被命中
├── styles.mjs      # 风格与画风提示词的唯一来源
├── types.mjs       # 场景类型 + 四视图 id/邻接契约
├── node.mjs        # 解析、合并、登记（零模型调用）
├── build.mjs       # 按风格生成图集并登记（调生图模型）
├── import.mjs      # 导入外部现成图集并登记
├── imports/        # 外部导入配置（每批一个 JSON）
├── test.mjs        # 离线测试
└── images/         # 图集本体，按「地点名+风格」命名
```

## 命名规范

一组四视图统一命名为 **「地点名+风格」**，目录、索引 `name/label/variant` 三处保持一致：

```text
images/图书馆+3d动漫风/01-正面.png
images/图书馆+3d动漫风/02-反面.png
images/图书馆+3d动漫风/03-左侧面.png
images/图书馆+3d动漫风/04-右侧面.png
```

索引条目：`atlas_id = library@3d_animation/图书馆+3d动漫风`，`name = 图书馆+3d动漫风`。风格中文名取 `styles.mjs` 的 `short` 字段。

## 绑定契约

解析结果与 `art_asset_node_v1` 的 `downstream_bindings.scene_views_by_location` 完全同构：

```json
{
  "classroom": [
    { "id": "classroom-front", "angle": "正视图…", "image": "/abs/.../front.png",
      "adjacent_view_ids": ["classroom-left", "classroom-right"] },
    { "id": "classroom-left", "...": "..." },
    { "id": "classroom-right", "...": "..." },
    { "id": "classroom-back", "...": "..." }
  ]
}
```

分镜节点读取视角描述，`camera_setup_fallback_node_v1` 从四视图选图并按需裁剪，再把底图交给首帧节点。

## 索引条目

```json
{
  "atlas_id": "library@3d_animation/图书馆+3d动漫风",
  "scene_type": "library",            // 必须是 types.mjs 的场景类型
  "style": "3d_animation",            // 必须是 styles.mjs 定义的风格
  "variant": "图书馆+3d动漫风",
  "name": "图书馆+3d动漫风",           // 统一命名：地点名+风格
  "label": "图书馆+3d动漫风",
  "default": true,                    // 未指定 variant 时优先命中
  "status": "ready",                  // ready / planned / disabled
  "views": {
    "front": { "image": "images/图书馆+3d动漫风/01-正面.png", "angle": "正视图…" },
    "left":  { "image": "...", "angle": "左视图…" },
    "right": { "image": "...", "angle": "右视图…" },
    "back":  { "image": "...", "angle": "反视图…" }
  }
}
```

路径相对 `scene_atlas_node_v2/library/`，解析时会转成绝对路径。

## 匹配规则

1. 工作流从剧本获取出镜地点，再识别地点类型。可按地点 ID 指定一套已入库图集。
2. `style` 指定时就只用该风格；`auto` 时按 `styles.mjs` 的 `STYLE_ORDER` 依次尝试。
3. 指定风格无图时默认**不跨风格兜底**（避免一部片子里混风格）；传 `allowAnyStyle: true` 才放宽。
4. 同类型同风格有多个 `variant` 时，优先 `default: true`，否则取第一条。
5. 四张图必须都存在且非空，否则该条目视为不可用，继续找下一条。
6. 未命中的地点原样返回，工作流提示选择图集。
7. 工作流使用所选条目的 `scene_type` 强制套用 `scene_layout_node_v1` 模板推导空间骨架，再把四视图的 `angle` 作为布局说明合入分镜。填写该字段时，记录图上能确认的方位、固定地标和通道。

## 生成新图集

```sh
# 用现有 manifest 生成单条
node scene_atlas_node_v2/library/build.mjs --manifest classroom_min --style flat_vector

# 一次生成全部计划中的三套风格
node scene_atlas_node_v2/library/build.mjs --manifest classroom_min --style all

# 用某次运行的 scene_layout 批量生成
node scene_atlas_node_v2/library/build.mjs \
  --from-layout storyboard_workflow_v1/workflow-run-xxx/01_scene_layout/scene_layout.json \
  --style watercolor_picture_book

# 只出提示词不调用模型
node scene_atlas_node_v2/library/build.mjs --manifest classroom_min --style 3d_animation --dry-run
```

生图配置与 `scene_layout_node_v1` 一致：`WORKFLOW_IMAGE_API_KEY` / `WORKFLOW_IMAGE_API_URL` / `WORKFLOW_IMAGE_MODEL`（默认读项目根 `.env`）。生成成功后自动登记进 `index.json`。

新条目默认 `default: false`，确认成品后再手工改成 `true`，避免未验收图抢默认。

## 导入外部现成图集

外部一批已生成的场景图，用 `import.mjs` 一次导入并按「地点名+风格」登记：

```sh
node scene_atlas_node_v2/library/import.mjs \
  --config scene_atlas_node_v2/library/imports/3d动漫风.json \
  --source /path/to/VideoStudio-40-Independent-Views
```

配置文件约定：

- `style`：目标风格 id；`style_name`：命名里用的风格中文名。
- `locations`：源目录里的地点名 → `scene_type`。
- `scenes`：可选，某个地点的四个视角不是「01-正面 / 02-反面 / 03-左侧面 / 04-右侧面」时，显式指定 `front/back/left/right` 文件名（如 UUID 命名的客厅）。

导入会复制到 `images/<地点名>+<风格名>/`，文件名归一为 `01-正面`、`02-反面`、`03-左侧面`、`04-右侧面`，并自动登记索引。`--dry-run` 只预演不写盘。

`3d动漫风` 有 11 组按场景类型选用的默认图集：图书馆、教室、操场、足球场、篮球场、公园、实验室、教学楼走廊、舞台、餐厅、客厅。「教室（暖阳版）+3d动漫风」可通过 `scene_atlas_variant` 指定。

### 在美术图集中浏览

启动项目服务后，从项目列表或工作台顶部进入「美术图集」→「场景图集」（`/art-library`）。页面直接读取同一份 `index.json`，展示全部 ready 图集，支持按风格筛选、按地点搜索，并可点击每个独立视角打开原图。已有自然光基线图集继续保留。服务重启后仍从磁盘索引读取，无需重新导入。

```sh
node --test storyboard_workflow_v1/atlas-gallery.test.mjs
```

该检查会使用临时服务验证全部登记原图、11 组默认 3d动漫风、旧图集保留，以及重启后的读取。

## 流水线接线

`storyboard_workflow_v1` 已接入，开关都走 `media` 参数：

| 参数 | 默认 | 说明 |
| --- | --- | --- |
| `scene_atlas_style` | `auto` | 指定风格 id 或 `auto` |
| `scene_atlas_allow_any_style` | `false` | 指定风格无图时是否允许换风格 |
| `scene_atlas_variant` | 无 | 指定变体 |
| `scene_atlas_by_location` | 无 | 按地点 ID 指定图集 |

行为：

- 图集绑定直接写入 `downstream_bindings.scene_views_by_location`，美术节点生成人物和道具参考图。
- 运行期不再生成场景图：命中后按条目 `scene_type` 套用 `scene_layout_node_v1` 模板推导 `space / objects / geometry` 骨架（`allow_empty_scene`，无角色也出空场），`views[].angle` 合入布局说明供分镜引用；实验室/餐厅暂无模板时按围合度走通用空场并告警。
- 缺图地点返回 `needs_input` 并阻断下游，必须先在「场景图集」选图或入库。
- 美术阶段关闭时，图集仍可为分镜/机位提供场景参考图。
- 运行产物：`01_scene_atlas/atlas_resolution.json`。

CLI 可用环境变量：`WORKFLOW_ATLAS_STYLE`、`WORKFLOW_ATLAS_ALLOW_ANY_STYLE=1`。

## 测试

```sh
node scene_atlas_node_v2/library/test.mjs
```

覆盖索引合法性、ready 条目文件存在性、默认变体、风格缺失、绑定 id/邻接、合并优先级、登记覆盖。

## 单组场景包

从 index.json 按 atlas_id 选定版本，以索引所在目录为基准读取条目的 scene_json。每个图集文件夹可以整组复制。示例见[暖阳版教室](images/教室（暖阳版）+3d动漫风/scene.json)。

- locations[0] 包含地点类型 id、名称 name、整体空间描述 description 和 views。不同版本可共用地点类型，项目绑定时保留剧本的地点 ID。
- views 下的 front、back、left、right 各含 image 和 description。图片路径相对于该组的 scene.json，左右均以当前画面为准。
- 当前 19 组已打包。新增或更换原图时需同步复核描述、索引路径和视角说明。
