// 业务版本恢复和制作服务共用同一组纯数据变换，不依赖图、数据库或网关。
import {fixedFraming,frameConstraints,frameTextExclusions} from '../shared/scene-guards.mjs';

function pad2(num) {
  return String(num).padStart(2, '0');
}

/**
 * 将大纲、剧本、动作序列和逐场分镜汇总为面向用户的统一分镜表结构
 */
export function assembleStoryboardSheet({
  outline = null,
  script_outline,
  script,
  action_results,
  storyboard_results,
  media_results = [],
  scene_layout_by_location = null,
}) {
  const mediaByShotId = new Map(media_results.map(item => [item.shot_id, item]));
  const flatShots = [];
  const sceneSummaries = [];
  let totalDuration = 0;

  for (const [sceneIndex, scene] of script.scenes.entries()) {
    const actionRes = action_results[sceneIndex];
    const sbRes = storyboard_results[sceneIndex];
    const sceneShots = [];
    const pastActions=[];
    const exclusions=frameTextExclusions(scene.scene_context);

    for (const [shotIndex, shot] of (sbRes?.shots || []).entries()) {
      const shotId = script.packages ? shot.shot_id : `S${pad2(sceneIndex + 1)}-${pad2(shotIndex + 1)}`;
      const source = shot.shot_spec;
      // Keep the original V2 shot in storyboard_results. The video editor reads a nested timeline.
      const spec = source.shot ? source : {
        scene_layout: source.scene_layout, camera_movement: source.camera_movement,
        shot: {duration_seconds:source.duration_sec, characters:source.characters, continuity_locks:source.continuity_locks,
          action_sequence: source.action_sequence.map(a=>({
            start_seconds:a.start_sec,end_seconds:a.end_sec,
            action:[a.action.replace(/\[(D\d+)\]/g, (_,id)=>{
              const d=a.dialogues.find(d=>d.id===id);
              return d ? d.speaker+'：“'+d.line+'”' : '';
            }),a.performance_direction].filter(Boolean).join(' '),
          }))},
      };
      const duration = spec?.shot?.duration_seconds ?? 0;
      totalDuration += duration;
      const media = mediaByShotId.get(shotId) || null;
      const guard=frameConstraints(scene.scene_context,pastActions);
      const locks=[...(guard?.rules??[])];
      if(guard?.conceal_terms.length){
        const actionText=JSON.stringify(source.action_sequence);
        for(const term of guard.conceal_terms)locks.push(actionText.includes(term)
          ? '首帧不可见「'+term+'」，只在指定动作发生后揭示。'
          : '本镜不得展示或暗示「'+term+'」。');
      }
      if(source.action_sequence)pastActions.push(...source.action_sequence);

      const entry = {
        shot_id: shotId,
        raw_shot_id: shot.shot_id || shotId,
        global_index: flatShots.length + 1,
        scene_index: sceneIndex + 1,
        scene_id: scene.id,
        ...(scene.scene_context?.aspect_ratio && {aspect_ratio:scene.scene_context.aspect_ratio}),
        ...(fixedFraming(scene.scene_context) && {fixed_framing:true}),
        ...(exclusions.length && {frame_text_exclusions:[...exclusions]}),
        ...(guard && {frame_constraints:guard}),
        ...(locks.length && {video_locks:locks}),
        location: scene.location,
        shot_index_in_scene: shotIndex + 1,
        duration_seconds: duration,
        transition_to_next: shot.transition_to_next || null,
        ...(shot.camera_change && { camera_change: shot.camera_change }),
        source_action_indices: shot.source_action_indices ?? source.action_sequence?.map(a=>Number(a.action_id.slice(7))),
        grouping_reason: shot.grouping_reason,
        opening_camera: shot.opening_camera,
        first_frame: shot.first_frame || null,
        camera_movement: spec.camera_movement,
        scene_layout: spec.scene_layout,
        music: spec.music ?? false,
        action_sequence: spec.shot.action_sequence,
        characters: spec.shot.characters,
        continuity_locks: spec.shot.continuity_locks,
        shot_spec: spec,
        ...(!source.shot && {video_spec:source}),
        media: media
          ? {
              camera_setup: media.camera_setup || null,
              keyframe: media.keyframe || null,
            }
          : null,
      };
      sceneShots.push(entry);
      flatShots.push(entry);
    }

    const atlasLayout = scene_layout_by_location?.[scene.location?.id] ?? scene_layout_by_location?.[scene.id];
    sceneSummaries.push({
      scene_index: sceneIndex + 1,
      scene_id: scene.id,
      location: scene.location,
      spatial_context: [
        atlasLayout && `场景图集布局（固定布景以这些视图为准）：${atlasLayout}`,
        scene.spatial_context,
      ].filter(Boolean).join('\n') || scene.spatial_context,
      characters: scene.characters,
      props: scene.props,
      script: scene.script,
      action_count: actionRes?.action_sequence?.length ?? 0,
      shot_count: sceneShots.length,
      duration_seconds: sceneShots.reduce((sum, s) => sum + s.duration_seconds, 0),
      shots: sceneShots,
    });
  }

  return {
    generated_at: new Date().toISOString(),
    meta: {
      title_zh: outline?.meta?.title_zh || outline?.title || '剧本分镜表',
      title_en: outline?.meta?.title_en || '',
      logline: outline?.meta?.logline || outline?.logline || script.logline || '',
      teaching_context: outline?.meta?.teaching_context || '',
      visual_style: outline?.direction?.visual_style || outline?.visual_style || null,
      camera_feel: outline?.direction?.camera_feel || outline?.camera_feel || null,
      target_duration_range: outline?.direction?.duration_range || outline?.target_duration_range || null,
      total_scenes: sceneSummaries.length,
      total_shots: flatShots.length,
      estimated_total_duration_seconds: totalDuration,
    },
    script_outline,
    outline,
    scenes: sceneSummaries,
    shots: flatShots,
  };
}

