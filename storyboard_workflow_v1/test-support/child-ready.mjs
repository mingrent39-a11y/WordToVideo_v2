import {once} from 'node:events';

// 只限制独立进程的冷启动，不改变模型超时、重试预算和业务断言。
// 即使子进程在发送 IPC 消息前退出也立刻失败，保留其错误码。
export async function childReady(child,timeout=30000) {
  const controller=new AbortController();
  const signal=controller.signal;
  const timer=setTimeout(()=>controller.abort(),timeout);
  try {
    const [message]=await Promise.race([
      once(child,'message',{signal}),
      once(child,'exit',{signal}).then(([code,reason])=>{throw Error('服务在就绪前退出 '+(code??reason));}),
    ]);
    return message;
  } catch (error) {
    if(signal.aborted) throw Error('等待服务就绪超过 '+timeout+' ms',{cause:error});
    throw error;
  } finally {
    clearTimeout(timer);
    controller.abort();
  }
}
