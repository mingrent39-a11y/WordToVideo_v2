import {dualRules,dualSummary,dualPerson} from './dual-reference.mjs';
import { systemPrompt, cropPlacementPrompt, dualPlacementPrompt } from './prompt.mjs';
import { supportRule } from '../shared/storyboard/plate.mjs';

const isObject = value => value && typeof value === 'object' && !Array.isArray(value);
const isText = value => typeof value === 'string' && value.trim().length > 0;

export function preparePlacement(input, plan) {
  const context = input.placement_context ?? {};
  if (!isObject(context) || !Array.isArray(context.characters ?? []) || !Array.isArray(context.anchors ?? []) || !Array.isArray(context.props ?? [])) {
    throw new Error('placement_context 的 characters、anchors 和 props 应为数组');
  }
  const anchors = new Map();
  for (const anchor of context.anchors ?? []) {
    if (!isText(anchor?.id) || !isText(anchor.label) || anchors.has(anchor.id)) {
      throw new Error('摆位锚点需要唯一的 id 和非空 label');
    }
    if (anchor.visible !== undefined && typeof anchor.visible !== 'boolean') {
      throw new Error(`锚点 ${anchor.id} 的 visible 应为布尔值`);
    }
    anchors.set(anchor.id, anchor);
  }
  const characters = new Map(plan.context.characters.map(actor => [actor.id, { ...actor, required: true }]));
  const configured = new Set();
  for (const person of context.characters ?? []) {
    if (!isText(person?.id) || configured.has(person.id) ||
        (person.required !== undefined && typeof person.required !== 'boolean')) {
      throw new Error('摆位角色需要唯一的 id，required 应为布尔值');
    }
    const original = characters.get(person.id);
    const state = person.state ?? original?.state;
    if (!isText(state)) throw new Error(`摆位角色 ${person.id} 缺少第0秒状态`);
    if (!Object.hasOwn(input.character_images ?? {}, person.id)) {
      throw new Error(`character_images 缺少摆位角色 ${person.id} 的参考图`);
    }
    if (person.anchor_id != null && !anchors.has(person.anchor_id)) {
      throw new Error(`角色 ${person.id} 指定了未知锚点 ${person.anchor_id}`);
    }
    configured.add(person.id);
    characters.set(person.id, {
      id: person.id, state,
      required: original?.required || person.required === true,
      ...(person.anchor_id != null && { anchor_id: person.anchor_id }),
    });
  }
  const missing = [...characters.values()].filter(person => person.required && anchors.get(person.anchor_id)?.visible === false)
    .map(person => ({ character_id: person.id, reason: `${anchors.get(person.anchor_id).label}在当前裁图外`,
      anchor_id: person.anchor_id, reason_code: 'out_of_frame' }));
  const requiredItems = new Set(plan.context.props.map(prop => prop.item));
  const trackedProps = new Map();
  for (const prop of context.props || []) {
    if (!isText(prop?.item) || !isText(prop.state) || typeof prop.appearance !== 'string' || trackedProps.has(prop.item)) {
      throw new Error('待确认道具需要唯一名称、外观和第0秒状态');
    }
    if (requiredItems.has(prop.item)) continue;
    trackedProps.set(prop.item, { item: prop.item, appearance: prop.appearance, state: prop.state });
  }
  return {
    characters, anchors, missing, trackedProps,
    routeC: plan.context.edit_reference?.route_c,
    dual: plan.context.edit_reference?.dual,
    quality_feedback:plan.context.quality_feedback,
    frame_layout: plan.context.frame_layout,
    reserved_space: context.reserved_space ?? input.storyboard_shot?.opening_camera?.composition?.reserved_space,
    props: plan.context.props,
    edit_instructions: plan.context.edit_reference?.instructions || plan.context.edit_instructions,
  };
}

export function placementMessages(context, image, previous) {
  const { characters, anchors, frame_layout, props, trackedProps, edit_instructions } = context;
  return [
    { role: 'system', content: context.dual ? dualPlacementPrompt + '\n' + dualRules(context.dual.variant) : context.routeC ? cropPlacementPrompt : systemPrompt },
    { role: 'user', content: [
      { type: 'image_url', image_url: { url: image } },
      ...(context.dual ? [{type:'image_url',image_url:{url:previous}}] : []),
      { type: 'text', text: JSON.stringify({
        ...(context.dual && {previous_shot:context.dual}),
        ...(context.quality_feedback && {previous_image_issues:context.quality_feedback}),
        characters: [...characters.values()], anchors: [...anchors.values()], frame_layout, props,
        ...(isText(context.reserved_space) && {reserved_space:context.reserved_space}),
        ...(trackedProps.size && { tracked_props: [...trackedProps.values()] }),
        ...(edit_instructions && { edit_instructions }),
      }) },
    ] },
  ];
}

// A new vehicle may supply its own floor. Recheck only if both the shot and
// the refusal mention this support. Never override an explicit missing anchor.
export function placementFeedback(context, placement) {
  if (!isText(context.reserved_space) || placement.status !== 'needs_reframe') return;
  const movable = /车厢|车内|车身|车斗|马车|甲板|舰桥|船|艇|舱|筏/;
  if (!movable.test(context.frame_layout) || !movable.test(context.reserved_space)) return;
  const missingSupport = placement.missing.some(({character_id,reason}) =>
    !context.characters.get(character_id)?.anchor_id && movable.test(reason)
    && /缺少|没有|不存在|未见|不具备|新增|空景|空无/.test(reason));
  if (missingSupport) return supportRule+'请重看原图，结合 reserved_space 和 frame_layout 核对第 0 秒的承托关系。若实际放不下或有遮挡仍报告 missing。';
}

