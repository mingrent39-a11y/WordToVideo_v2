export const VARIANT_IDS = [
  'A_wall_contact',
  'B_center_pivot',
  'C_compact_lock',
  'D_structured_json',
  'E_v2_geometry_strict',
  'F_v2_diagonal',
];

export const DEFAULT_VARIANTS = [
  'A_wall_contact',
  'B_center_pivot',
  'C_compact_lock',
];

export const VARIANT_META = {
  A_wall_contact: {
    name: 'A · 接触表 + 四边墙交角锁 (Contact Sheet + 4-Wall Lock)',
    hypothesis: '摄影接触表语境 + 反漫画网格铁律 + 全局一次性锁四面非对称地标与唯一光源 + 逐格退墙全景与相邻交角锚点。',
    slot_layout: [
      { slot: 'top_left', label: '左上', direction: 'front' },
      { slot: 'top_right', label: '右上', direction: 'back' },
      { slot: 'bottom_left', label: '左下', direction: 'left' },
      { slot: 'bottom_right', label: '右下', direction: 'right' },
    ],
  },
  B_center_pivot: {
    name: 'B · 中心三脚架 360° 原地顺时针环拍 (Center-Pivot 0/90/180/270)',
    hypothesis: '锁定相机在场地几何中心同一三脚架原地顺时针旋转 0°→90°→180°→270°，测试顺时针环绕边缘衔接是否更稳。',
    slot_layout: [
      { slot: 'top_left', label: '左上 (0°正)', direction: 'front' },
      { slot: 'top_right', label: '右上 (90°右)', direction: 'right' },
      { slot: 'bottom_left', label: '左下 (270°左)', direction: 'left' },
      { slot: 'bottom_right', label: '右下 (180°反)', direction: 'back' },
    ],
  },
  C_compact_lock: {
    name: 'C · 极简高信噪比四宫格 (Compact High-SNR Grid)',
    hypothesis: '大幅压缩提示词长度、去冗余修饰，仅保留硬网格锁 + 四面强特征地标 + 单光源 + 4行极短方位映射，测模型注意力集中度。',
    slot_layout: [
      { slot: 'top_left', label: '左上', direction: 'front' },
      { slot: 'top_right', label: '右上', direction: 'back' },
      { slot: 'bottom_left', label: '左下', direction: 'left' },
      { slot: 'bottom_right', label: '右下', direction: 'right' },
    ],
  },
  D_structured_json: {
    name: 'D · 结构化 JSON 四宫格契约 (Structured JSON Grid)',
    hypothesis: '用 JSON 严格隔离 layout / constant_world_lock / panels / forbid，验证对结构化多格约束的遵循度。',
    slot_layout: [
      { slot: 'top_left', label: '左上', direction: 'front' },
      { slot: 'top_right', label: '右上', direction: 'back' },
      { slot: 'bottom_left', label: '左下', direction: 'left' },
      { slot: 'bottom_right', label: '右下', direction: 'right' },
    ],
  },
  E_v2_geometry_strict: {
    name: 'E · V2 几何防穿帮升级版 (Strict Depth + Facing + Gutter Isolation)',
    hypothesis: '针对 Round1 抓出的三大穿帮：窄白缝隔断防中缝对折粘连 + 反视角家具所见正背面写死 + 侧墙多地标由近到远严格排序 + 表面状态锁。',
    slot_layout: [
      { slot: 'top_left', label: '左上', direction: 'front' },
      { slot: 'top_right', label: '右上', direction: 'back' },
      { slot: 'bottom_left', label: '左下', direction: 'left' },
      { slot: 'bottom_right', label: '右下', direction: 'right' },
    ],
  },
  F_v2_diagonal: {
    name: 'F · V2.1 对角防吸附终极版 (Diagonal Anti-Seam + Strict Geometry)',
    hypothesis: '在 E 基础上改用对角错开格位（左上=正 / 右上=左 / 左下=右 / 右下=反），物理切断相邻两格共享同一侧墙的中缝对称吸附效应。',
    slot_layout: [
      { slot: 'top_left', label: '左上 (正)', direction: 'front' },
      { slot: 'top_right', label: '右上 (左)', direction: 'left' },
      { slot: 'bottom_left', label: '左下 (右)', direction: 'right' },
      { slot: 'bottom_right', label: '右下 (反)', direction: 'back' },
    ],
  },
};

function formatStyle(style) {
  if (typeof style === 'string') return style;
  return style.details ? `${style.label}（${style.details}）` : style.label;
}

