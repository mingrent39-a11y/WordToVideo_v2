// 首帧发布与视频提交共用同一套图片限制。尺寸使用解码后的像素值。
export function checkFrameLimits({ width, height, bytes }, config) {
  if (!(bytes > 0 && bytes <= (config.max_image_bytes ?? 29999999))) throw new Error('图片为空或过大');
  for (const [key, value] of [['width', width], ['height', height]]) {
    if (!Number.isSafeInteger(value) || value <= 0) throw new Error('无法读取图片尺寸');
    if (config.min_image_dimension && value < config.min_image_dimension) throw new Error(key + ' 小于配置限制');
    if (config.max_image_dimension && value > config.max_image_dimension) throw new Error(key + ' 大于配置限制');
  }
  const ratio = width / height;
  if (config.min_image_ratio && ratio < config.min_image_ratio) throw new Error('图片宽高比小于配置限制');
  if (config.max_image_ratio && ratio > config.max_image_ratio) throw new Error('图片宽高比大于配置限制');
}
