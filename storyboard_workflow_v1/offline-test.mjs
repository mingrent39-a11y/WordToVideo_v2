import '../shared/media-env.mjs';

// 即使开发机有 .env，离线回归也不读取它、不做外部追踪。子进程继承这个开关。
Object.assign(process.env, {
  WTV_SKIP_DOTENV:'1', AGENT_NODE_LOG_DISABLE:'1',
  LANGCHAIN_TRACING_V2:'false', LANGSMITH_TRACING:'false',
});
