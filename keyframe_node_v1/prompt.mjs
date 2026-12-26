import { placementFrame } from './handoff.mjs';
import { readFile } from 'node:fs/promises';
import { checkFirstFrame } from '../shared/storyboard/first-frame.mjs';
import { supportRule } from '../shared/storyboard/plate.mjs';

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const isText = value => typeof value === 'string' && value.trim().length > 0;

const rules = JSON.parse(await readFile(new URL('./system_prompt.json', import.meta.url), 'utf8'));
if (!isText(rules.role) || !isText(rules.image_rules) || !Array.isArray(rules.writing_rules) ||
    !rules.writing_rules.length || !rules.writing_rules.every(isText)) {
  throw new Error('system_prompt.json 需要有效的 role、image_rules 和 writing_rules');
}
const placementRule = supportRule+'reserved_space 仅用于核对空间，不得把后续动作或尚未入画的主体提前画进首帧。';
export const systemPrompt = [rules.role, rules.image_rules, placementRule, ...rules.writing_rules].join('\n');
export const dualPlacementPrompt = [rules.role, rules.image_rules, placementRule,
  ...rules.writing_rules.filter(rule=>!rule.startsWith('仅返回合法 JSON 对象'))].join('\n');
export const cropPlacementPrompt = [
  '你是首帧人物摆位助手。图1是前镜实际首帧的局部，已有人物。沿用裁切后的画面，按上镜动作结束时的状态安排本镜起点。将图中人物与名单对应，未移动的人沿用图中位置，明确走动者按落点更新。保留原有环境、透视和遮挡，人物只出现一次。',
  placementRule,...rules.writing_rules,
].join('\n');
const purpose = '视频静帧画面';

function resolveVisualStyle(source) {
  if (typeof source === 'string' && source.trim()) {
    return { label: source.trim(), details: '' };
  }
  if (!isObject(source) || !isText(source.label)) {
    throw new Error('visual_style 需要非空 label（可选 details）');
  }
  if (source.details != null && typeof source.details !== 'string') {
    throw new Error('visual_style.details 应为字符串');
  }
  return { label: source.label.trim(), details: (source.details ?? '').trim() };
}

function normalizeCharacterImages(raw) {
  if (!isObject(raw)) throw new Error('character_images 需要按角色 ID 提供参考图对象，空镜可填 {}');
  const normalized = new Map();
  for (const [id, value] of Object.entries(raw)) {
    if (!isText(id)) throw new Error('character_images 的键必须是非空角色 ID');
    if (typeof value === 'string') {
      if (!isText(value)) throw new Error(`character_images.${id} 图片路径不能为空`);
      normalized.set(id.trim(), { id: id.trim(), appearance: '', images: [value.trim()] });
      continue;
    }
    if (Array.isArray(value)) {
      if (!value.length || !value.every(isText)) {
        throw new Error(`character_images.${id} 需要非空图片路径数组`);
      }
      normalized.set(id.trim(), { id: id.trim(), appearance: '', images: value.map(v => v.trim()) });
      continue;
    }
    if (!isObject(value)) throw new Error(`character_images.${id} 应为路径、路径数组或 { id, appearance, images[] }`);
    if (value.id !== undefined && value.id !== id) throw new Error(`character_images.${id}.id 与角色 ID 不一致`);
    const images = Array.isArray(value.images)
      ? value.images
      : (isText(value.image) ? [value.image] : null);
    if (!images || !images.length || !images.every(isText)) {
      throw new Error(`character_images.${id}.images 需要非空图片路径数组`);
    }
    normalized.set(id.trim(), {
      id: id.trim(),
      appearance: typeof value.appearance === 'string' ? value.appearance.trim() : '',
      images: images.map(v => v.trim()),
    });
  }
  return normalized;
}

function normalizePropImages(raw) {
  if (raw === undefined || raw === null) return new Map();
  if (!isObject(raw)) throw new Error('prop_images 应为对象（可选）');
  const normalized = new Map();
  for (const [id, value] of Object.entries(raw)) {
    if (!isText(id)) throw new Error('prop_images 的键必须是非空道具 ID');
    if (typeof value === 'string') {
      if (!isText(value)) throw new Error(`prop_images.${id} 图片路径不能为空`);
      normalized.set(id.trim(), { id: id.trim(), name: id.trim(), image: value.trim() });
      continue;
    }
    if (!isObject(value) || !isText(value.image)) {
      throw new Error(`prop_images.${id} 需要 { id, name, image } 或图片路径字符串`);
    }
    if (value.id !== undefined && value.id !== id) throw new Error(`prop_images.${id}.id 与道具 ID 不一致`);
    normalized.set(id.trim(), {
      id: id.trim(),
      name: isText(value.name) ? value.name.trim() : id.trim(),
      image: value.image.trim(),
    });
  }
  return normalized;
}

