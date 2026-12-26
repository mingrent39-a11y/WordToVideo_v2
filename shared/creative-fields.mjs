// Both editors and V3 use these wire values. Keep new fields optional for existing projects.
export const constraintKinds = ['visibility','order','text','audio','timing','style','continuity','content'];
export const productionFields = {
  audio_mode: ['auto','silent'],
  aspect_ratio: ['16:9','9:16','1:1']
};

export function ratioUnits(ratio='16:9') {
  if(!productionFields.aspect_ratio.includes(ratio))throw Error('不支持的制作画幅 '+ratio);
  return ratio.split(':').map(Number);
}

// Keep the selected quality tier. Only rotate the canvas or shorten it to a square.
export function productionSize(size,ratio) {
  if(!ratio)return size;
  const [x,y]=ratioUnits(ratio);
  const match=/^([1-9]\d*)x([1-9]\d*)$/.exec(String(size));
  if(!match)return size;
  const [,w,h]=match.map(Number);
  if(w*y===h*x)return size;
  if(x===y){
    const edge=Math.floor(Math.min(w,h)/2)*2;
    return edge+'x'+edge;
  }
  const n=Math.max(2,2*Math.floor(Math.max(w,h)/(2*Math.max(x,y))));
  return x*n+'x'+y*n;
}

export function hasMuteRule(input) {
  // Legacy outlines can express an explicit whole-work mute in prose. "无对白" alone does not imply mute.
  return (input?.constraints??input?.outline?.constraints??[]).some(rule=>
    !rule.beat_id && /^(?:全片|全程|整片)(?:完全)?(?:静音|无声)(?:[。，、,；;！!\s]|$)/u.test(rule.text.trim()));
}

export function isSilent(input) {
  return (input?.production_settings??input?.brief)?.audio_mode==='silent' || hasMuteRule(input);
}
