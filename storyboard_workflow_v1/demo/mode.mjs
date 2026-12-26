// 只有离线入口会安装回放网关。HTTP 请求和 .env 均不能切换运行中的服务模式。
export let replayMode = false;
export function enableReplay() { replayMode = true; }