function resolveFirstFrame(input) {
  if (Object.hasOwn(input, 'scene_image')) {
    throw new Error('scene_image 已更名为 camera_base_image，请使用 camera_base_image');
  }
  if (!isText(input?.camera_base_image)) {
    throw new Error('camera_base_image 需要一张已架好机位的 0 秒空场地底图');
  }

  let shotId = isText(input.shot_id) ? input.shot_id.trim() : null;
  let frame = input.first_frame;
  let castAppearances = null;

  if (Object.hasOwn(input, 'storyboard_shot')) {
    const entry = input.storyboard_shot;
    if (!isObject(entry)) throw new Error('storyboard_shot 必须是对象');
    if (Object.hasOwn(entry, 'shot_id')) {
      if (!isText(entry.shot_id)) throw new Error('storyboard_shot.shot_id 必须是非空字符串');
      shotId = entry.shot_id.trim();
    }
    if (!Object.hasOwn(entry, 'first_frame')) {
      throw new Error('storyboard_shot 必须提供 first_frame（旧版仅靠 action_sequence 推断已废弃）');
    }
    frame = entry.first_frame;
    const cast = entry.shot_spec?.shot?.characters ?? entry.shot_spec?.characters;
    if (Array.isArray(cast)) {
      castAppearances = new Map();
      for (const character of cast) {
        if (!isText(character?.id) || typeof character.appearance !== 'string') {
          throw new Error('shot_spec.shot.characters 需要非空 id 与字符串 appearance');
        }
        if (castAppearances.has(character.id)) {
          throw new Error(`shot_spec.shot.characters 角色 ID 重复：${character.id}`);
        }
        castAppearances.set(character.id, character.appearance.trim());
      }
    }
  }

  if (!isObject(frame)) throw new Error('first_frame 必须是对象');
  if (Object.hasOwn(frame, 'scene_layout')) {
    throw new Error('first_frame.scene_layout 已更名为 first_frame.frame_layout，请使用 frame_layout');
  }

  return { shotId, frame: placementFrame(frame), castAppearances };
}