export function buildGridVariant(scene, variantId) {
  const meta = VARIANT_META[variantId];
  if (!meta) throw new Error(`未知变体：${variantId}`);

  const styleText = formatStyle(scene.visual_style);
  const lens = scene.camera_lens || '24mm广角平视镜头';
  const { walls, view_lighting: vl } = scene;

  if (variantId === 'A_wall_contact') {
    const prompt = [
      '【版式与网格铁律】',
      '一张16:9横向摄影师接触表（Contact Sheet），严格均分为2×2规整四宫格（2行2列，四格尺寸与16:9比例完全一致，无缝紧贴或仅极细中性暗线分隔，无外边框）。严禁漫画分镜排版、严禁跨格合并或大小不一、严禁格中套格。整张图及四个画面内严禁任何文字、数字、字母编号、角标、边框装饰或水印。',
      '',
      '【全局唯一物理空间锁定（四格共享同一个真实三维场景，以下设定绝不改变）】',
      `- 统一视觉风格：${styleText}。`,
      `- 空间与材质：${scene.overall_description}。完全无人空场（严禁出现任何人物或临时剧情道具）。地面与顶面/天空：${scene.floor_and_ceiling}。`,
      '- 物理四面非对称地标（严格固定，绝不互换位置或左右镜像）：',
      `  · 北面（正面主视边界）：${walls.front}。`,
      `  · 南面（背面相对边界）：${walls.back}。`,
      `  · 西面（左侧边界）：${walls.left}。`,
      `  · 东面（右侧边界）：${walls.right}。`,
      `- 唯一固定光源与镜头：${scene.lighting}。四格色温、曝光、画风材质与${lens}透视完全一致。`,
      '',
      '【四格独立机位（同一场景四个正交方向，严禁重复角度，严禁左右镜像）】',
      `- 左上格（正面视角 · 朝北面拍）：相机位于南面边界中央平视北面。画面左缘露出西面边界，中央完整展示北面主视地标，右缘露出东面边界。光向：${vl.front}。`,
      `- 右上格（反面视角 · 朝南面拍）：相机背靠北面中央反向平视南面（与左上格180度正对）。画面左缘延续东面边界，中央完整展示南面地标，右缘延续西面边界。光向：${vl.back}。`,
      `- 左下格（左侧视角 · 朝西面拍）：相机位于东面边界中央平视西面。画面左缘衔接南面边角，中央完整展示西面边界，右缘衔接北面边角。光向：${vl.left}。`,
      `- 右下格（右侧视角 · 朝东面拍）：相机背靠西面中央平视东面（与左下格180度正对，绝不镜像左下格）。画面左缘衔接北面边角，中央完整展示东面边界，右缘衔接南面边角。光向：${vl.right}。`,
      '',
      '【严格禁止】',
      '禁止四格画成四个装修相似但布局不同的空间；禁止门窗、建筑与固定设施在不同格子中改变位置、数量或材质；禁止出现人物、临时道具、文字标签、编号或拼接重影。',
    ].join('\n');
    return { variant_id: variantId, slot_layout: meta.slot_layout, prompt };
  }

  if (variantId === 'B_center_pivot') {
    const prompt = [
      '【版式与网格铁律】',
      '一张16:9横向摄影师接触表（Contact Sheet），严格均分为2×2规整四宫格（2行2列，四格完全等大且均为16:9，无外边框，极细无缝拼接）。严禁漫画页布局、严禁跨格合并、严禁格中套格、严禁任何文字、数字、编号、箭头或水印。',
      '',
      '【固定三脚架360度原地环拍设定（同一物理空间，同一机位中心，绝不重画场景）】',
      `- 拍摄方式：一台固定在场地几何正中央的虚拟相机，高度锁定1.5米平视，使用同一支${lens}，仅原地水平顺时针旋转0度、90度、180度、270度拍下四张完整关联的无人空场画面。`,
      `- 统一视觉风格：${styleText}。`,
      `- 场地与材质：${scene.overall_description}。地面与顶面/天空：${scene.floor_and_ceiling}。完全无人，无临时道具。`,
      `- 四向环绕真实边界：0°北面=${walls.front}；90°东面=${walls.right}；180°南面=${walls.back}；270°西面=${walls.left}。`,
      `- 唯一固定光源：${scene.lighting}。四格保持完全一致的曝光、色温、材质与空间尺度。`,
      '',
      '【四格顺时针环绕视图（相邻视角边缘首尾衔接，严禁重复角度与左右镜像）】',
      `- 左上格（0°正面 · 朝北）：直视北面地标；画面左缘带出西面一角，右缘带出东面一角；${vl.front}。`,
      `- 右上格（90°右侧 · 朝东）：从左上格原地顺时针右转90°直视东面地标；画面左缘衔接北面右角，右缘带出南面一角；${vl.right}。`,
      `- 右下格（180°反面 · 朝南）：从右上格继续顺时针右转90°反向直视南面地标（与左上格完全背对）；画面左缘衔接东面，右缘衔接西面；${vl.back}。`,
      `- 左下格（270°左侧 · 朝西）：从右下格继续顺时针右转90°直视西面地标（与右上格完全背对，绝不镜像）；画面左缘衔接南面，右缘衔接北面左角；${vl.left}。`,
      '',
      '【禁止项】严禁出现人物、文字编号、多图重影、左右镜像或跨格改变固定建筑与光影。',
    ].join('\n');
    return { variant_id: variantId, slot_layout: meta.slot_layout, prompt };
  }

  if (variantId === 'C_compact_lock') {
    const prompt = [
      `16:9横向摄影接触表，严格均匀的2×2四宫格（四格完全等大16:9，无外框，非漫画排版，无任何文字/数字/编号/水印）。四格拍摄同一个无人空场三维空间的四个正交方向，保持完全相同的画风、材质、空间尺度与唯一光源。`,
      `【风格与空间】${styleText}。${scene.overall_description}。${scene.floor_and_ceiling}。无人，无临时道具。`,
      `【四面绝对定位（不可移动或镜像）】北面=${walls.front}；南面=${walls.back}；西面=${walls.left}；东面=${walls.right}。`,
      `【唯一光源】${scene.lighting}。${lens}。`,
      `左上（正面朝北）：看北面，左缘见西面、右缘见东面，${vl.front}。`,
      `右上（反面朝南）：180°反向看南面，左缘见东面、右缘见西面，${vl.back}。`,
      `左下（左侧朝西）：看西面，左缘接南面、右缘接北面，${vl.left}。`,
      `右下（右侧朝东）：看东面（绝不镜像左下），左缘接北面、右缘接南面，${vl.right}。`,
    ].join('\n');
    return { variant_id: variantId, slot_layout: meta.slot_layout, prompt };
  }

  if (variantId === 'D_structured_json') {
    const payload = {
      format: {
        type: 'photographer_contact_sheet_2x2_grid',
        aspect_ratio: '16:9',
        grid: '2 rows x 2 columns, four strictly equal 16:9 panels, flush or razor-thin neutral divider, no outer border',
        anti_comic: 'NOT a comic page, NOT a manga layout, no merged or spanning panels, no sub-panels, zero text/numbers/labels/watermarks',
      },
      constant_world_lock: {
        rule: 'All 4 panels depict the EXACT SAME physical 3D location simultaneously with zero layout or style drift.',
        visual_style: styleText,
        empty_scene: true,
        overall_space: scene.overall_description,
        floor_and_ceiling: scene.floor_and_ceiling,
        lens,
        single_light_source: scene.lighting,
        fixed_asymmetric_boundaries: {
          north_front: walls.front,
          south_back: walls.back,
          west_left: walls.left,
          east_right: walls.right,
        },
      },
      panels: {
        top_left: {
          direction: 'front (facing north)',
          framing: 'camera at south boundary looking straight north; left edge=west boundary, center=north boundary, right edge=east boundary',
          lighting: vl.front,
        },
        top_right: {
          direction: 'back (facing south, 180 deg opposite of top_left)',
          framing: 'camera at north boundary looking straight south; left edge=east boundary, center=south boundary, right edge=west boundary',
          lighting: vl.back,
        },
        bottom_left: {
          direction: 'left (facing west)',
          framing: 'camera at east boundary looking straight west; left edge=south corner, center=west boundary, right edge=north corner',
          lighting: vl.left,
        },
        bottom_right: {
          direction: 'right (facing east, strictly non-mirrored opposite of bottom_left)',
          framing: 'camera at west boundary looking straight east; left edge=north corner, center=east boundary, right edge=south corner',
          lighting: vl.right,
        },
      },
      forbid: [
        'different room designs across panels',
        'mirrored left and right walls',
        'swapped window/door positions between front and back',
        'any people, temporary props, text labels, panel numbers, or borders',
      ],
    };
    return {
      variant_id: variantId,
      slot_layout: meta.slot_layout,
      prompt: JSON.stringify(payload, null, 2),
    };
  }

  if (variantId === 'E_v2_geometry_strict') {
    const vg = scene.view_geometry || {};
    const prompt = [
      '【版式与独立隔离铁律】',
      '一张横向摄影师接触表（Contact Sheet），严格均分为2×2规整四宫格（2行2列，四格尺寸完全相等，无外边框）。四格之间用清晰干净的窄纯白分隔条（约8px细白缝）明确隔开。四格是四张完全独立的实拍机位画面，严禁相邻格子在中缝处对称拼合、对折展开或镜像粘连；严禁漫画排版、跨格合并、格中套格；整图严禁任何文字、数字、字母编号、角标或水印。',
      '',
      '【全局唯一物理空间锁定（四格严格共享同一个真实三维场景，以下事实全程不变）】',
      `- 统一视觉风格：${styleText}。`,
      `- 空间与材质：${scene.overall_description}。完全无人空场（严禁人物与临时剧情道具）。地面与顶面/天空：${scene.floor_and_ceiling}。`,
      `- 物理四面固定地标（绝不移动、互换或镜像）：北面=${walls.front}；南面=${walls.back}；西面=${walls.left}；东面=${walls.right}。`,
      ...(scene.fixed_states ? [`- 固定表面状态（四格完全一致，不自由增删装饰）：${scene.fixed_states}。`] : []),
      `- 唯一固定光源与镜头：${scene.lighting}。四格保持同一曝光、色温、材质与${lens}平视透视。`,
      '',
      '【四格严格几何投影（每格按真实三维透视、由前景近处到远处顺序呈现）】',
      `- 左上格（正面视角 · 朝北面拍）：${vg.front || `平视北面，左缘西面、右缘东面`}。光向：${vl.front}。`,
      `- 右上格（反面视角 · 朝南面拍，与左上格180°正对）：${vg.back || `反向平视南面，左缘东面、右缘西面`}。光向：${vl.back}。`,
      `- 左下格（左侧视角 · 朝西面拍）：${vg.left || `平视西面，左缘接南面、右缘接北面`}。光向：${vl.left}。`,
      `- 右下格（右侧视角 · 朝东面拍，与左下格180°正对）：${vg.right || `平视东面，左缘接北面、右缘接南面`}。光向：${vl.right}。`,
      '',
      '【物理几何红线】',
      '1. 方向性家具（如课桌椅、吧台、看台）在三维空间中位置与朝向绝对固定，绝不随镜头转动——反视角必须真实翻转露出物体正面，绝不偷懒沿用正视角的背影。',
      '2. 侧墙上多个地标必须严格服从每格写明的“由前景近处到远处”真实透视顺序，绝不因与邻格相近而被吸反顺序。',
      '3. 严禁左右镜像、严禁跨格增删装饰物、严禁出现任何人物或文字编号。',
    ].join('\n');
    return { variant_id: variantId, slot_layout: meta.slot_layout, prompt };
  }

  if (variantId === 'F_v2_diagonal') {
    const vg = scene.view_geometry || {};
    const prompt = [
      '【版式与独立隔离铁律】',
      '一张横向摄影师接触表（Contact Sheet），严格均分为2×2规整四宫格（2行2列，四格面积和比例完全相等，无外边框）。四格之间用清晰干净的窄纯白分隔条（约8px细白缝）明确隔开。四格是四张互不连续的独立实拍相机照片，严禁跨格拼接、严禁漫画排版、严禁格中套格；整图严禁任何文字、数字、字母编号、角标或水印。',
      '',
      '【全局唯一物理空间锁定（四格严格共享同一个真实三维场景，以下事实全程不变）】',
      `- 统一视觉风格：${styleText}。`,
      `- 空间与材质：${scene.overall_description}。完全无人空场（严禁人物与临时剧情道具）。地面与顶面/天空：${scene.floor_and_ceiling}。`,
      `- 物理四面固定地标（绝不移动、互换或镜像）：北面=${walls.front}；南面=${walls.back}；西面=${walls.left}；东面=${walls.right}。`,
      ...(scene.fixed_states ? [`- 固定表面状态（四格完全一致，不自由增删装饰）：${scene.fixed_states}。`] : []),
      `- 唯一固定光源与镜头：${scene.lighting}。四格保持同一曝光、色温、材质与${lens}平视透视。`,
      '',
      '【四格严格几何投影（对角错开排布，每格按真实三维透视、由前景近处到远处顺序呈现）】',
      `- 左上格（正面视角 · 朝北面拍）：${vg.front || '平视北面，左缘西面、右缘东面'}。光向：${vl.front}。`,
      `- 右上格（左侧视角 · 朝西面拍）：${vg.left || '平视西面，左缘接南面、右缘接北面'}。光向：${vl.left}。`,
      `- 左下格（右侧视角 · 朝东面拍，与右上格180°正对，绝不镜像）：${vg.right || '平视东面，左缘接北面、右缘接南面'}。光向：${vl.right}。`,
      `- 右下格（反面视角 · 朝南面拍，与左上格180°正对）：${vg.back || '反向平视南面，左缘东面、右缘西面'}。光向：${vl.back}。`,
      '',
      '【物理几何红线】',
      '1. 方向性家具（如课桌椅、吧台、看台）在三维空间中位置与朝向绝对固定，绝不随镜头转动——右下格反视角必须真实翻转露出物体正面，绝不沿用左上格的背影。',
      '2. 侧墙上多个地标必须严格服从每格写明的“由前景近处到远处”真实透视顺序，绝不前后颠倒。',
      '3. 严禁左右镜像、严禁跨格增删装饰物、严禁出现任何人物或文字编号。',
    ].join('\n');
    return { variant_id: variantId, slot_layout: meta.slot_layout, prompt };
  }

  throw new Error(`未实现变体：${variantId}`);
}
