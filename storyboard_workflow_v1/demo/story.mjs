// 浏览器与离线验收 CLI 共用示例输入。仅在用户确认后才提交正式交付包。
export const title = 'Maya 的早安课堂';
export const dialogue = 'Good morning! Let’s start our lesson.';
export const brief = '制作一段 5 秒的英语课堂开场。早晨，Maya 老师站在黑板前，面对镜头微笑，抬起右手挥一次，说完原句再放下。固定平视中景，只拍她一个人。';
export const firstTurn = {
  user_text:brief+' 请直接给出大纲，保留英文原句。使用温暖的三维动画风格。',
  sources:[{kind:'dialogue',name:'课堂原句',text:'Maya: '+dialogue}],
};
export const direction = '请先生成剧本，检查锁定的英语原句，再由我确认后续制作。';
export const style = '3d_animation';
export const demoShot = 'scene_001_shot_001';