export function prepareKeyframe(input, placements, visibleProps = []) {
  if (!isObject(input)) throw new Error('节点输入必须是对象');
  const visual_style = resolveVisualStyle(input.visual_style);
  const { shotId, frame, castAppearances } = resolveFirstFrame(input);
  const characterImages = normalizeCharacterImages(input.character_images ?? {});
  const propImages = normalizePropImages(input.prop_images);

  // 分镜给出空角色表时仍须遵守。简写输入只校验首帧及其参考图。
  const allowedIds = castAppearances ? new Set(castAppearances.keys())
    : new Set(Array.isArray(frame.characters) ? frame.characters.map(c => c?.id) : []);
  const issues = checkFirstFrame(frame, allowedIds);
  if (issues.length) throw new Error(issues.join('；'));

  const characters = placements
    ? placements.map(person => ({ id: person.character_id, state: person.pose }))
    : frame.characters;
  for (const { id } of characters) {
    if (!characterImages.has(id)) {
      throw new Error(`character_images 缺少入画角色 ${id} 的参考图`);
    }
  }

  const artFields = [];
  const roles = [{
    image_number: 1,
    role: 'scene',
    image: input.camera_base_image.trim(),
  }];
  const editReference = input.edit_reference;
  if (editReference !== undefined) {
    if (!isObject(editReference) || !isText(editReference.image)
        || !['edit', 'reference', 'repair'].includes(editReference.mode)) {
      throw new Error('edit_reference 需要有效图片与编辑方式');
    }
    const reference = { role: 'previous_frame', image: editReference.image.trim() };
    if (editReference.mode === 'reference') roles.push(reference);
    else roles.unshift(reference);
    roles.forEach((role, index) => { role.image_number = index + 1; });
  }
  const continuity = input.continuity_reference;
  if (continuity !== undefined
      && (!isObject(continuity) || !isText(continuity.image) || editReference?.mode !== 'repair')) {
    throw new Error('continuity_reference 需要有效前镜图片和本镜修图底图');
  }

  for (const { id } of characters) {
    const reference = characterImages.get(id);
    if (reference.appearance) artFields.push({role:'character',id,selector:'fixed_appearance',value:reference.appearance});
    const appearance = reference.appearance
      || castAppearances?.get(id)
      || '';
    for (const image of reference.images) {
      roles.push({
        image_number: roles.length + 1,
        role: 'character',
        id,
        appearance,
        image,
      });
    }
  }

  // V2 hands off only the item and its state. Keep legacy descriptions when supplied.
  const artProps = Array.isArray(input.art_assets?.props) ? input.art_assets.props : [];
  const props = [...frame.props, ...visibleProps].map(prop => {
    if (!frame.authored || isText(prop.appearance)) return prop;
    const matches = artProps.filter(asset => asset?.name === prop.item);
    if (matches.length > 1) throw new Error(`道具“${prop.item}”对应多个同名美术资产`);
    const appearance = matches[0]?.fixed_appearance;
    if (isText(appearance)) artFields.push({role:'prop',id:matches[0].id,selector:'fixed_appearance',value:appearance});
    return isText(appearance) ? { ...prop, appearance: appearance.trim() } : { ...prop };
  });
  // 按道具名称尝试挂载独立参考图（可选）
  for (const prop of props) {
    const direct = propImages.get(prop.id) ?? propImages.get(prop.item);
    const matches = direct ? [direct] : [...propImages.values()].filter(p => p.name === prop.item);
    if (matches.length > 1) throw new Error(`道具“${prop.item}”对应多张同名资产，请明确道具 ID`);
    const [matched] = matches;
    if (!matched) continue;
    if (!direct || !prop.appearance) artFields.push({role:'prop',id:matched.id,selector:'name',value:matched.name});
    const description = input.prop_images?.[matched.id]?.appearance;
    if (frame.authored && !isText(prop.appearance) && isText(description)) {
      prop.appearance = description.trim();
    }
    roles.push({
      image_number: roles.length + 1,
      role: 'prop',
      id: matched.id,
      item: prop.item,
      appearance: prop.appearance || matched.name,
      image: matched.image,
    });
  }

  if (continuity) roles.push({ image_number: roles.length + 1, role: 'continuity_frame', image: continuity.image.trim() });
  const sceneNumber = roles.find(role => role.role === 'scene').image_number;
  const continuityRule = '以该帧为连续场景的状态基准。本图也将作为前镜尾帧。以门框、桌角等地标核对脚下落点、人物间距及前后遮挡。仅因取景变化时，人物与背景一起按同一裁切缩放，禁止为居中单独平移人物。前镜有走位者按其结束位置站定，不能退回起点。共同可见区域的固定物件、装饰和小字贴必须沿用其有无、数量、样式及相对地标的位置，即使道具表没有逐一列出。只按本镜第0秒状态调整明确变化的角色和道具，并遵守本镜取景、透视和遮挡。';
  const referenceRoles = roles.map(({ image_number, role, id, item, appearance }) => ({
    image_number,
    role,
    subject: role === 'scene' ? '已架好机位的无人空场地底图'
      : role === 'continuity_frame' ? '前镜已生成首帧'
      : role === 'previous_frame' ? editReference.mode === 'repair' ? '本镜待修正首帧' : '前镜已生成首帧' : id,
    use: role === 'scene'
      ? `${sceneNumber === 1 ? rules.image_rules : '核对本镜固定地标、家具数量和原始空间关系。'} 画风锁定：${visual_style.label}${visual_style.details ? `（${visual_style.details}）` : ''}。`
      : role === 'previous_frame'
        ? (image_number === 1
          ? '以此为编辑底图，保留透视、光影和未要求改变的内容，输出画幅以请求尺寸为准。'
          : '参考人物的动作衔接、道具和场景状态。角色固定外观以该角色的专用参考图为准，本镜的透视和裁切以图1为准。')
          + (editReference.continuous ? continuityRule : '')
      : role === 'continuity_frame' ? continuityRule
      : role === 'prop'
        ? `此图只对应 props 中的“${item}”。仅提取图中道具的单体外形、材质、图案与配色，按本帧透视自然摆放或握持（严禁照搬三视图多格排布）。道具特征：${appearance || id}`
        : `仅提取图中角色的脸型、发型、身高体型与整套服装配饰，按本帧姿态自然融入图1底图光影与前后遮挡关系（严禁照搬多视图立正站姿或拼格）。外观描述：${appearance || id}`,
  }));

  const context = {
    opening_state_source: 'first_frame',
    visual_style,
    reference_roles: referenceRoles,
    ...(input.frame_constraints && {frame_constraints:input.frame_constraints}),
    ...(input.quality_feedback?.length && {quality_feedback:input.quality_feedback}),
    frame_layout: frame.frame_layout,
    characters,
    props,
    ...(editReference && { edit_reference: editReference }),
    ...(isText(input.edit_instructions) && { edit_instructions: input.edit_instructions.trim() }),
  };

  return {
    shot_id: shotId,
    roles,
    artFields,
    ...(frame.authored && { authored: frame }),
    context: structuredClone(context),
    opening_state_source: 'first_frame',
    visual_style,
  };
}

