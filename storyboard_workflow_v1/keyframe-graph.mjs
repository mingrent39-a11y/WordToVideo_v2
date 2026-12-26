import {Annotation, Command, END, Send, START, StateGraph} from '@langchain/langgraph';

const Batch = Annotation.Root({roots:Annotation()});
const Chain = Annotation.Root({index:Annotation()});
const Attempt = Annotation.Root({index:Annotation(), reused:Annotation(), keepPrior:Annotation()});

// 每镜最多一个前驱。不同链各自推进，短链不必等其他链中耗时较长的生成。
// 图只调度序号，图片及请求回执保留在逐镜检查点，已采用的版本由发布层管理。
export async function executeFrameBatch({shots, dependencies = new Map(), continuousRefs = new Map(),
  targetIds, saved, prepareShot, concurrency, legacyCamera = false}) {
  const results = shots.map(({shot_id}) => saved.get(shot_id));
  const indices = new Map(shots.map(({shot_id},index) => [shot_id,index]));
  const roots = [], children = shots.map(() => []), parents = [];
  // 串行执行时显式连接下一镜。此处只增加调度顺序，不改变实际引用的前镜。
  const serial = legacyCamera || (targetIds && concurrency === 1);
  let last;
  for (const [index,{shot_id}] of shots.entries()) {
    if (targetIds && !targetIds.has(shot_id)) continue;
    const id = dependencies.get(shot_id);
    const parent = indices.get(id);
    if (id != null && !(parent < index)) throw Error('首帧引用必须指向已有的前镜 '+id);
    // 多选时，连续镜等本轮前镜。手工指定的非连续参考固定到原来采用的版本。
    const wait = id != null && (!targetIds || targetIds.has(id) && continuousRefs.has(shot_id));
    if (wait) parents[index] = parent;
    if (serial && last != null) children[last].push(index);
    else if (wait) children[parent].push(index);
    else roots.push(index);
    last = index;
  }
  const attempts = new Array(shots.length);
  if (!roots.length) return {results,attempts};

  // 结果与本轮尝试分开。指定重画失败时仍保留原交付，但相连的后镜不能将旧图作为本轮前镜。
  const adapters = new Array(shots.length);
  const record = keepPrior => async ({index,reused}) => {
    const row = await adapters[index].record(attempts[index],!reused,keepPrior);
    attempts[index] = row;
    if (!keepPrior) results[index] = row;
    return {};
  };
  const attempt = new StateGraph(Attempt)
    .addNode('lookup',async ({index})=>{
      const reference = parents[index] == null ? saved.get(dependencies.get(shots[index].shot_id)) : attempts[parents[index]];
      const adapter = prepareShot(shots[index],index,reference);
      adapters[index] = adapter;
      attempts[index] = await adapter.lookup();
      return {reused:Boolean(attempts[index])};
    })
    .addNode('generate',async ({index})=>{
      attempts[index] = await adapters[index].generate();
      return {keepPrior:Boolean(targetIds && attempts[index].status!=='succeeded' && results[index]?.status==='succeeded')};
    })
    .addNode('record',record(false))
    .addNode('keep_previous',record(true))
    .addEdge(START,'lookup')
    .addConditionalEdges('lookup',s=>s.reused ? 'record' : 'generate',['record','generate'])
    .addConditionalEdges('generate',s=>s.keepPrior ? 'keep_previous' : 'record',['keep_previous','record'])
    .addEdge('record',END)
    .addEdge('keep_previous',END)
    .compile({name:legacyCamera ? 'fallback-camera-shot' : 'keyframe-attempt',checkpointer:false});

  const pending = new Set(), errors = new Map();
  const chain = new StateGraph(Chain)
    .addNode('frame', async ({index}) => {
      const task = attempt.invoke({index});
      pending.add(task);
      try {
        await task;
      } catch (error) {
        // 落盘或事件处理异常不能让本轮后镜取到旧图。待各链收尾后向调用者抛出原始错误。
        if (legacyCamera) throw error;
        attempts[index] = undefined;
        errors.set(index,error);
      } finally {
        adapters[index] = undefined;
        pending.delete(task);
      }
      return new Command({goto:children[index].length
        ? children[index].map(child=>new Send('frame',{index:child})) : END});
    }, {ends:['frame',END]})
    .addEdge(START,'frame')
    .compile({name:legacyCamera ? 'fallback-camera-chain' : 'keyframe-chain',checkpointer:false});

  const batch = new StateGraph(Batch)
    .addNode('chain', async ({index}) => {
      await chain.invoke({index},{recursionLimit:Math.max(25,shots.length+3)});
      return {};
    })
    .addConditionalEdges(START, state=>state.roots.map(index=>new Send('chain',{index})), ['chain'])
    .addEdge('chain',END)
    .compile({name:legacyCamera ? 'fallback-camera-batch' : 'keyframe-batch',checkpointer:false});
  try {
    // 多选只沿连续边建立依赖，每条链同时最多运行一镜。全量沿用所有独立镜头并发的行为。
    await batch.invoke({roots},{maxConcurrency:serial ? 1 : targetIds ? concurrency : shots.length});
  } finally {
    await Promise.allSettled(pending);
  }
  if (errors.size) throw errors.get(Math.min(...errors.keys()));
  return {results,attempts};
}