export function validatePlacement(context, result) {
  if (!isObject(result) || !Array.isArray(result.placements) || !Array.isArray(result.missing)) {
    throw new Error('摆位结果需要 placements 和 missing 数组');
  }
  const { characters, anchors } = context;
  const accountedFor = new Set();
  const occupied = new Set();
  const placements = result.placements.map(person => {
    const expected = characters.get(person?.character_id);
    if (!expected || accountedFor.has(expected.id) || !isText(person.position) || !isText(person.pose)
        || typeof person.occlusion !== 'string') {
      throw new Error('摆位角色必须属于允许名单、只出现一次，并提供位置、姿态及遮挡字段');
    }
    const anchor = anchors.get(person.anchor_id);
    if ((person.anchor_id !== null && !anchor) || (expected.anchor_id && expected.anchor_id !== person.anchor_id)
        || anchor?.visible === false) {
      throw new Error(`角色 ${expected.id} 必须使用指定且可见的锚点，无登记锚点时填 null`);
    }
    if (anchor?.exclusive && occupied.has(anchor.id)) throw new Error(`座位 ${anchor.label} 已被占用`);
    if (anchor?.exclusive) occupied.add(anchor.id);
    accountedFor.add(expected.id);
    return {
      character_id: expected.id, anchor_id: person.anchor_id,
      ...(context.dual && dualPerson(context.dual.variant,person)),
      ...(anchor && { anchor_label: anchor.label }),
      ...(Array.isArray(anchor?.center) && anchor.center.length === 2
        && anchor.center.every(value => Number.isFinite(value) && value >= 0 && value <= 1)
        && { anchor_center: anchor.center }),
      position: person.position.trim(), pose: person.pose.trim(), occlusion: person.occlusion.trim(),
    };
  });
  const missing = result.missing.map(person => {
    const expected = characters.get(person?.character_id);
    if (!expected?.required || accountedFor.has(expected.id) || !isText(person.reason)) {
      throw new Error('missing 只能记录尚未安排的必入画角色，且需要说明原因');
    }
    accountedFor.add(expected.id);
    return { character_id: expected.id, reason: person.reason.trim(),
      ...(person.reason_code === 'out_of_frame' && { reason_code: person.reason_code }) };
  });
  for (const person of characters.values()) {
    if (person.required && !accountedFor.has(person.id)) throw new Error(`遗漏必入画角色 ${person.id}`);
  }
  const missingProps = [];
  const requiredProps = new Set(context.props.map(prop => prop.item));
  if (result.missing_props !== undefined && !Array.isArray(result.missing_props)) throw new Error('missing_props 需要数组');
  for (const prop of result.missing_props || []) {
    if (!requiredProps.delete(prop?.item) || !isText(prop.reason) || prop.reason_code !== 'out_of_frame') {
      throw new Error('missing_props 只能记录 props 中位置明确在画幅外的原名道具，并填写 reason 和 reason_code="out_of_frame"。底图没有画出道具不算出画。如果没有，返回 []。');
    }
    missingProps.push({ item: prop.item, reason: prop.reason.trim(), reason_code: prop.reason_code });
  }
  const needsReframe = missing.length || missingProps.length;
  const checked = { status: needsReframe ? 'needs_reframe' : 'ready', placements, missing,
    ...(context.edit_instructions && isText(result.scene_edit) && { scene_edit: result.scene_edit.trim() }),
    ...(missingProps.length && { missing_props: missingProps }) };
  if (context.dual && !needsReframe) Object.assign(checked, dualSummary(result));
  if (needsReframe || !context.trackedProps.size) return checked;
  if (!Array.isArray(result.prop_visibility)) throw new Error('缺少 prop_visibility 道具可见性');
  const visibility = new Map();
  for (const prop of result.prop_visibility) {
    if (!context.trackedProps.has(prop?.item) || visibility.has(prop.item) || typeof prop.visible !== 'boolean') {
      throw new Error('prop_visibility 道具名称、可见性无效或重复');
    }
    visibility.set(prop.item, prop.visible);
  }
  if (visibility.size !== context.trackedProps.size) throw new Error('prop_visibility 遗漏待确认道具');
  return { ...checked, prop_visibility: result.prop_visibility.map(({ item, visible }) => ({ item, visible })),
    visible_props: [...context.trackedProps.values()].filter(prop => visibility.get(prop.item)) };
}

export function placementFromVisibleAnchors(context) {
  if (!context.characters.size || context.trackedProps.size) return null;
  const placements = [];
  for (const person of context.characters.values()) {
    const anchor = context.anchors.get(person.anchor_id);
    if (anchor?.visible === false && !person.required) continue;
    if (!anchor?.visible || !Array.isArray(anchor.center)) return null;
    const [x, y] = anchor.center.map(value => Math.round(value * 100));
    placements.push({ character_id: person.id, anchor_id: anchor.id, pose: person.state,
      position: `原有${anchor.label}（距画面左侧约 ${x}%，距顶边约 ${y}%）`, occlusion: '' });
  }
  if (!placements.length) return null;
  return { ...validatePlacement(context, { placements, missing: [] }), source: 'visible_anchors' };
}
