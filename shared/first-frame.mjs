// Only replay accepts the original V2 layout. Live model responses use the new schema.
export function upgradeLayout(frame) {
  if (!frame || !Object.hasOwn(frame,'frame_layout') || Object.hasOwn(frame,'content')
      || !Array.isArray(frame.characters) || !Array.isArray(frame.props)
      || !frame.props.every(p=>p && Object.hasOwn(p,'position'))
      || !frame.characters.every(c=>c && Object.hasOwn(c,'gaze'))) return frame;
  const {frame_layout,characters,props,...rest}=frame;
  const join=(a,b)=>[a,b].every(s=>typeof s==='string' && s.trim())
    ? a.trim().replace(/。?$/,'。')+b.trim() : '';
  return {...rest,content:frame_layout,
    characters:characters.map(({id,pose,gaze,...person})=>({...person,name:id,pose:join(pose,gaze)})),
    props:props.map(({position,state,...prop})=>({...prop,state:join(position,state)}))};
}
