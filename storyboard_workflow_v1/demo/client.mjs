import {title,firstTurn,direction,style,demoShot} from './story.mjs';

export const requestId = () => crypto.randomUUID();
export const clipsOf = review => review.items.map(({shot_id,revision_id})=>({shot_id,revision_id}));

// 仅回放服务能驱动此向导。每个按钮对应一项真实工作台命令，状态始终从服务重读。
export async function demoClient(origin='',sid) {
  async function request(path,body) {
    const response = await fetch(origin+'/api/'+path,body ? {
      method:'POST',headers:{'Content-Type':'application/json','X-WTV-Replay':'1'},body:JSON.stringify(body)
    } : {cache:'no-store'});
    const data = await response.json();
    if (!response.ok) throw Object.assign(Error(data.error ?? '请求失败'),{status:response.status,data});
    return data;
  }
  const health = await request('health');
  if (!health.ok || health.replay !== true) throw Error('请使用独立离线演示服务。已停止执行。');
  const get = (path,params={}) => request(path+'?'+new URLSearchParams({session_id:sid,...params}));
  const post = (path,body={}) => request(path,{session_id:sid,...body});
  const shot_ids = [demoShot];
  return {
    get sid() {return sid;},get,post,
    list:()=>request('projects'),
    async create() {
      const project = await request('projects',{name:title});
      sid = project.session_id;
      return project;
    },
    state:()=>get('session/state'),usage:()=>get('session/usage'),director:()=>get('director/status'),
    outline:()=>post('session/start',{turn_number:1,turn_input:firstTurn}),
    confirm:session=>post('session/turn',{turn_number:session.turn_count+1,turn_input:{
      base_turn:session.turn_count,base_revision:session.node_state.revision,approve:true,script_settings:{style_id:style}}}),
    propose:()=>post('director/start',{mode:'plan',goal:direction,request_id:requestId()}),
    direct:({run_id,interrupt_id},action='confirm')=>post('director/resume',{run_id,interrupt_id,action,request_id:requestId()}),
    cancel:({run_id})=>post('director/cancel',{run_id}),
    produce:(session,job)=>post('pipeline/start',{turn_number:session.turn_count,mode:'continue',
      include_visual:true,request_id:requestId(),resume_from:job?.job_id,interrupt_id:job?.waiting?.interrupt_id}),
    workflow:job_id=>get('pipeline/status',{job_id}),
    preview:()=>post('node/seedance',{shot_ids,dry_run:true}),
    revise:review_id=>post('seedance/review',{review_id,decision:'revise'}),
    video:approved_review_id=>post('node/seedance',{shot_ids,approved_review_id,request_id:requestId()}),
    job:job_id=>get('node/status',{job_id}),
    check:()=>post('node/cut',{mode:'check'}),
    review:(review,reason)=>post('node/cut/review',{review_id:review.review_id,interrupt_id:review.interrupt_id,
      request_id:requestId(),clips:clipsOf(review),...(reason?{decision:'reject',target:'video',reason}:{decision:'approve'})}),
    export:delivery_id=>post('node/cut',{mode:'export',delivery_id}),
  };
}