export function previewFields({ context, authored }) {
  return {
    purpose,
    reference_roles: context.reference_roles,
    content: authored?.frame_layout ?? '<根据实际底图与摆位表生成第 0 秒描述>',
    characters: context.characters.map(c => ({ name: c.id, pose: c.pose ?? '<姿态>', position: c.position ?? '<站位>' })),
    props: context.props.map(({ item, appearance, state }) => ({ item, appearance, state })),
  };
}

function exactFields(value, keys) {
  return isObject(value) && Object.keys(value).length === keys.length && keys.every(k => Object.hasOwn(value, k));
}

export function assembleFields(plan, written) {
  if (!exactFields(written, ['content', 'characters', 'props']) || !isText(written.content) ||
      !Array.isArray(written.characters) || !Array.isArray(written.props)) {
    throw new Error('填词结果需要 content、characters 和 props');
  }
  const { context } = plan;
  const remaining = new Set(context.characters.map(c => c.id));
  for (const c of written.characters) {
    if (!exactFields(c, ['name', 'pose', 'position']) || !remaining.delete(c.name) ||
        typeof c.pose !== 'string' || typeof c.position !== 'string') {
      throw new Error('人物需要绑定唯一有效的 name，pose 和 position 必须为字符串');
    }
  }
  if (remaining.size) throw new Error('填词结果遗漏首帧的入画角色');
  if (written.props.length !== context.props.length) {
    throw new Error(`道具数量应与输入一致（预期 ${context.props.length} 件）`);
  }
  const props = [];
  for (const [idx, prop] of written.props.entries()) {
    if (!exactFields(prop, ['item', 'appearance', 'state']) || !isText(prop.item) ||
        typeof prop.appearance !== 'string' || typeof prop.state !== 'string') {
      throw new Error('道具字段无效');
    }
    const sourceProp = context.props[idx];
    if (prop.item.trim() !== sourceProp.item.trim()) {
      throw new Error(`第 ${idx + 1} 件道具名称应沿用输入：${sourceProp.item}`);
    }
    props.push({
      item: sourceProp.item,
      appearance: prop.appearance.trim() || sourceProp.appearance,
      state: prop.state.trim() || sourceProp.state,
    });
  }
  return {
    purpose,
    reference_roles: context.reference_roles,
    content: written.content.trim(),
    characters: written.characters.map(({ name, pose, position }) => ({ name, pose, position })),
    props,
  };
}

