import { upgradeLayout } from '../shared/first-frame.mjs';
import { isDeepStrictEqual } from 'node:util';

const text = value => typeof value === 'string' && value.trim().length > 0;
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);

// Convert V2 only at the placement boundary. Keep the authored text for image generation.
export function placementFrame(frame) {
  if (!object(frame)) return frame;
  if (frame.characters?.[0]?.gaze || frame.props?.[0]?.position) frame = upgradeLayout(frame);
  if (!Object.hasOwn(frame, 'content')) return frame;
  if (!text(frame.content) || Object.hasOwn(frame, 'frame_layout')
      || !Array.isArray(frame.characters) || !Array.isArray(frame.props)) {
    throw new Error('first_frame 需要非空 content、characters 和 props 数组');
  }
  const characters = frame.characters.map(person => {
    if (!text(person?.name) || !text(person.pose) || !text(person.position)) {
      throw new Error('first_frame.characters 需要角色 ID name、pose 和 position');
    }
    return { id: person.name, state: [person.position, person.pose].join(' '), pose: person.pose, position: person.position };
  });
  const props = frame.props.map(prop => ({ appearance: '', ...prop }));
  if (new Set(props.map(p => p.item?.trim?.())).size !== props.length) throw new Error('首帧道具重复');
  return { frame_layout: frame.content, characters, props, authored: true };
}

// 机位节点对第 0 秒构图的修订在独立入口和工作台保持一致。
export function framedFirstFrame(frame, framing) {
  if (!framing || !object(frame) || !Array.isArray(frame.characters)) return frame;
  frame = placementFrame(frame);
  return {
    ...frame,
    frame_layout: framing.frame_layout ?? frame.frame_layout,
    characters: frame.characters.map(character => ({
      ...character,
      ...(framing.character_states?.[character.id] != null && { pose: undefined }),
      state: framing.character_states?.[character.id] ?? character.state,
    })),
  };
}

// 新调用直接接单镜分镜、对应机位结果和 art_assets.json。工作台历史输入已展开。
export function normalizeKeyframeInput(input) {
  if (!object(input)) throw new Error('节点输入必须是对象');
  const { storyboard_shot: shot, camera_setup: camera, art_assets: art } = input;
  if (shot && input.shot_id !== undefined && shot.shot_id !== undefined && input.shot_id !== shot.shot_id) {
    throw new Error('shot_id 与 storyboard_shot.shot_id 不一致');
  }
  if (shot && input.first_frame !== undefined && !isDeepStrictEqual(input.first_frame, shot.first_frame)) {
    throw new Error('顶层 first_frame 与 storyboard_shot.first_frame 不一致');
  }
  if (!Object.hasOwn(input, 'camera_setup') && !Object.hasOwn(input, 'art_assets')) return input;
  if (!text(shot?.shot_id) || camera?.shot_id !== shot.shot_id) {
    throw new Error('camera_setup 与 storyboard_shot 必须提供相同的 shot_id');
  }
  if (camera.status !== 'succeeded' || !text(camera.camera_base_image)) {
    throw new Error('camera_setup 未交付可用的无人底图');
  }
  if (art?.status !== 'succeeded' || !object(art.downstream_bindings?.character_images)
      || !object(art.downstream_bindings.prop_images)) {
    throw new Error('art_assets 需要成功交付的 downstream_bindings.character_images 和 prop_images');
  }
  const fields = {
    camera_base_image: camera.camera_base_image,
    visual_style: art.visual_style,
    character_images: art.downstream_bindings.character_images,
    prop_images: art.downstream_bindings.prop_images,
  };
  for (const key of Object.keys(fields)) {
    if (Object.hasOwn(input, key) && !isDeepStrictEqual(input[key], fields[key])) {
      throw new Error(key + ' 与上游交付包不一致');
    }
  }
  const first_frame = framedFirstFrame(shot.first_frame, camera.framing);
  return { ...input, ...fields, storyboard_shot: { ...shot, first_frame } };
}

// 给旧工作台保留路径别名。三处均指向同一张图。
export function frameFields(path) {
  return {
    reference_frames: path ? { first_frame: path } : null,
    first_frame_image: path,
    first_frame: path ? { file_path: path } : null,
  };
}

export function deliveredFrame(result, shotId) {
  if (!object(result) || (result.status !== undefined && result.status !== 'succeeded')
      || (result.shot_id != null && result.shot_id !== shotId)) return null;
  if(result.quality_review && !['pass','manual_pass'].includes(result.quality_review.status))return null;
  const path = Object.hasOwn(result, 'reference_frames')
    ? result.reference_frames?.first_frame
    : result.first_frame?.file_path || result.first_frame_image;
  return text(path) ? path.trim() : null;
}
