import {setTimeout as sleep} from 'node:timers/promises';

// Retry only transient inference failures. Validation and media submission have separate policies.
export async function retryInference(call, allowRetry) {
  try {
    return await call();
  } catch (error) {
    const status = error.status ?? /^\S+ HTTP (\d{3})\b/.exec(error.message)?.[1];
    const transient = status != null
      ? [408, 429, 502, 503, 504].includes(Number(status))
      : ['EAI_AGAIN', 'ECONNRESET', 'UND_ERR_SOCKET'].includes(error.code ?? error.cause?.code);
    if (!transient || error.name === 'AbortError' || (allowRetry && !allowRetry(error))) throw error;
    await sleep((Number(status) === 429 ? 2000 : 500) + Math.random() * 500);
    return call();
  }
}