export function fieldsFromPlacement(plan, placement) {
  const characters = placement.placements.map(person => {
    const original = plan.authored?.characters.find(c => c.id === person.character_id);
    const center = person.anchor_center?.map(value => Math.round(value * 100));
    const anchorPosition = center ? `锚点约在画面左侧起 ${center[0]}%、顶部起 ${center[1]}%` : '';
    return {
      name: person.character_id,
      pose: (!plan.context.edit_instructions && !plan.context.edit_reference?.instructions && original?.pose) || person.pose,
      position: [person.anchor_label, anchorPosition, person.position, person.occlusion].filter(Boolean).join('。'),
    };
  });
  const cast = characters.map(({ name }) => name).join('、');
  const characterRefs = new Map();
  for (const role of plan.context.reference_roles) {
    if (role.role !== 'character') continue;
    if (!characterRefs.has(role.subject)) characterRefs.set(role.subject, []);
    characterRefs.get(role.subject).push(`图${role.image_number}`);
  }
  const props = plan.context.props.map(({ item, appearance, state }) => ({ item, appearance, state }));
  const ref = plan.context.edit_reference;
  const baseInstruction = ref?.mode === 'repair'
    ? '按图1的原机位和透视编辑第0秒静帧，输出画幅以请求尺寸为准，锁定原有建筑和家具；指定要修正的家具位置以图2为准。'
    : '按图1原机位、画幅和透视编辑第0秒静帧，锁定原有建筑、家具及其数量和位置。';
  // In authored V2 frames the ID list covers reference-bound characters.
  // The layout may also call for an anonymous crowd or just a hand.
  const binding = cast ? `已登记角色仅出现以下 ${characters.length} 人，每人一次：${cast}，按 characters 对应的位置摆放。` : '无已登记角色入画。';
  let content = baseInstruction + (plan.authored
    ? binding+'仅保留首帧构图明示的无名人物或身体局部，按所写范围呈现，不补全正脸或身体。构图未写人物且角色表为空时保持无人。'
    : cast ? `画面仅出现以下 ${characters.length} 人，每人一次：${cast}，按 characters 对应的位置摆放。` : '画面保持无人。');
  content += '定格分镜第0秒已存在的姿态和接触关系，保留视线和动作方向的空间。角色参考图中的姿态、表情和手持物不作为本镜状态依据。不得提前画出后续动作、运动轨迹、字幕或分格。';
  if (plan.authored) content += plan.authored.frame_layout;
  if (cast) {
    const identityMap = characters.map(({ name }) => `${name} 对应 ${characterRefs.get(name).join('、')}`).join('；');
    content += `每个位置的角色身份固定：${identityMap}。脸型、发型、体型和服装以对应参考图为准，角色与固定锚点不可互换。若编辑底图已有其他外观的人占用这个位置，用该角色替换，保持每人只出现一次。`;
  }
  if (props.length) content += `以下道具必须在指定位置表现出来，每件一次，保留合理遮挡：${props.map(prop => prop.item).join('、')}。`;
  if (!characters.length && props.length) content += '只显示物件此时朝向镜头的一面，不添加'+(plan.authored?'首帧构图以外的':'')+'手、人物、倒影或其他操作者。';
  const guard=plan.context.frame_constraints;
  if(guard?.rules?.length)content+='仅将以下内容用作画面限制，不绘制这些文字。'+guard.rules.join('。');
  if(guard?.conceal_terms?.length)content+='第 0 秒不可见、不可通过反射或背景暗示的内容为「'+guard.conceal_terms.join('」「')+'」。参考图也不得提前展示。';
  if (ref?.route_c) content += ref.instructions;
  if (ref?.dual) {
    content += '图2只表示上镜起点，以推演后的落位绘制本镜。' + placement.placements.map(p =>
      p.character_id + '原位为' + p.previous_position + '，变化为' + p.movement + '，最终关系为' + p.relative_position
      + (p.bbox ? '，千分制可见框' + JSON.stringify(p.bbox) + '，头部中心' + JSON.stringify(p.head_center) : '')
    ).join('。') + '。保持' + placement.continuity_locks.join('，') + '。';
  }
  if (ref?.mode === 'edit') {
    const exited = (ref.characters || []).map(person => person.name).filter(name => !characters.some(person => person.name === name));
    const removed = (ref.continuous ? ref.offscreen_props || [] : (ref.props || []).map(prop => prop.item))
      .filter(name => !props.some(prop => prop.item === name));
    content += '在前镜原图上做最小改动。对照本镜第0秒的角色和道具要求，保留身份、外观、姿态和位置均符合要求的区域。'
      + (exited.length || removed.length ? `移除已经出画的主体：${[...exited, ...removed].join('、')}。` : '');
  }
  if (placement.scene_edit) content += `场景和道具编辑（人物仍按上方身份对应关系摆放）：${placement.scene_edit}`;
  if (ref?.mode === 'repair') content += '保留本镜原成图的构图和光影，已登记角色以本镜的角色名单和参考图为准。';
  if (plan.context.quality_feedback) content += '上次成图的视觉问题如下，仅作局部纠错依据。不得改变本镜身份、构图意图和第 0 秒限制，不绘制反馈文字。'
    + JSON.stringify(plan.context.quality_feedback);
  return assembleFields(plan, { content, characters, props });
}