/**
 * 将完整分镜表渲染为易读的 Markdown 表格，方便复制到飞书/Notion/文档
 */
export function renderStoryboardMarkdown(sheet) {
  const m = sheet.meta;
  const lines = [];
  lines.push(`# ${m.title_zh}${m.title_en ? `（${m.title_en}）` : ''} — 完整分镜表`);
  lines.push('');
  if (m.logline) lines.push(`- **梗概**：${m.logline}`);
  const describe = value => value.details ? `${value.label}（${value.details}）` : value.label;
  if (m.visual_style?.label) lines.push(`- **画面风格**：${describe(m.visual_style)}`);
  if (m.camera_feel?.label) lines.push(`- **镜头感**：${describe(m.camera_feel)}`);
  if (m.target_duration_range) {
    lines.push(`- **目标时长范围**：约 ${m.target_duration_range.min_sec}~${m.target_duration_range.max_sec} 秒`);
  }
  lines.push(`- **分镜统计**：共 ${m.total_scenes} 场 / ${m.total_shots} 个镜头 / 估算总时长 ${m.estimated_total_duration_seconds} 秒`);
  lines.push('');

  const esc = s => String(s ?? '').replaceAll('|', '\\|').replaceAll('\n', '<br>');

  for (const scene of sheet.scenes) {
    lines.push(`## 第 ${scene.scene_index} 场：${scene.scene_id} · ${scene.location?.name ?? ''}（${scene.shot_count} 镜 / ${scene.duration_seconds}s）`);
    lines.push('');
    lines.push(`> **空间说明**：${scene.spatial_context || '无'}`);
    lines.push(`> **本场剧本**：${scene.script}`);
    lines.push('');
    lines.push('| 镜号 | 时长 | 景别与开场机位 | 构图与首帧布局 | 运镜 | 动作时间轴与道具 | 出场人物 | 分组切点理由 |');
    lines.push('| --- | --- | --- | --- | --- | --- | --- | --- |');
    for (const shot of scene.shots) {
      const cam = `${shot.opening_camera?.shot_size ?? ''}；${shot.opening_camera?.angle || shot.opening_camera?.reference_view_id || ''}`;
      const comp = [shot.opening_camera?.empty_composition ?? shot.opening_camera?.composition?.description ?? shot.opening_camera?.composition, shot.first_frame?.content || shot.first_frame?.frame_layout || shot.first_frame?.scene_layout].filter(Boolean).join(' / ');
      const actions = (shot.action_sequence ?? [])
        .map(a => {
          const dlg = a.speaker && a.line ? ` [${a.speaker}: "${a.line}"]` : '';
          return `[${a.start_seconds}-${a.end_seconds}s] ${a.action}${dlg}${a.props ? `（道具：${a.props}）` : ''}`;
        })
        .join('<br>');
      const chars = (shot.characters ?? []).map(c => `${c.id}${c.appearance ? `(${c.appearance})` : ''}`).join('、') || '空镜';
      lines.push(
        `| ${esc(shot.shot_id)} | ${shot.duration_seconds}s | ${esc(cam)} | ${esc(comp)} | ${esc(shot.camera_movement)} | ${esc(actions)} | ${esc(chars)} | ${esc(shot.grouping_reason)} |`,
      );
    }
    lines.push('');
  }
  return lines.join('\n');
}
