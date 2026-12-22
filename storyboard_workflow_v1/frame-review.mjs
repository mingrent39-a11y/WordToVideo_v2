import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';

// 预览和提交必须指向同一批镜头、同一组素材和参数。连续镜头共用帧只读取一次。
export async function frameReviewId(sessionId, model, shots) {
  const hash = createHash('sha256');
  hash.update(JSON.stringify([sessionId, model, shots.map(shot => [
    shot.shot_id, shot.mode, shot.duration_seconds, shot.first_frame, shot.last_frame, shot.input,
  ])]));
  const paths = new Set(shots.flatMap(shot => [shot.first_frame, shot.last_frame]).filter(Boolean));
  for (const path of paths) {
    const frame = createHash('sha256');
    for await (const chunk of createReadStream(path)) frame.update(chunk);
    hash.update(frame.digest());
  }
  return hash.digest('hex');
}