const Frame = Annotation.Root({
  requested:Annotation(), selected:Annotation(), status:Annotation(), widened:Annotation(), next:Annotation(),
});

function selectRoute({requested}, {original, reference, editable, repair, crop}) {
  if (original) return 'repair';
  if (!reference) return 'A';
  if (!repair && ['D1','D2'].includes(requested)) return requested;
  if (editable && requested !== 'D') return 'B';
  return crop && !repair ? 'C' : 'D';
}

// Only a successful render reaches review. Transport failures never enter the correction loop.
export async function executeFrameRoute({requested, prepare, inspect, crop, render, canWiden, widen, review}) {
  let result,adjustment,reason;
  const graph = new StateGraph(Frame)
    .addNode('check_inputs',async () => {
      result = await prepare();
      return {status:result?.status ?? 'ready'};
    })
    .addNode('choose_route',async state => {
      const facts=await inspect();
      return {selected:adjustment?.route ?? selectRoute(state,facts)};
    })
    .addNode('crop_reference',async () => ({selected:await crop() ? 'C' : 'D'}))
    .addNode('review',async ({selected,widened})=>{
      adjustment=await review(result,selected);
      if(!adjustment)return {next:END};
      if(adjustment.widen)return {next:!widened && canWiden(result,true)?'widen_camera':END};
      return {next:'choose_route'};
    })
    .addNode('widen_camera',async () => {
      reason=result.issue || '视觉审核确认当前构图容纳不下必入画主体';
      let widened;
      try { widened=await widen(); }
      catch(error) {
        if(!review || result.status!=='succeeded') throw error;
        // A missing source or failed local crop must not discard an already rendered candidate.
        result={status:'needs_reframe',stage:'reframe',issue:'放宽机位失败 · '+error.message};
        return {widened:false};
      }
      if(widened)adjustment={widen:true,feedback:adjustment?.feedback};
      return {widened};
    })
    .addEdge(START,'check_inputs')
    .addConditionalEdges('check_inputs',s=>s.status==='ready' ? 'choose_route' : END,['choose_route',END])
    .addConditionalEdges('choose_route',s=>s.selected==='C' ? 'crop_reference' : s.selected,
      ['A','B','crop_reference','D','D1','D2','repair'])
    .addConditionalEdges('crop_reference',s=>s.selected,['C','D'])
    .addConditionalEdges('review',s=>s.next,['choose_route','widen_camera',END])
    .addConditionalEdges('widen_camera',s=>s.widened ? 'choose_route' : END,['choose_route',END]);
  for (const route of ['A','B','C','D','D1','D2','repair']) {
    graph.addNode(route,async ({widened}) => {
      const current = await render(route,adjustment);
      result = widened ? {...current,reframe_reason:reason} : current;
      return {status:result.status};
    }).addConditionalEdges(route,s=>s.status==='succeeded' && review ? 'review' :
      !s.widened && s.status==='needs_reframe' && canWiden(result)
      ? 'widen_camera' : END,['review','widen_camera',END]);
  }
  await graph.compile({name:'keyframe-route',checkpointer:false}).invoke({requested,widened:false});
  return result;
}
