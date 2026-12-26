import {readFileSync} from 'node:fs';
import {directions} from './contracts.mjs';

export const systemPrompt=readFileSync(new URL('./prompts/system.txt',import.meta.url),'utf8').trim();

// 仅指定材质和表现手法。昼夜、光源和方向由同一份空间设计决定。
const look={
  '3d_animation':'电影级 3D 动画布景，圆润有体积，细腻材质，柔和接触阴影，清晰的前中远景',
  watercolor_picture_book:'水彩绘本，纸张纹理，透明叠色与柔和晕染，轮廓简洁，保留自然纸白',
  flat_vector:'现代扁平矢量插画，简练几何造型，干净平涂色块，有限色板，色块表达明暗',
  minimal_soft:'极简自然光，清新柔和的三维动画质感，温润配色，细腻而克制的地面纹理，大面积留白',
};
const quadrants={
  front:'左上格，朝向正面，0°',
  back:'右上格，朝向反面，转身 180°',
  left:'左下格，朝向左侧，左转 90°',
  right:'右下格，朝向右侧，右转 90°',
};

export function buildGridPrompt(input,design) {
  const {location,visual_style,aspect_ratio}=input;
  const {style_id,label,details}=visual_style;
  return [
    '仅生成一张严格等分的 2×2 四宫格环境原画。上下两行，每行两幅；每小幅和整张图的画幅均为 '+aspect_ratio+'。',
    '分界严格在宽度 50% 与高度 50%，四张矩形画面无缝满铺。禁止外边框、间隔、分隔线、留白条、格号、图注、文字和水印。每一格独立取景，禁止跨格全景或嵌套拼图。',
    '地点「'+location.name+'」。'+design.description,
    '共用空间。'+design.center,
    '固定光线。'+design.lighting,
    '统一画风。'+[label,look[style_id],details].filter(Boolean).join('，')+'。',
    '摄像机固定在活动区中心，视点平视，适度广角，水平线同高。机位只水平旋转，地标留在原地；保持透视、比例、地面、材质和光向连续。每格主体位于中间，前景露出可站立地面，留出取景余量。',
    ...directions.map(d=>quadrants[d]+'。'+design.views[d]),
    '相邻方位只在边缘稍露。正视时画面两侧依次为左侧与右侧景物，反视时顺序颠倒。左视时左边通向反面、右边通向正面，右视时左边通向正面、右边通向反面。开放场地保持开阔，不凭空添加围墙。',
    '四格要看向四个不同方向，禁止复制、镜像或只改颜色。只画固定环境，绝无人物、手、剪影、动物、活动角色、剧情道具、文字或标识。',
    ...(input.excluded_props?.length?['以下物件全部排除，不得画入场景。'+input.excluded_props.join('、')]:[]),
  ].join('\n');
}
