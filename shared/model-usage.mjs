import {AsyncLocalStorage} from 'node:async_hooks';

// 只在工作流作用域中观察真正发出的生成请求。独立节点无须依赖工作台或 SQLite。
// 不复制正文、流、图片或鉴权信息。调用方解析完响应后只投递用量字段。
const active = new AsyncLocalStorage();
const pending = new WeakMap();

export function currentUsageScope() {
  const scope = active.getStore();
  return scope && {node:scope.node,root:scope.observer.root};
}

export function withUsageObserver(observer, node, run) {
  return active.run({observer,node},run);
}

export function withUsageNode(node, run) {
  const scope = active.getStore();
  return scope ? active.run({...scope,node},run) : run();
}

export async function trackRequest(details, send) {
  const scope = active.getStore();
  if (!scope) return send();
  const finish = scope.observer.start({...details,node:scope.node});
  let response;
  try { response = await send(); }
  catch (error) { finish('transport_error'); throw error; }
  const status = response?.status;
  if (status >= 400) {
    // 部分调用方会直接丢弃错误正文，先结算状态。若稍后取得实际账单，在原记录上补齐。
    finish('http_error',status);
    if (typeof response === 'object') pending.set(response,(_state,_http,data)=>{
      if (data) finish('http_error',status,data);
    });
  }
  else if (response && typeof response === 'object') pending.set(response,finish);
  else finish('incomplete',status);
  return response;
}

export function recordModelUsage(response, data, complete = data != null) {
  const finish = pending.get(response);
  if (!finish) return;
  pending.delete(response);
  finish(complete ? 'received' : 'incomplete',response.status,data);
}

export async function readModelJson(response) {
  let data;
  try { data = await response.json(); return data; }
  finally { recordModelUsage(response,data); }
}

// 视频的 GET 回执只能补齐同一笔任务的计量，不新增调用。以本地任务编号关联，
// 因而重新打开项目续查也能匹配原提交，无需把远端 URL 和 ID 写到统计库。
export function trackVideoTransport(client, {task,model,seconds}) {
  const scope = active.getStore();
  if (!scope || typeof client?.transport !== 'function') return;
  const send = client.transport.bind(client);
  client.transport = async (url, options) => {
    if (options.method === 'POST') {
      const response = await trackRequest({kind:'video',task,model,seconds},() => send(url,options));
      recordModelUsage(response,response.body);
      return response;
    }
    const response = await send(url,options);
    if (response.status >= 200 && response.status < 300 && response.body)
      scope.observer.settle(task,response.body);
    return response;
  };
}
